import { BUSINESS } from './business';

/**
 * The facts a legal page states about WHO runs this marketplace.
 *
 * They come from `config/business.js`: VTech's existing public details, which
 * operate Khirana Mart. Each can still be overridden at build time by a `VITE_`
 * variable (see `.env.example`), so a later change of operator details does not
 * need a code change — but the published values live in that file, reviewed
 * with the pages that print them.
 *
 * A page that uses these must still read as true if one is blank: it says
 * "the operator of <app name>" rather than a company it cannot name, and leaves
 * out a contact line it has nothing to put in — never a placeholder a visitor
 * could mistake for a real address.
 *
 * Like everything in a `VITE_` variable, these ship to the browser. They are
 * public statements, which is the point of them.
 */

/** An unset or blank variable is "not supplied", not an empty fact. */
const supplied = (value) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length > 0 ? text : null;
};

export const legal = Object.freeze({
  /** The business that operates the marketplace (a trading identity; see business.js). */
  entityName: supplied(import.meta.env.VITE_LEGAL_ENTITY_NAME) ?? BUSINESS.operatorName,
  /** Its address, as one line. */
  address: supplied(import.meta.env.VITE_LEGAL_ADDRESS) ?? BUSINESS.address,
  /** Where questions about an order, an account or these terms are sent. */
  supportEmail: supplied(import.meta.env.VITE_SUPPORT_EMAIL) ?? BUSINESS.supportEmail,
  supportPhone: supplied(import.meta.env.VITE_SUPPORT_PHONE) ?? BUSINESS.supportPhone,
  /** The same number on WhatsApp, as digits with the country code (wa.me). */
  whatsappNumber: supplied(import.meta.env.VITE_SUPPORT_WHATSAPP) ?? BUSINESS.whatsappNumber,
  /** When support answers the phone. */
  supportHours: supplied(import.meta.env.VITE_SUPPORT_HOURS) ?? BUSINESS.supportHours,
  /** The operator's GST registration. */
  gstin: supplied(import.meta.env.VITE_LEGAL_GSTIN) ?? BUSINESS.gstin,
  /** The governing law and the courts that hear disputes, in the business's own words. */
  governingLaw: supplied(import.meta.env.VITE_LEGAL_GOVERNING_LAW) ?? BUSINESS.governingLaw,
  /** When the Terms & Conditions last changed, as it should be read: "1 March 2026". */
  termsLastUpdated: supplied(import.meta.env.VITE_TERMS_LAST_UPDATED) ?? BUSINESS.termsLastUpdated,
  /** When the Privacy Policy last changed. Its own date: the two pages change separately. */
  privacyLastUpdated: supplied(import.meta.env.VITE_PRIVACY_LAST_UPDATED) ?? BUSINESS.privacyLastUpdated,
  /** When the Refund Policy last changed. */
  refundPolicyLastUpdated:
    supplied(import.meta.env.VITE_REFUND_POLICY_LAST_UPDATED) ?? BUSINESS.refundPolicyLastUpdated,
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

export default legal;
