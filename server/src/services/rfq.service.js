import crypto from 'node:crypto';
import mongoose from 'mongoose';
import RFQ from '../models/RFQ.js';
import Quotation from '../models/Quotation.js';
import SellerProfile from '../models/SellerProfile.js';
import ApiError from '../utils/ApiError.js';
import { assertTenantId } from '../utils/tenant.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import productService from './product.service.js';
import { createStateMachine } from '../utils/stateMachine.js';
import { CHANNELS, QUOTE_STATUS, RFQ_STATUS } from '../constants/status.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { assertApprovedBuyer } from './businessBuyerAccess.service.js';

/**
 * ==========================================================================
 *  RFQ CORE SERVICE — shared contract
 * ==========================================================================
 *
 * Person 1 owns this file: the BUYER creates the request, so under the
 * authoritative CREATE-action rule the model and core service are theirs.
 * Person 2's seller inbox calls these same functions rather than writing to the
 * collection directly (docs/MODULE_OWNERSHIP.md).
 *
 * OWNERSHIP IS STRUCTURAL
 * -----------------------
 * Every read below takes the audience's identity and SCOPES THE QUERY with it.
 * `getForBuyer(id, buyerId)` filters on buyer; `getForSeller(id, sellerId)`
 * filters on seller. Neither fetches and then compares, so someone else's RFQ is
 * not found rather than found-and-refused — a 403 would confirm the id exists,
 * which is all it takes to enumerate a competitor's procurement volume.
 *
 * There is no function here that takes an RFQ id alone.
 *
 * WHAT IS NEVER TRUSTED FROM THE CLIENT
 * -------------------------------------
 * A create request carries product ids, quantities, a target price, free text
 * and a delivery location. The buyer is `req.auth.userId`; the seller is
 * DERIVED from the products, not sent. Line names, SKUs and MOQs are read from
 * the catalogue at creation time. A request that named its own seller could
 * post an RFQ into a supplier's inbox on someone else's behalf.
 *
 * ONE RFQ TARGETS ONE SELLER
 * --------------------------
 * A basket spanning two suppliers is rejected rather than silently split, and
 * the message says so. Silently splitting would give the buyer two RFQ numbers
 * they never asked for and no obvious way to relate them.
 */

/* ========================================================================== *
 * State machine
 * ========================================================================== */

/**
 * Legal transitions (§67, extended in Phase F).
 *
 * Read the terminal row first: WITHDRAWN, WON, LOST, EXPIRED and REJECTED go
 * nowhere. Every "can this still be acted on?" question in this file and in the
 * seller module reduces to whether the current status has outgoing edges.
 */
export const rfqStateMachine = createStateMachine('RFQ', {
  // Buyer-side
  [RFQ_STATUS.DRAFT]: [RFQ_STATUS.NEW, RFQ_STATUS.WITHDRAWN],
  [RFQ_STATUS.NEW]: [
    RFQ_STATUS.VIEWED,
    RFQ_STATUS.CLARIFICATION_REQUESTED,
    RFQ_STATUS.RESPONDING,
    RFQ_STATUS.QUOTED,
    RFQ_STATUS.REJECTED,
    RFQ_STATUS.WITHDRAWN,
    RFQ_STATUS.EXPIRED,
  ],
  [RFQ_STATUS.VIEWED]: [
    RFQ_STATUS.CLARIFICATION_REQUESTED,
    RFQ_STATUS.RESPONDING,
    RFQ_STATUS.QUOTED,
    RFQ_STATUS.REJECTED,
    RFQ_STATUS.WITHDRAWN,
    RFQ_STATUS.EXPIRED,
  ],
  [RFQ_STATUS.CLARIFICATION_REQUESTED]: [
    RFQ_STATUS.RESPONDING,
    RFQ_STATUS.QUOTED,
    RFQ_STATUS.VIEWED,
    RFQ_STATUS.REJECTED,
    RFQ_STATUS.WITHDRAWN,
    RFQ_STATUS.EXPIRED,
  ],
  [RFQ_STATUS.RESPONDING]: [
    RFQ_STATUS.QUOTED,
    RFQ_STATUS.CLARIFICATION_REQUESTED,
    RFQ_STATUS.REJECTED,
    RFQ_STATUS.WITHDRAWN,
    RFQ_STATUS.EXPIRED,
  ],
  // REJECTED from here is the supplier ending a negotiation they will not
  // continue — `quotationService.declineAsSeller`. Before a quote, REJECTED
  // is declining the request itself; after one, it is declining to go on.
  [RFQ_STATUS.QUOTED]: [
    RFQ_STATUS.NEGOTIATING,
    RFQ_STATUS.WON,
    RFQ_STATUS.LOST,
    RFQ_STATUS.WITHDRAWN,
    RFQ_STATUS.EXPIRED,
    RFQ_STATUS.REJECTED,
  ],
  [RFQ_STATUS.NEGOTIATING]: [
    RFQ_STATUS.QUOTED,
    RFQ_STATUS.WON,
    RFQ_STATUS.LOST,
    RFQ_STATUS.WITHDRAWN,
    RFQ_STATUS.EXPIRED,
    RFQ_STATUS.REJECTED,
  ],
  // Terminal
  [RFQ_STATUS.WITHDRAWN]: [],
  [RFQ_STATUS.WON]: [],
  [RFQ_STATUS.LOST]: [],
  [RFQ_STATUS.EXPIRED]: [],
  [RFQ_STATUS.REJECTED]: [],
});

/** A buyer may withdraw only before a deal has been struck. */
export const BUYER_WITHDRAWABLE = Object.freeze([
  RFQ_STATUS.DRAFT,
  RFQ_STATUS.NEW,
  RFQ_STATUS.VIEWED,
  RFQ_STATUS.CLARIFICATION_REQUESTED,
  RFQ_STATUS.RESPONDING,
  RFQ_STATUS.QUOTED,
  RFQ_STATUS.NEGOTIATING,
]);

/** States a seller may still respond from. */
export const SELLER_ACTIONABLE = Object.freeze([
  RFQ_STATUS.NEW,
  RFQ_STATUS.VIEWED,
  RFQ_STATUS.CLARIFICATION_REQUESTED,
  RFQ_STATUS.RESPONDING,
  RFQ_STATUS.QUOTED,
  RFQ_STATUS.NEGOTIATING,
]);

/* ========================================================================== *
 * Helpers
 * ========================================================================== */

function generateRfqNumber() {
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  return `RFQ-${stamp}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function move(rfq, next, { by, note } = {}) {
  rfqStateMachine.assertTransition(rfq.status, next);
  rfq.status = next;
  rfq.statusHistory.push({ status: next, at: new Date(), by: by ?? null, note: note ?? null });
}

/** Terminal check used by every guard in this file and the seller module. */
export function isTerminal(rfq) {
  return RFQ.TERMINAL.includes(rfq.status);
}

function assertActionable(rfq) {
  if (isTerminal(rfq)) {
    throw ApiError.conflict(`This RFQ is ${rfq.status.toLowerCase()} and can no longer be changed.`);
  }
}

/* ========================================================================== *
 * Buyer — create and submit
 * ========================================================================== */

/**
 * Create an RFQ.
 *
 * The seller is derived from the products, never supplied. Each line is priced
 * for nothing — an RFQ carries no money the buyer will be charged — but it IS
 * validated through `productService`: the product must be visible in the B2B
 * channel, configured for wholesale, and have RFQs enabled. A request against a
 * listing the seller has not opened to RFQs would otherwise sit in their inbox
 * as an obligation they never took on.
 *
 * EVERY ITEM IS CHECKED, AND ALL PROBLEMS ARE TOLD AT ONCE (422)
 * ----------------------------------------------------------------
 * Each line is answered with a field error under its own name
 * (`body.lines.<i>.productId` / `.quantity`), the shape the validation
 * middleware uses, so the website and the app show it under that item:
 *
 *   - the product must be an eligible wholesale listing: visible in the B2B
 *     channel and open to quote requests. A missing, hidden or suspended
 *     supplier's listing reads exactly like one that does not exist;
 *   - the quantity must meet the listing's minimum order (and its maximum,
 *     when it publishes one) — the same rule order conversion holds;
 *   - every item must come from ONE supplier: the supplier of the first item.
 *     An RFQ goes to one supplier; a product from another needs its own request.
 *
 * @param {string} buyerId
 * @param {object} input
 * @param {boolean} [input.submit=true]  false leaves it in DRAFT
 */
export async function create(buyerId, input, { req } = {}) {
  const { lines = [], requirements, notes, delivery = {}, expiresAt, submit = true } = input;

  // Phase 3: only an approved business buyer starts a request (no-op while not enforced).
  await assertApprovedBuyer(buyerId);

  if (!Array.isArray(lines) || lines.length === 0) {
    throw ApiError.validation('An RFQ needs at least one product', [
      { field: 'body.lines', message: 'Choose at least one product', code: 'custom' },
    ]);
  }

  const resolved = [];
  const problems = [];
  const lineSellers = [];
  const problem = (index, field, message) =>
    problems.push({ field: `body.lines.${index}.${field}`, message, code: 'custom' });

  for (const [index, line] of lines.entries()) {
    // Through the contract, so B2B visibility and channel configuration are
    // re-checked rather than assumed. A listing the buyer may not see throws
    // 404, which here becomes this item's own error.
    let product;
    try {
      // eslint-disable-next-line no-await-in-loop
      product = await productService.getForBuyer(line.productId, { channel: CHANNELS.B2B });
    } catch (error) {
      if (error?.statusCode !== 404) throw error;
      problem(index, 'productId', 'This product is not available for wholesale quotation requests');
      lineSellers.push(null);
      continue;
    }

    lineSellers.push(product.seller.toString());

    if (!productService.isRfqEnabled(product)) {
      problem(index, 'productId', `${product.name} is not accepting quotation requests.`);
      continue;
    }

    const moq = product.b2b?.moq ?? null;
    const max = product.b2b?.maxOrderQuantity ?? null;
    // "piece" / "pieces", from the listing's own unit — as the forms word it.
    const unit = (count) => {
      const word = product.b2b?.moqUnit || 'unit';
      return count === 1 || word.endsWith('s') ? word : `${word}s`;
    };
    if (moq != null && line.quantity < moq) {
      problem(index, 'quantity', `Minimum order is ${moq} ${unit(moq)}`);
    } else if (max != null && line.quantity > max) {
      problem(index, 'quantity', `Maximum order is ${max} ${unit(max)}`);
    }

    resolved.push({
      product: product.id,
      quantity: line.quantity,
      // OMITTED, not null, when the buyer names no target. `moneyField` rejects
      // null outright (a known limitation of the shared money validator,
      // reported in Phase 0 and deliberately left alone), so an optional money
      // field has to be absent rather than explicitly empty.
      ...(line.targetUnitPrice !== undefined &&
        line.targetUnitPrice !== null && { targetUnitPrice: line.targetUnitPrice }),
      name: product.name,
      sku: product.sku,
      image: product.media?.find((asset) => asset.kind === 'IMAGE')?.url ?? null,
      moqAtRequest: moq,
      moqUnit: product.b2b?.moqUnit ?? null,
      notes: line.notes ?? null,
    });
  }

  // One supplier: the first item's. Every item from another is named.
  const supplierOfRequest = lineSellers.find(Boolean) ?? null;
  const sellers = new Set(lineSellers.filter(Boolean));
  if (sellers.size > 1) {
    lineSellers.forEach((sellerOfLine, index) => {
      if (sellerOfLine && sellerOfLine !== supplierOfRequest) {
        problem(
          index,
          'productId',
          'This product is from a different supplier. An RFQ goes to one supplier — send a separate request for it.',
        );
      }
    });
  }

  if (problems.length > 0) {
    throw ApiError.validation(
      sellers.size > 1
        ? 'An RFQ goes to one supplier. Send a separate request for each supplier — ' +
            'they negotiate independently and must not see each other.'
        : 'Some items in this request need attention',
      problems,
    );
  }

  const sellerId = [...sellers][0];

  // The seller must be able to trade. An RFQ into a suspended supplier's inbox
  // is a request nobody is allowed to answer.
  const seller = await SellerProfile.findById(sellerId);
  if (!seller) throw ApiError.notFound('Supplier not found');

  const rfq = await RFQ.create({
    rfqNumber: generateRfqNumber(),
    buyer: buyerId,
    seller: sellerId,
    lines: resolved,
    requirements: requirements ?? null,
    notes: notes ?? null,
    delivery: {
      city: delivery.city ?? null,
      state: delivery.state ?? null,
      pincode: delivery.pincode ?? null,
      country: delivery.country ?? 'India',
      expectedBy: delivery.expectedBy ?? null,
      incoterms: delivery.incoterms ?? null,
    },
    expiresAt: expiresAt ?? null,
    status: RFQ_STATUS.DRAFT,
    statusHistory: [{ status: RFQ_STATUS.DRAFT, by: buyerId, note: 'Draft created' }],
  });

  if (submit) {
    move(rfq, RFQ_STATUS.NEW, { by: buyerId, note: 'Sent to supplier' });
    rfq.submittedAt = new Date();
    await rfq.save();
  }

  await recordAudit({
    req,
    actor: buyerId,
    action: submit ? AUDIT_ACTIONS.RFQ_SUBMITTED : AUDIT_ACTIONS.RFQ_CREATED,
    resourceType: 'RFQ',
    resourceId: rfq._id,
    message: `RFQ ${rfq.rfqNumber} ${submit ? 'submitted' : 'drafted'}`,
    after: { sellerId, lineCount: resolved.length },
  }).catch(() => {});

  /**
   * After the commit, and ONLY when it actually went to the supplier.
   *
   * An RFQ can be created straight into NEW (`submit: true`, the common path)
   * or saved as a draft and sent later through `submit()`. Both routes have to
   * emit, or the supplier is told about half the requests they receive — the
   * quietest possible way for a procurement inbox to lose business.
   */
  if (submit) {
    await emit(DOMAIN_EVENTS.RFQ_SUBMITTED, { rfqId: rfq._id });
  }

  return rfq;
}

/**
 * Send a DRAFT to the supplier. Idempotent: an already-sent RFQ is returned.
 *
 * THE MOMENT A DRAFT BECOMES VISIBLE TO ITS SUPPLIER, so it is ONE conditional
 * write: matched on this buyer AND status DRAFT, and moved to NEW in the same
 * operation. Two "Send" clicks, or a send racing a withdrawal, cannot both win
 * — the loser matches nothing and is answered from what the winner wrote. A
 * supplier asking for the RFQ in the same instant sees either "not found" (it
 * was still a draft) or the sent request; never anything in between.
 */
export async function submit(rfqId, buyerId, { req } = {}) {
  const rfq = await getForBuyer(rfqId, buyerId);

  if (rfq.status !== RFQ_STATUS.DRAFT) {
    // Not an error. A double-clicked "Send" should not tell the buyer off for
    // something that already worked.
    if (rfq.submittedAt) return rfq;
    throw ApiError.conflict(`An RFQ that is ${rfq.status} cannot be submitted.`);
  }

  await assertApprovedBuyer(buyerId);

  rfqStateMachine.assertTransition(RFQ_STATUS.DRAFT, RFQ_STATUS.NEW);
  const now = new Date();
  const sent = await RFQ.findOneAndUpdate(
    { _id: rfq._id, buyer: buyerId, status: RFQ_STATUS.DRAFT },
    {
      $set: { status: RFQ_STATUS.NEW, submittedAt: now },
      $push: { statusHistory: { status: RFQ_STATUS.NEW, at: now, by: buyerId, note: 'Sent to supplier' } },
    },
    { returnDocument: 'after' },
  );

  if (!sent) {
    // Somebody else's write landed first: another send (answer with it) or a
    // withdrawal (refuse, as the line above would have).
    const latest = await getForBuyer(rfqId, buyerId);
    if (latest.submittedAt) return latest;
    throw ApiError.conflict(`An RFQ that is ${latest.status} cannot be submitted.`);
  }

  await recordAudit({
    req,
    actor: buyerId,
    action: AUDIT_ACTIONS.RFQ_SUBMITTED,
    resourceType: 'RFQ',
    resourceId: rfq._id,
    message: `RFQ ${rfq.rfqNumber} submitted`,
  }).catch(() => {});

  // After the commit. The supplier now has a request waiting.
  await emit(DOMAIN_EVENTS.RFQ_SUBMITTED, { rfqId: sent._id });

  return sent;
}

/** Buyer withdraws. Idempotent, and refused once a deal exists. */
export async function withdraw(rfqId, buyerId, { reason, req } = {}) {
  const rfq = await getForBuyer(rfqId, buyerId);

  if (rfq.status === RFQ_STATUS.WITHDRAWN) return rfq;

  if (!BUYER_WITHDRAWABLE.includes(rfq.status)) {
    throw ApiError.conflict(`An RFQ that is ${rfq.status} can no longer be withdrawn.`);
  }

  move(rfq, RFQ_STATUS.WITHDRAWN, { by: buyerId, note: reason ?? 'Withdrawn by buyer' });
  rfq.closedAt = new Date();
  rfq.closeReason = reason ?? null;
  await rfq.save();

  await recordAudit({
    req,
    actor: buyerId,
    action: AUDIT_ACTIONS.RFQ_WITHDRAWN,
    resourceType: 'RFQ',
    resourceId: rfq._id,
    message: `RFQ ${rfq.rfqNumber} withdrawn`,
  }).catch(() => {});

  return rfq;
}

/** Buyer answers a clarification the seller asked. */
export async function answerClarification(rfqId, buyerId, { clarificationId, answer, req } = {}) {
  const rfq = await getForBuyer(rfqId, buyerId);
  assertActionable(rfq);
  await assertApprovedBuyer(buyerId);

  const entry = rfq.clarifications.id(clarificationId);
  if (!entry) throw ApiError.notFound('Clarification not found');
  if (entry.askedByType !== 'SELLER') {
    throw ApiError.badRequest('That question was not asked by the supplier.');
  }
  if (entry.answer) {
    // Append-only in spirit: an answered question is not re-answered.
    throw ApiError.conflict('That question has already been answered.');
  }

  entry.answer = answer;
  entry.answeredAt = new Date();

  if (rfq.status === RFQ_STATUS.CLARIFICATION_REQUESTED) {
    move(rfq, RFQ_STATUS.VIEWED, { by: buyerId, note: 'Buyer answered' });
  }

  await rfq.save();

  await recordAudit({
    req,
    actor: buyerId,
    action: AUDIT_ACTIONS.RFQ_CLARIFICATION_ANSWERED,
    resourceType: 'RFQ',
    resourceId: rfq._id,
    message: `Clarification answered on ${rfq.rfqNumber}`,
  }).catch(() => {});

  // The supplier asked because they could not price it; they are the one to move.
  await emit(DOMAIN_EVENTS.RFQ_CLARIFICATION_ANSWERED, {
    rfqId: rfq._id,
    clarificationId: entry._id,
  });

  return rfq;
}

/* ========================================================================== *
 * Seller — inbox operations (Person 2 endpoints, this core service)
 * ========================================================================== */

/**
 * Mark as read.
 *
 * Silent on a no-op rather than throwing: opening an RFQ twice, or opening one
 * that has already moved past VIEWED, is normal browsing, not an error.
 */
export async function markViewed(rfqId, sellerId) {
  const rfq = await getForSeller(rfqId, sellerId);

  if (rfq.status === RFQ_STATUS.NEW) {
    move(rfq, RFQ_STATUS.VIEWED, { note: 'Opened by supplier' });
    rfq.viewedAt = new Date();
    await rfq.save();
  } else if (!rfq.viewedAt) {
    rfq.viewedAt = new Date();
    await rfq.save();
  }

  return rfq;
}

/** Seller asks the buyer a question. */
export async function requestClarification(rfqId, sellerId, { question, actorId, req } = {}) {
  const rfq = await getForSeller(rfqId, sellerId);
  assertActionable(rfq);

  if (!SELLER_ACTIONABLE.includes(rfq.status)) {
    throw ApiError.conflict(`An RFQ that is ${rfq.status} cannot be clarified.`);
  }

  rfq.clarifications.push({
    askedBy: actorId,
    askedByType: 'SELLER',
    question,
    askedAt: new Date(),
  });

  if (rfq.status !== RFQ_STATUS.CLARIFICATION_REQUESTED) {
    move(rfq, RFQ_STATUS.CLARIFICATION_REQUESTED, { by: actorId, note: 'Supplier asked a question' });
  }

  await rfq.save();

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.RFQ_CLARIFICATION_REQUESTED,
    resourceType: 'RFQ',
    resourceId: rfq._id,
    message: `Clarification requested on ${rfq.rfqNumber}`,
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.RFQ_CLARIFICATION_REQUESTED, { rfqId: rfq._id });

  return rfq;
}

/** Seller signals they are preparing a quote. */
export async function markResponding(rfqId, sellerId, { actorId } = {}) {
  const rfq = await getForSeller(rfqId, sellerId);
  assertActionable(rfq);

  if (rfq.status === RFQ_STATUS.RESPONDING) return rfq;
  if (!SELLER_ACTIONABLE.includes(rfq.status)) {
    throw ApiError.conflict(`An RFQ that is ${rfq.status} cannot be responded to.`);
  }

  move(rfq, RFQ_STATUS.RESPONDING, { by: actorId, note: 'Supplier is preparing a quote' });
  await rfq.save();
  return rfq;
}

/** Seller declines. Terminal — the buyer must raise a new RFQ. */
export async function reject(rfqId, sellerId, { reason, actorId, req } = {}) {
  const rfq = await getForSeller(rfqId, sellerId);

  if (rfq.status === RFQ_STATUS.REJECTED) return rfq;
  assertActionable(rfq);

  // While a quotation is live, declining the REQUEST would leave that
  // quotation open under a closed RFQ. Ending a negotiation goes through the
  // quotation (`quotationService.declineAsSeller`), which closes both together.
  const live = await Quotation.exists({
    rfq: rfq._id,
    status: { $in: [...Quotation.LIVE, QUOTE_STATUS.DRAFT] },
  });
  if (live) {
    throw ApiError.conflict(
      'You have a quotation open on this request. Decline it from the negotiation instead.',
    );
  }

  move(rfq, RFQ_STATUS.REJECTED, { by: actorId, note: reason ?? 'Declined by supplier' });
  rfq.closedAt = new Date();
  rfq.closeReason = reason ?? null;
  await rfq.save();

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.RFQ_REJECTED,
    resourceType: 'RFQ',
    resourceId: rfq._id,
    message: `RFQ ${rfq.rfqNumber} declined`,
    after: { reason: reason ?? null },
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.RFQ_REJECTED, { rfqId: rfq._id, reason });

  return rfq;
}

/* ========================================================================== *
 * Transitions driven by the quotation service
 * ========================================================================== */

/**
 * Called by quotationService when a quote is issued, negotiated or accepted.
 *
 * Takes an optional session so it joins the caller's transaction — an RFQ that
 * says WON beside an order that was rolled back is worse than either failing.
 */
export async function applyQuotationEvent(rfqId, event, { session, actorId, note } = {}) {
  const rfq = await RFQ.findById(rfqId).session(session ?? null);
  if (!rfq) throw ApiError.notFound('RFQ not found');

  const target = {
    QUOTED: RFQ_STATUS.QUOTED,
    NEGOTIATING: RFQ_STATUS.NEGOTIATING,
    WON: RFQ_STATUS.WON,
    LOST: RFQ_STATUS.LOST,
    // The supplier declined to continue the negotiation.
    DECLINED: RFQ_STATUS.REJECTED,
  }[event];

  if (!target) throw ApiError.internal(`Unknown quotation event: ${event}`);

  // Already there, or already terminal: nothing to do. Keeps the caller free to
  // fire the event without first checking, which is what makes retries safe.
  if (rfq.status === target || isTerminal(rfq)) return rfq;

  if (!rfqStateMachine.can(rfq.status, target)) return rfq;

  move(rfq, target, { by: actorId, note });
  if ([RFQ_STATUS.WON, RFQ_STATUS.LOST, RFQ_STATUS.REJECTED].includes(target)) rfq.closedAt = new Date();
  if (target === RFQ_STATUS.REJECTED) rfq.closeReason = note ?? null;

  await rfq.save(session ? { session } : {});
  return rfq;
}

/** Keeps the inbox sortable without a join. */
export async function incrementQuotationCount(rfqId, { session } = {}) {
  await RFQ.updateOne({ _id: rfqId }, { $inc: { quotationCount: 1 } }, session ? { session } : {});
}

/* ========================================================================== *
 * Reads — every one of them scoped
 * ========================================================================== */

export async function getForBuyer(rfqId, buyerId) {
  if (!mongoose.isValidObjectId(rfqId)) throw ApiError.notFound('RFQ not found');
  const rfq = await RFQ.findOne({ _id: rfqId, buyer: buyerId });
  if (!rfq) throw ApiError.notFound('RFQ not found');
  return rfq;
}

/**
 * A supplier's read of one RFQ.
 *
 * A DRAFT IS NOT THEIRS TO SEE. The buyer has not sent it — it carries their
 * target prices and wording before they decided to share them — so to its
 * supplier it does not exist yet: the same 404 as a stranger's id. Because
 * every supplier action (viewing, questions, declining, quoting, opening a
 * thread) starts here, none of them can touch a draft either.
 */
export async function getForSeller(rfqId, sellerId) {
  const seller = assertTenantId(sellerId, 'rfq.getForSeller');
  if (!mongoose.isValidObjectId(rfqId)) throw ApiError.notFound('RFQ not found');
  const rfq = await RFQ.findOne({ _id: rfqId, seller, status: { $ne: RFQ_STATUS.DRAFT } });
  if (!rfq) throw ApiError.notFound('RFQ not found');
  return rfq;
}

export async function listForBuyer(buyerId, { page = 1, limit = 20, status } = {}) {
  const filter = { buyer: buyerId };
  if (status) filter.status = status;
  return paginate(filter, { page, limit });
}

export async function listForSeller(sellerId, { page = 1, limit = 20, status } = {}) {
  assertTenantId(sellerId, 'rfq.listForSeller');
  // A seller never sees a buyer's unsent drafts — those have not been offered
  // to anybody yet. Asking for them by status gets none, rather than the
  // filter being replaced by the caller's.
  if (status === RFQ_STATUS.DRAFT) return { items: [], total: 0, page, limit };
  const filter = { seller: sellerId, status: status ?? { $ne: RFQ_STATUS.DRAFT } };
  return paginate(filter, { page, limit });
}

async function paginate(filter, { page, limit }) {
  const [items, total] = await Promise.all([
    RFQ.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    RFQ.countDocuments(filter),
  ]);
  return { items, total, page, limit };
}

/* ========================================================================== *
 * Maintenance
 * ========================================================================== */

/** How Mongoose reports a conditional save whose condition no longer holds. */
const STALE_WRITE = Object.freeze(['DocumentNotFoundError', 'VersionError']);

/**
 * Retire RFQs nobody answered before their deadline.
 *
 * Called on a timer (`maintenance/b2bExpiry.js`), so it has to be safe to run
 * again and safe to run from two processes at once. A request that has expired
 * no longer matches the query; and the save is CONDITIONAL on the status that
 * was read, so if a buyer withdrew it — or another instance expired it —
 * between the read and the write, this writes nothing and tells nobody.
 *
 * `now` is a parameter so a test can move the clock instead of waiting.
 */
export async function expireOverdue({ limit = 100, now = new Date() } = {}) {
  const overdue = await RFQ.find({
    status: { $nin: [...RFQ.TERMINAL, RFQ_STATUS.DRAFT] },
    expiresAt: { $ne: null, $lt: now },
  }).limit(limit);

  let expired = 0;
  for (const rfq of overdue) {
    if (!rfqStateMachine.can(rfq.status, RFQ_STATUS.EXPIRED)) continue;
    rfq.$where = { status: rfq.status };
    move(rfq, RFQ_STATUS.EXPIRED, { note: 'Deadline passed' });
    rfq.closedAt = now;
    try {
      // eslint-disable-next-line no-await-in-loop
      await rfq.save();
    } catch (error) {
      // Somebody else moved it first — the status no longer matches, which
      // Mongoose reports as one of these two. Theirs is the transition that
      // happened; this one is dropped, and the rest of the batch carries on.
      if (STALE_WRITE.includes(error?.name)) continue;
      throw error;
    }
    expired += 1;
    // Both sides are told: the buyer's request lapsed, and the supplier's
    // inbox has one fewer thing waiting on them.
    // eslint-disable-next-line no-await-in-loop
    await emit(DOMAIN_EVENTS.RFQ_EXPIRED, { rfqId: rfq._id });
  }

  return { expired, examined: overdue.length };
}

/**
 * Every RFQ, for platform oversight (Phase J).
 *
 * READ ONLY, and deliberately so. An administrator watching the procurement
 * pipeline does not need to answer a clarification or reject a request on a
 * buyer's behalf — doing that would put the platform inside a commercial
 * negotiation between two of its customers. There is no admin write anywhere
 * in the RFQ or quotation surface.
 */
export async function listForAdmin({ page = 1, limit = 20, status, sellerId, buyerId } = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (sellerId && mongoose.isValidObjectId(sellerId)) filter.seller = sellerId;
  if (buyerId && mongoose.isValidObjectId(buyerId)) filter.buyer = buyerId;

  const [items, total] = await Promise.all([
    RFQ.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    RFQ.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

export const rfqService = Object.freeze({
  create,
  submit,
  withdraw,
  answerClarification,
  markViewed,
  requestClarification,
  markResponding,
  reject,
  applyQuotationEvent,
  incrementQuotationCount,
  getForBuyer,
  getForSeller,
  listForBuyer,
  listForSeller,
  listForAdmin,
  expireOverdue,
  isTerminal,
  rfqStateMachine,
});

export default rfqService;
