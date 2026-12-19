/**
 * A phone number as a person types or pastes it, kept to its 10 digits —
 * the website's `features/vendor/phone.js` `toPhoneDigits`.
 *
 * Anything but digits is dropped, and the field never holds more than 10. A
 * pasted "+91 98765 43210" or "098765 43210" becomes "9876543210" rather than
 * being cut to its first ten digits ("9198765432"). Whether the 10 digits make
 * a valid mobile number is `checkIndianMobile`'s decision, not this one's.
 */
export const PHONE_LENGTH = 10;

export function toPhoneDigits(value: unknown): string {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits.slice(0, PHONE_LENGTH);
}

/** Digits only, at most `length` of them — a PIN code as it is typed or pasted. */
export function toDigits(value: unknown, length: number): string {
  return String(value ?? '').replace(/\D/g, '').slice(0, length);
}
