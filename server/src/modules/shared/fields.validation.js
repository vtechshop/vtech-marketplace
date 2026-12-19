import { z } from 'zod';
import * as rules from './fieldRules.js';

/**
 * Zod adapters for `fieldRules.js`, the rules shared byte-for-byte with the
 * website and the app.
 *
 * A schema built here:
 *   - answers with the same sentence the website and the app show, because
 *     it IS the same function;
 *   - outputs the cleaned value (`+91 98765 43210` -> `9876543210`, an email
 *     lower-cased, a GSTIN upper-cased), so controllers store what the rule
 *     returned, not what was typed.
 *
 * `field(check)`         required: missing, blank or not a string is refused.
 * `optionalField(check)` may be absent (left unchanged); blank or null means
 *                        "clear it" and outputs null; anything typed is checked.
 */

/** The sentence a check gives for an empty value, for "required" messages. */
const requiredMessage = (check, options) =>
  check('', { ...options, required: true }).error ?? 'This field is required';

export function field(check, options = {}) {
  return z
    .string({ error: requiredMessage(check, options) })
    .transform((raw, ctx) => {
      const { value, error } = check(raw, { ...options, required: true });
      if (error) {
        ctx.addIssue({ code: 'custom', message: error });
        return z.NEVER;
      }
      return value;
    });
}

export function optionalField(check, options = {}) {
  return z.preprocess(
    (raw) => (raw === null || (typeof raw === 'string' && raw.trim() === '') ? null : raw),
    field(check, options).nullable().optional(),
  );
}

// Ready-made fields, named for what they hold.
export const fields = Object.freeze({
  firstName: () => field(rules.checkFirstName),
  lastName: () => field(rules.checkLastName),
  personName: (label = 'Name') => field(rules.checkPersonName, { label }),
  email: (label = 'Email') => field(rules.checkEmail, { label }),
  newPassword: (label = 'Password') =>
    // Passwords are never transformed: z.string() keeps the exact characters.
    z.string({ error: `${label} is required` }).superRefine((raw, ctx) => {
      const { error } = rules.checkNewPassword(raw, { label });
      if (error) ctx.addIssue({ code: 'custom', message: error });
    }),
  mobile: (label = 'Mobile number') => field(rules.checkIndianMobile, { label }),
  phone: (label = 'Phone number') => field(rules.checkIndianPhone, { label }),
  businessName: (label = 'Business name', limits = rules.LIMITS.businessName) =>
    field(rules.checkBusinessName, { label, ...limits }),
  addressLine: (label = 'Address line 1') => field(rules.checkAddressLine, { label }),
  city: (label = 'City') => field(rules.checkCity, { label }),
  state: (label = 'State') => field(rules.checkState, { label }),
  pincode: (label = 'PIN code') => field(rules.checkPincode, { label }),
  pan: (label = 'PAN') => field(rules.checkPan, { label }),
  gstin: (label = 'GSTIN') => field(rules.checkGstin, { label }),
  website: (label = 'Website') => field(rules.checkWebsite, { label }),
  referralCode: (label = 'Referral code') => field(rules.checkReferralCode, { label }),
  productName: (label = 'Product name') => field(rules.checkProductName, { label }),
});

/** The optional twins of `fields`: absent = unchanged, blank = cleared. */
export const optionalFields = Object.freeze({
  personName: (label = 'Name') => optionalField(rules.checkPersonName, { label }),
  email: (label = 'Email') => optionalField(rules.checkEmail, { label }),
  mobile: (label = 'Mobile number') => optionalField(rules.checkIndianMobile, { label }),
  phone: (label = 'Phone number') => optionalField(rules.checkIndianPhone, { label }),
  addressLine: (label = 'Address line 2') =>
    optionalField(rules.checkAddressLine, { label, min: 1 }),
  text: (label, max) => optionalField(rules.checkText, { label, max }),
  city: (label = 'City') => optionalField(rules.checkCity, { label }),
  state: (label = 'State') => optionalField(rules.checkState, { label }),
  pincode: (label = 'PIN code') => optionalField(rules.checkPincode, { label }),
  pan: (label = 'PAN') => optionalField(rules.checkPan, { label }),
  gstin: (label = 'GSTIN') => optionalField(rules.checkGstin, { label }),
  website: (label = 'Website') => optionalField(rules.checkWebsite, { label }),
});

export { rules };
