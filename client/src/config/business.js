/**
 * ==========================================================================
 *  WHO RUNS KHIRANA MART — THE PUBLISHED BUSINESS DETAILS
 * ==========================================================================
 *
 * Khirana Mart is the marketplace's customer-facing brand. It is operated by
 * VTech, and these are VTech's existing public details — the same address,
 * email, phone and hours published on VTech's own website — reused for the
 * marketplace on the owner's instruction (5 December 2026) until the
 * marketplace's own legal details are settled.
 *
 * WHAT IS NOT HERE IS NOT CONFIRMED, AND MUST NOT BE ADDED BY GUESSWORK:
 *   - the exact registered legal entity name and the entity type (VTech is the
 *     trading/operator identity, not a confirmed registered name);
 *   - a grievance officer.
 *
 * Plain data, no `import.meta`: the pages read it through `config/legal.js`,
 * and the browser tests and the mobile app's parity test read this file
 * directly. The mobile app holds the same values in
 * `mobile/src/features/legal/business.ts`; `mobile/__tests__/legalBusinessParity.test.ts`
 * fails the build if the two ever differ.
 *
 * Everything here is a public statement and ships to the browser.
 */

export const BUSINESS = Object.freeze({
  /** The marketplace's name, as customers see it. */
  brandName: 'Khirana Mart',
  /** The business that operates it — a trading identity, not a confirmed registered name. */
  operatorName: 'VTech',
  /** VTech's address, as one line. */
  address: '9/83, E, 4th Street, T.Balan Nagar, Ganapathipudur, Coimbatore – 641006, Tamil Nadu, India',
  supportEmail: 'vtechshop.customercare@gmail.com',
  /** Printed as written; dialled as digits. Also VTech's WhatsApp number. */
  supportPhone: '+91 99445 56683',
  whatsappNumber: '919944556683',
  supportHours: 'Monday to Saturday, 9 AM to 7 PM (IST)',
  gstin: '33AARFV8415B1Z4',
  /** VTech's existing clause, reused as is. */
  governingLaw:
    'These Terms are governed by the laws of India. Any dispute arising from them is subject to the exclusive jurisdiction of the courts in Coimbatore, Tamil Nadu, India.',
  termsLastUpdated: '31 December 2026',
  privacyLastUpdated: '30 December 2026',
  refundPolicyLastUpdated: '30 December 2026',
  returnReplacementPolicyLastUpdated: '19 December 2026',
  cancellationPolicyLastUpdated: '19 December 2026',
  shippingPolicyLastUpdated: '30 December 2026',
  sellerTermsLastUpdated: '31 December 2026',
});

/**
 * The money rules the seller terms state.
 *
 * `commissionPercent` is the PRODUCT commission, and it is 0 on every channel
 * and payment method: the server fixes it in code
 * (`platformSettings.service` PRODUCT_COMMISSION_BASIS_POINTS) and ignores the
 * stored `platformFeeBasisPoints`. An affiliate's commission is not this: it is
 * the affiliate's, deducted from the seller's earnings, and the terms say so
 * separately. `holdDays` is `PlatformSetting.settlement.sellerHoldDays` (7); if
 * an administrator changes it, the seller terms must change with it.
 */
export const SELLER_TERMS = Object.freeze({
  /** Identifies the wording a seller accepted. Change it whenever the seller terms change. */
  version: '2026-12-31',
  commissionPercent: 0,
  holdDays: 7,
  /**
   * The annual platform fee (server: PlatformSetting.vendorPlatformFee). If an
   * administrator changes the amount or the days, these terms must change too.
   */
  annualFee: '₹5,000',
  annualFeePeriodMonths: 12,
  annualFeeRenewalWindowDays: 30,
  annualFeeGraceDays: 10,
});

/** The refund timeline the owner committed to (5 December 2026). */
export const REFUND_TIMELINE = Object.freeze({
  initiatedWithinBusinessDays: 2,
  bankCreditBusinessDays: '5–7',
});

/**
 * How long after delivery a replacement can be requested for a retail order —
 * the owner's decision (19 December 2026). Calendar days, counted from the
 * delivery date the platform records. The Return & Replacement Policy states
 * it; it is the only return-related period the platform itself sets.
 */
export const REPLACEMENT_WINDOW = Object.freeze({
  requestCalendarDays: 7,
});

export default BUSINESS;
