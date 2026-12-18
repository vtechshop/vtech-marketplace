/**
 * A seller's phone number on the web form: digits only, exactly 10.
 *
 * Mirrors `server/src/utils/phone.js` so the form can say what is wrong before
 * anything is sent. The SERVER is the authority: it applies the same rule on
 * save and again at submission, so a direct API call meets the same bar.
 */

export const PHONE_LENGTH = 10;
const INDIAN_MOBILE = /^[6-9][0-9]{9}$/;

export const PHONE_MESSAGE =
  'Enter a valid 10-digit mobile number (digits only, starting with 6, 7, 8 or 9)';

/**
 * What the input field holds: digits only, at most 10. A pasted
 * `+91 98765 43210` or `09876543210` becomes `9876543210`, and a number saved
 * in that form before this rule shows as its 10 digits.
 */
export function toPhoneDigits(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits.slice(0, PHONE_LENGTH);
}

/** The message for a typed phone, or null. Blank is not an error here: it is "not given yet". */
export function phoneError(value) {
  const digits = String(value ?? '').trim();
  if (!digits) return null;
  return INDIAN_MOBILE.test(digits) ? null : PHONE_MESSAGE;
}
