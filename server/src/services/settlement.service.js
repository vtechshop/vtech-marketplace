import mongoose from 'mongoose';
import SettlementLedgerEntry from '../models/SettlementLedgerEntry.js';
import SellerBalance from '../models/SellerBalance.js';
import Order from '../models/Order.js';
import Payment from '../models/Payment.js';
import Commission from '../models/Commission.js';
import ReplacementRequest from '../models/ReplacementRequest.js';
import logger from '../config/logger.js';
import ApiError from '../utils/ApiError.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import { withTransaction } from '../utils/withTransaction.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import platformSettingsService from './platformSettings.service.js';
import { allocate, applyRate, assertMinor } from '../utils/money.js';
import { isRetailOrder } from '../domain/replacementWindow.js';
import {
  HOLD_REASON_ORDER,
  effectiveReleaseAt,
  holdStatus,
  releaseBlocked,
} from '../domain/sellerEarningsRelease.js';
import {
  COMMISSION_STATUS,
  LEDGER_DIRECTION,
  LEDGER_ENTRY_TYPE,
  LEDGER_STATE,
  ORDER_STATUS,
  PAYEE_TYPE,
  PAYMENT_METHOD,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  SETTLEMENT — turning completed orders into money a seller can collect.
 * ==========================================================================
 *
 * WHAT THIS SERVICE IS RESPONSIBLE FOR, AND WHAT IT IS NOT
 * --------------------------------------------------------
 * Payment (Phase E) decides whether the CUSTOMER paid. This decides how that
 * captured money is ALLOCATED between the platform and the seller. The two are
 * deliberately separate: there is exactly one payment system in this codebase
 * and this is not a second one. Nothing here touches a `Payment` document.
 *
 * -------------------------------------------------------------------------
 * EVERY FIGURE COMES FROM THE ORDER'S OWN SNAPSHOT
 * -------------------------------------------------------------------------
 * `recordEarningsForOrder` reads `order.items[].lineSubtotal` and nothing else.
 * It never loads a Product, never asks what something costs today, and never
 * recomputes a price.
 *
 * That is not a performance choice. A seller who raises their price next week
 * must not retroactively earn more from last week's order, and a product that
 * is deleted must not make a historical settlement uncomputable. The order
 * snapshot is the contract that was struck; settlement reads the contract.
 *
 * -------------------------------------------------------------------------
 * THE ARITHMETIC, STATED ONCE
 * -------------------------------------------------------------------------
 * Per seller, per order:
 *
 *   gross        = Σ lineSubtotal of that seller's lines        (goods, ex-tax)
 *   discount     = that seller's share of any order-level discount
 *   feeBase      = gross − discount
 *   platformFee  = roundHalfUp(feeBase × feeBasisPoints / 10000)
 *   sellerNet    = feeBase − platformFee
 *
 * All integer paise, all `applyRate` (HALF_UP), never a float.
 *
 * WHAT IS DELIBERATELY EXCLUDED, AND WHY
 * --------------------------------------
 *   TAX. `taxAmount` is collected from the customer and remitted onward; the
 *   marketplace never keeps it and the seller is not credited it. This matches
 *   what `commission.service.js` already does for affiliate commission, so the
 *   two money systems agree on what "revenue" means. GST remittance mechanics
 *   are not modelled by this project — a stated limitation, not an oversight —
 *   and the figure is carried on the entry's metadata so a later phase can
 *   account for it without re-deriving history.
 *
 *   DELIVERY. Pays a courier, not a seller.
 *
 * ORDER-LEVEL DISCOUNT: AN EXPLICIT ASSUMPTION
 * --------------------------------------------
 * The order snapshot records `totals.discountTotal` but does NOT record who
 * funded it — there is no promotions domain yet. This service allocates it
 * across sellers in proportion to their gross, using `allocate()` so the parts
 * sum exactly to the whole.
 *
 * The alternative — treating every discount as platform-funded — would let
 * `Σ sellerNet` exceed what the customer actually paid for merchandise, which
 * means the marketplace pays out money it never collected. Between an
 * assumption that can be corrected and an invariant that cannot, this takes the
 * assumption. When a promotions domain defines funding, the split belongs on
 * the order line and this function reads it from there instead.
 *
 * -------------------------------------------------------------------------
 * IDEMPOTENT AND DERIVABLE — BOTH, NOT EITHER
 * -------------------------------------------------------------------------
 * Every function here is safe to call repeatedly AND reconstructible from the
 * order alone. That is what makes them usable as event handlers and as recovery
 * sweeps at the same time, which matters because the event bus is explicitly
 * allowed to lose events (see `domain/orderEvents.js`). An event bus without
 * that property is a bus that silently loses money.
 *
 * Idempotency is enforced by the DATABASE — a unique `referenceKey` — not by an
 * `if (!existing)` that two concurrent callers would both pass.
 */

/* ========================================================================== *
 * Reference keys — the idempotency contract
 * ========================================================================== */

/**
 * Deterministic keys, derived from the source event's identity.
 *
 * Never from a clock, a counter or a random value: the whole point is that a
 * replay computes the same string and collides.
 *
 * The reversal key carries the order's CUMULATIVE REFUNDED TOTAL, which is what
 * makes partial refunds work. A repeated `order.refunded` for the same total
 * produces the same key and is refused; a genuinely new partial refund has a
 * larger cumulative total, so a new key, so a new entry.
 */
export const referenceKeys = Object.freeze({
  earning: (orderId, sellerId) => `settlement:order:${orderId}:seller:${sellerId}:earning`,
  fee: (orderId, sellerId) => `settlement:order:${orderId}:seller:${sellerId}:fee`,
  reversal: (orderId, sellerId, refundedTotal) =>
    `settlement:order:${orderId}:seller:${sellerId}:reversal:${refundedTotal}`,
  feeReversal: (orderId, sellerId, refundedTotal) =>
    `settlement:order:${orderId}:seller:${sellerId}:fee-reversal:${refundedTotal}`,
  affiliateDeduction: (orderId, sellerId) => `settlement:order:${orderId}:seller:${sellerId}:affiliate`,
  affiliateReversal: (orderId, sellerId, refundedTotal) =>
    `settlement:order:${orderId}:seller:${sellerId}:affiliate-reversal:${refundedTotal}`,
  /**
   * One debit per billable ad event, anchored on the SAME identity the ad
   * domain already treats as unique: `AdEvent`'s `{campaign, eventId}`, where
   * `eventId` is derived server-side from the signed placement. Re-deriving it
   * here rather than inventing a second idempotency key means a replay that the
   * ad side refuses cannot get past this one either.
   */
  adSpend: (campaignId, eventId) => `settlement:campaign:${campaignId}:ad-event:${eventId}`,
});

/** MongoDB's duplicate-key error. The expected outcome of a replay, not a fault. */
const DUPLICATE_KEY = 11000;

function isDuplicateKey(error) {
  return error?.code === DUPLICATE_KEY || error?.cause?.code === DUPLICATE_KEY;
}

/* ========================================================================== *
 * The arithmetic
 * ========================================================================== */

/**
 * Split one order into per-seller settlement figures.
 *
 * PURE. No database, no clock, no configuration lookup — the fee rate is passed
 * in. That makes it independently testable, which K12 requires and which is
 * the only practical way to be confident about money arithmetic.
 *
 * @param {object} order            a hydrated Order document or plain object
 * @param {number} feeBasisPoints   integer basis points, e.g. 1000 = 10%
 * @returns {Array<{sellerId, gross, discountShare, feeBase, platformFee, net, tax, quantity}>}
 */
export function computeSellerShares(order, feeBasisPoints) {
  if (!Number.isInteger(feeBasisPoints) || feeBasisPoints < 0 || feeBasisPoints > 10_000) {
    throw new TypeError(`feeBasisPoints must be integer basis points, received: ${feeBasisPoints}`);
  }

  // Group the order's lines by seller, summing from the SNAPSHOT.
  const bySeller = new Map();

  for (const item of order.items ?? []) {
    const sellerId = item.seller?.toString?.() ?? String(item.seller);
    const current = bySeller.get(sellerId) ?? { sellerId, gross: 0, tax: 0, quantity: 0 };

    current.gross += item.lineSubtotal;
    current.tax += item.taxAmount ?? 0;
    current.quantity += item.quantity;

    bySeller.set(sellerId, current);
  }

  const shares = [...bySeller.values()];
  if (shares.length === 0) return [];

  /**
   * Allocate the order-level discount by gross weight.
   *
   * `allocate()` distributes the remainder one paise at a time so the parts sum
   * EXACTLY to the discount. Rounding each share independently would lose or
   * invent paise, and a settlement breakdown that does not reconcile against
   * its own total is one nobody can audit.
   */
  const discountTotal = order.totals?.discountTotal ?? 0;
  const grossWeights = shares.map((share) => share.gross);
  const totalGross = grossWeights.reduce((sum, value) => sum + value, 0);

  const discountShares =
    discountTotal > 0 && totalGross > 0
      ? allocate(discountTotal, grossWeights)
      : shares.map(() => 0);

  return shares.map((share, index) => {
    const discountShare = Math.min(discountShares[index], share.gross);
    const feeBase = share.gross - discountShare;
    const platformFee = applyRate(feeBase, feeBasisPoints);

    return {
      ...share,
      discountShare,
      feeBase,
      platformFee,
      net: feeBase - platformFee,
      feeBasisPoints,
    };
  });
}

/**
 * Attach each seller's share of the order's affiliate commission to its share.
 *
 * The commission is the one locked when the order was paid (commission
 * service: it is never recomputed from today's rate or attribution). It is
 * funded by the order's sellers, divided by goods with `allocate()` so the
 * parts sum exactly to it. A cancelled commission (the sale was undone before
 * it was earned) is nothing to deduct.
 *
 * A commission missing at this point means its `order.paid` event was lost;
 * the commission service's own idempotent entry point is asked to create it
 * first, from the payment's locked figure.
 */
async function withAffiliateDeductions(order, shares) {
  let commission = await Commission.findOne({ order: order._id });
  if (!commission) {
    const { default: commissionService } = await import('./commission.service.js');
    await commissionService.ensureForOrder(order._id).catch((error) => {
      logger.warn('Commission could not be ensured before settlement', {
        orderId: String(order._id),
        message: error.message,
      });
    });
    commission = await Commission.findOne({ order: order._id });
  }

  const amount =
    commission && commission.status !== COMMISSION_STATUS.CANCELLED ? commission.amount : 0;
  const weights = shares.map((share) => share.gross);
  const parts =
    amount > 0 && weights.some((weight) => weight > 0)
      ? allocate(amount, weights)
      : shares.map(() => 0);

  shares.forEach((share, index) => {
    // Never more than the seller's own goods after discount.
    share.affiliateDeduction = Math.min(parts[index], share.feeBase - share.platformFee);
    share.commissionId = commission?._id ?? null;
    share.commissionAmount = amount;
  });
  return shares;
}

/* ========================================================================== *
 * The balance cache
 * ========================================================================== */

/**
 * Apply a signed delta to the cached balance, inside the caller's transaction.
 *
 * ALWAYS called in the same transaction as the ledger entry it reflects. There
 * is no code path in this file that writes one without the other — which is
 * what keeps the cache honest, and what `recomputeBalance` verifies.
 *
 * `upsert` so a seller's first ever sale creates the row without a separate
 * "ensure balance exists" step that could be forgotten.
 */
async function applyBalanceDelta(sellerId, deltas, session) {
  const inc = {};
  for (const [field, value] of Object.entries(deltas)) {
    if (value) inc[field] = value;
  }
  if (Object.keys(inc).length === 0) return;

  await SellerBalance.updateOne(
    { seller: sellerId },
    { $inc: inc, $set: { lastEntryAt: new Date() }, $setOnInsert: { seller: sellerId } },
    { upsert: true, session },
  );
}

/**
 * Rebuild a seller's cached balance from the ledger.
 *
 * THE LEDGER WINS. This is the repair tool and the audit check: if the cache
 * has ever drifted — a crash between writes, an unforeseen path — this restores
 * it from the immutable rows, and the test suite asserts the two already agree.
 *
 * Computed with a single aggregation rather than by loading entries: a seller
 * with fifty thousand ledger rows must not need fifty thousand documents in
 * memory to learn their balance.
 */
export async function recomputeBalance(sellerId, { session } = {}) {
  /**
   * ONE rule: a seller's position in a given state is the signed sum of THEIR
   * rows in that state. No filtering by type, no exception for the platform
   * fee, because the fee is one of their rows -- as a debit.
   */
  const grouped = await SettlementLedgerEntry.aggregate([
    { $match: { seller: new mongoose.Types.ObjectId(String(sellerId)) } },
    {
      $group: {
        _id: '$state',
        signed: SettlementLedgerEntry.signedSumExpression(),
      },
    },
  ]).session(session ?? null);

  const byState = Object.fromEntries(grouped.map((row) => [row._id, row.signed]));

  // Lifetime totals are per TYPE rather than per state — "what have I ever
  // earned" is a different question from "what can I collect".
  const byType = await SettlementLedgerEntry.aggregate([
    { $match: { seller: new mongoose.Types.ObjectId(String(sellerId)) } },
    { $group: { _id: '$type', total: { $sum: '$amount' } } },
  ]).session(session ?? null);

  const totals = Object.fromEntries(byType.map((row) => [row._id, row.total]));

  const update = {
    held: byState[LEDGER_STATE.HELD] ?? 0,
    payable: byState[LEDGER_STATE.PAYABLE] ?? 0,
    processing: byState[LEDGER_STATE.PROCESSING] ?? 0,
    lifetimeGross: totals[LEDGER_ENTRY_TYPE.SELLER_EARNING] ?? 0,
    lifetimeFees:
      (totals[LEDGER_ENTRY_TYPE.PLATFORM_FEE] ?? 0) -
      (totals[LEDGER_ENTRY_TYPE.PLATFORM_FEE_REVERSAL] ?? 0),
    lifetimeReversed: totals[LEDGER_ENTRY_TYPE.SELLER_REVERSAL] ?? 0,
    lifetimePaid: byState[LEDGER_STATE.PAID] ?? 0,
    lastRecomputedAt: new Date(),
  };

  await SellerBalance.updateOne(
    { seller: sellerId },
    { $set: update, $setOnInsert: { seller: sellerId } },
    { upsert: true, session },
  );

  return SellerBalance.findOne({ seller: sellerId }).session(session ?? null);
}

/** The seller's current position. Never null — a seller with no sales has zeroes. */
export async function balanceFor(sellerId) {
  const existing = await SellerBalance.findOne({ seller: sellerId });
  if (existing) return existing;

  return SellerBalance.findOneAndUpdate(
    { seller: sellerId },
    { $setOnInsert: { seller: sellerId } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
}

/* ========================================================================== *
 * K5/K7 — earnings
 * ========================================================================== */

/**
 * Record what an order earned each of its sellers.
 *
 * ELIGIBILITY IS THE POINT OF THIS FUNCTION.
 *
 * An order does not become payable because it exists, because a payment was
 * initiated, or because a gateway redirect came back looking successful. It
 * becomes payable when the GOODS ARRIVED — `ORDER_STATUS.DELIVERED` — and a
 * settled payment exists to allocate. Anything earlier is money we might have
 * to give back.
 *
 * Entries are created HELD, with `releaseAt` set by the one release rule
 * (domain/sellerEarningsRelease.js): the configured hold, and — for a retail
 * order — never before the 7-day replacement window has closed plus a 15-minute
 * margin. The sweep promotes them then; see `releaseDueEntries`.
 *
 * IDEMPOTENT: the unique `referenceKey` refuses the second insert. Called twice
 * concurrently, exactly one caller writes and the other returns
 * `{ created: false }` without an error — a replayed event is normal, not a
 * fault.
 *
 * DERIVABLE: reads only the order. Safe as an event handler and as a sweep.
 */
export async function recordEarningsForOrder(
  orderId,
  { req, sourceEvent = 'manual', now: clock } = {},
) {
  if (!mongoose.isValidObjectId(orderId)) return { created: false, reason: 'INVALID_ORDER' };

  const order = await Order.findById(orderId);
  if (!order) return { created: false, reason: 'ORDER_NOT_FOUND' };

  // --- K7: eligibility ---------------------------------------------------
  if (order.status !== ORDER_STATUS.DELIVERED) {
    return { created: false, reason: 'NOT_DELIVERED', status: order.status };
  }

  // There must be real money behind this. A delivered order with no settled
  // payment is a data problem, not something to pay a seller for.
  const payment = await Payment.findOne({ order: order._id, status: { $in: ['PAID', 'REFUNDED'] } })
    .sort({ createdAt: -1 });

  if (!payment) return { created: false, reason: 'NO_SETTLED_PAYMENT' };

  /**
   * CASHFREE EASY SPLIT: THE GATEWAY ALREADY PAID THE SELLERS.
   *
   * A payment opened with an Easy Split plan (payment.split) was divided by
   * Cashfree at capture and settled straight to each seller's bank account,
   * with no platform commission. Recording SELLER_EARNING here would make the
   * same money payable a second time through a RazorpayX payout, and a
   * PLATFORM_FEE would charge a commission the platform does not take on these
   * sales. So the ledger writes nothing for it — no earning, no fee, and so
   * nothing a payout can claim and nothing a refund needs to reverse
   * (`reverseForOrder` finds no entries and answers NOT_SETTLED).
   */
  if (payment.split?.settledBy) {
    return { created: false, reason: 'SETTLED_BY_GATEWAY', settledBy: payment.split.settledBy };
  }

  const config = await platformSettingsService.settlementConfig();

  /**
   * The rate is chosen from the ORDER'S OWN CHANNEL.
   *
   * `Order.channel` is written when the order is created, from the buyer's
   * capability — a retail customer cannot open a B2B order, and the B2B routes
   * sit behind `B2B_QUOTE_REQUEST`. By the time settlement runs it is a fact
   * about the order, not a claim in a request, which is why this is the only
   * place the decision can safely be made.
   *
   * `computeSellerShares` keeps its signature: it takes a rate and applies it,
   * and knows nothing about channels. Resolving here rather than inside it
   * leaves that function pure and its existing tests meaningful.
   *
   * With no per-channel override configured this returns
   * `platformFeeBasisPoints` — the value every existing order settled at.
   */
  const feeBasisPoints = platformSettingsService.feeBasisPointsForChannel(config, order.channel);

  const shares = computeSellerShares(order, feeBasisPoints);
  if (shares.length === 0) return { created: false, reason: 'NO_LINES' };

  // Each seller's share of the affiliate commission locked at payment.
  await withAffiliateDeductions(order, shares);

  /**
   * CASH ON DELIVERY THAT THE SELLER COLLECTED — THE SELLER ALREADY HAS IT.
   *
   * Everywhere else, the platform captured the customer's money and this
   * function allocates it: it CREDITS the seller their share (SELLER_EARNING),
   * DEBITS their share of the affiliate commission (AFFILIATE_DEDUCTION), and
   * the seller is paid the difference. There is no product commission.
   *
   * When a seller records a COD order's cash as collected, the platform never
   * received that money — the seller did, and kept it. Crediting SELLER_EARNING
   * would pay them their sale proceeds a second time. So only what the seller
   * owes is written: the affiliate deduction, as a DEBIT. Their balance goes
   * down by it — money owed to the platform (which pays the affiliate) out of
   * cash already in their hands — and a negative balance is this ledger's
   * existing representation of a recoverable debt (see SellerBalance): payouts
   * claim debits too, so it nets against their next earnings. With no
   * affiliate on the order nothing is written at all.
   *
   * An order whose cash the PLATFORM holds (recorded by an administrator)
   * settles exactly as a card or UPI order does.
   *
   * One seller only. A seller cannot hold another seller's proceeds, so
   * collection by a seller is refused on multi-seller orders
   * (cashOnDelivery.service); this is the backstop if one ever arrives here.
   */
  const sellerHoldsCash =
    order.payment?.method === PAYMENT_METHOD.COD && order.payment?.cashHeldBy === 'SELLER';

  if (sellerHoldsCash && shares.length !== 1) {
    logger.error('Seller-held COD cash on a multi-seller order; not settling', {
      orderId: String(order._id),
      sellers: shares.length,
    });
    return { created: false, reason: 'COD_SELLER_HELD_MULTI_SELLER' };
  }

  // `clock` is for tests only; every production caller leaves it to the server clock.
  const now = clock ?? new Date();

  /**
   * THE RELEASE DATE: the configured hold, and for a RETAIL order never before
   * its replacement window has closed (plus the safety margin), whatever the
   * hold is set to. B2B and a retail order with no recorded delivery time keep
   * the configured hold alone. One rule, shared with the release sweep and the
   * seller's statement: domain/sellerEarningsRelease.js.
   */
  const releaseAt = effectiveReleaseAt({
    retail: isRetailOrder(order),
    deliveredAt: order.fulfillment?.deliveredAt ?? null,
    releaseAt: new Date(now.getTime() + config.sellerHoldDays * 24 * 60 * 60 * 1000),
  });

  /**
   * A hold that has already elapsed produces a PAYABLE entry directly.
   *
   * With `sellerHoldDays: 0` the release date is now, and creating the entry
   * HELD would mean a zero-day hold did not actually mean "payable
   * immediately" — it would mean "payable whenever the sweep next runs". That
   * is a trap: the configured policy and the observable behaviour would differ,
   * and the difference would only show up as a seller being told they have
   * nothing when they do.
   *
   * The sweep remains the mechanism for a genuine hold; this just refuses to
   * make a no-op hold behave like a real one.
   *
   * A retail order whose replacement window is still open is never immediately
   * payable, even at a zero-day hold: its `releaseAt` is the window release.
   */
  const immediatelyPayable = releaseAt.getTime() <= now.getTime();
  const initialState = immediatelyPayable ? LEDGER_STATE.PAYABLE : LEDGER_STATE.HELD;

  const created = [];
  // Sellers with nothing to record (seller-held cash, no affiliate commission).
  let nothingOwed = 0;
  /**
   * One seller's write failing must not leave the others unpaid. Each seller
   * is its own transaction already; a failure is kept and raised once every
   * seller has been tried, so the caller still learns of it and a later call —
   * idempotent per seller — writes only what is missing.
   */
  const failures = [];

  for (const share of shares) {
    const sellerId = new mongoose.Types.ObjectId(share.sellerId);

    const common = {
      payeeType: PAYEE_TYPE.SELLER,
      seller: sellerId,
      order: order._id,
      orderNumber: order.orderNumber,
      payment: payment._id,
      currency: order.currency ?? 'INR',
      state: initialState,
      releaseAt,
      ...(immediatelyPayable && { payableAt: now }),
      grossAmount: share.gross,
      feeBasisPoints: share.feeBasisPoints,
      sourceEvent,
    };

    /**
     * TWO ENTRIES, ONE TRANSACTION.
     *
     * The seller's credit and the platform's fee are written together or not at
     * all. Writing the credit and failing on the fee would leave the seller
     * owed the gross amount — the platform's own commission silently forgiven,
     * and no way to tell it apart from a legitimate zero-fee arrangement.
     *
     * The balance cache moves in the same transaction, for the same reason.
     */
    const affiliateDeduction = share.affiliateDeduction ?? 0;
    const debits = share.platformFee + affiliateDeduction;
    const net = sellerHoldsCash ? -debits : share.feeBase - debits;

    const documents = [
      // Not for seller-held COD cash: they already have the proceeds.
      ...(sellerHoldsCash
        ? []
        : [
          {
            ...common,
            referenceKey: referenceKeys.earning(order._id, share.sellerId),
            type: LEDGER_ENTRY_TYPE.SELLER_EARNING,
            direction: LEDGER_DIRECTION.CREDIT,
            amount: share.feeBase,
            metadata: {
              gross: share.gross,
              discountShare: share.discountShare,
              quantity: share.quantity,
              // Carried, never credited. See the header.
              taxCollected: share.tax,
            },
          },
        ]),
      /**
       * A product commission, were there one, sits on the SELLER's ledger as a
       * DEBIT. There is none: the rate is 0 on every product sale
       * (platformSettings.feeBasisPointsForChannel), so no fee row is written.
       * The branch stays so a rate is still recorded on the entries, and a fee
       * written by an older order still reverses.
       */
      ...(share.platformFee > 0
        ? [
          {
            ...common,
            referenceKey: referenceKeys.fee(order._id, share.sellerId),
            type: LEDGER_ENTRY_TYPE.PLATFORM_FEE,
            direction: LEDGER_DIRECTION.DEBIT,
            amount: share.platformFee,
            metadata: { feeBase: share.feeBase },
          },
        ]
        : []),
      /**
       * THE AFFILIATE COMMISSION, FUNDED BY THE SELLER. The platform pays the
       * affiliate the commission locked when the order was paid; this seller's
       * share of it (by goods) is recovered here as a DEBIT, netted against
       * their payout — or, for cash on delivery the seller kept, owed out of
       * that cash, exactly as a fee used to be.
       */
      ...(affiliateDeduction > 0
        ? [
          {
            ...common,
            referenceKey: referenceKeys.affiliateDeduction(order._id, share.sellerId),
            type: LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION,
            direction: LEDGER_DIRECTION.DEBIT,
            amount: affiliateDeduction,
            metadata: {
              commissionId: share.commissionId ?? null,
              commissionAmount: share.commissionAmount ?? null,
              ...(sellerHoldsCash && {
                cashHeldBy: 'SELLER',
                collectedBySellerAmount: order.totals.grandTotal,
              }),
            },
          },
        ]
        : []),
    ];

    // Seller-held cash with no affiliate commission: the seller has the money
    // and owes nothing, so there is nothing to record.
    if (documents.length === 0) {
      nothingOwed += 1;
      continue;
    }

    /**
     * ALL OF A SELLER'S ROWS, ONE TRANSACTION.
     *
     * The seller's credit and any deduction against it are written together or
     * not at all. Writing the credit and failing on the deduction would leave
     * the seller owed money they had already agreed to give up.
     *
     * The balance cache moves in the same transaction, for the same reason.
     */
    try {
      // eslint-disable-next-line no-await-in-loop
      await withTransaction(
        async (session) => {
          await SettlementLedgerEntry.create(documents, { session, ordered: true });

          /**
           * The cache moves by the NET, which is exactly the signed sum of the
           * rows just written. That equality is not a coincidence to be
           * maintained by hand: `recomputeBalance` derives the same figure from
           * the same rows, and `findBalanceDrift` asserts the two agree.
           */
          await applyBalanceDelta(
            sellerId,
            {
              [immediatelyPayable ? 'payable' : 'held']: net,
              ...(sellerHoldsCash ? {} : { lifetimeGross: share.feeBase }),
              lifetimeFees: share.platformFee,
            },
            session,
          );
        },
        { label: 'settlement.recordEarnings' },
      );

      created.push({
        sellerId: share.sellerId,
        net,
        fee: share.platformFee,
        affiliateDeduction,
        ...(sellerHoldsCash && { cashHeldBy: 'SELLER' }),
      });
    } catch (error) {
      // The expected outcome of a replay. Not a fault, and not worth a log line
      // at error level — the entry is already there and says the same thing.
      if (isDuplicateKey(error)) continue;
      failures.push(error);
      logger.error('Settlement could not be recorded for a seller', {
        orderId: String(order._id),
        sellerId: share.sellerId,
        message: error.message,
      });
    }
  }

  if (created.length === 0) {
    if (failures.length > 0) throw failures[0];
    if (nothingOwed === shares.length) return { created: false, reason: 'NOTHING_OWED', shares };
    return { created: false, reason: 'ALREADY_SETTLED', shares };
  }

  await recordAudit({
    req,
    action: AUDIT_ACTIONS.SETTLEMENT_RECORDED,
    resourceType: 'Order',
    resourceId: order._id,
    message: `Settled ${order.orderNumber} for ${created.length} seller(s)`,
    after: {
      sellers: created.length,
      net: created.reduce((sum, entry) => sum + entry.net, 0),
      fees: created.reduce((sum, entry) => sum + entry.fee, 0),
      channel: order.channel,
      feeBasisPoints,
    },
  }).catch(() => {});

  logger.info('Settlement recorded', {
    orderId: String(order._id),
    sellers: created.length,
  });

  // Said after the audit record of what DID settle, so that is not lost with it.
  if (failures.length > 0) throw failures[0];

  return { created: true, entries: created, shares };
}

/* ========================================================================== *
 * Advertising — postpaid spend
 * ========================================================================== */

/**
 * Book advertising a seller has run and owes for.
 *
 * ADVERTISING IS POSTPAID HERE. A campaign declares a budget and pays nothing
 * up front, so every billable click is credit extended to the seller. Until
 * this existed the charge stopped at two counters — `SponsoredCampaign.spend`
 * and `AdEvent.charge` — and the seller's financial position never moved: the
 * platform served the advertising and had no way to collect for it.
 *
 * WHY A DEBIT, AND WHY NOTHING ELSE CHANGES. `PLATFORM_FEE` is the precedent
 * and the shape is deliberately identical: a DEBIT against the seller, in
 * PAYABLE, which `recomputeBalance` nets by STATE without looking at the type
 * and `payout.claimSellerEntries` claims alongside the credits. So the payout
 * arithmetic needed no change at all — a seller owed 10,000 who spent 500 on
 * advertising is paid 9,500, and one who spent more than they earned carries
 * the same recoverable negative balance a claw-back produces.
 *
 * PAYABLE rather than HELD because a debt must bite immediately; parking it
 * behind a release window would let a seller collect money they already owe.
 */
export async function recordAdSpend({
  sellerId,
  campaignId,
  adEventId,
  eventId,
  amount,
  currency = 'INR',
  req,
} = {}) {
  if (!sellerId || !campaignId || !eventId) {
    throw ApiError.internal('An advertising charge must name its seller, campaign and event.');
  }

  assertMinor(amount, 'ad spend');
  if (amount <= 0) return { changed: false, reason: 'NOTHING_TO_CHARGE' };

  const referenceKey = referenceKeys.adSpend(campaignId, eventId);

  try {
    await withTransaction(
      async (session) => {
        await SettlementLedgerEntry.create(
          [
            {
              referenceKey,
              type: LEDGER_ENTRY_TYPE.AD_SPEND,
              direction: LEDGER_DIRECTION.DEBIT,
              payeeType: PAYEE_TYPE.SELLER,
              seller: sellerId,
              amount,
              currency,
              state: LEDGER_STATE.PAYABLE,
              payableAt: new Date(),
              campaign: campaignId,
              adEvent: adEventId ?? null,
              sourceEvent: 'ads.charged',
              metadata: { eventId },
            },
          ],
          { session, ordered: true },
        );

        await applyBalanceDelta(sellerId, { payable: -amount }, session);
      },
      { label: 'settlement.recordAdSpend' },
    );
  } catch (error) {
    // The unique reference key already held this charge. A replay, not a fault.
    if (isDuplicateKey(error)) {
      return { changed: false, reason: 'ALREADY_RECORDED', referenceKey };
    }
    throw error;
  }

  await recordAudit({
    req,
    actor: null,
    action: AUDIT_ACTIONS.CAMPAIGN_CHARGED,
    resourceType: 'SponsoredCampaign',
    resourceId: campaignId,
    message: `Advertising charge of ${amount} booked against the seller`,
    after: { amount, eventId, referenceKey },
  }).catch(() => {});

  return { changed: true, referenceKey, amount };
}

/* ========================================================================== *
 * K28/K29/K30 — reversal
 * ========================================================================== */

/**
 * How much of a seller-side DEBIT (the platform fee of an older order, or the
 * seller-funded affiliate deduction) goes back to the seller on this reversal.
 *
 * In the same proportion as the goods: with an earning present, THIS
 * reversal's share of it; with none (seller-held cash on delivery), the
 * refunded fraction of the order, which for a cancellation is all of it.
 *
 * Cumulative and capped. Earlier reversals of the same debit are counted, so a
 * cancellation (key `…:full`) followed by a refund (key `…:<refundedTotal>`)
 * cannot hand the same deduction back twice under two keys.
 */
async function deductionReversalDelta({
  order,
  sellerId,
  entry,
  reversalType,
  earning,
  originalNet,
  sellerDelta,
  fractionBp,
}) {
  if (!entry) return 0;

  const prior = await SettlementLedgerEntry.aggregate([
    { $match: { order: order._id, seller: sellerId, type: reversalType } },
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ]);
  const alreadyReversed = prior[0]?.total ?? 0;

  const target =
    earning && originalNet > 0
      ? alreadyReversed + applyRate(entry.amount, Math.round((sellerDelta * 10_000) / originalNet))
      : applyRate(entry.amount, fractionBp);

  return Math.max(0, Math.min(target - alreadyReversed, entry.amount - alreadyReversed));
}

/**
 * Reverse settlement when money goes back to the customer.
 *
 * NOTHING HISTORICAL IS MUTATED. A reversal is a NEW pair of entries — a DEBIT
 * against the seller and a CREDIT returning the platform's fee — because the
 * original earning is a fact that happened and editing it would destroy the
 * evidence a seller needs when their balance drops.
 *
 * PROPORTIONAL AND CUMULATIVE
 * ---------------------------
 * A half refund reverses half. Two quarter refunds accumulate to a half, not to
 * a quarter twice, because the target is computed from the ORDER'S CUMULATIVE
 * refunded total and only the difference is written:
 *
 *   fraction   = refundedTotal / grandTotal          (integer basis points)
 *   target     = applyRate(originalNet, fraction)
 *   delta      = target − alreadyReversed            (capped at what remains)
 *
 * This is deliberately the same shape as `commission.service.js` uses, so the
 * two money systems reverse consistently and a reader who understands one
 * understands the other.
 *
 * OVER-REVERSAL IS IMPOSSIBLE, twice over: `delta` is capped at
 * `originalNet − alreadyReversed`, and the reference key collides on a repeat.
 *
 * WHERE THE MONEY COMES FROM DEPENDS ON WHAT STATE IT IS IN
 * --------------------------------------------------------
 * If the seller has not been paid, the DEBIT nets against HELD or PAYABLE and
 * the balance simply drops. If they HAVE been paid, the DEBIT lands in PAYABLE
 * and the balance goes NEGATIVE — and that negative is the recoverable debt of
 * K28, explicit and traceable to the entry that caused it, cleared by their
 * next sale. Money that was already sent is never un-sent.
 */
export async function reverseForOrder(
  orderId,
  { reason = 'Order reversed', full = false, actorId, req, sourceEvent = 'manual' } = {},
) {
  if (!mongoose.isValidObjectId(orderId)) return { changed: false, reason: 'INVALID_ORDER' };

  const order = await Order.findById(orderId);
  if (!order) return { changed: false, reason: 'ORDER_NOT_FOUND' };

  // What did this order originally settle to? Read from the ledger, not
  // recomputed — recomputing could use a fee rate that has since changed.
  const [earnings, fees, affiliateDeductions] = await Promise.all([
    SettlementLedgerEntry.find({ order: order._id, type: LEDGER_ENTRY_TYPE.SELLER_EARNING }),
    SettlementLedgerEntry.find({ order: order._id, type: LEDGER_ENTRY_TYPE.PLATFORM_FEE }),
    SettlementLedgerEntry.find({ order: order._id, type: LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION }),
  ]);

  /**
   * ONE POSITION PER SELLER, WHICH MAY BE A FEE WITH NO EARNING BESIDE IT.
   *
   * `recordEarningsForOrder` writes both rows for an ordinary sale, but for a
   * COD order whose cash the SELLER collected it deliberately writes only the
   * PLATFORM_FEE debit — the seller already holds the proceeds, so crediting
   * them an earning would pay them twice.
   *
   * Reversal used to look for SELLER_EARNING rows alone and answer
   * `NOT_SETTLED` when it found none, which is exactly the shape of every
   * seller-held COD order. The commission debit then survived the sale being
   * undone: the platform kept its fee on a cancelled order and the seller went
   * on owing it, permanently, with the caller seeing a reason indistinguishable
   * from "this order never settled".
   *
   * Keyed by seller so each side is found whether or not the other exists.
   */
  const positions = new Map();

  const positionFor = (seller) => {
    const key = String(seller);
    if (!positions.has(key)) positions.set(key, { seller, earning: null, fee: null, affiliate: null });
    return positions.get(key);
  };
  for (const earning of earnings) positionFor(earning.seller).earning = earning;
  for (const fee of fees) positionFor(fee.seller).fee = fee;
  // The seller-funded affiliate deduction, returned in the same proportion.
  for (const deduction of affiliateDeductions) positionFor(deduction.seller).affiliate = deduction;

  if (positions.size === 0) return { changed: false, reason: 'NOT_SETTLED' };

  /**
   * How much of the order came back.
   *
   * `full` short-circuits to 100% — used for a cancellation, where nothing was
   * delivered so nothing was earned whatever the refund arithmetic says.
   */
  let fractionBp;
  let refundedTotal;

  if (full) {
    fractionBp = 10_000;
    // Part of the reference key, so a cancellation and a 100% refund do not
    // collide with each other.
    refundedTotal = 'full';
  } else {
    const payment = await Payment.findOne({ order: order._id }).sort({ createdAt: -1 });
    refundedTotal = payment?.refundedAmount ?? order.refundedAmount ?? 0;
    const grandTotal = order.totals.grandTotal;

    if (refundedTotal <= 0 || grandTotal <= 0) {
      return { changed: false, reason: 'NOTHING_REFUNDED' };
    }

    // Bounded well inside 2^53: refunded ≤ 1e11 paise × 10 000 = 1e15.
    fractionBp = Math.min(10_000, Math.round((refundedTotal * 10_000) / grandTotal));
  }

  const reversed = [];

  for (const position of positions.values()) {
    const sellerId = position.seller;
    const { earning, fee: feeEntry, affiliate: affiliateEntry } = position;

    // Already-reversed total for this seller on this order.
    // eslint-disable-next-line no-await-in-loop
    const priorReversals = await SettlementLedgerEntry.aggregate([
      {
        $match: {
          order: order._id,
          seller: sellerId,
          type: LEDGER_ENTRY_TYPE.SELLER_REVERSAL,
        },
      },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]);

    const alreadyReversed = priorReversals[0]?.total ?? 0;

    // Net = the seller's credit; the fee entry is the platform's. A seller-held
    // COD position has no earning, so there is nothing to take back from them —
    // only a commission to give up.
    const originalNet = earning?.amount ?? 0;
    const target = full ? originalNet : applyRate(originalNet, fractionBp);

    // CUMULATIVE, and capped so cumulative reversal can never exceed the
    // original. Both bounds matter: the first makes partials accumulate, the
    // second makes over-refund attempts impossible.
    const delta = earning ? Math.min(target - alreadyReversed, originalNet - alreadyReversed) : 0;
    const sellerDelta = delta > 0 ? delta : 0;

    if (sellerDelta > 0) assertMinor(sellerDelta, 'reversal amount');

    /**
     * The platform gives back its fee in the same proportion. Keeping a
     * commission on goods that came back would be charging for a sale that did
     * not happen.
     *
     * With an earning present the proportion is taken from THIS reversal's
     * share of it, exactly as before. With no earning — seller-held COD — there
     * is no share to take it from, so the refunded fraction of the order is
     * used directly, which for a cancellation is all of it.
     */
    const deductionArgs = { order, sellerId, earning, originalNet, sellerDelta, fractionBp };
    // eslint-disable-next-line no-await-in-loop
    const feeDelta = await deductionReversalDelta({
      ...deductionArgs,
      entry: feeEntry,
      reversalType: LEDGER_ENTRY_TYPE.PLATFORM_FEE_REVERSAL,
    });
    // eslint-disable-next-line no-await-in-loop
    const affiliateDelta = await deductionReversalDelta({
      ...deductionArgs,
      entry: affiliateEntry,
      reversalType: LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION_REVERSAL,
    });

    // Nothing left to write for this seller: every side is already reversed.
    if (sellerDelta <= 0 && feeDelta <= 0 && affiliateDelta <= 0) continue;

    const keySuffix = full ? 'full' : refundedTotal;

    try {
      // eslint-disable-next-line no-await-in-loop
      await withTransaction(
        async (session) => {
          const common = {
            payeeType: PAYEE_TYPE.SELLER,
            seller: sellerId,
            order: order._id,
            orderNumber: order.orderNumber,
            currency: (earning ?? feeEntry ?? affiliateEntry).currency,
            /**
             * A reversal is IMMEDIATELY PAYABLE, whatever state the original is
             * in -- and writing it is the ONLY thing that happens. The original
             * entry is not touched, not re-stated and not marked reversed.
             *
             * That simplicity is the correctness argument. Whether the seller
             * has already been paid, is mid-payout, or is still inside the hold
             * window, the answer is the same: net the deduction against the
             * balance and let the signed sum speak. Every branch removed here
             * is a branch that cannot get the arithmetic wrong.
             *
             * PAYABLE rather than HELD because a deduction must bite
             * immediately; parking it behind a hold would let a seller collect
             * money that is already owed back.
             */
            state: LEDGER_STATE.PAYABLE,
            payableAt: new Date(),
            sourceEvent,
          };

          const documents = [];

          if (sellerDelta > 0) {
            documents.push({
              ...common,
              referenceKey: referenceKeys.reversal(order._id, sellerId, keySuffix),
              type: LEDGER_ENTRY_TYPE.SELLER_REVERSAL,
              direction: LEDGER_DIRECTION.DEBIT,
              amount: sellerDelta,
              reverses: earning._id,
              metadata: { reason, fractionBasisPoints: fractionBp, originalNet },
            });
          }

          if (feeDelta > 0) {
            documents.push({
              ...common,
              referenceKey: referenceKeys.feeReversal(order._id, sellerId, keySuffix),
              type: LEDGER_ENTRY_TYPE.PLATFORM_FEE_REVERSAL,
              direction: LEDGER_DIRECTION.CREDIT,
              amount: feeDelta,
              reverses: feeEntry._id,
              metadata: { reason },
            });
          }

          if (affiliateDelta > 0) {
            documents.push({
              ...common,
              referenceKey: referenceKeys.affiliateReversal(order._id, sellerId, keySuffix),
              type: LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION_REVERSAL,
              direction: LEDGER_DIRECTION.CREDIT,
              amount: affiliateDelta,
              reverses: affiliateEntry._id,
              metadata: { reason },
            });
          }

          await SettlementLedgerEntry.create(documents, { session, ordered: true });

          /**
           * The deduction always lands on `payable`, matching the state the
           * entries were just written in.
           *
           * If the seller has already been PAID for this order, `payable` goes
           * NEGATIVE, and that negative IS the recoverable debt of K28:
           * explicit, traceable to the entry that caused it, and cleared
           * automatically by their next sale. Money that was already sent is
           * never un-sent.
           */
          await applyBalanceDelta(
            sellerId,
            {
              payable: -(sellerDelta - feeDelta - affiliateDelta),
              lifetimeReversed: sellerDelta,
              lifetimeFees: -feeDelta,
            },
            session,
          );

        },
        { label: 'settlement.reverse' },
      );

      reversed.push({ sellerId: sellerId.toString(), amount: sellerDelta, feeReturned: feeDelta });
    } catch (error) {
      if (isDuplicateKey(error)) continue;
      throw error;
    }
  }

  if (reversed.length === 0) return { changed: false, reason: 'ALREADY_REVERSED' };

  await recordAudit({
    req,
    actor: actorId ?? null,
    action: AUDIT_ACTIONS.SETTLEMENT_REVERSED,
    resourceType: 'Order',
    resourceId: order._id,
    message: `Settlement reversed on ${order.orderNumber}: ${reason}`,
    after: {
      sellers: reversed.length,
      reversed: reversed.reduce((sum, entry) => sum + entry.amount, 0),
      fractionBasisPoints: fractionBp,
    },
  }).catch(() => {});

  /**
   * After the commit. Tells each affected seller what was DEDUCTED and why —
   * so a position where only the platform gave a fee back, and nothing was
   * taken from the seller, is not announced as a deduction of zero.
   */
  for (const entry of reversed.filter((row) => row.amount > 0)) {
    // eslint-disable-next-line no-await-in-loop
    await emit(DOMAIN_EVENTS.SETTLEMENT_REVERSED, {
      sellerId: entry.sellerId,
      orderNumber: order.orderNumber,
      amount: entry.amount,
      reason,
    });
  }

  return { changed: true, reversed, fractionBasisPoints: fractionBp };
}

/* ========================================================================== *
 * K35 — the sweep
 * ========================================================================== */

/**
 * Release HELD entries whose hold window has closed.
 *
 * IDEMPOTENT BY CONSTRUCTION: the update is conditional on the entry still
 * being HELD, so running it twice, or running two copies concurrently, promotes
 * each entry exactly once. `modifiedCount` — not the number matched — is what
 * moves the balance, so a losing racer adds nothing.
 *
 * NOT A CRON DEPENDENCY. Nothing in the payout path assumes this has run: a
 * payout request calls it for the requesting seller first, so a seller whose
 * hold expired ten seconds ago is not told to come back tomorrow because a
 * scheduler has not fired. K35 asks for exactly that — the sweep is an
 * optimisation, not the mechanism.
 *
 * ONE ENTRY AT A TIME rather than one bulk `updateMany`. A bulk update would be
 * faster but could not attribute the released amount to each seller's balance,
 * and a balance cache that silently diverges is worse than a slower sweep.
 */
/**
 * Before an order's held money is released: take back whatever that order has
 * had cancelled or refunded and the ledger has not yet reversed.
 *
 * Reversal normally arrives as an `order.cancelled` or `order.refunded` event,
 * and an in-process event can be lost. Release looks only at the hold date, so
 * without this an earning on a refunded order would become payable on schedule
 * and be paid out. `reverseForOrder` is the same cumulative, capped function
 * the event calls; asked again it writes nothing.
 *
 * Answers false when the order cannot be read or the reversal could not be
 * applied. The caller then leaves the entry HELD — no amount is guessed, and
 * nothing is released on the strength of a check that did not run.
 */
async function reversalSettledBeforeRelease(orderId) {
  try {
    const order = await Order.findById(orderId).select('status');
    if (!order) return false;

    await reverseForOrder(
      orderId,
      order.status === ORDER_STATUS.CANCELLED
        ? { full: true, reason: 'Order cancelled', sourceEvent: 'release.guard' }
        : { reason: 'Order refunded', sourceEvent: 'release.guard' },
    );
    return true;
  } catch (error) {
    logger.error('Settlement release withheld: reversal could not be settled', {
      orderId: String(orderId),
      message: error.message,
    });
    return false;
  }
}

/**
 * What the release rule needs to know about each order: whether it is retail
 * and when the server recorded its delivery. One lean query for a whole batch.
 * A failed lookup throws — nothing is released on a check that did not run.
 */
async function releaseContexts(orderIds) {
  const ids = [...new Set(orderIds.filter(Boolean).map(String))];
  const contexts = new Map();
  if (ids.length === 0) return contexts;

  const orders = await Order.find({ _id: { $in: ids } })
    .select('channel fulfillment.deliveredAt')
    .lean();
  for (const order of orders) {
    contexts.set(String(order._id), {
      retail: isRetailOrder(order),
      deliveredAt: order.fulfillment?.deliveredAt ?? null,
    });
  }
  return contexts;
}

/**
 * RETAIL REPLACEMENT REQUESTS HOLD THE MONEY.
 *
 * While a replacement request is ACTIVE (anything but REJECTED or COMPLETED),
 * the responsible seller's HELD entries for that order stay HELD, whatever
 * their release date. Once the request ends they release normally on the next
 * sweep, provided their own hold date has passed. Nothing is written to the
 * ledger for this and no payment record is touched — the release is simply
 * not performed.
 *
 * The pairs are excluded in the QUERY (so a held order cannot occupy a bounded
 * batch run after run and starve everything behind it) and re-checked per
 * order just before each claim (so a request raised while the sweep is
 * running is still honoured). A failed lookup throws: money is not released on
 * the strength of a check that did not run.
 */
async function replacementHoldPairs(sellerId) {
  const filter = { status: { $in: ReplacementRequest.ACTIVE } };
  if (sellerId) filter.seller = sellerId;
  return ReplacementRequest.find(filter).select('order seller').lean();
}

async function heldByReplacement(orderId, sellerId) {
  if (!orderId || !sellerId) return false;
  return Boolean(
    await ReplacementRequest.exists({
      order: orderId,
      seller: sellerId,
      status: { $in: ReplacementRequest.ACTIVE },
    }),
  );
}

export async function releaseDueEntries({ limit = 500, sellerId = null, now = new Date() } = {}) {
  const filter = { state: LEDGER_STATE.HELD, releaseAt: { $lte: now } };
  if (sellerId) filter.seller = sellerId;

  const holds = await replacementHoldPairs(sellerId);
  if (holds.length > 0) {
    filter.$nor = holds.map((hold) => ({ order: hold.order, seller: hold.seller }));
  }

  /**
   * OLDEST HOLD FIRST, and in the same order every run. Unsorted, which entries
   * a bounded batch took was up to the storage engine; now the longest-waiting
   * money is released first and a backlog drains in a predictable order. `_id`
   * breaks ties between entries with the same release time. Ordering changes
   * nothing about safety: each entry is still claimed on its own, conditionally.
   */
  const due = await SettlementLedgerEntry.find(filter).sort({ releaseAt: 1, _id: 1 }).limit(limit);

  /**
   * THE REPLACEMENT WINDOW, AT RELEASE TIME.
   *
   * New entries already carry the window in their `releaseAt`. Entries written
   * before the rule existed may carry an earlier one; they are protected here,
   * by the same rule, without any write to them — no amount or date changes,
   * and they release on the first sweep after their effective release.
   */
  const contexts = await releaseContexts(due.map((entry) => entry.order));

  let released = 0;
  let amount = 0;
  let withheld = 0;
  /** Of `withheld`: entries whose replacement window (plus margin) has not passed. */
  let windowHeld = 0;
  /** One answer per order in this run, however many of its entries are due. */
  const settledOrders = new Map();
  /** One replacement-hold answer per order and seller in this run. */
  const replacementHeld = new Map();
  /**
   * Aggregated per seller, so a seller whose fifty entries all release at once
   * gets ONE "your earnings are available" rather than fifty. Notification
   * noise is how a useful alert becomes one nobody reads.
   */
  const bySeller = new Map();

  for (const entry of due) {
    // An entry with no order behind it — an adjustment — has nothing to reverse.
    if (entry.order) {
      const key = String(entry.order);

      // Before anything else: still inside the replacement window → stays HELD.
      const context = contexts.get(key);
      if (context && releaseBlocked({ ...context, releaseAt: entry.releaseAt }, now)) {
        withheld += 1;
        windowHeld += 1;
        continue;
      }

      if (!settledOrders.has(key)) {
        // eslint-disable-next-line no-await-in-loop
        settledOrders.set(key, await reversalSettledBeforeRelease(entry.order));
      }
      if (!settledOrders.get(key)) {
        withheld += 1;
        continue;
      }

      // An active replacement request on this order keeps this seller's money held.
      const holdKey = `${key}:${String(entry.seller)}`;
      if (!replacementHeld.has(holdKey)) {
        // eslint-disable-next-line no-await-in-loop
        replacementHeld.set(holdKey, await heldByReplacement(entry.order, entry.seller));
      }
      if (replacementHeld.get(holdKey)) {
        withheld += 1;
        continue;
      }
    }

    // eslint-disable-next-line no-await-in-loop
    const claimed = await withTransaction(
      async (session) => {
        // CONDITIONAL. Two sweeps racing: one matches, the other does not.
        const result = await SettlementLedgerEntry.updateOne(
          { _id: entry._id, state: LEDGER_STATE.HELD },
          { $set: { state: LEDGER_STATE.PAYABLE, payableAt: new Date() } },
          { session },
        );

        if (result.modifiedCount === 0) return 0;

        const signed =
          entry.direction === LEDGER_DIRECTION.CREDIT ? entry.amount : -entry.amount;

        await applyBalanceDelta(
          entry.seller,
          { held: -signed, payable: signed },
          session,
        );

        return signed;
      },
      { label: 'settlement.release' },
    ).catch((error) => {
      logger.error('Settlement release failed', {
        entryId: String(entry._id),
        message: error.message,
      });
      return 0;
    });

    if (claimed !== 0) {
      released += 1;
      amount += claimed;

      const key = String(entry.seller);
      bySeller.set(key, (bySeller.get(key) ?? 0) + claimed);
    }
  }

  if (released > 0) {
    await recordAudit({
      action: AUDIT_ACTIONS.SETTLEMENT_RELEASED,
      resourceType: 'SettlementLedgerEntry',
      message: `Released ${released} settlement entr${released === 1 ? 'y' : 'ies'}`,
      after: { released, amount },
    }).catch(() => {});
  }

  /**
   * After every release has committed. One event per seller, carrying only the
   * net amount that became available. A handler failure cannot un-release
   * anything — the money is already payable.
   */
  for (const [sellerId, net] of bySeller) {
    if (net <= 0) continue;
    // eslint-disable-next-line no-await-in-loop
    await emit(DOMAIN_EVENTS.SETTLEMENT_PAYABLE, { sellerId, amount: net });
  }

  return { released, amount, examined: due.length, withheld, windowHeld };
}

/* ========================================================================== *
 * Reads
 * ========================================================================== */

/** A seller's own statement, newest first. */
export async function listForSeller(
  sellerId,
  { page = 1, limit = 20, state, type } = {},
) {
  const filter = { seller: sellerId };
  if (state) filter.state = state;
  if (type) filter.type = type;

  const [items, total] = await Promise.all([
    SettlementLedgerEntry.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    SettlementLedgerEntry.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/* -------------------------------------------------------------------------- *
 * Why money is held, and until when — computed when read, nothing stored
 * -------------------------------------------------------------------------- */

/** The order ids among `orderIds` with an ACTIVE replacement request for this seller. */
async function ordersWithActiveRequest(sellerId, orderIds = null) {
  if (Array.isArray(orderIds) && orderIds.length === 0) return new Set();
  const filter = { seller: sellerId, status: { $in: ReplacementRequest.ACTIVE } };
  if (Array.isArray(orderIds)) filter.order = { $in: [...new Set(orderIds.map(String))] };
  const requests = await ReplacementRequest.find(filter).select('order').lean();
  return new Set(requests.map((request) => String(request.order)));
}

/**
 * `holdReason` and `expectedReleaseAt` for each of a seller's statement lines,
 * keyed by entry id. Batched: one order query and one request query per page.
 * See `holdStatus` in domain/sellerEarningsRelease.js for the reasons.
 *
 * @returns {Promise<Map<string, { holdReason: string|null, expectedReleaseAt: Date|null }>>}
 */
export async function holdDetailsFor(sellerId, entries, { now = new Date() } = {}) {
  const held = entries.filter((entry) => entry.state === LEDGER_STATE.HELD);
  const orderIds = held.map((entry) => entry.order).filter(Boolean);

  const [contexts, requested] = await Promise.all([
    releaseContexts(orderIds),
    ordersWithActiveRequest(sellerId, orderIds),
  ]);

  const details = new Map();
  for (const entry of entries) {
    const key = entry.order ? String(entry.order) : null;
    const context = (key && contexts.get(key)) || { retail: false, deliveredAt: null };
    details.set(
      String(entry._id),
      holdStatus(
        {
          held: entry.state === LEDGER_STATE.HELD,
          activeRequest: Boolean(key && requested.has(key)),
          ...context,
          releaseAt: entry.releaseAt,
        },
        now,
      ),
    );
  }
  return details;
}

const earliest = (a, b) => (!a ? b : !b ? a : a.getTime() <= b.getTime() ? a : b);

/**
 * The seller's held money, split by why it is held.
 *
 * Aggregated in the database by order and release date (an order's entries
 * share both), so the work grows with the number of held ORDERS, not entries.
 *
 * @returns {Promise<{ total: number, nextReleaseAt: string|null,
 *   byReason: Array<{ reason: string, amount: number, entries: number, nextReleaseAt: string|null }> }>}
 */
export async function holdSummaryFor(sellerId, { now = new Date() } = {}) {
  const groups = await SettlementLedgerEntry.aggregate([
    {
      $match: {
        seller: new mongoose.Types.ObjectId(String(sellerId)),
        state: LEDGER_STATE.HELD,
      },
    },
    {
      $group: {
        _id: { order: '$order', releaseAt: '$releaseAt' },
        amount: SettlementLedgerEntry.signedSumExpression(),
        entries: { $sum: 1 },
      },
    },
  ]);

  const orderIds = groups.map((group) => group._id.order).filter(Boolean);
  const [contexts, requested] = await Promise.all([
    releaseContexts(orderIds),
    ordersWithActiveRequest(sellerId, orderIds),
  ]);

  const byReason = new Map();
  let total = 0;
  let nextReleaseAt = null;

  for (const group of groups) {
    const key = group._id.order ? String(group._id.order) : null;
    const context = (key && contexts.get(key)) || { retail: false, deliveredAt: null };
    const { holdReason, expectedReleaseAt } = holdStatus(
      {
        held: true,
        activeRequest: Boolean(key && requested.has(key)),
        ...context,
        releaseAt: group._id.releaseAt,
      },
      now,
    );

    const row = byReason.get(holdReason) ?? { amount: 0, entries: 0, nextReleaseAt: null };
    row.amount += group.amount;
    row.entries += group.entries;
    row.nextReleaseAt = earliest(row.nextReleaseAt, expectedReleaseAt);
    byReason.set(holdReason, row);

    total += group.amount;
    nextReleaseAt = earliest(nextReleaseAt, expectedReleaseAt);
  }

  return {
    total,
    nextReleaseAt: nextReleaseAt ? nextReleaseAt.toISOString() : null,
    byReason: HOLD_REASON_ORDER.filter((reason) => byReason.has(reason)).map((reason) => {
      const row = byReason.get(reason);
      return {
        reason,
        amount: row.amount,
        entries: row.entries,
        nextReleaseAt: row.nextReleaseAt ? row.nextReleaseAt.toISOString() : null,
      };
    }),
  };
}

/**
 * The administrative ledger view, across every payee.
 *
 * Every filter is a named, validated parameter — no caller-supplied object ever
 * reaches the query, so no operator can be injected through it.
 */
export async function listForAdmin({
  page = 1,
  limit = 20,
  sellerId,
  orderId,
  state,
  type,
  payeeType,
} = {}) {
  const filter = {};
  if (sellerId && mongoose.isValidObjectId(sellerId)) filter.seller = sellerId;
  if (orderId && mongoose.isValidObjectId(orderId)) filter.order = orderId;
  if (state) filter.state = state;
  if (type) filter.type = type;
  if (payeeType) filter.payeeType = payeeType;

  const [items, total] = await Promise.all([
    SettlementLedgerEntry.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    SettlementLedgerEntry.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/**
 * Platform-wide settlement totals for the admin dashboard.
 *
 * Aggregated IN THE DATABASE. A console that loaded the ledger to sum it would
 * work for a month and then stop working, and this is the collection that grows
 * fastest in the whole system.
 */
export async function platformTotals() {
  const [byState, byType, balances] = await Promise.all([
    SettlementLedgerEntry.aggregate([
      { $group: { _id: '$state', signed: SettlementLedgerEntry.signedSumExpression() } },
    ]),
    SettlementLedgerEntry.aggregate([
      { $group: { _id: '$type', total: { $sum: '$amount' }, count: { $sum: 1 } } },
    ]),
    SellerBalance.aggregate([
      {
        $group: {
          _id: null,
          sellersOwed: { $sum: { $cond: [{ $gt: ['$payable', 0] }, 1, 0] } },
          sellersInDebt: { $sum: { $cond: [{ $lt: ['$payable', 0] }, 1, 0] } },
        },
      },
    ]),
  ]);

  const state = Object.fromEntries(byState.map((row) => [row._id, row.signed]));
  const type = Object.fromEntries(byType.map((row) => [row._id, row.total]));

  return {
    seller: {
      held: state[LEDGER_STATE.HELD] ?? 0,
      payable: state[LEDGER_STATE.PAYABLE] ?? 0,
      processing: state[LEDGER_STATE.PROCESSING] ?? 0,
      paid: state[LEDGER_STATE.PAID] ?? 0,
    },
    platform: {
      /** Fees earned, net of fees returned on refunds. */
      feesEarned:
        (type[LEDGER_ENTRY_TYPE.PLATFORM_FEE] ?? 0) -
        (type[LEDGER_ENTRY_TYPE.PLATFORM_FEE_REVERSAL] ?? 0),
      grossSettled: type[LEDGER_ENTRY_TYPE.SELLER_EARNING] ?? 0,
      reversed: type[LEDGER_ENTRY_TYPE.SELLER_REVERSAL] ?? 0,
    },
    sellersOwed: balances[0]?.sellersOwed ?? 0,
    sellersInDebt: balances[0]?.sellersInDebt ?? 0,
  };
}

/**
 * Does the cached balance agree with the ledger?
 *
 * The reconciliation check K48 asks for, exposed as a function so the admin
 * console and the test suite ask the same question the same way. A non-empty
 * result is a bug, not a warning — and it has never been non-empty, which is
 * the claim this makes checkable rather than asserted.
 */
export async function findBalanceDrift({ limit = 50 } = {}) {
  const balances = await SellerBalance.find({}).limit(limit);
  const drift = [];

  for (const balance of balances) {
    // eslint-disable-next-line no-await-in-loop
    const grouped = await SettlementLedgerEntry.aggregate([
      { $match: { seller: balance.seller } },
      { $group: { _id: '$state', signed: SettlementLedgerEntry.signedSumExpression() } },
    ]);

    const byState = Object.fromEntries(grouped.map((row) => [row._id, row.signed]));

    const expected = {
      held: byState[LEDGER_STATE.HELD] ?? 0,
      payable: byState[LEDGER_STATE.PAYABLE] ?? 0,
      processing: byState[LEDGER_STATE.PROCESSING] ?? 0,
    };

    if (
      expected.held !== balance.held ||
      expected.payable !== balance.payable ||
      expected.processing !== balance.processing
    ) {
      drift.push({
        sellerId: balance.seller.toString(),
        cached: { held: balance.held, payable: balance.payable, processing: balance.processing },
        ledger: expected,
      });
    }
  }

  return drift;
}

export const settlementService = Object.freeze({
  referenceKeys,
  computeSellerShares,
  recordEarningsForOrder,
  recordAdSpend,
  reverseForOrder,
  releaseDueEntries,
  balanceFor,
  recomputeBalance,
  listForSeller,
  holdDetailsFor,
  holdSummaryFor,
  listForAdmin,
  platformTotals,
  findBalanceDrift,
});

export default settlementService;
