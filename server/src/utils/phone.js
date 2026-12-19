/**
 * A seller's phone number: an Indian mobile, exactly 10 digits.
 *
 * ONE rule, used by the request schemas (what may be saved) and by the
 * verification checklist (what counts as supplied), so the two cannot drift.
 *
 * The stored form is the bare 10 digits. Input is normalised first, so the
 * forms people actually type still work — the web form sends digits only, but
 * the mobile app and older clients send `+91 98765 43210`, `+919876543210`,
 * `98765-43210` or `09876543210`. Spaces and dashes are dropped, then ONE
 * leading `+91`, `91` or `0` is removed only when exactly 10 digits remain
 * after it — so a 10-digit number that happens to start with 91 is left alone.
 */

/** 10 digits, starting 6–9: the Indian mobile numbering plan. */
export const INDIAN_MOBILE_PATTERN = /^[6-9][0-9]{9}$/;

export const INDIAN_MOBILE_MESSAGE =
  'Enter a valid 10-digit mobile number (digits only, starting with 6, 7, 8 or 9)';

/** The bare 10-digit form of whatever was typed. Does not validate. */
export function normaliseIndianMobile(value) {
  return String(value ?? '')
    .trim()
    .replace(/[\s-]/g, '')
    .replace(/^(?:\+91|91|0)(?=[0-9]{10}$)/, '');
}

/** True for a value that is, once normalised, a valid Indian mobile number. */
export function isIndianMobile(value) {
  return INDIAN_MOBILE_PATTERN.test(normaliseIndianMobile(value));
}
