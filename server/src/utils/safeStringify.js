import { isSecretKey, REDACTED } from '../observability/redact.js';

/**
 * ==========================================================================
 *  SAFE, DETERMINISTIC, SECRET-FREE SERIALISATION
 * ==========================================================================
 *
 * `JSON.stringify` is wrong for comparing two application objects in three
 * separate ways, and `auditLog.service.js` was hitting all three.
 *
 * ---------------------------------------------------------------------------
 * 1. IT THROWS ON A CYCLE
 * ---------------------------------------------------------------------------
 *     TypeError: Converting circular structure to JSON
 *
 * `diff()` is called from nineteen sites and its throw propagates out of
 * `recordAudit`, so the audit entry is LOST — and lost for exactly the changes
 * carrying rich objects, which are the ones most worth recording. Observed on
 * `NOTIFICATION_PREFERENCE_CHANGED`.
 *
 * ---------------------------------------------------------------------------
 * 2. IT IS KEY-ORDER SENSITIVE
 * ---------------------------------------------------------------------------
 *     JSON.stringify({ a: 1, b: 2 }) !== JSON.stringify({ b: 2, a: 1 })
 *
 * The two objects are equal and the comparison says they differ. Mongoose hands
 * back key orders that depend on how a document was built — `.toObject()` on a
 * freshly constructed document and on one loaded from the database do not
 * agree — so this produced audit entries recording changes that never happened.
 * A reviewer reading the trail cannot tell those from real ones, which quietly
 * devalues the whole log.
 *
 * Sorting keys fixes it. That is what "deterministic" means here: the same
 * VALUE always produces the same string, whatever order it was assembled in.
 *
 * ---------------------------------------------------------------------------
 * 3. IT SERIALISES SECRETS
 * ---------------------------------------------------------------------------
 * `AuditLog` is a durable, admin-readable collection. Anything that reaches it
 * is there for years. A `before`/`after` pair on a user document that included
 * `password` or `tokenHash` would be a stored credential.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS SHARES `isSecretKey` WITH THE LOGGER, BUT NOT THE TRAVERSAL
 * ---------------------------------------------------------------------------
 * The POLICY — which key names name a secret — must be one list. Two lists
 * drift, and the day they drift is the day one of them is missing the field
 * that leaks. So `observability/redact.js` owns it and this imports it.
 *
 * The TRAVERSAL is deliberately separate, because the two callers need opposite
 * things:
 *
 *   the logger  truncates strings at 2,000 chars and arrays at 20 items, so one
 *               log line cannot become a megabyte during an error burst
 *
 *   this        must NOT truncate. Two 5,000-character descriptions differing
 *               only at character 4,000 would serialise identically after
 *               truncation, and the audit trail would record "nothing changed"
 *               about a change that happened. Silence about a real edit is a
 *               worse failure than a long string
 *
 * Sharing the bounds to save a function would have traded a correctness
 * property for a small amount of code.
 */

/** Depth ceiling. Far below any real document, and stops a pathological graph. */
const MAX_DEPTH = 12;

/**
 * Keys that are noise rather than secrets: they change on every write and mean
 * nothing to a reviewer, so including them would make every diff non-empty.
 *
 * `_id` and `updatedAt` are excluded by `diff()` itself at the top level; these
 * are the ones that appear NESTED, inside sub-documents, where the top-level
 * filter cannot see them.
 */
const NOISE_KEYS = new Set(['__v', 'updatedAt']);

function serialise(value, depth, seen) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';

  const type = typeof value;

  if (type === 'string') return JSON.stringify(value);
  if (type === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (type === 'boolean') return String(value);
  if (type === 'bigint') return `${value}n`;
  // A function in an audited object is an accident, not data.
  if (type === 'function') return '"[function]"';
  if (type === 'symbol') return JSON.stringify(value.toString());

  if (value instanceof Date) return JSON.stringify(value.toISOString());

  /**
   * ObjectId, Decimal128, Buffer and friends.
   *
   * Checked BEFORE the cycle guard and before `toObject`, because a raw
   * ObjectId walked as a plain object serialises as its internal byte array —
   * which compares unequal to an equivalent id built a different way, and reads
   * as gibberish in an audit entry.
   */
  if (typeof value.toHexString === 'function') return JSON.stringify(value.toHexString());

  if (depth >= MAX_DEPTH) return '"[depth limit]"';

  /**
   * Cycles.
   *
   * Tracked per BRANCH, not globally: `seen` has the current object removed on
   * the way out. A document that legitimately references the same sub-document
   * from two sibling fields is not a cycle, and marking the second one
   * `[circular]` would report a spurious difference between two identical
   * values depending on which branch was walked first.
   */
  if (seen.has(value)) return '"[circular]"';
  seen.add(value);

  let output;

  if (Array.isArray(value)) {
    // Order is meaningful in an array — never sorted.
    output = `[${value.map((item) => serialise(item, depth + 1, seen)).join(',')}]`;
  } else {
    const source = typeof value.toObject === 'function' ? value.toObject() : value;

    const parts = [];
    // THE DETERMINISM. Sorted, so assembly order cannot fabricate a difference.
    for (const key of Object.keys(source).sort()) {
      if (NOISE_KEYS.has(key)) continue;

      const item = isSecretKey(key)
        ? JSON.stringify(REDACTED)
        : serialise(source[key], depth + 1, seen);

      parts.push(`${JSON.stringify(key)}:${item}`);
    }
    output = `{${parts.join(',')}}`;
  }

  seen.delete(value);
  return output;
}

/**
 * Serialise for COMPARISON and for storage in the audit trail.
 *
 * Never throws. That is the contract the callers depend on: `recordAudit` is
 * called from inside business transactions, and a serialiser that threw would
 * turn "the audit line is ugly" into "the payout rolled back".
 *
 * @param {unknown} value
 * @returns {string}
 */
export function safeStringify(value) {
  try {
    return serialise(value, 0, new Set());
  } catch (error) {
    /**
     * A getter on the object threw, or a Proxy refused a trap. Returning a
     * marker rather than rethrowing means the comparison says "these differ"
     * and an entry is written — which is the safe direction. A spurious audit
     * entry is noise; a missing one is a gap in the record.
     */
    return `"[unserialisable: ${error?.name ?? 'error'}]"`;
  }
}

/**
 * Are two values equal, for audit purposes?
 *
 * The reason `diff()` calls this rather than comparing strings itself: the
 * comparison and the serialisation must use the same rules, and separating them
 * is how they drift.
 */
export function equalForAudit(a, b) {
  return safeStringify(a) === safeStringify(b);
}

export default { safeStringify, equalForAudit };
