/**
 * Neutralise every regex metacharacter in a user-supplied search term.
 *
 * WHY THIS IS A SHARED UTILITY AND NOT A LOCAL CONST
 * --------------------------------------------------
 * Three surfaces build a `RegExp` out of something a caller typed — the public
 * catalogue search, the admin user search, and the admin order-number search.
 * Each is one forgotten call away from the same two bugs, so the escape lives
 * in one place rather than being retyped correctly most of the time:
 *
 *   1. `.*` sent as a search term matches every document, turning a search box
 *      into a full collection scan on demand.
 *
 *   2. A nested quantifier such as `(a+)+$` backtracks catastrophically and
 *      pins a CPU core for as long as the caller cares to keep sending it.
 *
 * Neither is prevented by a length cap alone, and neither is visible in a code
 * review of the call site unless the escape is named there.
 *
 * `$&` in the replacement is the matched character, so `a.b` becomes `a\.b`.
 */
export function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export default escapeRegex;
