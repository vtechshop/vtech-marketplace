/**
 * WHO RUNS KHIRANA MART — the published business details.
 *
 * The app's copy of `client/src/config/business.js`. The values MUST be the
 * website's, character for character: `__tests__/legalBusinessParity.test.ts`
 * reads the website's file and fails if they differ. Change both together.
 *
 * Khirana Mart is the brand; VTech operates it. These are VTech's existing public
 * details, reused for the marketplace on the owner's instruction (5 December
 * 2026). The exact registered legal entity name, the entity type and a
 * grievance officer are NOT confirmed and are deliberately absent.
 */

export const BUSINESS = Object.freeze({
  brandName: 'Khirana Mart',
  operatorName: 'VTech',
  address: '9/83, E, 4th Street, T.Balan Nagar, Ganapathipudur, Coimbatore – 641006, Tamil Nadu, India',
  supportEmail: 'vtechshop.customercare@gmail.com',
  supportPhone: '+91 99445 56683',
  whatsappNumber: '919944556683',
  supportHours: 'Monday to Saturday, 9 AM to 7 PM (IST)',
  gstin: '33AARFV8415B1Z4',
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

/** The figures the Seller Terms state, and the version a seller accepts. */
export const SELLER_TERMS = Object.freeze({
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

/** How long after delivery a replacement can be requested for a retail order (19 December 2026). */
export const REPLACEMENT_WINDOW = Object.freeze({
  requestCalendarDays: 7,
});
