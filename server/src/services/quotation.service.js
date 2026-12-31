import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Quotation from '../models/Quotation.js';
import QuotationVersion from '../models/QuotationVersion.js';
import RFQ from '../models/RFQ.js';
import Product from '../models/Product.js';
import ApiError from '../utils/ApiError.js';
import { isSellerFeeLapsed } from './platformFee/access.js';
import { assertTenantId } from '../utils/tenant.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import rfqService from './rfq.service.js';
import orderService from './order.service.js';
import { assertApprovedBuyer } from './businessBuyerAccess.service.js';
import { createStateMachine } from '../utils/stateMachine.js';
import { withTransaction } from '../utils/withTransaction.js';
import { addMoney, applyRate, assertMinor } from '../utils/money.js';
import { QUOTE_AUTHOR, QUOTE_STATUS, QUOTE_VERSION_KIND, RFQ_STATUS } from '../constants/status.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';

/**
 * ==========================================================================
 *  QUOTATION CORE SERVICE — shared contract
 * ==========================================================================
 *
 * Person 2 owns this file: the SELLER issues the quote, so the model and core
 * service are theirs under the CREATE-action rule. Person 1 mounts the buyer's
 * view, compare, counter, accept and reject endpoints on top of these same
 * functions (docs/MODULE_OWNERSHIP.md).
 *
 * -------------------------------------------------------------------------
 * NEGOTIATION IS THE VERSION CHAIN
 * -------------------------------------------------------------------------
 * There is no separate Negotiation collection, and that is a decision rather
 * than an omission. A seller's revision and a buyer's counter-offer are the
 * same object — a set of prices, quantities and terms proposed by someone at a
 * point in time. Two collections would mean "what are the current terms?" has
 * two candidate answers, and the ORDER is built from whichever the conversion
 * code happens to read.
 *
 * So: one append-only chain of `QuotationVersion`, each carrying `authorType`
 * (who moved), `kind` (QUOTE / COUNTER / FINAL) and `previousVersion`. The
 * negotiation history IS the walk from version 1 to version N.
 *
 * -------------------------------------------------------------------------
 * PRICES ARE THE SELLER'S TO SET, WITHIN LIMITS
 * -------------------------------------------------------------------------
 * A quotation is a negotiated instrument: its whole purpose is that the price
 * is NOT the catalogue price. So `unitPrice` does come from the request — this
 * is the one place in the system where that is correct.
 *
 * What is still not trusted: the buyer and seller identities (taken from the
 * RFQ), the product identity and its tax rate (read from the catalogue), and
 * every total (recomputed here in integer paise from the lines). A quotation
 * whose grand total was supplied by a client would let either party agree to
 * one number and be charged another.
 *
 * -------------------------------------------------------------------------
 * ACCEPTANCE
 * -------------------------------------------------------------------------
 * One conditional update decides the winner, in the database:
 *
 *   updateOne({ _id, status: { $in: LIVE }, acceptedVersion: null }, { $set: {...} })
 *
 * `matchedCount === 0` means somebody else got there first. Everything that
 * follows — order creation, stock reservation, RFQ closure — happens in the
 * same transaction, so a failure anywhere rolls the acceptance back with it.
 * The unique index on `Order.b2b.quotation` sits underneath as a structural
 * backstop.
 */

/* ========================================================================== *
 * State machine
 * ========================================================================== */

export const quotationStateMachine = createStateMachine('Quotation', {
  [QUOTE_STATUS.DRAFT]: [QUOTE_STATUS.SUBMITTED, QUOTE_STATUS.WITHDRAWN],
  [QUOTE_STATUS.SUBMITTED]: [
    QUOTE_STATUS.VIEWED,
    QUOTE_STATUS.NEGOTIATING,
    QUOTE_STATUS.REVISED,
    QUOTE_STATUS.ACCEPTED,
    QUOTE_STATUS.REJECTED,
    QUOTE_STATUS.WITHDRAWN,
    QUOTE_STATUS.EXPIRED,
  ],
  [QUOTE_STATUS.VIEWED]: [
    QUOTE_STATUS.NEGOTIATING,
    QUOTE_STATUS.REVISED,
    QUOTE_STATUS.ACCEPTED,
    QUOTE_STATUS.REJECTED,
    QUOTE_STATUS.WITHDRAWN,
    QUOTE_STATUS.EXPIRED,
  ],
  [QUOTE_STATUS.NEGOTIATING]: [
    QUOTE_STATUS.REVISED,
    QUOTE_STATUS.NEGOTIATING,
    QUOTE_STATUS.ACCEPTED,
    QUOTE_STATUS.REJECTED,
    QUOTE_STATUS.WITHDRAWN,
    QUOTE_STATUS.EXPIRED,
  ],
  [QUOTE_STATUS.REVISED]: [
    QUOTE_STATUS.NEGOTIATING,
    QUOTE_STATUS.REVISED,
    QUOTE_STATUS.ACCEPTED,
    QUOTE_STATUS.REJECTED,
    QUOTE_STATUS.WITHDRAWN,
    QUOTE_STATUS.EXPIRED,
  ],
  // Terminal. An accepted quotation is immutable — that is the whole contract.
  [QUOTE_STATUS.ACCEPTED]: [],
  [QUOTE_STATUS.REJECTED]: [],
  [QUOTE_STATUS.EXPIRED]: [],
  [QUOTE_STATUS.WITHDRAWN]: [],
});

/** States in which the buyer may accept, reject or counter. */
const LIVE = Object.freeze([
  QUOTE_STATUS.SUBMITTED,
  QUOTE_STATUS.VIEWED,
  QUOTE_STATUS.NEGOTIATING,
  QUOTE_STATUS.REVISED,
]);

/* ========================================================================== *
 * Helpers
 * ========================================================================== */

function generateQuotationNumber() {
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  return `QTN-${stamp}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function move(quotation, next, { by, byType = 'SYSTEM', note } = {}) {
  if (quotation.status === next) return;
  quotationStateMachine.assertTransition(quotation.status, next);
  quotation.status = next;
  quotation.statusHistory.push({
    status: next,
    at: new Date(),
    by: by ?? null,
    byType,
    note: note ?? null,
  });
}

function assertMutable(quotation) {
  if (Quotation.TERMINAL.includes(quotation.status)) {
    throw ApiError.conflict(
      `This quotation is ${quotation.status.toLowerCase()} and can no longer be changed.`,
    );
  }
}

/**
 * Price a proposed set of lines.
 *
 * The unit price comes from the proposal — this is a negotiation. Everything
 * else is derived here: the product identity and tax rate are read from the
 * catalogue, and subtotal, tax and grand total are computed in integer paise.
 * No total is ever accepted from a request.
 *
 * @param {object[]} lines  [{ productId, quantity, unitPrice, notes, rfqLine }]
 * @param {object}   context  { sellerId, deliveryTotal, discountTotal }
 */
async function priceVersionLines(lines, { sellerId, deliveryTotal = 0, discountTotal = 0 } = {}) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw ApiError.badRequest('A quotation needs at least one line');
  }

  const priced = [];

  for (const line of lines) {
    if (!mongoose.isValidObjectId(line.productId)) {
      throw ApiError.badRequest('A quotation line names an unknown product');
    }

    // eslint-disable-next-line no-await-in-loop
    const product = await Product.findById(line.productId);
    if (!product) throw ApiError.badRequest('A quotation line names an unknown product');

    // A seller cannot quote another seller's catalogue. Checked here rather
    // than only at the route, because this service is reachable from both
    // sides and the buyer's counter also passes through it.
    if (product.seller.toString() !== sellerId.toString()) {
      throw ApiError.badRequest('A quotation may only contain this supplier’s products');
    }

    if (!product.b2b) {
      throw ApiError.badRequest(`${product.name} is not configured for wholesale`);
    }

    assertMinor(line.unitPrice, 'unit price');
    if (line.unitPrice <= 0) throw ApiError.badRequest('A quoted unit price must be above zero');
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      throw ApiError.badRequest('A quoted quantity must be a positive whole number');
    }

    // Tax is a property of the product, not of the negotiation. A quotation
    // that could set its own tax rate would be an invoice nobody can audit.
    const taxRate = product.b2b.taxRateBasisPoints ?? 0;
    const lineSubtotal = line.unitPrice * line.quantity;
    const taxAmount = applyRate(lineSubtotal, taxRate);

    priced.push({
      product: product._id,
      rfqLine: line.rfqLine ?? null,
      name: product.name,
      sku: product.sku,
      image: product.media?.find((asset) => asset.kind === 'IMAGE')?.url ?? null,
      unit: product.b2b.moqUnit ?? null,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      lineSubtotal,
      taxRateBasisPoints: taxRate,
      taxAmount,
      lineTotal: addMoney(lineSubtotal, taxAmount),
      notes: line.notes ?? null,
    });
  }

  assertMinor(deliveryTotal, 'delivery total');
  assertMinor(discountTotal, 'discount total');

  const subtotal = addMoney(...priced.map((line) => line.lineSubtotal), 0);
  const taxTotal = addMoney(...priced.map((line) => line.taxAmount), 0);
  const grandTotal = addMoney(subtotal, taxTotal, deliveryTotal) - discountTotal;

  if (grandTotal <= 0) {
    throw ApiError.badRequest('A quotation cannot total zero or less');
  }

  [subtotal, taxTotal, deliveryTotal, discountTotal, grandTotal].forEach((value) =>
    assertMinor(value),
  );

  return {
    lines: priced,
    totals: { subtotal, taxTotal, deliveryTotal, discountTotal, grandTotal },
  };
}

function normaliseTerms(terms = {}) {
  return {
    validUntil: terms.validUntil ?? null,
    deliveryTerms: terms.deliveryTerms ?? null,
    deliveryDays: terms.deliveryDays ?? null,
    paymentTerms: terms.paymentTerms ?? null,
    advancePercentBasisPoints: terms.advancePercentBasisPoints ?? 0,
    packaging: terms.packaging ?? null,
    warranty: terms.warranty ?? null,
    notes: terms.notes ?? null,
  };
}

/**
 * Append one version.
 *
 * Takes the next number from `versionCount` and relies on the unique index
 * `{quotation, version}` to settle a race: two simultaneous counters both
 * computing "next = 3" cannot both be written, so one is rejected by the
 * database rather than silently overwriting the other's terms.
 */
async function appendVersion(quotation, { author, authorType, kind, lines, totals, terms, message, session }) {
  const version = quotation.versionCount + 1;

  const [created] = await QuotationVersion.create(
    [
      {
        quotation: quotation._id,
        version,
        previousVersion: quotation.currentVersion ?? null,
        author,
        authorType,
        kind,
        lines,
        totals,
        currency: quotation.currency,
        terms: normaliseTerms(terms),
        message: message ?? null,
      },
    ],
    session ? { session } : {},
  );

  quotation.currentVersion = created._id;
  quotation.versionCount = version;
  quotation.grandTotal = totals.grandTotal;
  quotation.validUntil = created.terms?.validUntil ?? quotation.validUntil;

  return created;
}

/* ========================================================================== *
 * Seller — create, submit, revise, withdraw
 * ========================================================================== */

/**
 * Open a quotation against an RFQ.
 *
 * Buyer and seller are taken from the RFQ. Nothing in the request names either,
 * so a seller cannot address a quotation to a buyer who never asked them.
 */
export async function createForRfq(rfqId, sellerId, input, { actorId, req } = {}) {
  const rfq = await rfqService.getForSeller(rfqId, sellerId);

  // Checked again here, independently of the read above: a quotation against a
  // request the buyer never sent must be impossible whoever calls this.
  if (rfq.status === RFQ_STATUS.DRAFT) throw ApiError.notFound('RFQ not found');

  if (rfqService.isTerminal(rfq)) {
    throw ApiError.conflict(`This RFQ is ${rfq.status.toLowerCase()} and cannot be quoted.`);
  }

  const { lines, terms = {}, message, deliveryTotal = 0, discountTotal = 0, submit = false } = input;

  const { lines: pricedLines, totals } = await priceVersionLines(lines, {
    sellerId,
    deliveryTotal,
    discountTotal,
  });

  const quotation = new Quotation({
    quotationNumber: generateQuotationNumber(),
    rfq: rfq._id,
    buyer: rfq.buyer,
    seller: sellerId,
    status: QUOTE_STATUS.DRAFT,
    statusHistory: [{ status: QUOTE_STATUS.DRAFT, by: actorId, byType: 'SELLER', note: 'Draft created' }],
  });

  await quotation.save();

  await appendVersion(quotation, {
    author: actorId,
    authorType: QUOTE_AUTHOR.SELLER,
    kind: QUOTE_VERSION_KIND.QUOTE,
    lines: pricedLines,
    totals,
    terms,
    message,
  });

  await quotation.save();

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.QUOTE_CREATED,
    resourceType: 'Quotation',
    resourceId: quotation._id,
    message: `Quotation ${quotation.quotationNumber} drafted for ${rfq.rfqNumber}`,
  }).catch(() => {});

  if (submit) return submitQuotation(quotation._id, sellerId, { actorId, req });

  return quotation;
}

/** Send a DRAFT to the buyer. Idempotent. */
export async function submitQuotation(quotationId, sellerId, { actorId, req } = {}) {
  const quotation = await getForSeller(quotationId, sellerId);

  if (quotation.status !== QUOTE_STATUS.DRAFT) {
    if (quotation.submittedAt) return quotation;
    throw ApiError.conflict(`A quotation that is ${quotation.status} cannot be submitted.`);
  }

  if (!quotation.currentVersion) {
    throw ApiError.badRequest('This quotation has no terms to send.');
  }

  await withTransaction(async (session) => {
    // Re-read INSIDE the session. `withTransaction` retries its callback on a
    // transient write conflict, and a document loaded outside has had its
    // modified paths cleared by the first, aborted save — the retry would then
    // save nothing and commit an empty transaction, leaving this quotation
    // DRAFT while the response said SUBMITTED. Loading here makes the callback
    // safe to run more than once, which is what withTransaction requires.
    const fresh = await Quotation.findById(quotation._id).session(session);
    if (!fresh || fresh.status !== QUOTE_STATUS.DRAFT) return;

    move(fresh, QUOTE_STATUS.SUBMITTED, { by: actorId, byType: 'SELLER', note: 'Sent to buyer' });
    fresh.submittedAt = new Date();
    await fresh.save({ session });

    await rfqService.applyQuotationEvent(fresh.rfq, 'QUOTED', {
      session,
      actorId,
      note: `Quotation ${fresh.quotationNumber} received`,
    });
    await rfqService.incrementQuotationCount(fresh.rfq, { session });
  }, { label: 'quotation.submit' });

  // The caller gets the committed state, not the in-memory copy.
  Object.assign(quotation, await Quotation.findById(quotation._id));

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.QUOTE_SUBMITTED,
    resourceType: 'Quotation',
    resourceId: quotation._id,
    message: `Quotation ${quotation.quotationNumber} submitted`,
    after: { grandTotal: quotation.grandTotal },
  }).catch(() => {});

  // After the commit. The buyer has a quotation to consider.
  await emit(DOMAIN_EVENTS.QUOTATION_SUBMITTED, { quotationId: quotation._id });

  return quotation;
}

/**
 * Seller revises, counters, or issues a final.
 *
 * A DRAFT revision replaces nothing — it appends version 2 and the draft is
 * still a draft. A revision of a SUBMITTED quotation appends a version and
 * moves the thread to REVISED, so the buyer sees that the terms changed rather
 * than finding different numbers under the same heading.
 */
export async function reviseQuotation(
  quotationId,
  sellerId,
  input,
  { actorId, req, final = false, agreed = false } = {},
) {
  const quotation = await getForSeller(quotationId, sellerId);
  assertMutable(quotation);

  if (quotation.finalisedAt) {
    throw ApiError.conflict('A final offer has been issued. It cannot be revised.');
  }

  const { lines, terms = {}, message, deliveryTotal = 0, discountTotal = 0 } = input;

  const { lines: pricedLines, totals } = await priceVersionLines(lines, {
    sellerId,
    deliveryTotal,
    discountTotal,
  });

  const wasDraft = quotation.status === QUOTE_STATUS.DRAFT;

  await appendVersion(quotation, {
    author: actorId,
    authorType: QUOTE_AUTHOR.SELLER,
    kind: final ? QUOTE_VERSION_KIND.FINAL : QUOTE_VERSION_KIND.COUNTER,
    lines: pricedLines,
    totals,
    terms,
    message,
  });

  if (final) quotation.finalisedAt = new Date();

  if (!wasDraft) {
    move(quotation, QUOTE_STATUS.REVISED, {
      by: actorId,
      byType: 'SELLER',
      note: final ? 'Final offer issued' : 'Terms revised',
    });
  }

  await quotation.save();

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: final ? AUDIT_ACTIONS.NEGOTIATION_FINALISED : AUDIT_ACTIONS.QUOTE_REVISED,
    resourceType: 'Quotation',
    resourceId: quotation._id,
    message: agreed
      ? `Quotation ${quotation.quotationNumber} v${quotation.versionCount}: buyer's counter-offer accepted`
      : `Quotation ${quotation.quotationNumber} v${quotation.versionCount} ${final ? 'finalised' : 'revised'}`,
    after: { version: quotation.versionCount, grandTotal: totals.grandTotal },
  }).catch(() => {});

  await emit(agreed ? DOMAIN_EVENTS.QUOTATION_COUNTER_ACCEPTED : DOMAIN_EVENTS.QUOTATION_REVISED, {
    quotationId: quotation._id,
  });

  return quotation;
}

/**
 * The supplier agrees to the buyer's counter-offer.
 *
 * NOT an acceptance in the order-creating sense — only the buyer accepts, because
 * accepting creates the order against the buyer's delivery address and reserves
 * stock in their name. What the supplier does here is make the buyer's terms
 * their own: a SELLER version with exactly the buyer's lines, issued as a FINAL
 * so it cannot be countered again. The buyer's next step is to accept it.
 *
 * Built on `reviseQuotation`, so the prices are re-validated and re-totalled by
 * the same code as any other version, and the chain stays one chain.
 *
 * The commercial terms the buyer did not touch — lead time, payment terms,
 * packaging — are the supplier's last ones, carried forward; a validity date
 * that has already passed is dropped rather than carried into a fresh offer.
 */
export async function acceptCounterAsSeller(quotationId, sellerId, { actorId, message, req } = {}) {
  const quotation = await getForSeller(quotationId, sellerId);
  assertMutable(quotation);

  if (!LIVE.includes(quotation.status)) {
    throw ApiError.conflict(`A quotation that is ${quotation.status} cannot be negotiated.`);
  }

  const counter = quotation.currentVersion
    ? await QuotationVersion.findById(quotation.currentVersion)
    : null;
  if (!counter || counter.authorType !== QUOTE_AUTHOR.BUYER) {
    throw ApiError.conflict('There is no counter-offer from the buyer to accept.');
  }

  const lastOwn = await QuotationVersion.findOne({
    quotation: quotation._id,
    authorType: QUOTE_AUTHOR.SELLER,
  }).sort({ version: -1 });

  const pick = (key) => counter.terms?.[key] ?? lastOwn?.terms?.[key] ?? undefined;
  const validUntil = pick('validUntil');
  const terms = {
    validUntil: validUntil && validUntil > new Date() ? validUntil : undefined,
    deliveryTerms: pick('deliveryTerms'),
    deliveryDays: pick('deliveryDays'),
    paymentTerms: pick('paymentTerms'),
    advancePercentBasisPoints: pick('advancePercentBasisPoints'),
    packaging: pick('packaging'),
    warranty: pick('warranty'),
    notes: pick('notes'),
  };

  return reviseQuotation(
    quotationId,
    sellerId,
    {
      lines: counter.lines.map((line) => ({
        productId: line.product.toString(),
        rfqLine: line.rfqLine ?? undefined,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        notes: line.notes ?? undefined,
      })),
      terms,
      message: message || 'Accepted your counter-offer.',
      deliveryTotal: counter.totals.deliveryTotal ?? 0,
      discountTotal: counter.totals.discountTotal ?? 0,
    },
    { actorId, req, final: true, agreed: true },
  );
}

/**
 * The supplier declines to continue.
 *
 * Ends the negotiation on BOTH records, in one transaction: the quotation is
 * withdrawn and the RFQ is closed as declined. Withdrawing alone would leave the
 * request open with nothing on the table and the buyer waiting for an answer
 * that is never coming.
 */
export async function declineAsSeller(quotationId, sellerId, { reason, actorId, req } = {}) {
  const quotation = await getForSeller(quotationId, sellerId);
  assertMutable(quotation);

  const note = reason || 'Supplier declined to continue';

  await withTransaction(async (session) => {
    // Re-read inside the session — see the note in `submitQuotation`.
    const fresh = await Quotation.findById(quotation._id).session(session);
    if (!fresh || Quotation.TERMINAL.includes(fresh.status)) return;

    move(fresh, QUOTE_STATUS.WITHDRAWN, { by: actorId, byType: 'SELLER', note });
    fresh.withdrawnAt = new Date();
    await fresh.save({ session });

    await rfqService.applyQuotationEvent(fresh.rfq, 'DECLINED', { session, actorId, note });
  }, { label: 'quotation.decline' });

  Object.assign(quotation, await Quotation.findById(quotation._id));

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.QUOTE_WITHDRAWN,
    resourceType: 'Quotation',
    resourceId: quotation._id,
    message: `Quotation ${quotation.quotationNumber} declined by supplier`,
    after: { reason: reason ?? null },
  }).catch(() => {});

  // The buyer is told the request is closed, exactly as for a request the
  // supplier declined before quoting.
  await emit(DOMAIN_EVENTS.RFQ_REJECTED, { rfqId: quotation.rfq, reason });

  return quotation;
}

/** Seller pulls the quotation. Terminal. */
export async function withdrawQuotation(quotationId, sellerId, { reason, actorId, req } = {}) {
  const quotation = await getForSeller(quotationId, sellerId);

  if (quotation.status === QUOTE_STATUS.WITHDRAWN) return quotation;
  assertMutable(quotation);

  move(quotation, QUOTE_STATUS.WITHDRAWN, {
    by: actorId,
    byType: 'SELLER',
    note: reason ?? 'Withdrawn by supplier',
  });
  quotation.withdrawnAt = new Date();
  await quotation.save();

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.QUOTE_WITHDRAWN,
    resourceType: 'Quotation',
    resourceId: quotation._id,
    message: `Quotation ${quotation.quotationNumber} withdrawn`,
  }).catch(() => {});

  return quotation;
}

/* ========================================================================== *
 * Buyer — counter, reject, accept
 * ========================================================================== */

/**
 * Buyer counter-offer.
 *
 * Appends a version authored by the BUYER. It proposes terms; it does not set
 * them — only the seller can accept a buyer's counter, by revising to match or
 * by the buyer then accepting a seller version.
 *
 * Refused after a FINAL: "final" has to mean something or it is decoration.
 */
export async function counterAsBuyer(quotationId, buyerId, input, { req } = {}) {
  const quotation = await getForBuyer(quotationId, buyerId);
  assertMutable(quotation);
  await assertApprovedBuyer(buyerId);

  if (quotation.finalisedAt) {
    throw ApiError.conflict(
      'The supplier has issued a final offer. You can accept or reject it, but not counter.',
    );
  }
  if (!LIVE.includes(quotation.status)) {
    throw ApiError.conflict(`A quotation that is ${quotation.status} cannot be negotiated.`);
  }

  const { lines, terms = {}, message, deliveryTotal = 0, discountTotal = 0 } = input;

  const { lines: pricedLines, totals } = await priceVersionLines(lines, {
    sellerId: quotation.seller,
    deliveryTotal,
    discountTotal,
  });

  await appendVersion(quotation, {
    author: buyerId,
    authorType: QUOTE_AUTHOR.BUYER,
    kind: QUOTE_VERSION_KIND.COUNTER,
    lines: pricedLines,
    totals,
    terms,
    message,
  });

  move(quotation, QUOTE_STATUS.NEGOTIATING, {
    by: buyerId,
    byType: 'BUYER',
    note: 'Buyer counter-offer',
  });

  await quotation.save();

  await rfqService
    .applyQuotationEvent(quotation.rfq, 'NEGOTIATING', { actorId: buyerId, note: 'Counter-offer sent' })
    .catch(() => {});

  await recordAudit({
    req,
    actor: buyerId,
    action: AUDIT_ACTIONS.NEGOTIATION_COUNTERED,
    resourceType: 'Quotation',
    resourceId: quotation._id,
    message: `Buyer countered ${quotation.quotationNumber} at v${quotation.versionCount}`,
    after: { version: quotation.versionCount, grandTotal: totals.grandTotal },
  }).catch(() => {});

  // The supplier is now the one to move, and has to be told so.
  await emit(DOMAIN_EVENTS.QUOTATION_COUNTERED, { quotationId: quotation._id });

  return quotation;
}

/** Buyer declines. Terminal, and the RFQ is marked LOST. */
export async function rejectAsBuyer(quotationId, buyerId, { reason, req } = {}) {
  const quotation = await getForBuyer(quotationId, buyerId);

  if (quotation.status === QUOTE_STATUS.REJECTED) return quotation;
  assertMutable(quotation);

  await withTransaction(async (session) => {
    // Re-read inside the session — see the note in `submitQuotation`.
    const fresh = await Quotation.findById(quotation._id).session(session);
    if (!fresh || Quotation.TERMINAL.includes(fresh.status)) return;

    move(fresh, QUOTE_STATUS.REJECTED, {
      by: buyerId,
      byType: 'BUYER',
      note: reason ?? 'Declined by buyer',
    });
    fresh.rejectedAt = new Date();
    fresh.rejectionReason = reason ?? null;
    await fresh.save({ session });

    await rfqService.applyQuotationEvent(fresh.rfq, 'LOST', {
      session,
      actorId: buyerId,
      note: 'Quotation declined',
    });
  }, { label: 'quotation.reject' });

  Object.assign(quotation, await Quotation.findById(quotation._id));

  await recordAudit({
    req,
    actor: buyerId,
    action: AUDIT_ACTIONS.QUOTE_REJECTED,
    resourceType: 'Quotation',
    resourceId: quotation._id,
    message: `Quotation ${quotation.quotationNumber} rejected`,
    after: { reason: reason ?? null },
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.QUOTATION_REJECTED, { quotationId: quotation._id, reason });

  return quotation;
}

/**
 * ACCEPT — the single most important function in Phase F.
 *
 * One transaction does all of it:
 *
 *   1. A CONDITIONAL update claims the acceptance. `matchedCount === 0` means
 *      somebody else won; the loser reads the winner's result instead of
 *      erroring, so a double-clicked "Accept" is idempotent rather than scary.
 *   2. The agreed version is snapshotted onto a new Order (channel B2B).
 *   3. Stock is reserved through inventoryService, in the same session.
 *   4. The RFQ closes as WON.
 *
 * If step 3 finds a short line, the whole thing rolls back — including the
 * acceptance — and the buyer is told the supplier cannot fill the order. That
 * is better than an accepted quotation nobody can deliver.
 *
 * @param {string} quotationId
 * @param {string} buyerId
 * @param {object} options
 * @param {string} options.shippingAddressId  the buyer's delivery address
 */
export async function acceptAsBuyer(quotationId, buyerId, { shippingAddressId, billingAddressId, req } = {}) {
  const quotation = await getForBuyer(quotationId, buyerId);

  // Already accepted: return the existing outcome. This is the idempotent path
  // for a retried request, a double click, or a browser replaying on reconnect.
  if (quotation.status === QUOTE_STATUS.ACCEPTED) {
    return { quotation, orderId: quotation.order?.toString() ?? null, alreadyAccepted: true };
  }

  // Phase 3: accepting creates a wholesale order — approved business buyers only.
  await assertApprovedBuyer(buyerId);

  assertMutable(quotation);

  if (!LIVE.includes(quotation.status)) {
    throw ApiError.conflict(`A quotation that is ${quotation.status} cannot be accepted.`);
  }
  if (!quotation.currentVersion) {
    throw ApiError.conflict('This quotation has no terms to accept.');
  }

  // A buyer accepts the terms currently on the table. If the seller's last move
  // was to counter, that is what gets accepted; if the buyer's own counter is
  // current, there is nothing for them to accept — the seller has not agreed.
  const version = await QuotationVersion.findById(quotation.currentVersion);
  if (!version) throw ApiError.internal('The quotation version is missing');

  if (version.authorType === QUOTE_AUTHOR.BUYER) {
    throw ApiError.conflict(
      'Your own counter-offer is the latest. Wait for the supplier to respond before accepting.',
    );
  }

  if (version.terms?.validUntil && version.terms.validUntil < new Date()) {
    throw ApiError.conflict('This quotation has expired. Ask the supplier for fresh terms.');
  }

  // Accepting creates a new order. A supplier whose annual platform fee has
  // lapsed past its grace period cannot take one (always passes while the
  // `vendorPlatformFee` switch is off).
  if (await isSellerFeeLapsed(quotation.seller)) {
    throw ApiError.conflict('This supplier is not accepting new orders right now.', {
      code: 'SELLER_FEE_LAPSED',
    });
  }

  const result = await withTransaction(async (session) => {
    // --- 1. Claim the acceptance, atomically -----------------------------
    const claim = await Quotation.updateOne(
      { _id: quotation._id, status: { $in: LIVE }, acceptedVersion: null, order: null },
      {
        $set: {
          status: QUOTE_STATUS.ACCEPTED,
          acceptedVersion: version._id,
          acceptedAt: new Date(),
          acceptedBy: buyerId,
        },
        $push: {
          statusHistory: {
            status: QUOTE_STATUS.ACCEPTED,
            at: new Date(),
            by: buyerId,
            byType: 'BUYER',
            note: `Accepted at v${version.version}`,
          },
        },
      },
      { session },
    );

    if (claim.matchedCount === 0) {
      // Someone else claimed it between our read and this write.
      return { claimed: false };
    }

    // --- 2 and 3. Order plus reservation, same session -------------------
    const order = await orderService.createFromQuotation(
      { quotation, version, buyerId, shippingAddressId, billingAddressId },
      { session },
    );

    await Quotation.updateOne(
      { _id: quotation._id },
      { $set: { order: order._id, convertedAt: new Date() } },
      { session },
    );

    // --- 4. Close the RFQ ------------------------------------------------
    await rfqService.applyQuotationEvent(quotation.rfq, 'WON', {
      session,
      actorId: buyerId,
      note: `Converted to order ${order.orderNumber}`,
    });

    return { claimed: true, orderId: order._id.toString(), orderNumber: order.orderNumber };
  }, { label: 'quotation.accept' });

  const fresh = await Quotation.findById(quotationId);

  if (!result.claimed) {
    // The loser of the race. Report the winner's outcome rather than an error:
    // from the buyer's point of view their acceptance succeeded, once.
    return { quotation: fresh, orderId: fresh.order?.toString() ?? null, alreadyAccepted: true };
  }

  await recordAudit({
    req,
    actor: buyerId,
    action: AUDIT_ACTIONS.QUOTE_ACCEPTED,
    resourceType: 'Quotation',
    resourceId: quotation._id,
    message: `Quotation ${quotation.quotationNumber} accepted at v${version.version}`,
    after: { version: version.version, grandTotal: version.totals.grandTotal, orderId: result.orderId },
  }).catch(() => {});

  await recordAudit({
    req,
    actor: buyerId,
    action: AUDIT_ACTIONS.QUOTE_CONVERTED_TO_ORDER,
    resourceType: 'Order',
    resourceId: result.orderId,
    message: `Order ${result.orderNumber} created from ${quotation.quotationNumber}`,
  }).catch(() => {});

  /**
   * After the commit, and only for the caller that WON the claim. The loser
   * returned above without emitting, so an accepted quotation notifies its
   * supplier exactly once however many times the button was pressed.
   */
  await emit(DOMAIN_EVENTS.QUOTATION_ACCEPTED, {
    quotationId: quotation._id,
    orderId: result.orderId,
  });

  return { quotation: fresh, orderId: result.orderId, alreadyAccepted: false };
}

/** Buyer opened it. Silent no-op when it has already moved on. */
export async function markViewedByBuyer(quotationId, buyerId) {
  const quotation = await getForBuyer(quotationId, buyerId);

  if (quotation.status === QUOTE_STATUS.SUBMITTED) {
    move(quotation, QUOTE_STATUS.VIEWED, { by: buyerId, byType: 'BUYER', note: 'Opened by buyer' });
    await quotation.save();
  }

  return quotation;
}

/* ========================================================================== *
 * Reads — scoped
 * ========================================================================== */

export async function getForBuyer(quotationId, buyerId) {
  if (!mongoose.isValidObjectId(quotationId)) throw ApiError.notFound('Quotation not found');
  const quotation = await Quotation.findOne({ _id: quotationId, buyer: buyerId });
  if (!quotation) throw ApiError.notFound('Quotation not found');

  // A buyer must never see a supplier's unsent draft.
  if (quotation.status === QUOTE_STATUS.DRAFT) throw ApiError.notFound('Quotation not found');

  return quotation;
}

export async function getForSeller(quotationId, sellerId) {
  const seller = assertTenantId(sellerId, 'quotation.getForSeller');
  if (!mongoose.isValidObjectId(quotationId)) throw ApiError.notFound('Quotation not found');
  const quotation = await Quotation.findOne({ _id: quotationId, seller });
  if (!quotation) throw ApiError.notFound('Quotation not found');
  return quotation;
}

/** The full negotiation history, oldest first. Scoped by the caller's read. */
export async function listVersions(quotationId) {
  const versions = await QuotationVersion.find({ quotation: quotationId }).sort({ version: 1 });
  return versions;
}

export async function listForBuyer(buyerId, { page = 1, limit = 20, status, rfqId } = {}) {
  const filter = { buyer: buyerId, status: { $ne: QUOTE_STATUS.DRAFT } };
  if (status) filter.status = status;
  if (rfqId && mongoose.isValidObjectId(rfqId)) filter.rfq = rfqId;
  return paginate(filter, { page, limit });
}

export async function listForSeller(sellerId, { page = 1, limit = 20, status, rfqId } = {}) {
  const filter = { seller: assertTenantId(sellerId, 'quotation.listForSeller') };
  if (status) filter.status = status;
  if (rfqId && mongoose.isValidObjectId(rfqId)) filter.rfq = rfqId;
  return paginate(filter, { page, limit });
}

async function paginate(filter, { page, limit }) {
  const [items, total] = await Promise.all([
    Quotation.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Quotation.countDocuments(filter),
  ]);
  return { items, total, page, limit };
}

/**
 * The compare view: every live quotation against one RFQ, with its current
 * terms resolved so a buyer can put them side by side without N round trips.
 */
export async function compareForRfq(rfqId, buyerId) {
  const rfq = await RFQ.findOne({ _id: rfqId, buyer: buyerId });
  if (!rfq) throw ApiError.notFound('RFQ not found');

  const quotations = await Quotation.find({
    rfq: rfqId,
    buyer: buyerId,
    status: { $ne: QUOTE_STATUS.DRAFT },
  }).sort({ createdAt: 1 });

  const versionIds = quotations.map((q) => q.currentVersion).filter(Boolean);
  const versions = await QuotationVersion.find({ _id: { $in: versionIds } });
  const byId = new Map(versions.map((version) => [version._id.toString(), version]));

  return {
    rfq,
    entries: quotations.map((quotation) => ({
      quotation,
      currentVersion: byId.get(quotation.currentVersion?.toString()) ?? null,
    })),
  };
}

/* ========================================================================== *
 * Maintenance
 * ========================================================================== */

/** How Mongoose reports a conditional save whose condition no longer holds. */
const STALE_WRITE = Object.freeze(['DocumentNotFoundError', 'VersionError']);

/**
 * Retire quotations whose validity has lapsed.
 *
 * Called on a timer (`maintenance/b2bExpiry.js`). The save is CONDITIONAL on
 * the status that was read: a quotation the buyer accepted, or that another
 * instance expired, between the read and the write is left exactly as it is —
 * an acceptance must never be overwritten by a sweep that read a moment earlier.
 *
 * `now` is a parameter so a test can move the clock instead of waiting.
 */
export async function expireLapsed({ limit = 100, now = new Date() } = {}) {
  const lapsed = await Quotation.find({
    status: { $in: LIVE },
    validUntil: { $ne: null, $lt: now },
  }).limit(limit);

  let expired = 0;
  for (const quotation of lapsed) {
    quotation.$where = { status: quotation.status };
    move(quotation, QUOTE_STATUS.EXPIRED, { note: 'Validity lapsed' });
    try {
      // eslint-disable-next-line no-await-in-loop
      await quotation.save();
    } catch (error) {
      // Somebody else moved it first — the status no longer matches, which
      // Mongoose reports as one of these two. Theirs is the transition that
      // happened; this one is dropped, and the rest of the batch carries on.
      if (STALE_WRITE.includes(error?.name)) continue;
      throw error;
    }
    expired += 1;
    // eslint-disable-next-line no-await-in-loop
    await emit(DOMAIN_EVENTS.QUOTATION_EXPIRED, { quotationId: quotation._id });
  }

  return { expired, examined: lapsed.length };
}

/** Every quotation, for platform oversight (Phase J). Read only — see rfq.service.js. */
export async function listForAdmin({ page = 1, limit = 20, status, sellerId, buyerId } = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (sellerId && mongoose.isValidObjectId(sellerId)) filter.seller = sellerId;
  if (buyerId && mongoose.isValidObjectId(buyerId)) filter.buyer = buyerId;

  const [items, total] = await Promise.all([
    Quotation.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Quotation.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

export const quotationService = Object.freeze({
  createForRfq,
  submitQuotation,
  reviseQuotation,
  withdrawQuotation,
  acceptCounterAsSeller,
  declineAsSeller,
  counterAsBuyer,
  rejectAsBuyer,
  acceptAsBuyer,
  markViewedByBuyer,
  getForBuyer,
  getForSeller,
  listVersions,
  listForBuyer,
  listForSeller,
  listForAdmin,
  compareForRfq,
  expireLapsed,
  quotationStateMachine,
  LIVE,
});

export default quotationService;
