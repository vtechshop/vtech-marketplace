import crypto from 'node:crypto';
import mongoose from 'mongoose';
import ReplacementRequest from '../models/ReplacementRequest.js';
import Order from '../models/Order.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import { replacementWindow } from '../domain/replacementWindow.js';
import {
  FOLDERS,
  VISIBILITY,
  isAssetInFolder,
  isStorageConfigured,
  signPrivateUrl,
  uploadAsset,
} from '../config/storage.js';
import { CHANNELS, ORDER_STATUS, REPLACEMENT_STATUS } from '../constants/status.js';
import { ERROR_CODES, HTTP_STATUS } from '../constants/httpStatus.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';

/**
 * ==========================================================================
 *  RETAIL REPLACEMENT REQUESTS — the 7-day replacement window
 * ==========================================================================
 *
 * A retail (B2C) customer asks the seller to replace ONE delivered order line.
 * The seller reviews it and drives it to an end; an administrator can do
 * everything the seller can, and can also override a decision. The API is
 * documented for the website and the app in docs/REPLACEMENTS_API.md.
 *
 * WHAT THE SERVER DECIDES, ALWAYS
 * -------------------------------
 *   - whether the order and the line are eligible (retail, delivered, not
 *     cancelled/returned/refunded, no dispute, inside the window);
 *   - the window itself, from the order's own `fulfillment.deliveredAt` and the
 *     server clock (domain/replacementWindow.js). Nothing a client sends — a
 *     date, a status, a window end — is ever read;
 *   - which seller is responsible: the line's own `items[].seller`;
 *   - which status changes the caller may make.
 *
 * ONE REQUEST PER ORDER LINE, EVER — the unique `{ order, item }` index.
 *
 * NOTHING HERE MOVES MONEY OR CHANGES THE ORDER. Refunds, cancellations and
 * disputes are separate flows. The settlement sweep reads `activeHolds()` and
 * keeps the seller's earnings for an order held while a request is active.
 *
 * OWNERSHIP IS STRUCTURAL. Customer reads filter on `buyer`, seller reads on
 * `seller`. Somebody else's request is not found — 404, never 403.
 */

/* ========================================================================== *
 * Constants
 * ========================================================================== */

/** Photos per request, and per upload call. */
export const MAX_EVIDENCE_PHOTOS = 5;

/** Order states a replacement may be requested from: delivered, and after. */
export const REPLACEABLE_ORDER_STATES = Object.freeze([
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.BUYER_CONFIRMED,
  ORDER_STATUS.COMPLETED,
]);

/**
 * Why a replacement cannot be requested. Machine-readable; the apps switch on
 * these. Returned as `notAllowedReason` and in 409 error bodies.
 */
export const NOT_ALLOWED_REASONS = Object.freeze({
  /** A wholesale (B2B) order. Those use disputes. */
  NOT_RETAIL: 'NOT_RETAIL',
  /** Not delivered (yet), cancelled, or no delivery time on record. */
  NOT_DELIVERED: 'NOT_DELIVERED',
  /** Delivered, but since returned, refunded or under a refund request. */
  ORDER_NOT_ELIGIBLE: 'ORDER_NOT_ELIGIBLE',
  /** The order is frozen by a dispute. */
  DISPUTE_OPEN: 'DISPUTE_OPEN',
  /** The 7-day window has closed. */
  WINDOW_EXPIRED: 'WINDOW_EXPIRED',
  /** This line already has a request (live or decided). */
  ALREADY_REQUESTED: 'ALREADY_REQUESTED',
});

const NOT_ALLOWED_MESSAGES = Object.freeze({
  NOT_RETAIL:
    'Replacement requests are for retail orders only. For a wholesale order, raise a dispute instead.',
  NOT_DELIVERED: 'A replacement can only be requested after the order has been delivered.',
  ORDER_NOT_ELIGIBLE:
    'This order has been returned, refunded or has a refund request, so a replacement cannot be requested.',
  DISPUTE_OPEN: 'This order has an open dispute, so a replacement cannot be requested.',
  WINDOW_EXPIRED: 'The 7-day replacement window for this order has closed.',
  ALREADY_REQUESTED: 'A replacement has already been requested for this item.',
});

/** Who changed a request. */
export const ACTOR = Object.freeze({ CUSTOMER: 'CUSTOMER', SELLER: 'SELLER', ADMIN: 'ADMIN' });

const S = REPLACEMENT_STATUS;

/** What the SELLER may do, from each status. Only on their own requests. */
const SELLER_TRANSITIONS = Object.freeze({
  [S.REQUESTED]: [S.UNDER_REVIEW, S.APPROVED, S.REJECTED],
  [S.UNDER_REVIEW]: [S.APPROVED, S.REJECTED],
  [S.APPROVED]: [S.PICKUP_SCHEDULED, S.REPLACEMENT_DISPATCHED],
  [S.PICKUP_SCHEDULED]: [S.REPLACEMENT_DISPATCHED],
  [S.REPLACEMENT_DISPATCHED]: [S.COMPLETED],
  [S.REJECTED]: [],
  [S.COMPLETED]: [],
});

/**
 * What an ADMINISTRATOR may do: everything the seller may, plus the overrides —
 * reopen a rejection, or reject an approval before the replacement is sent.
 */
const ADMIN_TRANSITIONS = Object.freeze({
  [S.REQUESTED]: [S.UNDER_REVIEW, S.APPROVED, S.REJECTED],
  [S.UNDER_REVIEW]: [S.APPROVED, S.REJECTED],
  [S.APPROVED]: [S.PICKUP_SCHEDULED, S.REPLACEMENT_DISPATCHED, S.REJECTED],
  [S.PICKUP_SCHEDULED]: [S.REPLACEMENT_DISPATCHED, S.REJECTED],
  [S.REPLACEMENT_DISPATCHED]: [S.COMPLETED],
  [S.REJECTED]: [S.UNDER_REVIEW, S.APPROVED],
  [S.COMPLETED]: [],
});

const TRANSITIONS_BY_ACTOR = Object.freeze({
  [ACTOR.SELLER]: SELLER_TRANSITIONS,
  [ACTOR.ADMIN]: ADMIN_TRANSITIONS,
});

/** The statuses `actorType` may move a request to from `status`. Customers: none. */
export function allowedTransitionsFor(status, actorType) {
  return [...(TRANSITIONS_BY_ACTOR[actorType]?.[status] ?? [])];
}

const TERMINAL = new Set([S.REJECTED, S.COMPLETED]);

/** Plain-language status names, for notifications. */
const STATUS_LABELS = Object.freeze({
  [S.REQUESTED]: 'Requested',
  [S.UNDER_REVIEW]: 'Under review',
  [S.APPROVED]: 'Approved',
  [S.REJECTED]: 'Rejected',
  [S.PICKUP_SCHEDULED]: 'Pickup scheduled',
  [S.REPLACEMENT_DISPATCHED]: 'Replacement dispatched',
  [S.COMPLETED]: 'Completed',
});

const REASON_LABELS = Object.freeze({
  DAMAGED: 'damaged',
  DEFECTIVE: 'defective or not working',
  WRONG_ITEM: 'wrong item',
  MISSING_PARTS: 'missing parts or accessories',
  OTHER: 'other',
});

export const statusLabel = (status) => STATUS_LABELS[status] ?? status;
export const reasonLabel = (reason) => REASON_LABELS[reason] ?? reason;

/* ========================================================================== *
 * Helpers
 * ========================================================================== */

function generateRequestNumber() {
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  return `RPL-${stamp}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

const idOf = (value) => (value?._id ?? value)?.toString?.() ?? null;

function notAllowed(reason) {
  return new ApiError(HTTP_STATUS.CONFLICT, NOT_ALLOWED_MESSAGES[reason], {
    code:
      reason === NOT_ALLOWED_REASONS.ALREADY_REQUESTED
        ? ERROR_CODES.REPLACEMENT_ALREADY_REQUESTED
        : ERROR_CODES.REPLACEMENT_NOT_ALLOWED,
    errors: [{ field: 'notAllowedReason', message: reason }],
  });
}

function fieldError(field, message) {
  return ApiError.validation('Request validation failed', [{ field, message, code: 'custom' }]);
}

/** The private folder ONE customer's photos are uploaded into. */
export function evidenceFolderFor(userId) {
  return `${FOLDERS.REPLACEMENT_EVIDENCE}/${String(userId)}`;
}

function storageUnavailable() {
  return ApiError.serviceUnavailable(
    'Photo upload is not available yet. You can still send your request without photos.',
    { code: ERROR_CODES.MEDIA_STORAGE_UNAVAILABLE },
  );
}

/* ========================================================================== *
 * Eligibility
 * ========================================================================== */

/**
 * Whether ANY line of `order` may be put up for replacement at `now`, and the
 * window. `now` is server time; no caller passes a client value.
 *
 * @returns {{ retail: boolean, deliveredAt: Date|null, windowEndsAt: Date|null,
 *             expired: boolean, eligibleNow: boolean, notAllowedReason: string|null }}
 */
export function orderEligibility(order, now = new Date()) {
  const retail = order.channel !== CHANNELS.B2B;
  const window = replacementWindow(order.fulfillment?.deliveredAt ?? null, now);

  let reason = null;
  if (!retail) reason = NOT_ALLOWED_REASONS.NOT_RETAIL;
  else if (order.status === ORDER_STATUS.CANCELLED) reason = NOT_ALLOWED_REASONS.NOT_DELIVERED;
  else if (order.status === ORDER_STATUS.DISPUTED || order.dispute) {
    reason = NOT_ALLOWED_REASONS.DISPUTE_OPEN;
  } else if (!REPLACEABLE_ORDER_STATES.includes(order.status)) {
    reason = window.deliveredAt
      ? NOT_ALLOWED_REASONS.ORDER_NOT_ELIGIBLE
      : NOT_ALLOWED_REASONS.NOT_DELIVERED;
  } else if (!window.deliveredAt) reason = NOT_ALLOWED_REASONS.NOT_DELIVERED;
  else if (!window.open) reason = NOT_ALLOWED_REASONS.WINDOW_EXPIRED;

  return {
    retail,
    deliveredAt: window.deliveredAt,
    windowEndsAt: window.windowEndsAt,
    expired: window.expired,
    eligibleNow: reason === null,
    notAllowedReason: reason,
  };
}

/**
 * The `replacement` block of the customer's order detail
 * (`GET /customer/orders/:orderId`). `null` for a wholesale order.
 *
 * The caller has already loaded `order` as the customer's own.
 */
export async function viewForCustomerOrder(order, { now = new Date() } = {}) {
  const eligibility = orderEligibility(order, now);
  if (!eligibility.retail) return null;

  const existing = await ReplacementRequest.find({ order: order._id })
    .select('_id item status')
    .lean();
  const byItem = new Map(existing.map((row) => [String(row.item), row]));

  return {
    windowEndsAt: eligibility.windowEndsAt,
    expired: eligibility.expired,
    eligibleNow: eligibility.eligibleNow,
    notAllowedReason: eligibility.notAllowedReason,
    photoUpload: { available: isStorageConfigured(), maxPhotos: MAX_EVIDENCE_PHOTOS },
    items: order.items.map((item) => {
      const request = byItem.get(String(item._id));
      if (request) {
        return {
          itemId: item._id.toString(),
          canRequest: false,
          requestId: request._id.toString(),
          status: request.status,
          notAllowedReason: NOT_ALLOWED_REASONS.ALREADY_REQUESTED,
        };
      }
      return {
        itemId: item._id.toString(),
        canRequest: eligibility.eligibleNow,
        requestId: null,
        status: null,
        notAllowedReason: eligibility.notAllowedReason,
      };
    }),
  };
}

/* ========================================================================== *
 * Evidence upload
 * ========================================================================== */

/**
 * Store up to five photos in the customer's own private folder and hand back
 * their handles, to be cited by `create`.
 *
 * When media storage is not configured this refuses with 503
 * MEDIA_STORAGE_UNAVAILABLE — a request can still be made without photos.
 */
export async function uploadEvidence(userId, files = []) {
  if (!isStorageConfigured()) throw storageUnavailable();
  if (!Array.isArray(files) || files.length === 0) {
    throw fieldError('photos', 'Attach at least one photo');
  }
  if (files.length > MAX_EVIDENCE_PHOTOS) {
    throw fieldError('photos', `You can attach at most ${MAX_EVIDENCE_PHOTOS} photos`);
  }

  const folder = evidenceFolderFor(userId);
  const evidence = [];

  for (const file of files) {
    // eslint-disable-next-line no-await-in-loop
    const stored = await uploadAsset(file.buffer, {
      folder,
      visibility: VISIBILITY.PRIVATE,
      resourceType: 'image',
      filename: file.originalname,
    });

    evidence.push({
      publicId: stored.publicId,
      resourceType: stored.resourceType ?? 'image',
      format: stored.format ?? null,
      bytes: stored.bytes ?? null,
      width: stored.width ?? null,
      height: stored.height ?? null,
      originalFilename: stored.originalFilename ?? null,
      // The uploader may preview their own photo straight away.
      url: signSafely(stored.publicId, stored.resourceType ?? 'image'),
    });
  }

  return evidence;
}

function signSafely(publicId, resourceType = 'image') {
  try {
    return signPrivateUrl(publicId, { resourceType });
  } catch (error) {
    logger.warn('Replacement evidence could not be signed', { message: error.message });
    return null;
  }
}

/* ========================================================================== *
 * Create
 * ========================================================================== */

/**
 * A customer asks for a replacement of one line of their own delivered retail
 * order.
 *
 * `input` is the validated body: `{ itemId, quantity, reason, description,
 * evidence? }`. Anything else a client sent was stripped by validation and is
 * never read — the delivery time, the window and the status are the server's.
 *
 * `now` exists for tests of the window boundary; routes never pass it.
 */
export async function create(orderId, buyerId, input, { req, now = new Date() } = {}) {
  if (!buyerId || !mongoose.isValidObjectId(orderId)) throw ApiError.notFound('Order not found');

  // Ownership first: anybody else's order is simply not found.
  const order = await Order.findOne({ _id: orderId, user: buyerId });
  if (!order) throw ApiError.notFound('Order not found');

  const eligibility = orderEligibility(order, now);
  if (!eligibility.eligibleNow) throw notAllowed(eligibility.notAllowedReason);

  const item = mongoose.isValidObjectId(input.itemId) ? order.items.id(input.itemId) : null;
  if (!item) throw fieldError('body.itemId', 'This item is not part of the order');

  const existing = await ReplacementRequest.exists({ order: order._id, item: item._id });
  if (existing) throw notAllowed(NOT_ALLOWED_REASONS.ALREADY_REQUESTED);

  if (input.quantity > item.quantity) {
    throw fieldError(
      'body.quantity',
      `You can request a replacement for at most ${item.quantity} (the quantity delivered)`,
    );
  }

  // Every photo must be one THIS customer uploaded: it must sit in their own
  // private folder. A handle from anywhere else is refused, never stored.
  const folder = evidenceFolderFor(buyerId);
  const evidence = [...new Set(input.evidence ?? [])];
  evidence.forEach((publicId, index) => {
    if (!isAssetInFolder(publicId, folder)) {
      throw fieldError(
        `body.evidence.${index}`,
        'This photo was not uploaded from your account. Upload it again and retry.',
      );
    }
  });

  const at = new Date();
  let request;
  try {
    request = await ReplacementRequest.create({
      requestNumber: generateRequestNumber(),
      order: order._id,
      orderNumber: order.orderNumber,
      item: item._id,
      buyer: buyerId,
      seller: item.seller,
      product: {
        id: item.product,
        name: item.name,
        sku: item.sku ?? null,
        image: item.image ?? null,
      },
      quantity: input.quantity,
      reason: input.reason,
      description: input.description,
      evidence: evidence.map((publicId) => ({ publicId, resourceType: 'image', addedAt: at })),
      status: S.REQUESTED,
      statusHistory: [{ status: S.REQUESTED, at, by: buyerId, byType: ACTOR.CUSTOMER }],
      deliveredAt: eligibility.deliveredAt,
      windowEndsAt: eligibility.windowEndsAt,
    });
  } catch (error) {
    // Two requests for the same line at the same moment: one wins, the other
    // is told the line already has one.
    if (error?.code === 11000 && error?.keyPattern?.order) {
      throw notAllowed(NOT_ALLOWED_REASONS.ALREADY_REQUESTED);
    }
    throw error;
  }

  await recordAudit({
    req,
    actor: buyerId,
    action: AUDIT_ACTIONS.REPLACEMENT_REQUESTED,
    resourceType: 'ReplacementRequest',
    resourceId: request._id,
    message: `Replacement ${request.requestNumber} requested on order ${order.orderNumber}`,
    // The reason code, not the description: free text may name people.
    after: {
      orderId: order._id.toString(),
      itemId: item._id.toString(),
      quantity: request.quantity,
      reason: request.reason,
      evidenceCount: request.evidence.length,
    },
  }).catch(() => {});

  // After the write. The seller has a request to review; admins can watch.
  await emit(DOMAIN_EVENTS.REPLACEMENT_REQUESTED, { replacementId: request._id });

  return request;
}

/* ========================================================================== *
 * Status changes
 * ========================================================================== */

/**
 * Move a request to `status`, as the seller who owns it or as an administrator.
 *
 * COMPARE-AND-SET. The update matches the status the caller saw, so of two
 * changes made at the same moment exactly one applies; the other is told the
 * request changed (409) and must reload.
 *
 * `reason` is required for (and only stored on) a move to REJECTED. `note` is
 * optional for a seller and required for an administrator (validation enforces
 * both; this re-checks so no other caller can skip them).
 */
export async function changeStatus(
  request,
  { actorType, actorId, status, reason = null, note = null, req } = {},
) {
  if (!TRANSITIONS_BY_ACTOR[actorType]) throw ApiError.forbidden();

  const from = request.status;
  const allowed = allowedTransitionsFor(from, actorType);
  if (!allowed.includes(status)) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      `A replacement request cannot be moved from ${from} to ${status}.`,
      {
        code: ERROR_CODES.REPLACEMENT_TRANSITION_NOT_ALLOWED,
        errors: [
          {
            field: 'body.status',
            message: allowed.length
              ? `Allowed from ${from}: ${allowed.join(', ')}`
              : `${from} is final`,
          },
        ],
      },
    );
  }

  const rejecting = status === S.REJECTED;
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  const cleanNote = typeof note === 'string' && note.trim() ? note.trim() : null;
  if (rejecting && cleanReason.length < 5) {
    throw fieldError('body.reason', 'Give a reason for rejecting (at least 5 characters)');
  }
  if (actorType === ACTOR.ADMIN && !cleanNote) {
    throw fieldError('body.note', 'Add a note explaining this change');
  }

  const at = new Date();
  const event = {
    status,
    at,
    by: actorId ?? null,
    byType: actorType,
    note: cleanNote,
    reason: rejecting ? cleanReason : null,
  };

  const $set = { status };
  if (rejecting) $set.rejectionReason = cleanReason;
  else if (from === S.REJECTED) $set.rejectionReason = null;
  $set.closedAt = TERMINAL.has(status) ? at : null;

  const claim = await ReplacementRequest.updateOne(
    { _id: request._id, status: from },
    { $set, $push: { statusHistory: event } },
  );

  if (claim.matchedCount === 0) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      'This replacement request was just changed by someone else. Reload it and try again.',
      { code: ERROR_CODES.REPLACEMENT_CHANGED_CONCURRENTLY },
    );
  }

  const fresh = await ReplacementRequest.findById(request._id);

  await recordAudit({
    req,
    actor: actorId ?? null,
    seller: actorType === ACTOR.SELLER ? fresh.seller : undefined,
    action: AUDIT_ACTIONS.REPLACEMENT_STATUS_CHANGED,
    resourceType: 'ReplacementRequest',
    resourceId: fresh._id,
    message: `Replacement ${fresh.requestNumber} moved from ${from} to ${status} by ${actorType.toLowerCase()}`,
    // Statuses only. Notes and reasons are free text and stay on the request.
    before: { status: from },
    after: { status, byType: actorType },
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.REPLACEMENT_STATUS_CHANGED, {
    replacementId: fresh._id,
    status,
    byType: actorType,
    // The history position keys the notification, so a request that passes
    // through the same status twice (an admin reopening it) notifies each time.
    sequence: fresh.statusHistory.length,
  });

  return fresh;
}

/* ========================================================================== *
 * Scoped reads
 * ========================================================================== */

export async function getForBuyer(id, buyerId) {
  if (!buyerId || !mongoose.isValidObjectId(id)) {
    throw ApiError.notFound('Replacement request not found');
  }
  const request = await ReplacementRequest.findOne({ _id: id, buyer: buyerId });
  if (!request) throw ApiError.notFound('Replacement request not found');
  return request;
}

export async function getForSeller(id, sellerId) {
  if (!sellerId || !mongoose.isValidObjectId(id)) {
    throw ApiError.notFound('Replacement request not found');
  }
  const request = await ReplacementRequest.findOne({ _id: id, seller: sellerId });
  if (!request) throw ApiError.notFound('Replacement request not found');
  return request;
}

export async function loadForAdmin(id) {
  if (!mongoose.isValidObjectId(id)) throw ApiError.notFound('Replacement request not found');
  const request = await ReplacementRequest.findById(id);
  if (!request) throw ApiError.notFound('Replacement request not found');
  return request;
}

/** Every request on one of the customer's own orders, oldest first. */
export async function listForOrder(orderId, buyerId) {
  if (!buyerId || !mongoose.isValidObjectId(orderId)) throw ApiError.notFound('Order not found');
  const order = await Order.exists({ _id: orderId, user: buyerId });
  if (!order) throw ApiError.notFound('Order not found');
  return ReplacementRequest.find({ order: orderId, buyer: buyerId }).sort({ createdAt: 1 });
}

async function paginate(filter, { page = 1, limit = 20 } = {}) {
  const [items, total] = await Promise.all([
    ReplacementRequest.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    ReplacementRequest.countDocuments(filter),
  ]);
  return { items, total, page, limit };
}

export function listForBuyer(buyerId, { page, limit, status } = {}) {
  return paginate({ buyer: buyerId, ...(status && { status }) }, { page, limit });
}

export function listForSeller(sellerId, { page, limit, status } = {}) {
  return paginate({ seller: sellerId, ...(status && { status }) }, { page, limit });
}

export function listForAdmin({ page, limit, status } = {}) {
  return paginate({ ...(status && { status }) }, { page, limit });
}

/* ========================================================================== *
 * Settlement
 * ========================================================================== */

/**
 * The `{ order, seller }` pairs with an ACTIVE request. The settlement sweep
 * keeps those sellers' held earnings for those orders held.
 */
export async function activeHolds() {
  return ReplacementRequest.find({ status: { $in: ReplacementRequest.ACTIVE } })
    .select('order seller')
    .lean();
}

/** Whether `sellerId` has an active request on `orderId`. */
export async function hasActiveHold(orderId, sellerId) {
  return Boolean(
    await ReplacementRequest.exists({
      order: orderId,
      seller: sellerId,
      status: { $in: ReplacementRequest.ACTIVE },
    }),
  );
}

/* ========================================================================== *
 * Views
 * ========================================================================== */

/**
 * The shape every audience receives, with audience-specific extras.
 *
 * `withUrls` mints short-lived signed evidence URLs — ONLY for a detail read,
 * after the scoped load above has shown the caller is a party. A list never
 * signs anything.
 *
 * @param {'CUSTOMER'|'SELLER'|'ADMIN'} audience
 */
export function toView(request, audience, { withUrls = false } = {}) {
  const folder = evidenceFolderFor(request.buyer);
  const view = {
    id: request._id.toString(),
    requestNumber: request.requestNumber,
    orderId: idOf(request.order),
    orderNumber: request.orderNumber,
    itemId: idOf(request.item),
    product: {
      id: idOf(request.product?.id),
      name: request.product?.name ?? null,
      sku: request.product?.sku ?? null,
      image: request.product?.image ?? null,
    },
    quantity: request.quantity,
    reason: request.reason,
    description: request.description,
    evidence: (request.evidence ?? []).map((item) => ({
      publicId: item.publicId,
      url:
        withUrls && isAssetInFolder(item.publicId, folder)
          ? signSafely(item.publicId, item.resourceType ?? 'image')
          : null,
    })),
    status: request.status,
    isActive: !TERMINAL.has(request.status),
    rejectionReason: request.rejectionReason ?? null,
    deliveredAt: request.deliveredAt,
    windowEndsAt: request.windowEndsAt,
    history: (request.statusHistory ?? []).map((event) => ({
      status: event.status,
      at: event.at,
      byType: event.byType,
      note: event.note ?? null,
      reason: event.reason ?? null,
      ...(audience === ACTOR.ADMIN && { by: idOf(event.by) }),
    })),
    allowedTransitions: allowedTransitionsFor(request.status, audience),
    closedAt: request.closedAt ?? null,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
  };

  if (audience === ACTOR.ADMIN) {
    view.buyerId = idOf(request.buyer);
    view.sellerId = idOf(request.seller);
  }

  return view;
}

export const replacementService = Object.freeze({
  MAX_EVIDENCE_PHOTOS,
  REPLACEABLE_ORDER_STATES,
  NOT_ALLOWED_REASONS,
  ACTOR,
  allowedTransitionsFor,
  orderEligibility,
  viewForCustomerOrder,
  evidenceFolderFor,
  uploadEvidence,
  create,
  changeStatus,
  getForBuyer,
  getForSeller,
  loadForAdmin,
  listForOrder,
  listForBuyer,
  listForSeller,
  listForAdmin,
  activeHolds,
  hasActiveHold,
  toView,
  statusLabel,
  reasonLabel,
});

export default replacementService;
