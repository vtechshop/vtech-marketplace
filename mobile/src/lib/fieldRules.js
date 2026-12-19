/**
 * ==========================================================================
 *  FIELD RULES: one definition of "valid" for the server, website and app
 * ==========================================================================
 *
 * THIS FILE EXISTS THREE TIMES, BYTE FOR BYTE:
 *
 *   server/src/modules/shared/fieldRules.js   <- the one you edit
 *   client/src/lib/fieldRules.js              <- copy
 *   mobile/src/lib/fieldRules.js              <- copy
 *
 * `server/tests/unit/fieldRules.test.js` and
 * `mobile/__tests__/fieldRulesParity.test.ts` fail when the copies differ, so
 * a rule cannot change on one side only. Edit this file, then copy it over the
 * other two.
 *
 * It imports nothing and uses no `new URL()` and no Unicode property escapes,
 * so the same bytes run unchanged in Node, in the browser and in Hermes.
 *
 * Every check returns `{ value, error }`:
 *   - `error` is null when the input is acceptable, otherwise a sentence fit to
 *     show the person who typed it;
 *   - `value` is the cleaned value to SAVE (trimmed, spaces collapsed,
 *     upper/lower-cased, a phone reduced to its 10 digits). Store `value`,
 *     never the raw input.
 *
 * These rules apply to what people TYPE. They are deliberately not copied onto
 * the Mongoose models: Mongoose re-validates every field of a document on
 * save, so a model-level rule would stop a person with an older, looser value
 * (a phone saved as "+91 98400 00000") from changing their password. Logging
 * in is never checked against them either: an account must always be able to
 * sign in with the email it was created with.
 */

const ok = (value) => ({ value, error: null });
const fail = (error) => ({ value: null, error });

/** Lengths and sizes, per field. Screens read these for `maxLength`. */
export const LIMITS = Object.freeze({
  firstName: Object.freeze({ min: 2, max: 60 }),
  lastName: Object.freeze({ min: 1, max: 60 }),
  fullName: Object.freeze({ min: 2, max: 100 }),
  displayName: Object.freeze({ min: 2, max: 80 }),
  email: Object.freeze({ max: 254 }),
  password: Object.freeze({ min: 8, max: 64 }),
  mobile: Object.freeze({ length: 10 }),
  phone: Object.freeze({ max: 16 }),
  businessName: Object.freeze({ min: 2, max: 150 }),
  addressLine: Object.freeze({ min: 3, max: 200 }),
  landmark: Object.freeze({ max: 120 }),
  city: Object.freeze({ min: 2, max: 60 }),
  state: Object.freeze({ min: 2, max: 60 }),
  pincode: Object.freeze({ length: 6 }),
  gstin: Object.freeze({ length: 15 }),
  pan: Object.freeze({ length: 10 }),
  website: Object.freeze({ max: 300 }),
  referralCode: Object.freeze({ min: 4, max: 16 }),
  productName: Object.freeze({ min: 3, max: 200 }),
  productShortDescription: Object.freeze({ max: 500 }),
  productDescription: Object.freeze({ max: 20000 }),
});

// ---------------------------------------------------------------------------
//  Text helpers
// ---------------------------------------------------------------------------

/** Control characters (tab and newline are handled separately). */
// oxlint-disable-next-line no-control-regex -- matching them is the point
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

/** A single-line value: trimmed, runs of whitespace collapsed to one space. */
export function singleLine(raw) {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
}

/** A letter in any script: ASCII letters, or anything outside ASCII. */
const HAS_LETTER = /[A-Za-zÀ-￿]/;

/**
 * Plain text with a length range. Use for fields without a format of their own.
 *
 * @param {unknown} raw
 * @param {{ label: string, min?: number, max: number, required?: boolean, multiline?: boolean }} options
 */
export function checkText(raw, { label, min = 1, max, required = true, multiline = false }) {
  const value = multiline ? (typeof raw === 'string' ? raw.trim() : '') : singleLine(raw);
  if (!value) return required ? fail(`${label} is required`) : ok(null);
  if (CONTROL.test(value)) return fail(`${label} contains characters that are not allowed`);
  if (value.length < min) return fail(`${label} must be at least ${min} characters`);
  if (value.length > max) return fail(`${label} must be at most ${max} characters`);
  return ok(value);
}

// ---------------------------------------------------------------------------
//  Names
// ---------------------------------------------------------------------------

/**
 * Digits and symbols no person's name contains. Letters in every script are
 * allowed (Tamil and Hindi names included), and so are the space, full stop,
 * apostrophe and hyphen: "R. Kumar", "D'Souza", "Mary-Ann", "S Arun".
 */
const NAME_FORBIDDEN = /[0-9!"#$%&()*+,/:;<=>?@[\\\]^_`{|}~]/;

/**
 * A person's name.
 *
 * @param {unknown} raw
 * @param {{ label?: string, min?: number, max?: number, required?: boolean }} [options]
 */
export function checkPersonName(raw, { label = 'Name', min = LIMITS.fullName.min, max = LIMITS.fullName.max, required = true } = {}) {
  const value = singleLine(raw);
  if (!value) return required ? fail(`${label} is required`) : ok(null);
  if (CONTROL.test(value) || NAME_FORBIDDEN.test(value)) {
    return fail(`${label} can contain letters, spaces, full stops, apostrophes and hyphens only`);
  }
  if (!HAS_LETTER.test(value)) return fail(`${label} must contain letters`);
  if (/^[.'-]/.test(value)) return fail(`${label} must start with a letter`);
  if (value.length < min) return fail(`${label} must be at least ${min} characters`);
  if (value.length > max) return fail(`${label} must be at most ${max} characters`);
  return ok(value);
}

export const checkFirstName = (raw, options = {}) =>
  checkPersonName(raw, { label: 'First name', ...LIMITS.firstName, ...options });

/** One letter is enough: initials are common as surnames ("Arun K"). */
export const checkLastName = (raw, options = {}) =>
  checkPersonName(raw, { label: 'Last name', ...LIMITS.lastName, ...options });

/** Symbols a business name has no use for. `&`, `.`, `,`, `(`, `)`, `/`, `'`, `-` and `@` stay allowed. */
const BUSINESS_FORBIDDEN = /[<>{}[\]\\^~|$%*=;"`]/;

/**
 * A business, shop or company name, or a public display name.
 *
 * @param {unknown} raw
 * @param {{ label?: string, min?: number, max?: number, required?: boolean }} [options]
 */
export function checkBusinessName(raw, { label = 'Business name', min = LIMITS.businessName.min, max = LIMITS.businessName.max, required = true } = {}) {
  const value = singleLine(raw);
  if (!value) return required ? fail(`${label} is required`) : ok(null);
  if (CONTROL.test(value) || BUSINESS_FORBIDDEN.test(value)) {
    return fail(`${label} contains characters that are not allowed`);
  }
  if (!/[A-Za-z0-9À-￿]/.test(value)) return fail(`${label} must contain letters or numbers`);
  if (value.length < min) return fail(`${label} must be at least ${min} characters`);
  if (value.length > max) return fail(`${label} must be at most ${max} characters`);
  return ok(value);
}

// ---------------------------------------------------------------------------
//  Email
// ---------------------------------------------------------------------------

const EMAIL =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;

/**
 * Endings that are not real top-level domains but are one key away from
 * `.com`, `.net`, `.org` or `.in`. "user@gmail.cpm" has a valid SHAPE, so a
 * format check alone accepts it; this list is what refuses it.
 */
const MISTYPED_TLDS = Object.freeze({
  con: 'com', cpm: 'com', cmo: 'com', ocm: 'com', vom: 'com', xom: 'com',
  comm: 'com', coom: 'com', clm: 'com', cim: 'com', cok: 'com', ccom: 'com',
  nte: 'net', nett: 'net', ogr: 'org', orgg: 'org',
});

/** Misspellings of the providers most people here use. Any other provider is fine. */
const MISTYPED_DOMAINS = Object.freeze({
  'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gamil.com': 'gmail.com',
  'gnail.com': 'gmail.com', 'gmaill.com': 'gmail.com', 'gmal.com': 'gmail.com',
  'gmil.com': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.cm': 'gmail.com',
  'gmail.om': 'gmail.com', 'gmail.in': 'gmail.com',
  'yaho.com': 'yahoo.com', 'yahooo.com': 'yahoo.com', 'yahoo.co': 'yahoo.com',
  'hotmial.com': 'hotmail.com', 'hotmai.com': 'hotmail.com', 'hotmail.co': 'hotmail.com',
  'outlok.com': 'outlook.com', 'outloo.com': 'outlook.com',
  'redifmail.com': 'rediffmail.com', 'rediffmail.co': 'rediffmail.com',
  'iclod.com': 'icloud.com', 'icloud.co': 'icloud.com',
});

/**
 * An email address to SAVE: trimmed, lower-cased, well formed, and not an
 * obvious typo of a real domain. Any provider is accepted.
 *
 * Not for signing in — see the note at the top of the file.
 */
export function checkEmail(raw, { label = 'Email', required = true } = {}) {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!value) return required ? fail(`${label} is required`) : ok(null);
  if (value.length > LIMITS.email.max) return fail(`${label} is too long`);
  const at = value.lastIndexOf('@');
  if (!EMAIL.test(value) || at > 64) return fail('Enter a valid email address, like name@example.com');

  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  const tld = domain.slice(domain.lastIndexOf('.') + 1);
  let suggestion = MISTYPED_DOMAINS[domain] || null;
  if (!suggestion && MISTYPED_TLDS[tld]) {
    suggestion = `${domain.slice(0, domain.length - tld.length)}${MISTYPED_TLDS[tld]}`;
  }
  if (suggestion) return fail(`Check the email address. Did you mean ${local}@${suggestion}?`);
  return ok(value);
}

// ---------------------------------------------------------------------------
//  Phone numbers (India)
// ---------------------------------------------------------------------------

/** Spaces, hyphens and brackets people type between digits. */
const PHONE_SEPARATORS = /[\s\-()]/g;

/**
 * An Indian mobile number: exactly 10 digits, starting 6-9.
 *
 * "+91" in front is accepted (it is what a phone's contact picker pastes) and
 * dropped. Anything else is refused: an 11th digit, letters, a different
 * country code. The saved value is the 10 digits alone.
 */
export function checkIndianMobile(raw, { label = 'Mobile number', required = true } = {}) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return required ? fail(`${label} is required`) : ok(null);
  const compact = text.replace(PHONE_SEPARATORS, '');
  if (!/^\+?[0-9]+$/.test(compact)) return fail(`${label} can contain digits only`);
  let digits = compact;
  if (compact.startsWith('+')) {
    if (!compact.startsWith('+91')) return fail(`Enter an Indian ${label.toLowerCase()} (+91)`);
    digits = compact.slice(3);
  }
  if (digits.length !== LIMITS.mobile.length) return fail(`${label} must be exactly 10 digits`);
  if (!/^[6-9]/.test(digits)) return fail(`Enter a valid ${label.toLowerCase()} starting with 6, 7, 8 or 9`);
  return ok(digits);
}

/**
 * A business phone: an Indian mobile number, or a landline with its STD code
 * written with the leading 0 (0422 2345678). Shops and offices list landlines.
 */
export function checkIndianPhone(raw, { label = 'Phone number', required = true } = {}) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return required ? fail(`${label} is required`) : ok(null);
  const compact = text.replace(PHONE_SEPARATORS, '');
  if (/^0[1-9][0-9]{9}$/.test(compact)) return ok(compact);
  const mobile = checkIndianMobile(text, { label });
  if (!mobile.error) return mobile;
  return fail(`Enter a 10-digit mobile number, or a landline with its STD code (like 0422 2345678)`);
}

// ---------------------------------------------------------------------------
//  Address
// ---------------------------------------------------------------------------

/**
 * @param {unknown} raw
 * @param {{ label?: string, required?: boolean, min?: number, max?: number }} [options]
 */
export function checkAddressLine(raw, { label = 'Address', required = true, min = LIMITS.addressLine.min, max = LIMITS.addressLine.max } = {}) {
  return checkText(raw, { label, min, max, required });
}

/** Digits and symbols no city or state name contains. `&`, `(`, `)`, `.`, `'`, `-` stay allowed. */
const PLACE_FORBIDDEN = /[0-9!"#$%*+,/:;<=>?@[\\\]^_`{|}~]/;

function checkPlace(raw, label, limits, required) {
  const value = singleLine(raw);
  if (!value) return required ? fail(`${label} is required`) : ok(null);
  if (CONTROL.test(value) || PLACE_FORBIDDEN.test(value) || !HAS_LETTER.test(value)) {
    return fail(`${label} can contain letters and spaces only`);
  }
  if (value.length < limits.min) return fail(`${label} must be at least ${limits.min} characters`);
  if (value.length > limits.max) return fail(`${label} must be at most ${limits.max} characters`);
  return ok(value);
}

export const checkCity = (raw, { label = 'City', required = true } = {}) =>
  checkPlace(raw, label, LIMITS.city, required);

export const checkState = (raw, { label = 'State', required = true } = {}) =>
  checkPlace(raw, label, LIMITS.state, required);

/** An Indian PIN code: six digits, not starting with 0. */
export function checkPincode(raw, { label = 'PIN code', required = true } = {}) {
  const value = typeof raw === 'string' ? raw.replace(/\s/g, '') : '';
  if (!value) return required ? fail(`${label} is required`) : ok(null);
  if (!/^[1-9][0-9]{5}$/.test(value)) return fail(`Enter a valid 6-digit ${label}`);
  return ok(value);
}

// ---------------------------------------------------------------------------
//  Countries and their states
// ---------------------------------------------------------------------------

/** India's 28 states and 8 union territories, as the Government of India names them. */
export const INDIAN_STATES = Object.freeze([
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat',
  'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh',
  'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan',
  'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
]);
export const INDIAN_UNION_TERRITORIES = Object.freeze([
  'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi',
  'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry',
]);

/**
 * The countries an address may be in, each with its own states and postal
 * code rule. Only India today: delivery (Shiprocket), the phone rule (+91) and
 * the PIN code are Indian, so offering another country would accept an address
 * nothing can deliver to. Supporting one later is one entry here — its
 * `regions` fill the State list and `postal` checks its postal code — and every
 * form and the server follow.
 */
export const COUNTRIES = Object.freeze([
  Object.freeze({
    name: 'India',
    regionLabel: 'State',
    regions: Object.freeze([...INDIAN_STATES, ...INDIAN_UNION_TERRITORIES].sort()),
    postalLabel: 'PIN code',
    postalLength: 6,
    postal: (raw, options) => checkPincode(raw, options),
  }),
]);
export const DEFAULT_COUNTRY = 'India';
export const COUNTRY_NAMES = Object.freeze(COUNTRIES.map((country) => country.name));

const placeKey = (raw) =>
  String(raw ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z]+/g, ' ').trim();

/** Older spellings and what map services return, to the official name. */
const REGION_ALIASES = Object.freeze({
  orissa: 'Odisha',
  pondicherry: 'Puducherry',
  uttaranchal: 'Uttarakhand',
  'new delhi': 'Delhi',
  'nct of delhi': 'Delhi',
  'national capital territory of delhi': 'Delhi',
  'andaman and nicobar': 'Andaman and Nicobar Islands',
  'dadra and nagar haveli': 'Dadra and Nagar Haveli and Daman and Diu',
  'daman and diu': 'Dadra and Nagar Haveli and Daman and Diu',
});

/** The country entry for a name (any case), or null. */
export function findCountry(name) {
  const key = placeKey(name);
  return COUNTRIES.find((country) => placeKey(country.name) === key) ?? null;
}

/** The states of a country, for a dropdown. Empty for an unknown country. */
export function regionsFor(countryName) {
  return findCountry(countryName)?.regions ?? [];
}

/** The official name of a state of `countryName` ("tamil nadu", "Orissa" → itself), or null. */
export function matchRegion(raw, countryName) {
  const country = findCountry(countryName);
  if (!country) return null;
  const key = placeKey(raw);
  if (!key) return null;
  return country.regions.find((region) => placeKey(region) === key) ??
    (country.regions.includes(REGION_ALIASES[key]) ? REGION_ALIASES[key] : null);
}

/** A country from `COUNTRIES`. */
export function checkCountry(raw, { label = 'Country', required = true } = {}) {
  const value = singleLine(raw);
  if (!value) return required ? fail(`${label} is required`) : ok(null);
  const country = findCountry(value);
  return country ? ok(country.name) : fail(`Choose a ${label.toLowerCase()} from the list`);
}

/** A state of the given country, from its list. */
export function checkRegion(raw, countryName, { label, required = true } = {}) {
  const country = findCountry(countryName);
  const name = label ?? country?.regionLabel ?? 'State';
  const value = singleLine(raw);
  if (!value) return required ? fail(`${name} is required`) : ok(null);
  if (!country) return fail('Choose a country first');
  const region = matchRegion(value, country.name);
  return region ? ok(region) : fail(`Choose a ${name.toLowerCase()} in ${country.name} from the list`);
}

/** The postal code, by the country's own rule (India: a 6-digit PIN code). */
export function checkPostalCode(raw, countryName, { label, required = true } = {}) {
  const country = findCountry(countryName);
  if (!country) return fail('Choose a country first');
  return country.postal(raw, { label: label ?? country.postalLabel, required });
}

// ---------------------------------------------------------------------------
//  Tax identifiers
// ---------------------------------------------------------------------------

const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const BASE36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** The 15th character of a GSTIN, computed from the first 14 (the published GSTN check). */
export function gstinCheckCharacter(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const product = BASE36.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return BASE36[(36 - (sum % 36)) % 36];
}

/** The PAN a GSTIN is built on: characters 3 to 12. */
export function panFromGstin(gstin) {
  return typeof gstin === 'string' && gstin.length === 15 ? gstin.slice(2, 12) : null;
}

/** A PAN: AAAAA9999A. Upper-cased, spaces removed. */
export function checkPan(raw, { label = 'PAN', required = true } = {}) {
  const value = typeof raw === 'string' ? raw.replace(/\s/g, '').toUpperCase() : '';
  if (!value) return required ? fail(`${label} is required`) : ok(null);
  if (!PAN.test(value)) return fail(`Enter a valid 10-character ${label}, like ABCDE1234F`);
  return ok(value);
}

/**
 * A GSTIN: 15 characters, its state code, the PAN inside it, and its check
 * character. A single mistyped character fails the check character.
 */
export function checkGstin(raw, { label = 'GSTIN', required = true } = {}) {
  const value = typeof raw === 'string' ? raw.replace(/\s/g, '').toUpperCase() : '';
  if (!value) return required ? fail(`${label} is required`) : ok(null);
  if (value.length !== LIMITS.gstin.length || !GSTIN.test(value)) {
    return fail(`Enter a valid 15-character ${label}, like 33ABCDE1234F1Z5`);
  }
  const state = Number(value.slice(0, 2));
  if (state < 1 || (state > 38 && state !== 97 && state !== 99)) {
    return fail(`${label} starts with an unknown state code`);
  }
  if (gstinCheckCharacter(value) !== value[14]) {
    return fail(`This ${label} is not valid. Check it for a mistyped character`);
  }
  return ok(value);
}

/** When both are given, the PAN must be the one the GSTIN was issued on. */
export function checkGstinMatchesPan(gstin, pan) {
  if (!gstin || !pan) return null;
  return panFromGstin(gstin) === pan ? null : 'The GSTIN does not belong to this PAN';
}

// ---------------------------------------------------------------------------
//  Password
// ---------------------------------------------------------------------------

/**
 * A NEW password (registration, reset, change). Never trimmed or altered.
 *
 * 64 is the ceiling because passwords are hashed with bcrypt, which ignores
 * everything after the 72nd byte. Existing passwords are not re-checked:
 * signing in only needs the password to match.
 */
export function checkNewPassword(raw, { label = 'Password' } = {}) {
  if (typeof raw !== 'string' || raw.length === 0) return fail(`${label} is required`);
  if (raw.length < LIMITS.password.min) return fail(`${label} must be at least ${LIMITS.password.min} characters`);
  if (raw.length > LIMITS.password.max) return fail(`${label} must be at most ${LIMITS.password.max} characters`);
  if (!/[a-z]/.test(raw)) return fail(`${label} must contain a lowercase letter`);
  if (!/[A-Z]/.test(raw)) return fail(`${label} must contain an uppercase letter`);
  if (!/[0-9]/.test(raw)) return fail(`${label} must contain a number`);
  if (/^\s|\s$/.test(raw)) return fail(`${label} cannot start or end with a space`);
  return ok(raw);
}

/** The "confirm password" box. Returns an error sentence, or null. */
export function checkPasswordConfirmation(password, confirmation) {
  if (!confirmation) return 'Confirm your password';
  return password === confirmation ? null : 'The passwords do not match';
}

// ---------------------------------------------------------------------------
//  Links and codes
// ---------------------------------------------------------------------------

/**
 * A website: http or https only, with a real host name. Never `javascript:`,
 * `data:` or anything else a link could execute.
 */
const WEBSITE =
  /^https?:\/\/[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,24}(?::[0-9]{2,5})?(?:[/?#][^\s]*)?$/i;

export function checkWebsite(raw, { label = 'Website', required = false } = {}) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return required ? fail(`${label} is required`) : ok(null);
  if (value.length > LIMITS.website.max) return fail(`${label} must be at most ${LIMITS.website.max} characters`);
  if (!WEBSITE.test(value)) return fail(`Enter a full ${label.toLowerCase()} address starting with https://`);
  return ok(value);
}

/** A referral code: 4 to 16 letters or digits, upper-cased. */
export function checkReferralCode(raw, { label = 'Referral code', required = true } = {}) {
  const value = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!value) return required ? fail(`${label} is required`) : ok(null);
  if (!/^[A-Z0-9]+$/.test(value)) return fail(`${label} can contain letters and numbers only`);
  if (value.length < LIMITS.referralCode.min || value.length > LIMITS.referralCode.max) {
    return fail(`${label} must be ${LIMITS.referralCode.min} to ${LIMITS.referralCode.max} characters`);
  }
  return ok(value);
}

// ---------------------------------------------------------------------------
//  Products
// ---------------------------------------------------------------------------

export const checkProductName = (raw, { label = 'Product name', required = true } = {}) =>
  checkText(raw, { label, ...LIMITS.productName, required });

/**
 * @param {unknown} raw
 * @param {{ label?: string, required?: boolean, max?: number }} [options]
 */
export const checkProductDescription = (raw, { label = 'Description', required = false, max = LIMITS.productDescription.max } = {}) =>
  checkText(raw, { label, min: 1, max, required, multiline: true });
