/**
 * The facts a legal page states about WHO runs this marketplace.
 *
 * None of them can be known from the code, and none is invented here. Each is
 * read from a `VITE_` variable (see `.env.example`) and is `null` until
 * somebody supplies it. A page that uses these must read as true with every
 * one of them missing: it says "the operator of <app name>" rather than a
 * company it cannot name, and leaves out a contact line it has nothing to put
 * in — never a placeholder a visitor could mistake for a real address.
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
  /** The registered name of the business that operates the marketplace. */
  entityName: supplied(import.meta.env.VITE_LEGAL_ENTITY_NAME),
  /** Its registered or correspondence address, as one line. */
  address: supplied(import.meta.env.VITE_LEGAL_ADDRESS),
  /** Where questions about an order, an account or these terms are sent. */
  supportEmail: supplied(import.meta.env.VITE_SUPPORT_EMAIL),
  supportPhone: supplied(import.meta.env.VITE_SUPPORT_PHONE),
  /** The governing law and the courts that hear disputes, in the business's own words. */
  governingLaw: supplied(import.meta.env.VITE_LEGAL_GOVERNING_LAW),
  /** When the Terms & Conditions last changed, as it should be read: "1 March 2026". */
  termsLastUpdated: supplied(import.meta.env.VITE_TERMS_LAST_UPDATED),
  /** When the Privacy Policy last changed. Its own date: the two pages change separately. */
  privacyLastUpdated: supplied(import.meta.env.VITE_PRIVACY_LAST_UPDATED),
  /** When the Refund & Cancellation Policy last changed. */
  refundPolicyLastUpdated: supplied(import.meta.env.VITE_REFUND_POLICY_LAST_UPDATED),
});

/** True when there is at least one way to reach the operator to print. */
export const hasContactDetails = Boolean(legal.supportEmail || legal.supportPhone || legal.address);

export default legal;
