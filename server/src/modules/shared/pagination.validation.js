import { z } from 'zod';

/**
 * ==========================================================================
 *  SHARED PAGINATION BOUNDS (Phase N4)
 * ==========================================================================
 *
 * Every list endpoint already had a `limit` ceiling. Almost none had a `page`
 * ceiling, and that asymmetry is the whole point of this file.
 *
 * ---------------------------------------------------------------------------
 * WHY AN UNBOUNDED `page` IS THE EXPENSIVE ONE
 * ---------------------------------------------------------------------------
 * A capped `limit` bounds the RESPONSE. It does not bound the WORK. Offset
 * pagination is implemented as `$skip`, and MongoDB skips by walking and
 * discarding: `?page=5000000&limit=100` asks the server to step over five
 * hundred million index entries and return nothing. The response is an empty
 * array — the request looks harmless in an access log — and the query occupied a
 * connection for the whole walk.
 *
 * That makes it a better denial-of-service primitive than a large `limit`,
 * because the cost is invisible at both ends: cheap for the attacker to send,
 * empty in the log, and it is over the collection's own index rather than
 * anything the response reveals.
 *
 * ---------------------------------------------------------------------------
 * WHY 10,000 AND NOT SOMETHING TIGHTER
 * ---------------------------------------------------------------------------
 * The ceiling has to be above every legitimate use and below the point where
 * the skip is the dominant cost. At the largest `limit` this API offers (100),
 * page 10,000 reaches the 1,000,000th record — past the end of every list a
 * human paginates through, and past the end of most that a script does.
 *
 * It is also not an invention: three schemas in this codebase already chose
 * `.max(10_000)` independently. Adopting the number that was already being
 * reached for keeps this a consolidation rather than a new policy.
 *
 * ---------------------------------------------------------------------------
 * WHY NOT CURSOR PAGINATION
 * ---------------------------------------------------------------------------
 * Cursor pagination removes the skip entirely and is the correct answer for a
 * feed. It is the WRONG answer for these endpoints: an admin table needs
 * "page 7 of 412", a total count, and the ability to jump — none of which a
 * cursor gives without keeping the offset query anyway. Converting the API
 * would also be a breaking contract change across 21 endpoints to solve a
 * problem a bound solves for free.
 *
 * The place cursor pagination would genuinely pay is a sweep over the
 * settlement ledger, which is already written as a bounded `.limit()` walk
 * rather than as pages. See docs/SETTLEMENT.md.
 */

/**
 * The deepest page any endpoint will serve.
 *
 * Exported so a test can assert the boundary rather than hard-coding a number
 * that would drift away from this file.
 */
export const MAX_PAGE = 10_000;

/**
 * Bounded page number.
 *
 * Rejecting rather than clamping is deliberate. Clamping would answer
 * `?page=999999` with page 10,000's contents — a silently wrong answer that a
 * client cannot detect. A 422 says exactly what happened.
 */
export const pageParam = () => z.coerce.number().int().min(1).max(MAX_PAGE).default(1);

/**
 * Bounded page size.
 *
 * @param {number} max      the largest page this endpoint will serve
 * @param {number} fallback what a caller gets when they ask for nothing
 */
export const limitParam = (max, fallback) =>
  z.coerce.number().int().min(1).max(max).default(fallback);

export default { MAX_PAGE, pageParam, limitParam };
