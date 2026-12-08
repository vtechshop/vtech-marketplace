import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Dispute from '../models/Dispute.js';
import Order from '../models/Order.js';
import Quotation from '../models/Quotation.js';
import Payment from '../models/Payment.js';
import inventoryService from './inventory.service.js';
import fulfillmentService from './fulfillment.service.js';
import ApiError from '../utils/ApiError.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import { orderStateMachine } from '../domain/order.stateMachine.js';
import { createStateMachine } from '../utils/stateMachine.js';
import { withTransaction } from '../utils/withTransaction.js';
import { signPrivateUrl, isAssetInFolder, FOLDERS } from '../config/storage.js';
import {
  CHANNELS,
  DISPUTE_OUTCOME,
  DISPUTE_STATUS,
  ORDER_STATUS,
  PAYMENT_TXN_STATUS,
} from '../constants/status.js';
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

/**
 * Is this order one a B2B dispute may be opened on? (Security Fix 3)
 *
 * A dispute freezes the order and names ONE seller as the party to answer it.
 * That is only meaningful for an order that came from one accepted quotation
 * between this buyer and that seller. A retail order — single- or
 * multi-seller, whatever roles the customer holds — never enters this flow:
 * it has its own cancellation and refund routes, and freezing a shared retail
 * order would halt fulfilment and settlement for sellers who are not party to
 * the complaint.
 *
 * The order has already been found as the caller's own, so saying why it is
 * refused reveals nothing about anybody else.
 */
async function disputableSeller(order, buyerId) {
  if (order.channel !== CHANNELS.B2B) return null;

  const sellers = (order.sellers ?? []).map(String);
  if (sellers.length !== 1) return null;

  const quotationId = order.b2b?.quotation;
  if (!quotationId) return null;

  // The quotation the order was converted from must tie THIS buyer to THIS
  // seller, and point back at this order.
  const quotation = await Quotation.findOne({
    _id: quotationId,
    buyer: buyerId,
    seller: sellers[0],
    order: order._id,
  }).select('_id');

  return quotation ? sellers[0] : null;
}

async function assertB2BDisputable(order, buyerId) {
  const seller = await disputableSeller(order, buyerId);
  if (!seller) {
    throw ApiError.conflict(
      'Disputes can only be raised on a wholesale (B2B) order placed from an accepted quotation. ' +
        'For a retail order, use the order’s cancellation or refund options.',
    );
  }
  return seller;
}

/**
 * Whether the "Open a dispute" action applies to this order at all — the same
 * rule `open` enforces, so a screen never offers what the server will refuse.
 * The caller must already have loaded `order` as `buyerId`'s own.
 */
export async function isEligibleForDispute(order, buyerId) {
  return Boolean(await disputableSeller(order, buyerId));
}

export async function open(orderId, buyerId, input, { req } = {}) {
  if (!mongoose.isValidObjectId(orderId)) throw ApiError.notFound('Order not found');

  // Ownership first: anybody else's order is simply not found.
  const order = await Order.findOne({ _id: orderId, user: buyerId });
  if (!order) throw ApiError.notFound('Order not found');

  // Eligibility before anything else is read or written — including before an
  // existing case is returned.
  const eligibleSeller = await assertB2BDisputable(order, buyerId);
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

  // The one seller the quotation ties to this order — never "the first of
  // several".
  const sellerId = eligibleSeller;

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

    await releaseOrder(live, { session, actorId: buyerId, note: 'Dispute withdrawn' });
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
 * Release an order from its dispute, once the dispute is closed.
 *
 * A dispute freezes its order at DISPUTED and remembers where it stood. When
 * the dispute closes — withdrawn, or decided either way — the order has to
 * leave DISPUTED again, and there are exactly two places it can go:
 *
 *   REFUNDED          when nothing is left to refund. The buyer has all their
 *                     money back, so the order is over. It does NOT go back to
 *                     SHIPPED, IN_TRANSIT or DELIVERED: a fully refunded order
 *                     that could still be "confirmed delivered" would be an
 *                     order nobody paid for being fulfilled.
 *
 *   where it stood    in every other case — withdrawn, decided for the seller,
 *                     or settled with a partial allowance. `statusBeforeDispute`
 *                     is read rather than assumed: guessing DELIVERED would be
 *                     wrong for an order that was still in transit when the
 *                     case opened.
 *
 * "NOTHING LEFT TO REFUND" IS READ FROM THE PAYMENT, never from the outcome's
 * name. A partial award that happens to return everything still refundable is a
 * full refund; a "buyer favoured" decision on money that has not actually come
 * back yet is not. The Payment is the authority on what was paid and returned.
 *
 * IT DOES NOT FAIL QUIETLY. This used to return without a word when the state
 * machine refused the move, which is how an order disputed while SHIPPED stayed
 * DISPUTED for ever with its dispute long closed. An illegal move now throws,
 * inside the caller's transaction — so the dispute is not recorded as closed
 * unless its order is released with it.
 *
 * THE LINK GOES WITH IT. `order.dispute` is what marks an order as having a
 * dispute in progress: the order pages announce it and hold fulfilment on it.
 * Left set, a closed dispute kept announcing itself. The Dispute row still names
 * the order, so nothing about the history is lost.
 */
async function releaseOrder(dispute, { session, actorId, note }) {
  const order = await Order.findById(dispute.order).session(session);
  if (!order) return;

  const isTheirs = order.dispute?.toString() === dispute._id.toString();

  // Not frozen: already released, by an earlier attempt at this same closure.
  // Only the link can still be standing.
  if (order.status !== ORDER_STATUS.DISPUTED) {
    if (isTheirs) {
      order.dispute = null;
      await order.save({ session });
    }
    return;
  }

  const payment = await Payment.findOne({
    order: order._id,
    status: { $in: [PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.REFUNDED] },
  })
    .sort({ createdAt: -1 })
    .session(session);
  const fullyRefunded = Boolean(payment) && payment.refundableAmount === 0;

  const target = fullyRefunded
    ? ORDER_STATUS.REFUNDED
    : (order.statusBeforeDispute ?? ORDER_STATUS.DELIVERED);

  orderStateMachine.assertTransition(ORDER_STATUS.DISPUTED, target);

  order.status = target;
  order.statusBeforeDispute = null;
  order.dispute = null;
  order.statusHistory.push({
    status: target,
    at: new Date(),
    by: actorId ?? null,
    note: fullyRefunded ? `${note ?? 'Dispute closed'} — refunded in full` : (note ?? 'Dispute closed'),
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

  /**
   * The decision and the order's release are ONE transaction.
   *
   * They used to be two: the claim was written, and the order was put back in a
   * separate step whose failure was swallowed. So a dispute could read RESOLVED
   * while its order was still DISPUTED, and nothing said so. Now either both
   * happen or neither does — if the order cannot be released, the dispute is not
   * recorded as decided, and the administrator is told.
   *
   * The refund above stays outside, as the header explains: it is a call to a
   * payment provider, and it is idempotent on the dispute, so deciding again
   * after a failure here asks for the same refund and moves no more money.
   */
  const claimed = await withTransaction(async (session) => {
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
      { session },
    );
    if (claim.matchedCount === 0) return false;

    await releaseOrder(dispute, { session, actorId: decidedBy, note: `Dispute ${outcome}` });
    return true;
  }, { label: 'dispute.resolve' });

  const settled = await Dispute.findById(disputeId);

  if (!claimed) {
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
  // Exactly one party, always (Security Fix 4). With neither, the seller
  // branch used to run with `seller: undefined`, which the query drops.
  if (Boolean(buyerId) === Boolean(sellerId)) throw ApiError.notFound('Evidence not found');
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
  // No owner, no answer: an undefined owner would be dropped from the query.
  if (!buyerId || !mongoose.isValidObjectId(disputeId)) throw ApiError.notFound('Dispute not found');
  const dispute = await Dispute.findOne({ _id: disputeId, buyer: buyerId });
  if (!dispute) throw ApiError.notFound('Dispute not found');
  return dispute;
}

export async function getForSeller(disputeId, sellerId) {
  if (!sellerId || !mongoose.isValidObjectId(disputeId)) throw ApiError.notFound('Dispute not found');
  const dispute = await Dispute.findOne({ _id: disputeId, seller: sellerId });
  if (!dispute) throw ApiError.notFound('Dispute not found');
  return dispute;
}

/**
 * Whether an order has ever had a dispute — live or long closed.
 *
 * For deciding what to OFFER (the buyer order page's "Open a dispute"), not what
 * is allowed: `open` above makes that decision for itself.
 */
export async function hasDisputeFor(orderId) {
  return Boolean(await Dispute.exists({ order: orderId }));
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
  isEligibleForDispute,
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
  hasDisputeFor,
});

export default disputeService;
