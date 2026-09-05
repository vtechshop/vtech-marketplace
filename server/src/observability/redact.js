/**
 * ==========================================================================
 *  REDACTION (Phase 7)
 * ==========================================================================
 *
 * Everything that reaches a log drain or an error tracker passes through here
 * first.
 *
 * WHY THIS IS NOT OPTIONAL
 * ------------------------
 * The services in this repository are already careful — `payout.service.js`
 * logs `error.message` and carries a comment saying "never the payload, it
 * carries a beneficiary token". That care is real and it is also unenforceable:
 * it lives in a comment, and the next person to add a log line will not read
 * it. One `logger.error('failed', { payload })` publishes a bank token to
 * Render's dashboard, to the log drain, into support tickets, and into whatever
 * error tracker is wired up — permanently, and in a place nobody thinks to look
 * for credentials.
 *
 * So the discipline is moved from a comment into a function that every log line
 * goes through whether its author thought about it or not.
 *
 * KEY-BASED, NOT VALUE-BASED
 * --------------------------
 * Redaction matches on the KEY, never on the shape of the value. Value-sniffing
 * ("does this look like a JWT?") fails in both directions: it misses an opaque
 * gateway token that looks like an order id, and it mangles a product
 * description that happens to contain a long word. A key called `token` is a
 * token regardless of what is in it, and that judgement does not depend on a
 * pattern staying accurate.
 *
 * The cost is that a secret stored under an innocuous key still escapes. That
 * is accepted and stated rather than papered over: this is a floor, not a
 * guarantee, and it is a much higher floor than a comment.
 */

/**
 * Key fragments that mean "this value must never be printed".
 *
 * Matched case-insensitively against the key, as a SUBSTRING — so `token`
 * catches `refreshToken`, `token_hash`, `beneficiaryToken` and `providerToken`
 * without any of them having to be listed. Over-matching is the intended
 * failure direction: a redacted field that did not need redacting costs a
 * debugging session, a leaked one costs a credential rotation.
 */
const SECRET_KEY_FRAGMENTS = Object.freeze([
  // Credentials and session material
  'password',
  'passwd',
  'secret',
  'token',
  'authorization',
  'auth_header',
  'cookie',
  'session',
  'credential',
  'apikey',
  'api_key',
  'privatekey',
  'private_key',
  'clientsecret',
  'client_secret',

  // Signatures. A webhook signature is not a credential we hold, but printing
  // it beside the body it signs hands over everything needed to replay it.
  'signature',
  'signed',
  'hmac',
  'digest',

  // One-time material
  'otp',
  'pin',
  'verificationcode',
  'resetcode',

  // Payment and payout instruments. This platform deliberately stores no bank
  // details (§ payout profile), but a PROVIDER RESPONSE can echo them back and
  // that response is exactly what gets logged when something goes wrong.
  'accountnumber',
  'account_number',
  'ifsc',
  'upi',
  'vpa',
  'beneficiary',
  'cardnumber',
  'card_number',
  'cvv',
  'expiry',
  'pan',
  'aadhaar',
  'aadhar',

  // Anything a developer explicitly marked
  'redact',
]);

/** The marker left behind. Deliberately not the empty string: an absent field
 *  and a removed field are different facts during an incident. */
export const REDACTED = '[redacted]';

/**
 * Structural limits.
 *
 * A log line is not a debugger. Without a ceiling, one `logger.error` carrying
 * a Mongoose document with populated relations writes a megabyte per
 * occurrence — and error paths are exactly where a burst happens. The limits
 * below keep a single line bounded no matter what is handed to it.
 */
const MAX_DEPTH = 6;
const MAX_ARRAY_ITEMS = 20;
const MAX_OBJECT_KEYS = 50;
const MAX_STRING_LENGTH = 2_000;

export function isSecretKey(key) {
  const normalised = String(key).toLowerCase().replace(/[\s-]/g, '');
  return SECRET_KEY_FRAGMENTS.some((fragment) => normalised.includes(fragment));
}

function truncateString(value) {
  if (value.length <= MAX_STRING_LENGTH) return value;
  return `${value.slice(0, MAX_STRING_LENGTH)}… [+${value.length - MAX_STRING_LENGTH} chars]`;
}

/**
 * Deep-copy a value with every secret-keyed field replaced.
 *
 * Returns a NEW structure and never mutates the input: a logger that quietly
 * emptied the object it was handed would corrupt the caller's own state, and
 * that bug would only ever appear on the error path.
 */
export function redact(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;

  const type = typeof value;

  if (type === 'string') return truncateString(value);
  if (type === 'number' || type === 'boolean') return value;
  if (type === 'bigint') return `${value}n`;
  if (type === 'function') return '[function]';
  if (type === 'symbol') return value.toString();

  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return { name: value.name, message: truncateString(value.message) };
  }
  // Mongoose ObjectId, Decimal128, and anything else that knows its own string.
  if (typeof value.toHexString === 'function') return value.toHexString();

  if (depth >= MAX_DEPTH) return '[depth limit]';

  /**
   * Cycles.
   *
   * `auditLog.service.js` has already been bitten by a circular structure —
   * `JSON.stringify` throws on one, and a throw inside a logger turns a handled
   * failure into an unhandled one. Tracking seen objects means the logger
   * survives anything it is handed, which is the whole job of a logger on an
   * error path.
   */
  if (seen.has(value)) return '[circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY_ITEMS).map((item) => redact(item, depth + 1, seen));
    if (value.length > MAX_ARRAY_ITEMS) {
      items.push(`[+${value.length - MAX_ARRAY_ITEMS} more]`);
    }
    return items;
  }

  // A Mongoose document is not a plain object; take its own fields only.
  const source = typeof value.toObject === 'function' ? value.toObject() : value;

  const output = {};
  let count = 0;

  for (const [key, item] of Object.entries(source)) {
    if (count >= MAX_OBJECT_KEYS) {
      output['[truncated]'] = `${Object.keys(source).length - MAX_OBJECT_KEYS} more keys`;
      break;
    }
    count += 1;

    output[key] = isSecretKey(key) ? REDACTED : redact(item, depth + 1, seen);
  }

  return output;
}

/**
 * Redact a log context object.
 *
 * Separate from `redact` so the entry point is explicit at every call site and
 * so a context that is not an object cannot silently become one.
 */
export function redactContext(context) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return undefined;
  return redact(context);
}

export default { redact, redactContext, isSecretKey, REDACTED };
