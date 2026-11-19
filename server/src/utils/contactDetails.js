/**
 * Contact details inside free text (Security Fix 5).
 *
 * Two patterns, deliberately narrow, used in two places:
 *
 *   - B2B negotiation text: a buyer may not hand a supplier their email address
 *     or mobile number before an order exists (`findContactDetails`).
 *   - Error messages and telemetry: the same values are blanked before anything
 *     leaves the application (`scrubContactDetails`).
 *
 * WHAT IS MATCHED
 * ---------------
 * - An email address: `local@domain.tld`. The shape is reliable enough that
 *   ordinary product text does not contain it.
 * - An Indian mobile number: ten digits starting 6-9, optionally after
 *   `+91`, `91`, `0091` or `0`, written in one of the groupings people actually
 *   use — `9876543210`, `98765 43210`, `987 654 3210`, `9876 543 210` — with a
 *   space or hyphen between groups.
 *
 * WHAT IS NOT
 * -----------
 * Anything glued to letters, other digits, `/`, `_`, `.` or `-`. That is what
 * keeps part numbers (`SKU-9876543210`, `6205-2RS`, `PN9876543210A`), GSTINs,
 * pincodes, HSN codes, decimals and quantity lists (`6000 7000 8000`) out.
 * Names are not attempted: no pattern tells "Ashok" from "Ashok Leyland".
 */

const EMAIL_SOURCE = String.raw`[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}`;

const MOBILE_BODY = String.raw`(?:[6-9]\d{9}|[6-9]\d{4}[ -]\d{5}|[6-9]\d{2}[ -]\d{3}[ -]\d{4}|[6-9]\d{3}[ -]\d{3}[ -]\d{3})`;
const MOBILE_PREFIX = String.raw`(?:(?:\+ ?91|0091|91)[ -]?|0)?`;
// Not glued to a code on either side; a trailing full stop ends a sentence,
// a full stop followed by a digit is a decimal.
const MOBILE_SOURCE = String.raw`(?<![A-Za-z0-9_./+-])${MOBILE_PREFIX}${MOBILE_BODY}(?![A-Za-z0-9_/-]|[.]\d)`;

const emailPattern = () => new RegExp(EMAIL_SOURCE, 'gi');
const mobilePattern = () => new RegExp(MOBILE_SOURCE, 'g');

export const CONTACT_KIND = Object.freeze({ EMAIL: 'EMAIL', PHONE: 'PHONE' });

/**
 * Every contact detail in `text`, in order of appearance.
 *
 * @returns {{ kind: 'EMAIL'|'PHONE', match: string }[]}
 */
export function findContactDetails(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const found = [];
  for (const m of text.matchAll(emailPattern())) found.push({ kind: CONTACT_KIND.EMAIL, match: m[0], index: m.index });
  // An email's local part can be all digits; don't report it twice.
  const withoutEmails = text.replace(emailPattern(), (s) => ' '.repeat(s.length));
  for (const m of withoutEmails.matchAll(mobilePattern())) found.push({ kind: CONTACT_KIND.PHONE, match: m[0], index: m.index });
  return found.sort((a, b) => a.index - b.index).map(({ kind, match }) => ({ kind, match }));
}

export const REDACTED_EMAIL = '[redacted-email]';
export const REDACTED_PHONE = '[redacted-phone]';

/** `text` with every email address and mobile number blanked. */
export function scrubContactDetails(text) {
  return String(text).replace(emailPattern(), REDACTED_EMAIL).replace(mobilePattern(), REDACTED_PHONE);
}

export default { findContactDetails, scrubContactDetails, CONTACT_KIND, REDACTED_EMAIL, REDACTED_PHONE };
