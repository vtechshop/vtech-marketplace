import crypto from 'node:crypto';
import ApiError from '../../utils/ApiError.js';
import { allocate, assertMinor } from '../../utils/money.js';
import { computeSellerShares } from '../settlement.service.js';

/**
 * ==========================================================================
 *  CASHFREE EASY SPLIT — how one customer payment is divided between vendors
 * ==========================================================================
 *
 * PURE. No database and no clock: the caller (easySplitOrder.service.js)
 * supplies the order, each seller's Cashfree vendor id and the affiliate
 * commission, and gets back the plan that is stored on the Payment and sent to
 * Cashfree as `order_splits`. Every figure is integer paise.
 *
 * Per vendor v:
 *
 *   goods_v      = Σ lineSubtotal of v's lines                (ex-tax)
 *   discount_v   = v's share of the order-level discount      (by goods)
 *   tax_v        = Σ taxAmount of v's lines
 *   delivery_v   = v's own delivery charge, as priced at checkout
 *   affiliate_v  = v's share of the affiliate commission      (by goods)
 *   amount_v     = goods_v − discount_v + tax_v + delivery_v − affiliate_v
 *
 *   platform     = Σ affiliate_v        (retained to pay the affiliate)
 *   product commission = 0
 *
 * and the plan is refused unless   Σ amount_v + platform = payment amount
 *                                  = order.totals.grandTotal   exactly.
 *
 * The grouping and the discount allocation are `computeSellerShares` from the
 * settlement service, called at a 0 bp fee: the same code that decides a
 * seller's goods for the ledger decides them here, and its platform fee is 0
 * by construction rather than by a later subtraction.
 *
 * Shares are divided with `allocate()`, which hands out the leftover paise
 * deterministically (largest remainder first, then the earlier seller), so the
 * same order always produces the same plan.
 *
 * The Cashfree MDR is not in these figures: with vendor-borne charges
 * configured on the Cashfree account, Cashfree deducts it from each vendor's
 * settlement itself.
 */

export const SPLIT_PLAN_VERSION = 1;
export const SETTLED_BY_EASY_SPLIT = 'CASHFREE_EASY_SPLIT';

/** The reason a plan cannot be made, as `errors[0].message`. */
export const SPLIT_REFUSAL = Object.freeze({
  VENDOR_NOT_ACTIVE: 'SELLER_NOT_SETTLEMENT_READY',
  DELIVERY_UNALLOCATED: 'DELIVERY_NOT_ATTRIBUTABLE',
  NOT_RECONCILED: 'SPLIT_NOT_RECONCILED',
  NON_POSITIVE_SHARE: 'SPLIT_SHARE_NOT_POSITIVE',
});

function refusal(code, message) {
  return ApiError.conflict(message, { errors: [{ field: 'order', message: code }] });
}

const idOf = (value) => value?.toString?.() ?? String(value);

/**
 * Each seller's delivery charge.
 *
 * From the checkout snapshot (`order.deliveryBySeller`) when the order has
 * one. Without it the charge can only be attributed when there is nothing to
 * attribute, or one seller to attribute it to; a multi-seller order with a
 * delivery charge and no snapshot is refused rather than guessed at, because
 * a proportional guess would pay one seller another's courier charge.
 */
function deliveryFor(order, sellerIds) {
  const deliveryTotal = order.totals?.deliveryTotal ?? 0;
  assertMinor(deliveryTotal, 'delivery total');

  const recorded = order.deliveryBySeller;
  if (Array.isArray(recorded) && recorded.length > 0) {
    const bySeller = new Map();
    for (const entry of recorded) {
      assertMinor(entry.amount, 'seller delivery');
      const key = idOf(entry.seller);
      bySeller.set(key, (bySeller.get(key) ?? 0) + entry.amount);
    }
    const unknown = [...bySeller.keys()].filter((key) => !sellerIds.includes(key));
    const sum = [...bySeller.values()].reduce((total, value) => total + value, 0);
    if (unknown.length > 0 || sum !== deliveryTotal) {
      throw refusal(
        SPLIT_REFUSAL.DELIVERY_UNALLOCATED,
        "This order's delivery charges do not match its sellers, so it cannot be paid online.",
      );
    }
    return sellerIds.map((key) => bySeller.get(key) ?? 0);
  }

  if (deliveryTotal === 0) return sellerIds.map(() => 0);
  if (sellerIds.length === 1) return [deliveryTotal];

  throw refusal(
    SPLIT_REFUSAL.DELIVERY_UNALLOCATED,
    "This order's delivery charge cannot be attributed to its sellers, so it cannot be paid online.",
  );
}

/** Stable digest of the figures, for comparing a retry's plan with the last. */
export function fingerprintPlan(plan) {
  const canonical = JSON.stringify({
    version: plan.version,
    total: plan.total,
    platformAmount: plan.platformAmount,
    affiliate: plan.affiliate
      ? {
        affiliate: idOf(plan.affiliate.affiliate),
        rateBasisPoints: plan.affiliate.rateBasisPoints,
        basisAmount: plan.affiliate.basisAmount,
        amount: plan.affiliate.amount,
      }
      : null,
    vendors: plan.vendors.map((vendor) => [
      idOf(vendor.seller),
      vendor.cashfreeVendorId,
      vendor.goods,
      vendor.discount,
      vendor.tax,
      vendor.delivery,
      vendor.affiliateDeduction,
      vendor.amount,
    ]),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Build the plan.
 *
 * @param {object} args
 * @param {object} args.order       the Order (document or plain object)
 * @param {number} args.amount      the payment amount, integer paise
 * @param {Map<string,string>} args.vendorIds  sellerId -> ACTIVE Cashfree vendor id
 * @param {{affiliate, rateBasisPoints, basisAmount, amount}|null} [args.affiliate]
 */
export function computeSplitPlan({ order, amount, vendorIds, affiliate = null }) {
  assertMinor(amount, 'payment amount');
  if (amount !== order.totals?.grandTotal) {
    throw refusal(SPLIT_REFUSAL.NOT_RECONCILED, 'The payment amount does not match the order total.');
  }

  // Goods, tax and the discount share per seller — the settlement arithmetic,
  // at a 0 bp platform fee.
  const shares = computeSellerShares(order, 0);
  if (shares.length === 0) {
    throw refusal(SPLIT_REFUSAL.NOT_RECONCILED, 'This order has no items to pay for.');
  }

  const sellerIds = shares.map((share) => share.sellerId);
  const missing = sellerIds.filter((id) => !vendorIds.get(id));
  if (missing.length > 0) {
    throw refusal(
      SPLIT_REFUSAL.VENDOR_NOT_ACTIVE,
      'A seller in this order cannot receive online payments yet, so it cannot be paid online right now.',
    );
  }

  const delivery = deliveryFor(order, sellerIds);

  const commission = affiliate?.amount ?? 0;
  assertMinor(commission, 'affiliate commission');
  const goodsWeights = shares.map((share) => share.gross);
  const affiliateShares =
    commission > 0 && goodsWeights.some((weight) => weight > 0)
      ? allocate(commission, goodsWeights)
      : shares.map(() => 0);

  const vendors = shares.map((share, index) => {
    if (share.platformFee !== 0) throw ApiError.internal('Easy Split plan carried a platform fee.');
    const amountForVendor =
      share.gross - share.discountShare + share.tax + delivery[index] - affiliateShares[index];
    assertMinor(amountForVendor, 'vendor split');
    if (amountForVendor <= 0) {
      throw refusal(SPLIT_REFUSAL.NON_POSITIVE_SHARE, "A seller's share of this order would be nothing.");
    }
    return {
      seller: share.sellerId,
      cashfreeVendorId: vendorIds.get(share.sellerId),
      goods: share.gross,
      discount: share.discountShare,
      tax: share.tax,
      delivery: delivery[index],
      affiliateDeduction: affiliateShares[index],
      amount: amountForVendor,
    };
  });

  const platformAmount = affiliateShares.reduce((sum, value) => sum + value, 0);
  const vendorTotal = vendors.reduce((sum, vendor) => sum + vendor.amount, 0);

  if (platformAmount !== commission || vendorTotal + platformAmount !== amount) {
    throw refusal(
      SPLIT_REFUSAL.NOT_RECONCILED,
      'This order could not be divided between its sellers exactly, so it cannot be paid online.',
    );
  }

  const plan = {
    version: SPLIT_PLAN_VERSION,
    settledBy: SETTLED_BY_EASY_SPLIT,
    productCommission: 0,
    platformAmount,
    affiliate:
      commission > 0
        ? {
          affiliate: affiliate.affiliate,
          rateBasisPoints: affiliate.rateBasisPoints,
          basisAmount: affiliate.basisAmount,
          amount: commission,
        }
        : null,
    vendors,
    total: amount,
  };
  plan.fingerprint = fingerprintPlan(plan);
  return plan;
}

/** The plan as the provider's `splits` argument: vendor id and paise. */
export function providerSplits(plan) {
  return plan.vendors.map((vendor) => ({ vendorId: vendor.cashfreeVendorId, amount: vendor.amount }));
}

/** Refunds that took money back (or will): completed and pending. */
const COUNTED_REFUND = new Set(['COMPLETED', 'PENDING']);

/**
 * Who funds a refund of `amount` paise.
 *
 * `priorRefunds` are the payment's earlier refund entries; completed and
 * pending ones count (a failed one returned nothing). Each party's REMAINING
 * share — what it received less what earlier refunds already took from it —
 * is the weight, so:
 *   - no refund can take more from a vendor than that vendor still holds
 *     (a part can exceed its weight only if the refund is the whole remainder,
 *     and then every part is exact);
 *   - a full refund, in one go or in any number of parts, returns each party's
 *     exact split;
 *   - the result depends only on the plan and the refund history, so it is
 *     the same however often it is computed.
 *
 * @returns {{ vendors: Array<{seller, cashfreeVendorId, amount}>, platformAmount: number }}
 *          vendors with a zero share are left out (Cashfree refuses a 0 split)
 */
export function allocateRefund(plan, { priorRefunds = [], amount }) {
  assertMinor(amount, 'refund amount');
  if (amount <= 0) throw ApiError.badRequest('A refund must be greater than zero.');

  // Index 0..n-1 the vendors, n the platform.
  const vendorIndex = new Map(plan.vendors.map((vendor, index) => [idOf(vendor.seller), index]));
  const remaining = [...plan.vendors.map((vendor) => vendor.amount), plan.platformAmount];
  const sumOf = (values) => values.reduce((sum, value) => sum + value, 0);
  const mismatch = () =>
    ApiError.conflict('The earlier refunds on this payment do not match its split; refund it manually.');

  let alreadyRefunded = 0;
  for (const refund of priorRefunds) {
    if (!COUNTED_REFUND.has(refund.status) || !(refund.amount > 0)) continue;
    alreadyRefunded += refund.amount;
    let taken;
    if (Array.isArray(refund.splits)) {
      taken = remaining.map(() => 0);
      for (const part of refund.splits) {
        const index = vendorIndex.get(idOf(part.seller));
        if (index === undefined) throw mismatch();
        taken[index] += part.amount;
      }
      taken[remaining.length - 1] += refund.platformAmount ?? 0;
    } else {
      // Recorded without an allocation (a refund made in Cashfree's dashboard
      // and reported by webhook): assumed to have come from every party by
      // what each still held, the same rule as here.
      if (sumOf(remaining) < refund.amount) throw mismatch();
      taken = allocate(refund.amount, remaining);
    }
    taken.forEach((value, index) => {
      remaining[index] -= value;
      if (remaining[index] < 0) throw mismatch();
    });
  }

  if (alreadyRefunded + amount > plan.total) {
    throw ApiError.badRequest('A refund cannot exceed what remains refundable on this payment.');
  }
  if (sumOf(remaining) < amount) throw mismatch();

  const parts = allocate(amount, remaining);
  const vendors = plan.vendors
    .map((vendor, index) => ({
      seller: vendor.seller,
      cashfreeVendorId: vendor.cashfreeVendorId,
      amount: parts[index],
    }))
    .filter((part) => part.amount > 0);

  return { vendors, platformAmount: parts[parts.length - 1] };
}
