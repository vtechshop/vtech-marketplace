import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Dispute from '../models/Dispute.js';
import Order from '../models/Order.js';
import inventoryService from './inventory.service.js';
import fulfillmentService from './fulfillment.service.js';
import ApiError from '../utils/ApiError.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import { orderStateMachine } from '../domain/order.stateMachine.js';
import { createStateMachine } from '../utils/stateMachine.js';
import { withTransaction } from '../utils/withTransaction.js';
import { signPrivateUrl, isAssetInFolder, FOLDERS } from '../config/storage.js';
import { DISPUTE_OUTCOME, DISPUTE_STATUS, ORDER_STATUS } from '../constants/status.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';

/**
 * ==========================================================================
 *  DISPUTE CORE SERVICE — shared contract
 * ==========================================================================
 *
 * The BUYER opens the case, so Person 1 owns the model and this service;
 * Person 2's supplier endpoints call the same functions
 * (docs/MODULE_OWNERSHIP.md). Administrative resolution is Phase J — the seam
 * is `resolve()` below, and Phase G never calls it.
 *
 * -------------------------------------------------------------------------
 * A DISPUTE MOVES NO MONEY
 * -------------------------------------------------------------------------
 * Opening one does not refund, and neither does the supplier responding to it.
 * `resolution.refundAmount` is recorded when an administrator decides, and the
 * refund itself goes through Phase E. If a complaint refunded automatically,
 * the complaint would become the attack rather than the remedy.
 *
 * -------------------------------------------------------------------------
 * OWNERSHIP IS STRUCTURAL
 * -------------------------------------------------------------------------
 * `getForBuyer(id, buyerId)` filters on `buyer`; `getForSeller(id, sellerId)`
 * filters on `seller`. Neither fetches and then compares. Someone else's case
 * is not found — 404, never 403, because a 403 confirms the case exists and
 * "supplier X is being disputed" is worth money to their competitors.
 *
 * -------------------------------------------------------------------------
 * EVIDENCE
 * -------------------------------------------------------------------------
 * References land in `FOLDERS.DISPUTE_EVIDENCE`, which `config/storage.js`
 * treats as ALWAYS_PRIVATE — Cloudinary stores them authenticated and no public
 * URL exists to store. `signEvidence` establishes membership BEFORE minting a
 * URL, because a signed URL is a bearer token and cannot be recalled once
 * handed to the wrong person.
 */

/* ========================================================================== *
 * State machine
 * ========================================================================== */

/**
 * OPEN and SELLER_RESPONDED are the only states Phase G drives. The rest need
 * an administrator, and are declared so the table is complete rather than
 * because anything here reaches them.
 *
 * Note the loop on SELLER_RESPONDED: both sides may keep answering each other
 * until somebody escalates. Each answer is appended, never overwritten.
 */
export const disputeStateMachine = createStateMachine('Dispute', {
  [DISPUTE_STATUS.OPEN]: [
    DISPUTE_STATUS.SELLER_RESPONDED,
    DISPUTE_STATUS.UNDER_REVIEW,
    DISPUTE_STATUS.CLOSED,
  ],
  [DISPUTE_STATUS.SELLER_RESPONDED]: [
    DISPUTE_STATUS.SELLER_RESPONDED,
    DISPUTE_STATUS.UNDER_REVIEW,
    DISPUTE_STATUS.RESOLVED,
    DISPUTE_STATUS.REJECTED,
    DISPUTE_STATUS.CLOSED,
  ],
  [DISPUTE_STATUS.UNDER_REVIEW]: [
    DISPUTE_STATUS.RESOLVED,
    DISPUTE_STATUS.REJECTED,
    DISPUTE_STATUS.CLOSED,
  ],
  [DISPUTE_STATUS.RESOLVED]: [],
  [DISPUTE_STATUS.REJECTED]: [],
  [DISPUTE_STATUS.CLOSED]: [],
});

/** Order states a dispute may be raised from. Before goods move, cancel. */
const DISPUTABLE_ORDER_STATES = Object.freeze([
  ORDER_STATUS.SHIPPED,
  ORDER_STATUS.IN_TRANSIT,
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.REFUND_REQUESTED,
]);

/* ========================================================================== *
 * Helpers
 * ========================================================================== */

function generateDisputeNumber() {
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  return `DSP-${stamp}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function move(dispute, next, { by, byType = 'SYSTEM', note } = {}) {
  if (dispute.status === next && next !== DISPUTE_STATUS.SELLER_RESPONDED) return;
  disputeStateMachine.assertTransition(dispute.status, next);
  dispute.status = next;
  dispute.statusHistory.push({ status: next, at: new Date(), by: by ?? null, byType, note: note ?? null });
}

function assertLive(dispute) {
  if (Dispute.TERMINAL.includes(dispute.status)) {
    throw ApiError.conflict(`This dispute is ${dispute.status.toLowerCase()} and is closed.`);
  }
}

/* ========================================================================== *
 * G12 — open
 * ========================================================================== */

/**
 * Open a dispute on a delivered or in-transit order.
 *
 * TRANSACTIONAL, because two documents move together: the dispute is created
 * and the order is frozen at DISPUTED with its previous state recorded. A crash
 * between them would leave either a case against an order that looks fine, or a
 * frozen order with no case behind it.
 *
 * IDEMPOTENT by index: `one_live_dispute_per_order` is a partial unique index
 * over the live states, so a double-clicked "Open dispute" produces one case.
 * The duplicate-key path returns the existing case rather than an error — from
 * the buyer's point of view the button worked, once. A resolved dispute
 * legitimately leaves a row behind, which is why the index is partial.
 */
/**
 * Evidence is a private asset id, and one that arrives in a request is one the
 * server never stored. It used to be filed as given and then signed on demand,
 * which let a party name any private asset as their "evidence" and be handed a
 * link to it. Refused here as well as at validation, so no caller of this
 * service can do that. Evidence returns with a real upload route.
 */
function assertNoEvidenceByReference(input) {
  if ((input?.evidence ?? []).length > 0) {
    throw ApiError.badRequest('Evidence files cannot be attached yet');
  }
}

export async function open(orderId, buyerId, input, { req } = {}) {
  if (!mongoose.isValidObjectId(orderId)) throw ApiError.notFound('Order not found');

  const order = await Order.findOne({ _id: orderId, user: buyerId });
  if (!order) throw ApiError.notFound('Order not found');
  assertNoEvidenceByReference(input);

  // An existing live case is the answer, not an error.
  const existing = await Dispute.findOne({ order: order._id, status: { $in: Dispute.LIVE } });
  if (existing) return { dispute: existing, created: false };

  if (!DISPUTABLE_ORDER_STATES.includes(order.status)) {
    throw ApiError.conflict(
      `A dispute can only be raised once goods are on their way. This order is ${order.status}` +
        (orderStateMachine.can(order.status, ORDER_STATUS.CANCELLED)
          ? ' — cancel it instead.'
          : '.'),
    );
  }

  const sellerId = order.sellers?.[0];
  if (!sellerId) throw ApiError.internal('This order has no supplier recorded');

  let dispute;
  try {
    dispute = await withTransaction(async (session) => {
      const [created] = await Dispute.create(
        [
          {
            disputeNumber: generateDisputeNumber(),
            order: order._id,
            buyer: buyerId,
            seller: sellerId,
            reason: input.reason,
            description: input.description,
            ...(Number.isInteger(input.claimedAmount) && { claimedAmount: input.claimedAmount }),
            status: DISPUTE_STATUS.OPEN,
            statusHistory: [
              { status: DISPUTE_STATUS.OPEN, at: new Date(), by: buyerId, byType: 'BUYER', note: 'Raised by buyer' },
            ],
            evidence: [],
            orderStatusBefore: order.status,
          },
        ],
        { session },
      );

      // Freeze the order, remembering where it was so a rejected dispute can
      // put it back rather than guessing a plausible state.
      const fresh = await Order.findById(order._id).session(session);
      orderStateMachine.assertTransition(fresh.status, ORDER_STATUS.DISPUTED);
      fresh.statusBeforeDispute = fresh.status;
      fresh.status = ORDER_STATUS.DISPUTED;
      fresh.dispute = created._id;
      fresh.statusHistory.push({
        status: ORDER_STATUS.DISPUTED,
        at: new Date(),
        by: buyerId,
        note: `Dispute ${created.disputeNumber} opened`,
      });
      await fresh.save({ session });

      return created;
    }, { label: 'dispute.open' });
  } catch (error) {
    if (error?.code === 11000) {
      const winner = await Dispute.findOne({ order: order._id, status: { $in: Dispute.LIVE } });
      if (winner) return { dispute: winner, created: false };
    }
    throw error;
  }

  await recordAudit({
    req,
    actor: buyerId,
    action: AUDIT_ACTIONS.DISPUTE_OPENED,
    resourceType: 'Dispute',
    resourceId: dispute._id,
    message: `Dispute ${dispute.disputeNumber} opened on order ${order.orderNumber}`,
    // The reason, not the description: a free-text complaint may name people
    // and does not belong in an audit row that is kept forever.
    after: { orderId: order._id.toString(), reason: input.reason },
  }).catch(() => {});

  // After the commit. The supplier has a case to answer and the administrators
  // have one to watch. The payload carries no description and no evidence.
  await emit(DOMAIN_EVENTS.DISPUTE_OPENED, { disputeId: dispute._id });

  return { dispute, created: true };
}

/* ========================================================================== *
 * Responses
 * ========================================================================== */

/**
 * The supplier answers.
 *
 * Appends a response and moves the case to SELLER_RESPONDED. Answering twice is
 * legitimate — a negotiation over a damaged pallet takes more than one message
 * — so the state machine allows SELLER_RESPONDED to itself, and every answer is
 * appended rather than replacing the last.
 */
export async function respondAsSeller(disputeId, sellerId, input, { actorId, req } = {}) {
  const dispute = await getForSeller(disputeId, sellerId);
  assertLive(dispute);
  assertNoEvidenceByReference(input);

  dispute.responses.push({
    author: actorId,
    authorType: 'SELLER',
    body: input.body,
    proposedResolution: input.proposedResolution ?? null,
    at: new Date(),
  });

  move(dispute, DISPUTE_STATUS.SELLER_RESPONDED, {
    by: actorId,
    byType: 'SELLER',
    note: 'Supplier responded',
  });
  dispute.respondedAt = new Date();
  await dispute.save();

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.DISPUTE_RESPONDED,
    resourceType: 'Dispute',
    resourceId: dispute._id,
    message: `Supplier responded to ${dispute.disputeNumber}`,
  }).catch(() => {});

  return dispute;
}

/** The buyer answers back. Does not move the case — only the supplier does. */
export async function respondAsBuyer(disputeId, buyerId, input, { req } = {}) {
  const dispute = await getForBuyer(disputeId, buyerId);
  assertLive(dispute);
  assertNoEvidenceByReference(input);

  dispute.responses.push({
    author: buyerId,
    authorType: 'BUYER',
    body: input.body,
    at: new Date(),
  });

  await dispute.save();

  await recordAudit({
    req,
    actor: buyerId,
    action: AUDIT_ACTIONS.DISPUTE_RESPONDED,
    resourceType: 'Dispute',
    resourceId: dispute._id,
    message: `Buyer responded to ${dispute.disputeNumber}`,
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.DISPUTE_RESPONDED, {
    disputeId: dispute._id,
    // The count is part of the notification's key, so each new response
    // notifies once and a replay of the same one does not.
    responseCount: dispute.responses?.length ?? 0,
  });

  return dispute;
}

/** The buyer withdraws. The order goes back to where the dispute froze it. */
export async function withdraw(disputeId, buyerId, { reason, req } = {}) {
  const dispute = await getForBuyer(disputeId, buyerId);

  if (Dispute.TERMINAL.includes(dispute.status)) return dispute;

  await withTransaction(async (session) => {
    // Re-read inside the session — withTransaction may retry the callback, and
    // a document loaded outside it would save nothing the second time.
    const live = await Dispute.findById(dispute._id).session(session);
    if (!live || Dispute.TERMINAL.includes(live.status)) return;

    move(live, DISPUTE_STATUS.CLOSED, {
      by: buyerId,
      byType: 'BUYER',
      note: reason ?? 'Withdrawn by buyer',
    });
    live.closedAt = new Date();
    await live.save({ session });

    await restoreOrder(live, { session, actorId: buyerId, note: 'Dispute withdrawn' });
  }, { label: 'dispute.withdraw' });

  Object.assign(dispute, await Dispute.findById(dispute._id));

  await recordAudit({
    req,
    actor: buyerId,
    action: AUDIT_ACTIONS.DISPUTE_RESOLVED,
    resourceType: 'Dispute',
    resourceId: dispute._id,
    message: `Dispute ${dispute.disputeNumber} withdrawn`,
  }).catch(() => {});

  return dispute;
}

/**
 * Put a disputed order back where it was.
 *
 * `statusBeforeDispute` is read rather than assumed. Guessing DELIVERED would
 * be wrong for an order that was still in transit when the case opened, and an
 * order in the wrong state is a fulfilment bug that shows up weeks later.
 */
async function restoreOrder(dispute, { session, actorId, note }) {
  const order = await Order.findById(dispute.order).session(session);
  if (!order || order.status !== ORDER_STATUS.DISPUTED) return;

  const target = order.statusBeforeDispute ?? ORDER_STATUS.DELIVERED;
  if (!orderStateMachine.can(ORDER_STATUS.DISPUTED, target)) return;

  order.status = target;
  order.statusBeforeDispute = null;
  order.statusHistory.push({
    status: target,
    at: new Date(),
    by: actorId ?? null,
    note: note ?? 'Dispute closed',
  });
  await order.save({ session });
}

/* ========================================================================== *
 * J16 — administrative resolution. THE Phase J domain action.
 * ========================================================================== */

/**
 * Decide a dispute, and carry out whatever the decision implies.
 *
 * This is the seam Phase G declared and deliberately left unreachable. It is
 * now driven by `/api/v1/admin/disputes/:id/resolve`, guarded by
 * `DISPUTE_MANAGE`, and it is the single most consequential administrative
 * capability in the platform: resolving in the buyer's favour moves money and
 * stock.
 *
 * -------------------------------------------------------------------------
 * THE THREE OUTCOMES
 * -------------------------------------------------------------------------
 *   BUYER_FAVOURED   the full remaining refundable amount goes back
 *   PARTIAL          an agreed allowance, capped by what remains refundable
 *   SELLER_FAVOURED  no money moves; the order returns to where it was
 *
 * -------------------------------------------------------------------------
 * ORDER OF OPERATIONS, AND WHY IT IS THIS WAY ROUND
 * -------------------------------------------------------------------------
 *   1. guard      — the dispute is live, the order matches, the actor may act
 *   2. REFUND     — through Phase E, keyed on the dispute id, OUTSIDE any
 *                   transaction because it is a call to a payment provider
 *   3. CLAIM      — one conditional update settles who won the race, and
 *                   records the amount that was actually refunded
 *
 * Refunding BEFORE claiming looks backwards, and it is the safe order. The
 * refund is idempotent on `dispute:<id>:resolution`, so a second administrator
 * arriving at the same moment asks Phase E for the same refund and Phase E
 * returns the one it already made — no double payment. Claiming first and then
 * refunding would leave a window where the dispute reads RESOLVED with an
 * amount while the money never left, and that window is not recoverable from
 * the record alone.
 *
 * -------------------------------------------------------------------------
 * NOTHING HERE MUTATES ANOTHER DOMAIN DIRECTLY
 * -------------------------------------------------------------------------
 * Money goes through `fulfillmentService.refundOrder`, which goes through
 * `paymentService.refund`. Stock goes through `inventoryService.restockForOrder`.
 * The order status moves through the shared state machine. This function
 * decides; the owning services act.
 *
 * @param {object} args
 * @param {'BUYER_FAVOURED'|'SELLER_FAVOURED'|'PARTIAL'} args.outcome
 * @param {number} [args.refundAmount]  integer paise, PARTIAL only
 * @param {boolean} [args.restock]      put returned goods back on the shelf
 */
export async function resolve(
  disputeId,
  { outcome, note, refundAmount, restock = false, decidedBy, req } = {},
) {
  const dispute = await Dispute.findById(disputeId);
  if (!dispute) throw ApiError.notFound('Dispute not found');

  // Already decided: return the standing outcome rather than erroring. A
  // double-clicked "Resolve" is not a mistake the administrator should be told
  // off for, and the second click must not move money again.
  if (Dispute.TERMINAL.includes(dispute.status)) {
    return { dispute, changed: false, alreadyResolved: true };
  }

  const order = await Order.findById(dispute.order);
  if (!order) throw ApiError.conflict('The order behind this dispute no longer exists.');

  // The dispute must belong to the order it names. Cheap, and it is the check
  // that stops a forged pairing being used to refund an unrelated payment.
  if (order._id.toString() !== dispute.order.toString()) {
    throw ApiError.conflict('This dispute does not belong to that order.');
  }

  const favoursBuyer = outcome === DISPUTE_OUTCOME.BUYER_FAVOURED;
  const partial = outcome === DISPUTE_OUTCOME.PARTIAL;

  if (partial && !Number.isInteger(refundAmount)) {
    throw ApiError.badRequest('A partial resolution needs a refund amount in whole paise.');
  }

  /* --- 2. Money, before the claim. See the header. ----------------------- */

  let refunded = 0;

  if (favoursBuyer || partial) {
    // Phase E owns the arithmetic: it caps the amount at what actually remains
    // refundable and refuses anything above it. Passing `undefined` means
    // "everything still refundable", which is what BUYER_FAVOURED means.
    const result = await fulfillmentService.refundOrder(order, {
      amount: partial ? refundAmount : undefined,
      reason: `Dispute ${dispute.disputeNumber} resolved ${outcome}`,
      actorId: decidedBy,
      req,
      // Derived from the dispute, so a retry resolves to the same refund.
      keySuffix: 'dispute',
    });

    if (result?.refunded === false && result.reason === 'NO_SETTLED_PAYMENT') {
      throw ApiError.conflict('This order has no settled payment to refund.');
    }

    refunded = result?.amount ?? 0;
  }

  /* --- 3. Claim the resolution, atomically ------------------------------- */

  const target =
    outcome === DISPUTE_OUTCOME.SELLER_FAVOURED ? DISPUTE_STATUS.REJECTED : DISPUTE_STATUS.RESOLVED;

  const now = new Date();

  const claim = await Dispute.updateOne(
    { _id: dispute._id, status: { $in: Dispute.LIVE } },
    {
      $set: {
        status: target,
        closedAt: now,
        resolution: {
          outcome,
          note: note ?? null,
          ...(refunded > 0 && { refundAmount: refunded }),
          decidedBy: decidedBy ?? null,
          decidedAt: now,
        },
      },
      $push: {
        statusHistory: {
          status: target,
          at: now,
          by: decidedBy ?? null,
          byType: 'ADMIN',
          note: note ?? null,
        },
      },
    },
  );

  const settled = await Dispute.findById(disputeId);

  if (claim.matchedCount === 0) {
    // Lost the race. The winner's decision stands, and the refund we asked for
    // was the same idempotent one they asked for — so no money moved twice.
    return { dispute: settled, changed: false, alreadyResolved: true };
  }

  /* --- Stock, and the order's own state ---------------------------------- */

  // Restocking is OPT-IN, not implied by a refund. Goods that were refunded
  // because they arrived damaged do not go back on the shelf, and a system that
  // assumed otherwise would quietly resell them.
  if (restock && order.reservationId) {
    await inventoryService
      .restockForOrder({
        reservationId: order.reservationId,
        reason: `Dispute ${dispute.disputeNumber} resolved`,
      })
      .catch(() => {});
  }

  await withTransaction(async (session) => {
    await restoreOrder(settled, {
      session,
      actorId: decidedBy,
      note: `Dispute ${outcome}`,
    });
  }, { label: 'dispute.resolve.restore' }).catch(() => {});

  await recordAudit({
    req,
    actor: decidedBy ?? null,
    action: AUDIT_ACTIONS.DISPUTE_RESOLVED,
    resourceType: 'Dispute',
    resourceId: settled._id,
    message: `Dispute ${settled.disputeNumber} ${target.toLowerCase()}`,
    // The decision and the money. Never the correspondence, which may name
    // people and is kept forever in an audit row.
    after: { outcome, refundAmount: refunded, restocked: Boolean(restock) },
  }).catch(() => {});

  return { dispute: settled, changed: true, refunded, alreadyResolved: false };
}

/**
 * Move a dispute into review, so a queue can distinguish "somebody is looking
 * at this" from "nobody has touched it". Idempotent.
 */
export async function markUnderReview(disputeId, { actorId, note, req } = {}) {
  const dispute = await Dispute.findById(disputeId);
  if (!dispute) throw ApiError.notFound('Dispute not found');

  if (dispute.status === DISPUTE_STATUS.UNDER_REVIEW) return dispute;
  if (Dispute.TERMINAL.includes(dispute.status)) {
    throw ApiError.conflict(`This dispute is ${dispute.status.toLowerCase()} and is closed.`);
  }

  const now = new Date();
  const claim = await Dispute.updateOne(
    { _id: dispute._id, status: { $in: Dispute.LIVE } },
    {
      $set: { status: DISPUTE_STATUS.UNDER_REVIEW },
      $push: {
        statusHistory: {
          status: DISPUTE_STATUS.UNDER_REVIEW,
          at: now,
          by: actorId ?? null,
          byType: 'ADMIN',
          note: note ?? 'Taken for review',
        },
      },
    },
  );

  const fresh = await Dispute.findById(disputeId);
  if (claim.matchedCount === 0) return fresh;

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.DISPUTE_RESPONDED,
    resourceType: 'Dispute',
    resourceId: fresh._id,
    message: `Dispute ${fresh.disputeNumber} taken for review`,
  }).catch(() => {});

  return fresh;
}

/** Administrative listing, across every buyer and seller. */
export async function listForAdmin({ page = 1, limit = 20, status, sellerId, buyerId } = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (sellerId && mongoose.isValidObjectId(sellerId)) filter.seller = sellerId;
  if (buyerId && mongoose.isValidObjectId(buyerId)) filter.buyer = buyerId;

  const [items, total] = await Promise.all([
    Dispute.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Dispute.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/** Administrative load. Never reachable from a buyer or seller route. */
export async function loadForAdmin(disputeId) {
  if (!mongoose.isValidObjectId(disputeId)) throw ApiError.notFound('Dispute not found');
  const dispute = await Dispute.findById(disputeId);
  if (!dispute) throw ApiError.notFound('Dispute not found');
  return dispute;
}

/* ========================================================================== *
 * Evidence
 * ========================================================================== */

/**
 * Mint a short-lived URL for one piece of evidence.
 *
 * PARTICIPATION IS ESTABLISHED FIRST — the scoped read above `signPrivateUrl`
 * is the security property, not a formality. A signed URL is a bearer token, so
 * signing before checking would hand out a working link to a commercial
 * document even if the response were then discarded.
 */
export async function signEvidence(disputeId, { buyerId, sellerId, evidenceId } = {}) {
  const dispute = buyerId
    ? await getForBuyer(disputeId, buyerId)
    : await getForSeller(disputeId, sellerId);

  const item = dispute.evidence.id(evidenceId);
  if (!item) throw ApiError.notFound('Evidence not found');

  // A stored reference is signed only if it points into the evidence folder.
  // Rows written before references stopped being accepted from clients may
  // name anything; one that names an asset elsewhere is treated as not there.
  if (!isAssetInFolder(item.publicId, EVIDENCE_FOLDER)) {
    throw ApiError.notFound('Evidence not found');
  }

  return {
    url: signPrivateUrl(item.publicId, { resourceType: item.resourceType }),
    filename: item.filename,
    contentType: item.contentType,
  };
}

/** The folder every evidence upload must land in. Exported so routes cannot guess. */
export const EVIDENCE_FOLDER = FOLDERS.DISPUTE_EVIDENCE;

/* ========================================================================== *
 * Scoped reads
 * ========================================================================== */

export async function getForBuyer(disputeId, buyerId) {
  if (!mongoose.isValidObjectId(disputeId)) throw ApiError.notFound('Dispute not found');
  const dispute = await Dispute.findOne({ _id: disputeId, buyer: buyerId });
  if (!dispute) throw ApiError.notFound('Dispute not found');
  return dispute;
}

export async function getForSeller(disputeId, sellerId) {
  if (!mongoose.isValidObjectId(disputeId)) throw ApiError.notFound('Dispute not found');
  const dispute = await Dispute.findOne({ _id: disputeId, seller: sellerId });
  if (!dispute) throw ApiError.notFound('Dispute not found');
  return dispute;
}

export async function listForBuyer(buyerId, { page = 1, limit = 20, status } = {}) {
  const filter = { buyer: buyerId };
  if (status) filter.status = status;
  return paginate(filter, { page, limit });
}

export async function listForSeller(sellerId, { page = 1, limit = 20, status } = {}) {
  const filter = { seller: sellerId };
  if (status) filter.status = status;
  return paginate(filter, { page, limit });
}

async function paginate(filter, { page, limit }) {
  const [items, total] = await Promise.all([
    Dispute.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Dispute.countDocuments(filter),
  ]);
  return { items, total, page, limit };
}

export const disputeService = Object.freeze({
  disputeStateMachine,
  DISPUTABLE_ORDER_STATES,
  EVIDENCE_FOLDER,
  open,
  respondAsSeller,
  respondAsBuyer,
  withdraw,
  resolve,
  markUnderReview,
  listForAdmin,
  loadForAdmin,
  signEvidence,
  getForBuyer,
  getForSeller,
  listForBuyer,
  listForSeller,
});

export default disputeService;
