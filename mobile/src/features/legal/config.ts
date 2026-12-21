import { BUSINESS } from './business';

/**
 * The facts a legal page states about WHO runs this marketplace —
 * `client/src/config/legal.js`.
 *
 * They come from `business.ts`: VTech's existing public details, which operate
 * Khirana Mart. Each can still be overridden at build time by an `EXPO_PUBLIC_`
 * variable — the counterpart of the website's `VITE_` one of the same name —
 * but the published values live in that file, reviewed with the pages.
 *
 * A page that uses these still reads as true if one is blank: it says "the
 * operator of <app name>" rather than a company it cannot name, and leaves out
 * a contact line it has nothing to put in — never a placeholder.
 *
 * The app and the website must state the SAME values;
 * `__tests__/legalBusinessParity.test.ts` holds them together.
 *
 * Like everything in an `EXPO_PUBLIC_` variable, these ship inside the app.
 * They are public statements, which is the point of them. Each is read by its
 * full name because that is how the bundler finds and inlines it.
 */

/** An unset or blank variable is "not supplied", not an empty fact. */
const supplied = (value: string | undefined): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length > 0 ? text : null;
};

/** The marketplace's name, as the website prints it. A published fact, not a build setting. */
export const APP_NAME = BUSINESS.brandName;

export const legal = Object.freeze({
  /** The business that operates the marketplace (a trading identity; see business.ts). */
  entityName: supplied(process.env.EXPO_PUBLIC_LEGAL_ENTITY_NAME) ?? BUSINESS.operatorName,
  /** Its address, as one line. */
  address: supplied(process.env.EXPO_PUBLIC_LEGAL_ADDRESS) ?? BUSINESS.address,
  /** Where questions about an order, an account or these terms are sent. */
  supportEmail: supplied(process.env.EXPO_PUBLIC_SUPPORT_EMAIL) ?? BUSINESS.supportEmail,
  supportPhone: supplied(process.env.EXPO_PUBLIC_SUPPORT_PHONE) ?? BUSINESS.supportPhone,
  /** The same number on WhatsApp, as digits with the country code (wa.me). */
  whatsappNumber: supplied(process.env.EXPO_PUBLIC_SUPPORT_WHATSAPP) ?? BUSINESS.whatsappNumber,
  /** When support answers the phone. */
  supportHours: supplied(process.env.EXPO_PUBLIC_SUPPORT_HOURS) ?? BUSINESS.supportHours,
  /** The operator's GST registration. */
  gstin: supplied(process.env.EXPO_PUBLIC_LEGAL_GSTIN) ?? BUSINESS.gstin,
  /** The governing law and the courts that hear disputes, in the business's own words. */
  governingLaw: supplied(process.env.EXPO_PUBLIC_LEGAL_GOVERNING_LAW) ?? BUSINESS.governingLaw,
  /** When the Terms & Conditions last changed, as it should be read: "1 March 2026". */
  termsLastUpdated: supplied(process.env.EXPO_PUBLIC_TERMS_LAST_UPDATED) ?? BUSINESS.termsLastUpdated,
  /** When the Privacy Policy last changed. Its own date: the pages change separately. */
  privacyLastUpdated: supplied(process.env.EXPO_PUBLIC_PRIVACY_LAST_UPDATED) ?? BUSINESS.privacyLastUpdated,
  /** When the Refund Policy last changed. */
  refundPolicyLastUpdated:
    supplied(process.env.EXPO_PUBLIC_REFUND_POLICY_LAST_UPDATED) ?? BUSINESS.refundPolicyLastUpdated,
  /** When the Return & Replacement Policy last changed. */
  returnReplacementPolicyLastUpdated: BUSINESS.returnReplacementPolicyLastUpdated,
  /** When the Cancellation Policy last changed. */
  cancellationPolicyLastUpdated: BUSINESS.cancellationPolicyLastUpdated,
  /** When the Shipping & Delivery Policy last changed. */
  shippingPolicyLastUpdated: BUSINESS.shippingPolicyLastUpdated,
  /** When the Seller Terms last changed. */
  sellerTermsLastUpdated: BUSINESS.sellerTermsLastUpdated,
});

/** True when there is at least one way to reach the operator to print. */
export const hasContactDetails = Boolean(legal.supportEmail || legal.supportPhone || legal.address);

/** A wa.me link for the support number, or null. */
export const whatsappUrl = legal.whatsappNumber ? `https://wa.me/${legal.whatsappNumber}` : null;

/** "the operator" until the business gives its name. */
export const OPERATOR = legal.entityName ?? `the operator of ${APP_NAME}`;

/** "VTech, which operates Khirana Mart" — how the legal pages name "we". */
export const OPERATOR_PHRASE = legal.entityName ? `${OPERATOR}, which operates ${APP_NAME}` : OPERATOR;

export default legal;
