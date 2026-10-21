/**
 * The facts a legal page states about WHO runs this marketplace —
 * `client/src/config/legal.js`.
 *
 * None of them can be known from the code, and none is invented here. Each is
 * read from an `EXPO_PUBLIC_` variable — the counterpart of the website's
 * `VITE_` one of the same name — and is `null` until somebody supplies it. A
 * page that uses these reads as true with every one of them missing: it says
 * "the operator of <app name>" rather than a company it cannot name, and leaves
 * out a contact line it has nothing to put in — never a placeholder a reader
 * could mistake for a real address.
 *
 * The app and the website must be given the SAME values, or the two would name
 * different operators under the same terms.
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

/** The marketplace's name, as the website prints it (`VITE_APP_NAME`). */
export const APP_NAME = supplied(process.env.EXPO_PUBLIC_APP_NAME) ?? 'Marketplace';

export const legal = Object.freeze({
  /** The registered name of the business that operates the marketplace. */
  entityName: supplied(process.env.EXPO_PUBLIC_LEGAL_ENTITY_NAME),
  /** Its registered or correspondence address, as one line. */
  address: supplied(process.env.EXPO_PUBLIC_LEGAL_ADDRESS),
  /** Where questions about an order, an account or these terms are sent. */
  supportEmail: supplied(process.env.EXPO_PUBLIC_SUPPORT_EMAIL),
  supportPhone: supplied(process.env.EXPO_PUBLIC_SUPPORT_PHONE),
  /** The governing law and the courts that hear disputes, in the business's own words. */
  governingLaw: supplied(process.env.EXPO_PUBLIC_LEGAL_GOVERNING_LAW),
  /** When the Terms & Conditions last changed, as it should be read: "1 March 2026". */
  termsLastUpdated: supplied(process.env.EXPO_PUBLIC_TERMS_LAST_UPDATED),
  /** When the Privacy Policy last changed. Its own date: the pages change separately. */
  privacyLastUpdated: supplied(process.env.EXPO_PUBLIC_PRIVACY_LAST_UPDATED),
  /** When the Refund & Cancellation Policy last changed. */
  refundPolicyLastUpdated: supplied(process.env.EXPO_PUBLIC_REFUND_POLICY_LAST_UPDATED),
});

/** True when there is at least one way to reach the operator to print. */
export const hasContactDetails = Boolean(legal.supportEmail || legal.supportPhone || legal.address);

/** "the operator" until the business gives its name. */
export const OPERATOR = legal.entityName ?? `the operator of ${APP_NAME}`;

export default legal;
