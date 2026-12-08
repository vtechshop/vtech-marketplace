/**
 * Buyer contact details in negotiation text (Security Fix 5).
 *
 * The server refuses an email address or phone number in a buyer's RFQ,
 * answer, counter-offer, rejection reason or pre-order message with 422
 * `CONTACT_DETAILS_NOT_ALLOWED`. These two pieces are the web half: a warning
 * above the text box, and the server's per-field reasons when it says no. The
 * mobile app shows the same words (mobile/src/components/b2b/ContactDetailsNotice.tsx).
 */

export const CONTACT_DETAILS_CODE = 'CONTACT_DETAILS_NOT_ALLOWED';

export const CONTACT_DETAILS_WARNING =
  "Don't include your email address or phone number. Suppliers see your business requirements, not who you are. You can share delivery contact details once the order is confirmed.";

export function ContactDetailsNotice({ className = '' }) {
  return (
    <p role="note" data-testid="contact-details-warning" className={`text-xs text-ink-soft ${className}`.trim()}>
      {CONTACT_DETAILS_WARNING}
    </p>
  );
}

/** The server's reasons, one per field: each names the text it matched, so a false match is obvious. */
export function ContactDetailsErrors({ error }) {
  if (error?.code !== CONTACT_DETAILS_CODE || !Array.isArray(error.errors) || error.errors.length === 0) return null;
  return (
    <ul data-testid="contact-details-errors" className="list-disc pl-5 text-xs text-danger">
      {error.errors.map((item) => (
        <li key={`${item.field}:${item.message}`}>{item.message}</li>
      ))}
    </ul>
  );
}

export default ContactDetailsNotice;
