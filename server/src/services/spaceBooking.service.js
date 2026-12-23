import mongoose from 'mongoose';
import SpaceBooking from '../models/SpaceBooking.js';
import ApiError from '../utils/ApiError.js';
import { assertTenantId } from '../utils/tenant.js';
import { createStateMachine } from '../utils/stateMachine.js';
import {
  BOOKING_APPROVAL_STATUS,
  BOOKING_DISPLAY_STATUS,
  BOOKING_PAYMENT_STATUS,
  CHANNELS,
} from '../constants/status.js';
import Product from '../models/Product.js';
import productService from './product.service.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';

/**
 * ==========================================================================
 *  SPACE BOOKING SERVICE — what a winning vendor actually holds. Person 2.
 * ==========================================================================
 *
 * Steps 3 and 5 of the fixed-placement system. It creates the booking at the
 * moment of award, reads it back for the vendor and the administrator, and —
 * once the placement is PAID — carries the creative through moderation.
 *
 * Payment itself lives next door in `adPayment.service.js`; this file only ever
 * READS `paymentStatus`, which is what makes the gate one-directional.
 *
 * THE BOOKING IS CREATED BY THE AWARD, NOT BY A REQUEST
 * -----------------------------------------------------
 * There is no create endpoint, and that is the security property. Every
 * commercial field — space, month, seller, winning bid, winning amount — is
 * copied from the auction inside `createForAward`, which only the award path
 * calls. A vendor cannot book a slot they did not win, and cannot influence the
 * price they will be asked for, because no request body reaches this model.
 *
 * THREE STATE MACHINES, NOT ONE
 * -----------------------------
 * Payment, approval and display move independently, so each has its own table.
 * They are declared here rather than being implied by a chain of ifs, so an
 * illegal move is refused by the same mechanism everywhere in this codebase —
 * and so the legal moves can be read in one place rather than reconstructed
 * from the call sites.
 */

/* ========================================================================== *
 * The state machines
 * ========================================================================== */

export const bookingPaymentMachine = createStateMachine('SpaceBookingPayment', {
  [BOOKING_PAYMENT_STATUS.PENDING]: [BOOKING_PAYMENT_STATUS.PAID, BOOKING_PAYMENT_STATUS.FAILED],
  // A failed attempt is not the end of it — the vendor may try again.
  [BOOKING_PAYMENT_STATUS.FAILED]: [BOOKING_PAYMENT_STATUS.PENDING],
  [BOOKING_PAYMENT_STATUS.PAID]: [BOOKING_PAYMENT_STATUS.REFUNDED],
  [BOOKING_PAYMENT_STATUS.REFUNDED]: [],
});

export const bookingApprovalMachine = createStateMachine('SpaceBookingApproval', {
  [BOOKING_APPROVAL_STATUS.DRAFT]: [BOOKING_APPROVAL_STATUS.SUBMITTED],
  [BOOKING_APPROVAL_STATUS.SUBMITTED]: [
    BOOKING_APPROVAL_STATUS.APPROVED,
    BOOKING_APPROVAL_STATUS.REJECTED,
  ],
  [BOOKING_APPROVAL_STATUS.REJECTED]: [BOOKING_APPROVAL_STATUS.DRAFT],
  /**
   * APPROVED -> SUBMITTED is a REVISION, not a regression. The approved
   * snapshot keeps serving while the new draft is reviewed; see the note on
   * `approvedContent` in the model.
   */
  [BOOKING_APPROVAL_STATUS.APPROVED]: [BOOKING_APPROVAL_STATUS.SUBMITTED],
});

export const bookingDisplayMachine = createStateMachine('SpaceBookingDisplay', {
  [BOOKING_DISPLAY_STATUS.SCHEDULED]: [
    BOOKING_DISPLAY_STATUS.LIVE,
    BOOKING_DISPLAY_STATUS.CANCELLED,
    /**
     * SCHEDULED -> ENDED, for a month that came and went without the booking
     * ever going live — paid but never approved, most often. Without this edge
     * such a booking would sit SCHEDULED for ever, describing a placement that
     * is due to run when its month is long past.
     */
    BOOKING_DISPLAY_STATUS.ENDED,
  ],
  [BOOKING_DISPLAY_STATUS.LIVE]: [BOOKING_DISPLAY_STATUS.ENDED, BOOKING_DISPLAY_STATUS.CANCELLED],
  [BOOKING_DISPLAY_STATUS.ENDED]: [],
  [BOOKING_DISPLAY_STATUS.CANCELLED]: [],
});

const MACHINES = Object.freeze({
  PAYMENT: { machine: bookingPaymentMachine, field: 'paymentStatus' },
  APPROVAL: { machine: bookingApprovalMachine, field: 'approvalStatus' },
  DISPLAY: { machine: bookingDisplayMachine, field: 'displayStatus' },
});

/**
 * Move one axis, or refuse.
 *
 * Asserts the transition, applies it, and appends the history entry in one
 * place — so no caller can move a status without leaving a record of who did
 * it and what it was before.
 */
export function moveBooking(booking, axis, next, { by = null, byType = 'SYSTEM', note } = {}) {
  const spec = MACHINES[axis];
  if (!spec) throw new TypeError(`Unknown booking axis: ${axis}`);

  const from = booking[spec.field];
  if (from === next) return booking;

  spec.machine.assertTransition(from, next);

  booking[spec.field] = next;
  booking.statusHistory.push({
    axis,
    from,
    to: next,
    at: new Date(),
    by,
    byType,
    note: note ?? null,
  });

  return booking;
}

/* ========================================================================== *
 * Creation — only ever from an award
 * ========================================================================== */

/**
 * Create the booking for an auction that has just been awarded.
 *
 * CONCURRENCY-SAFE BY INDEX, NOT BY PRE-CHECK. Two award passes racing would
 * both find no booking and both create one; the partial unique index on
 * `{ auction }` is the only thing that actually decides. A duplicate-key error
 * here is the expected outcome of the loser, not a fault — it returns the
 * booking that won the race instead.
 *
 * Takes an optional `session` so the caller can make the award and the booking
 * one atomic step: an auction marked AWARDED with no booking behind it would be
 * a winner with nothing to pay for.
 *
 * @param {object} auction  a hydrated, already-awarded SpaceAuction
 */
export async function createForAward(auction, { session, req, actorId = null } = {}) {
  if (!auction?.winner || !auction?.winningBid) {
    throw ApiError.internal('A booking can only be created for an awarded auction');
  }

  const payload = {
    auction: auction._id,
    // Every one of these is the AUCTION's own value. Nothing here is supplied.
    space: auction.space?._id ?? auction.space,
    period: auction.period,
    periodStart: auction.periodStart,
    periodEnd: auction.periodEnd,
    seller: auction.winner,
    winningBid: auction.winningBid,
    winningAmount: auction.winningAmount,
    paymentStatus: BOOKING_PAYMENT_STATUS.PENDING,
    approvalStatus: BOOKING_APPROVAL_STATUS.DRAFT,
    displayStatus: BOOKING_DISPLAY_STATUS.SCHEDULED,
    content: null,
    approvedContent: null,
    statusHistory: [
      {
        axis: 'PAYMENT',
        from: null,
        to: BOOKING_PAYMENT_STATUS.PENDING,
        at: new Date(),
        byType: 'SYSTEM',
        note: 'Auction won; payment outstanding',
      },
    ],
  };

  let booking;
  try {
    const [created] = await SpaceBooking.create([payload], { session });
    booking = created;
  } catch (error) {
    if (error?.code === 11000) {
      // Somebody else created it first. Theirs is the real one.
      const existing = await SpaceBooking.findOne({
        auction: auction._id,
        displayStatus: {
          $in: [BOOKING_DISPLAY_STATUS.SCHEDULED, BOOKING_DISPLAY_STATUS.LIVE],
        },
      }).session(session ?? null);

      if (existing) return existing;
    }
    throw error;
  }

  await recordAudit({
    req,
    actor: actorId,
    seller: booking.seller,
    action: AUDIT_ACTIONS.SPACE_BOOKING_CREATED,
    resourceType: 'SpaceBooking',
    resourceId: booking._id,
    message: `Booking created for ${booking.period} at ${booking.winningAmount} paise`,
    after: { period: booking.period, amount: booking.winningAmount },
  }).catch(() => {});

  return booking;
}

/**
 * Release a booking whose auction no longer stands behind it.
 *
 * Used when a winner lets the payment window lapse and when an administrator
 * cancels the auction. CANCELLED rather than deleted: the vendor won it, and
 * the record of what became of that is worth keeping. Cancelling is also what
 * frees the partial unique index so the runner-up can be booked.
 */
export async function cancelForAuction(auctionId, { reason, session, req, actorId = null } = {}) {
  const bookings = await SpaceBooking.find({
    auction: auctionId,
    displayStatus: { $in: [BOOKING_DISPLAY_STATUS.SCHEDULED, BOOKING_DISPLAY_STATUS.LIVE] },
  }).session(session ?? null);

  for (const booking of bookings) {
    moveBooking(booking, 'DISPLAY', BOOKING_DISPLAY_STATUS.CANCELLED, {
      by: actorId,
      byType: actorId ? 'ADMIN' : 'SYSTEM',
      note: reason ?? 'Released',
    });
    booking.cancelledAt = new Date();
    booking.cancelReason = reason ?? null;

    // eslint-disable-next-line no-await-in-loop
    await booking.save({ session });

    // eslint-disable-next-line no-await-in-loop
    await recordAudit({
      req,
      actor: actorId,
      seller: booking.seller,
      action: AUDIT_ACTIONS.SPACE_BOOKING_CANCELLED,
      resourceType: 'SpaceBooking',
      resourceId: booking._id,
      message: `Booking for ${booking.period} cancelled: ${reason ?? 'released'}`,
    }).catch(() => {});
  }

  return bookings.length;
}

/* ========================================================================== *
 * Reads
 * ========================================================================== */

/**
 * One booking, scoped to its owner.
 *
 * NOT FOUND rather than forbidden for somebody else's, matching every other
 * seller-owned resource here: a booking a vendor does not hold is not theirs to
 * learn the existence of, and a 403 would confirm it exists.
 */
export async function getForSeller(bookingId, sellerId) {
  const seller = assertTenantId(sellerId, 'spaceBooking.getForSeller');
  if (!mongoose.isValidObjectId(bookingId)) throw ApiError.notFound('Booking not found');

  const booking = await SpaceBooking.findOne({ _id: bookingId, seller }).populate('space');
  if (!booking) throw ApiError.notFound('Booking not found');

  return booking;
}

export async function listForSeller(sellerId, { page = 1, limit = 20, paymentStatus } = {}) {
  const filter = { seller: assertTenantId(sellerId, 'spaceBooking.listForSeller') };
  if (paymentStatus) filter.paymentStatus = paymentStatus;

  const [items, total] = await Promise.all([
    SpaceBooking.find(filter)
      .populate('space')
      .sort({ period: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    SpaceBooking.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

export async function loadById(bookingId) {
  if (!mongoose.isValidObjectId(bookingId)) throw ApiError.notFound('Booking not found');

  const booking = await SpaceBooking.findById(bookingId).populate('space');
  if (!booking) throw ApiError.notFound('Booking not found');

  return booking;
}

export async function listForAdmin({
  page = 1,
  limit = 20,
  paymentStatus,
  approvalStatus,
  displayStatus,
  period,
  sellerId,
  spaceId,
} = {}) {
  const filter = {};
  if (paymentStatus) filter.paymentStatus = paymentStatus;
  if (approvalStatus) filter.approvalStatus = approvalStatus;
  if (displayStatus) filter.displayStatus = displayStatus;
  if (period) filter.period = period;
  if (sellerId && mongoose.isValidObjectId(sellerId)) filter.seller = sellerId;
  if (spaceId && mongoose.isValidObjectId(spaceId)) filter.space = spaceId;

  const [items, total] = await Promise.all([
    SpaceBooking.find(filter)
      .populate('space')
      .sort({ period: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    SpaceBooking.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/**
 * The guard Step 4 will call before accepting any content.
 *
 * Declared now, beside the rule it enforces, so that the vendor DTO's
 * `canAssignContent` and the eventual write path cannot answer differently.
 * Today it refuses everything, because no booking can be paid yet.
 */
export function assertContentAssignable(booking) {
  if (!booking.canAssignContent()) {
    throw ApiError.conflict(
      'Content can be added once payment for this placement is complete.',
      { errors: [{ field: 'content', message: 'PAYMENT_REQUIRED' }] },
    );
  }

  return booking;
}

/* ========================================================================== *
 * Content — the placement's creative
 * ========================================================================== */

/**
 * May this booking's content be edited right now?
 *
 * Ownership is already settled by `getForSeller`, which is the only way a
 * vendor reaches a booking. What is left is whether the booking is in a state
 * that can still carry creative:
 *
 *   - PAID, because that is the gate the whole auction hangs on
 *   - not cancelled or ended
 *   - the month has not already passed
 *
 * The first two come from `canAssignContent` on the model, which is also what
 * the vendor DTO renders — so the answer a page shows and the answer this
 * service enforces come from one function. The elapsed-period check is added
 * here because a booking whose month is over is not editable even though
 * nothing cancelled it.
 */
export function assertContentEditable(booking, { now = new Date() } = {}) {
  assertContentAssignable(booking);

  if (booking.periodEnd <= now) {
    throw ApiError.conflict('This placement has already run and can no longer be changed.', {
      errors: [{ field: 'content', message: 'PERIOD_ELAPSED' }],
    });
  }

  return booking;
}

/**
 * Check the creative against what the SPACE actually asks for.
 *
 * The requirements live on `SponsoredSpace.contentSpec` rather than in this
 * file, because a text banner and a product carousel do not want the same
 * things — hard-coding one shape would mean editing this service every time a
 * designer adds a placement.
 *
 * A `headlineMaxLength` of zero means the space renders no headline at all, so
 * supplying one is refused rather than silently dropped. A vendor who wrote copy
 * deserves to know it will never appear.
 */
export function assertMatchesSpec(space, content) {
  const spec = space?.contentSpec ?? {};
  const errors = [];

  if (spec.requiresProduct !== false && !content.product) {
    errors.push({ field: 'product', message: 'PRODUCT_REQUIRED' });
  }

  if (spec.requiresImage === true && !content.imageUrl) {
    errors.push({ field: 'imageUrl', message: 'IMAGE_REQUIRED' });
  }

  const maxHeadline = spec.headlineMaxLength ?? 80;
  if (content.headline) {
    if (maxHeadline === 0) {
      errors.push({ field: 'headline', message: 'HEADLINE_NOT_SUPPORTED' });
    } else if (content.headline.length > maxHeadline) {
      errors.push({ field: 'headline', message: 'HEADLINE_TOO_LONG' });
    }
  }

  if (errors.length > 0) {
    throw ApiError.badRequest('This placement needs more before it can be reviewed.', { errors });
  }

  return content;
}

/**
 * Resolve the chosen product, refusing anything not the seller's own and
 * sellable.
 *
 * A REFERENCE is stored, never a copy — the same rule the old campaign model
 * followed, and for the same reason: a placement must not be able to keep
 * showing a listing the seller has since unpublished. Everything a served ad
 * displays is read from the product at serve time.
 *
 * The picker endpoint already lists only this vendor's products. Nothing here
 * trusts that: a vendor who bypasses the component and posts a competitor's id
 * gets the same refusal they always did.
 */
async function resolveProduct(productId, sellerId) {
  if (!productId) return null;

  if (!mongoose.isValidObjectId(productId)) {
    throw ApiError.badRequest('That product could not be found.', {
      errors: [{ field: 'product', message: 'PRODUCT_INVALID' }],
    });
  }

  const product = await Product.findById(productId);

  // NOT FOUND for one that exists but is not theirs: a competitor's catalogue
  // is not something to confirm the existence of.
  if (!product || product.seller.toString() !== sellerId.toString()) {
    throw ApiError.badRequest('That product could not be found.', {
      errors: [{ field: 'product', message: 'PRODUCT_NOT_YOURS' }],
    });
  }

  if (!productService.isSellable(product)) {
    throw ApiError.badRequest('Only a published product can be advertised.', {
      errors: [{ field: 'product', message: 'PRODUCT_NOT_PUBLISHED' }],
    });
  }

  if (!productService.isInChannel(product, CHANNELS.B2C)) {
    throw ApiError.badRequest('That product is not listed on the retail storefront.', {
      errors: [{ field: 'product', message: 'PRODUCT_NOT_IN_CHANNEL' }],
    });
  }

  return product._id;
}

/** The working copy and the approved snapshot, for the owner. */
export async function getContent(bookingId, sellerId) {
  const booking = await getForSeller(bookingId, sellerId);

  return {
    booking,
    content: booking.content ?? null,
    approvedContent: booking.approvedContent ?? null,
  };
}

/**
 * Edit the working copy.
 *
 * WHAT THIS DOES NOT TOUCH IS `approvedContent`.
 *
 * Editing an APPROVED booking moves it back into review and leaves the approved
 * snapshot serving exactly as it was. That is what stops the oldest trick in ad
 * moderation: get bland creative approved, then swap it for something else. A
 * vendor may revise freely; what RUNS is only ever what a moderator last said
 * yes to.
 *
 * Editing a REJECTED booking returns it to DRAFT and clears the reason, because
 * the objection is being answered.
 */
export async function updateContent(bookingId, sellerId, patch, { actorId, req } = {}) {
  const booking = await getForSeller(bookingId, sellerId);
  assertContentEditable(booking);

  const current = booking.content ?? {};
  const next = {
    product: patch.productId !== undefined ? patch.productId : (current.product ?? null),
    headline: patch.headline !== undefined ? patch.headline : (current.headline ?? null),
    subtext: patch.subtext !== undefined ? patch.subtext : (current.subtext ?? null),
    imageUrl: patch.imageUrl !== undefined ? patch.imageUrl : (current.imageUrl ?? null),
    imagePublicId:
      patch.imagePublicId !== undefined ? patch.imagePublicId : (current.imagePublicId ?? null),
    ctaUrl: patch.ctaUrl !== undefined ? patch.ctaUrl : (current.ctaUrl ?? null),
    submittedAt: current.submittedAt ?? null,
  };

  next.product = await resolveProduct(next.product, booking.seller);

  booking.content = next;

  if (booking.approvalStatus === BOOKING_APPROVAL_STATUS.APPROVED) {
    moveBooking(booking, 'APPROVAL', BOOKING_APPROVAL_STATUS.SUBMITTED, {
      by: actorId,
      byType: 'SELLER',
      note: 'Revised after approval; the previous creative keeps running',
    });
  } else if (booking.approvalStatus === BOOKING_APPROVAL_STATUS.REJECTED) {
    moveBooking(booking, 'APPROVAL', BOOKING_APPROVAL_STATUS.DRAFT, {
      by: actorId,
      byType: 'SELLER',
      note: 'Reworked after rejection',
    });
    booking.rejectionReason = null;
  }

  await booking.save();

  await recordAudit({
    req,
    actor: actorId,
    seller: booking.seller,
    action: AUDIT_ACTIONS.SPACE_CONTENT_UPDATED,
    resourceType: 'SpaceBooking',
    resourceId: booking._id,
    message: `Creative updated for ${booking.period}`,
  }).catch(() => {});

  return booking;
}

/** Send the working copy for moderation. Idempotent. */
export async function submitContent(bookingId, sellerId, { actorId, req } = {}) {
  const booking = await getForSeller(bookingId, sellerId);
  assertContentEditable(booking);

  if (booking.approvalStatus === BOOKING_APPROVAL_STATUS.SUBMITTED) return booking;

  if (!booking.content) {
    throw ApiError.badRequest('Add your creative before submitting it for review.', {
      errors: [{ field: 'content', message: 'CONTENT_EMPTY' }],
    });
  }

  // Re-checked at submission, not only at edit: the space's requirements or the
  // product's standing may have moved since the draft was written.
  assertMatchesSpec(booking.space, booking.content);
  await resolveProduct(booking.content.product, booking.seller);

  moveBooking(booking, 'APPROVAL', BOOKING_APPROVAL_STATUS.SUBMITTED, {
    by: actorId,
    byType: 'SELLER',
    note: 'Submitted for review',
  });
  booking.content.submittedAt = new Date();
  booking.rejectionReason = null;

  await booking.save();

  await recordAudit({
    req,
    actor: actorId,
    seller: booking.seller,
    action: AUDIT_ACTIONS.SPACE_CONTENT_SUBMITTED,
    resourceType: 'SpaceBooking',
    resourceId: booking._id,
    message: `Creative submitted for ${booking.period}`,
  }).catch(() => {});

  return booking;
}

/**
 * Approve — and only here does `approvedContent` change.
 *
 * The snapshot is taken from the working copy at this instant, so what serves is
 * exactly what the moderator saw. Re-validated first, because a product can be
 * unpublished between submission and review, and approving an ad for a listing
 * that no longer exists would put a dead placement on the storefront.
 */
export async function approveContent(bookingId, { actorId, req } = {}) {
  const booking = await loadById(bookingId);

  if (booking.approvalStatus !== BOOKING_APPROVAL_STATUS.SUBMITTED) {
    throw ApiError.conflict(
      `Creative that is ${booking.approvalStatus.toLowerCase()} is not awaiting review.`,
    );
  }

  assertContentAssignable(booking);
  assertMatchesSpec(booking.space, booking.content ?? {});
  await resolveProduct(booking.content?.product, booking.seller);

  moveBooking(booking, 'APPROVAL', BOOKING_APPROVAL_STATUS.APPROVED, {
    by: actorId,
    byType: 'ADMIN',
    note: 'Approved',
  });

  // THE SNAPSHOT. A fresh plain object, so later edits to `content` cannot
  // reach it through a shared reference.
  booking.approvedContent = {
    product: booking.content.product ?? null,
    headline: booking.content.headline ?? null,
    subtext: booking.content.subtext ?? null,
    imageUrl: booking.content.imageUrl ?? null,
    imagePublicId: booking.content.imagePublicId ?? null,
    ctaUrl: booking.content.ctaUrl ?? null,
    submittedAt: booking.content.submittedAt ?? null,
  };
  booking.approvedAt = new Date();
  booking.approvedBy = actorId ?? null;
  booking.rejectionReason = null;

  await booking.save();

  await recordAudit({
    req,
    actor: actorId,
    seller: booking.seller,
    action: AUDIT_ACTIONS.SPACE_CONTENT_APPROVED,
    resourceType: 'SpaceBooking',
    resourceId: booking._id,
    message: `Creative approved for ${booking.period}`,
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.SPACE_CONTENT_APPROVED, { bookingId: booking._id });

  return booking;
}

/**
 * Decline, with a reason the vendor will read.
 *
 * `approvedContent` is untouched. If a previous version was approved it keeps
 * running — a rejected REVISION must not take a live placement down, or
 * declining a change would punish the advertiser for asking.
 */
export async function rejectContent(bookingId, { actorId, reason, req } = {}) {
  const booking = await loadById(bookingId);

  if (booking.approvalStatus !== BOOKING_APPROVAL_STATUS.SUBMITTED) {
    throw ApiError.conflict(
      `Creative that is ${booking.approvalStatus.toLowerCase()} is not awaiting review.`,
    );
  }

  moveBooking(booking, 'APPROVAL', BOOKING_APPROVAL_STATUS.REJECTED, {
    by: actorId,
    byType: 'ADMIN',
    note: reason ?? 'Rejected',
  });
  booking.rejectionReason = reason ?? null;

  await booking.save();

  await recordAudit({
    req,
    actor: actorId,
    seller: booking.seller,
    action: AUDIT_ACTIONS.SPACE_CONTENT_REJECTED,
    resourceType: 'SpaceBooking',
    resourceId: booking._id,
    message: `Creative rejected for ${booking.period}`,
  }).catch(() => {});

  /**
   * The reason is already saved on the booking, so the subscriber reads it from
   * there rather than being handed it. A lost event can therefore be replayed
   * from domain state alone — the message it would build is identical.
   */
  await emit(DOMAIN_EVENTS.SPACE_CONTENT_REJECTED, { bookingId: booking._id });

  return booking;
}

/* ========================================================================== *
 * The live lifecycle
 * ========================================================================== */

/**
 * Start the placements whose month has arrived.
 *
 * REQUIRES PAID AND APPROVED, not merely a date. That is what makes
 * `displayStatus === LIVE` mean "this is actually running" rather than "its
 * month has started, subject to four other conditions" — and it lets the
 * serving query trust the flag while still re-checking the clock.
 *
 * A placement approved halfway through its own month is picked up by the next
 * pass and runs for the remainder, which is the right answer: the advertiser
 * paid for the month and lost only the days moderation took.
 *
 * CONCURRENCY-SAFE. Each start is a conditional update on the status it is
 * moving from, so two sweeps running together start each booking once.
 */
export async function goLive({ limit = 500, now = new Date() } = {}) {
  const due = await SpaceBooking.find({
    displayStatus: BOOKING_DISPLAY_STATUS.SCHEDULED,
    paymentStatus: BOOKING_PAYMENT_STATUS.PAID,
    approvalStatus: BOOKING_APPROVAL_STATUS.APPROVED,
    periodStart: { $lte: now },
    periodEnd: { $gt: now },
  }).limit(limit);

  let started = 0;

  for (const booking of due) {
    // eslint-disable-next-line no-await-in-loop
    const claim = await SpaceBooking.updateOne(
      { _id: booking._id, displayStatus: BOOKING_DISPLAY_STATUS.SCHEDULED },
      {
        $set: { displayStatus: BOOKING_DISPLAY_STATUS.LIVE },
        $push: {
          statusHistory: {
            axis: 'DISPLAY',
            from: BOOKING_DISPLAY_STATUS.SCHEDULED,
            to: BOOKING_DISPLAY_STATUS.LIVE,
            at: new Date(),
            byType: 'SYSTEM',
            note: 'Period started',
          },
        },
      },
    );

    /**
     * Only the sweep that actually made the transition announces it. A second
     * concurrent sweep matches nothing here, so it emits nothing — the
     * conditional update is the deduplication, and the notification key is the
     * backstop behind it.
     */
    if (claim.modifiedCount > 0) {
      started += 1;
      // eslint-disable-next-line no-await-in-loop
      await emit(DOMAIN_EVENTS.SPACE_PLACEMENT_LIVE, { bookingId: booking._id });
    }
  }

  return { started, examined: due.length };
}

/**
 * Retire the placements whose month has passed.
 *
 * Takes SCHEDULED as well as LIVE: a booking that was paid but never approved
 * has a month that ends just the same, and leaving it SCHEDULED for ever would
 * describe a placement still waiting to run long after its month was over.
 *
 * Serving does not depend on this having run — the serving query re-checks the
 * clock — so a late sweep costs an accurate status and nothing else.
 */
export async function endElapsed({ limit = 500, now = new Date() } = {}) {
  const due = await SpaceBooking.find({
    displayStatus: {
      $in: [BOOKING_DISPLAY_STATUS.LIVE, BOOKING_DISPLAY_STATUS.SCHEDULED],
    },
    periodEnd: { $lte: now },
  }).limit(limit);

  let ended = 0;

  for (const booking of due) {
    // eslint-disable-next-line no-await-in-loop
    const claim = await SpaceBooking.updateOne(
      {
        _id: booking._id,
        displayStatus: booking.displayStatus,
      },
      {
        $set: { displayStatus: BOOKING_DISPLAY_STATUS.ENDED },
        $push: {
          statusHistory: {
            axis: 'DISPLAY',
            from: booking.displayStatus,
            to: BOOKING_DISPLAY_STATUS.ENDED,
            at: new Date(),
            byType: 'SYSTEM',
            note: 'Period ended',
          },
        },
      },
    );

    if (claim.modifiedCount > 0) {
      ended += 1;
      // eslint-disable-next-line no-await-in-loop
      await emit(DOMAIN_EVENTS.SPACE_PLACEMENT_ENDED, { bookingId: booking._id });
    }
  }

  return { ended, examined: due.length };
}

/** One pass over the display lifecycle: start what is due, retire what is over. */
export async function runDisplayLifecycle({ limit = 500, now = new Date() } = {}) {
  const started = await goLive({ limit, now });
  const ended = await endElapsed({ limit, now });

  return { started: started.started, ended: ended.ended };
}

export const spaceBookingService = Object.freeze({
  bookingPaymentMachine,
  bookingApprovalMachine,
  bookingDisplayMachine,
  moveBooking,
  createForAward,
  cancelForAuction,
  getForSeller,
  listForSeller,
  loadById,
  listForAdmin,
  assertContentAssignable,
  assertContentEditable,
  assertMatchesSpec,
  getContent,
  updateContent,
  submitContent,
  approveContent,
  rejectContent,
  goLive,
  endElapsed,
  runDisplayLifecycle,
});

export default spaceBookingService;
