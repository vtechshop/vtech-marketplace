import AuditLog from "../models/AuditLog.js";
import logger from "../config/logger.js";
import { equalForAudit } from "../utils/safeStringify.js";
import { isSecretKey, REDACTED as REDACTED_MARKER } from "../observability/redact.js";

/**
 * Recording an audit entry (§36, §59).
 *
 * Two rules shape this service:
 *
 * 1. A failed audit write must not fail the business action. Losing an audit
 *    line is bad; rolling back a completed payout because the log was briefly
 *    unavailable is worse. Failures are logged loudly and swallowed — EXCEPT
 *    inside a transaction, where the caller has explicitly asked for
 *    all-or-nothing and we honour it.
 *
 * 2. Only changed fields are recorded. `diff()` below computes them, so callers
 *    pass whole documents and the service stores the delta.
 */

/**
 * Structural noise, dropped rather than redacted.
 *
 * Not secrets — they simply change on every write and mean nothing to a
 * reviewer, so keeping them would make every diff non-empty.
 */
const NOISE = new Set(["__v"]);

/**
 * Which key names name a secret is decided ONCE, in observability/redact.js,
 * and imported here.
 *
 * This module used to carry its own six-name deny list — password, tokenHash,
 * refreshToken, accessToken, replacedByTokenHash, __v. It was exact-match, so
 * it caught `refreshToken` and missed `refresh_token`; and it named no
 * signature, no API key and no bank field at all. Two redaction lists in one
 * codebase drift, and the day they drift is the day one of them is missing the
 * field that leaks. `isSecretKey` is a substring match over the full set, so
 * every name the old list held is still covered and the gaps are closed.
 */
function isRedactedKey(key) {
  return isSecretKey(key);
}

/**
 * Cycle-safe.
 *
 * `scrub` previously recursed without tracking what it had seen, so a circular
 * document sent it into the depth ceiling on every branch — and the value it
 * produced then hit `JSON.stringify`, which threw and lost the audit entry
 * entirely. See utils/safeStringify.js.
 */
function scrub(value, depth = 0, seen = new WeakSet()) {
  if (value === null || typeof value !== "object" || depth > 6) return value;
  if (value instanceof Date) return value;
  // ObjectId and friends: walking them as plain objects yields a byte array.
  if (typeof value.toHexString === "function") return value;

  if (seen.has(value)) return "[circular]";
  seen.add(value);

  if (Array.isArray(value)) {
    const items = value.map((item) => scrub(item, depth + 1, seen));
    seen.delete(value);
    return items;
  }

  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (NOISE.has(key)) continue;
    if (isRedactedKey(key)) {
      output[key] = REDACTED_MARKER;
      continue;
    }
    output[key] = scrub(item, depth + 1, seen);
  }

  seen.delete(value);
  return output;
}

function normalise(value) {
  if (value === null || value === undefined) return value;
  // Mongoose documents carry a large amount of internal state.
  if (typeof value.toObject === "function")
    return value.toObject({ depopulate: true });
  return value;
}

/**
 * Field-level difference between two states. Returns `null` when nothing
 * changed, which callers use to skip writing a no-op entry.
 */
export function diff(beforeInput, afterInput, { fields } = {}) {
  const before = scrub(normalise(beforeInput)) ?? {};
  const after = scrub(normalise(afterInput)) ?? {};

  const keys = fields ?? [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ];

  const changedBefore = {};
  const changedAfter = {};
  let changed = false;

  for (const key of keys) {
    if (isRedactedKey(key) || NOISE.has(key) || key === "_id" || key === "updatedAt") continue;

    const a = before[key];
    const b = after[key];

    /**
     * `equalForAudit`, not `JSON.stringify(a) === JSON.stringify(b)`.
     *
     * The old comparison had two failures. It THREW on a circular structure —
     * and the throw escaped `recordAudit`, so the entry was lost for exactly
     * the rich objects most worth recording. And it was KEY-ORDER SENSITIVE, so
     * two equal objects assembled differently — which Mongoose does routinely
     * between a constructed document and a loaded one — compared as changed and
     * wrote an audit entry about a change that never happened.
     *
     * See utils/safeStringify.js.
     */
    if (equalForAudit(a, b)) continue;

    changedBefore[key] = a ?? null;
    changedAfter[key] = b ?? null;
    changed = true;
  }

  return changed ? { before: changedBefore, after: changedAfter } : null;
}

/**
 * Write an audit entry.
 *
 *   await recordAudit({
 *     req,
 *     action: AUDIT_ACTIONS.PRODUCT_PRICE_UPDATED,
 *     resourceType: 'Product',
 *     resourceId: product._id,
 *     before: previous,
 *     after: product,
 *   });
 *
 * Pass `session` to join a transaction; pass `req` to capture actor and request
 * metadata automatically.
 */
export async function recordAudit({
  req,
  actor,
  actorRoles,
  seller,
  action,
  resourceType,
  resourceId = null,
  before = null,
  after = null,
  message,
  session,
  skipUnchanged = true,
  access,
} = {}) {
  if (!action) throw new TypeError("recordAudit requires an action");
  if (!resourceType) throw new TypeError("recordAudit requires a resourceType");

  /**
   * Phase N9. EVERYTHING below is inside the try, not just the insert.
   *
   * Almost every caller writes `recordAudit({...}).catch(() => {})`, and that is
   * the right instinct: a failed audit write must never roll back the business
   * operation it describes. But it used to swallow more than the insert. The
   * diff, the scrub and the normalise ran OUTSIDE the try, so a bug in any of
   * them — or a caller passing a shape those functions choke on — produced a
   * rejected promise that the call site discarded in silence.
   *
   * The failure mode that creates is the worst kind for an audit trail: the
   * operation succeeds, no error appears anywhere, and the row simply is not
   * written. An audit trail with silent holes is more dangerous than no audit
   * trail, because it is trusted.
   *
   * So the whole body is guarded and every failure is LOGGED. The callers'
   * `.catch(() => {})` now catches nothing that was not already reported.
   */
  try {
    return await buildAndWrite();
  } catch (error) {
    // Inside a transaction the caller asked for atomicity — respect it.
    if (session) throw error;

    logger.error("Failed to record audit entry", {
      action,
      resourceType,
      resourceId: resourceId?.toString?.() ?? null,
      message: error.message,
    });
    return null;
  }

  async function buildAndWrite() {
    let recordedBefore = before;
    let recordedAfter = after;

    if (before !== null && after !== null) {
      const delta = diff(before, after);
      if (!delta && skipUnchanged) return null;
      if (delta) {
        recordedBefore = delta.before;
        recordedAfter = delta.after;
      }
    } else {
      recordedBefore = before === null ? null : scrub(normalise(before));
      recordedAfter = after === null ? null : scrub(normalise(after));
    }

    const entry = {
      actor: actor ?? req?.auth?.userId ?? null,
      actorRoles: actorRoles ?? req?.auth?.roles ?? [],
      seller: seller ?? req?.seller?.id ?? null,
      action,
      resourceType,
      resourceId,
      before: recordedBefore,
      after: recordedAfter,
      message,
      ...(access ? { access } : {}),
      metadata: {
        ip: req?.ip ?? null,
        userAgent: req?.get?.("user-agent") ?? null,
        requestId: req?.id ?? null,
      },
    };

    const [created] = await AuditLog.create(
      [entry],
      session ? { session } : {},
    );
    return created;
  }
}

/** Read a resource's history, newest first. */
export function getResourceHistory(
  resourceType,
  resourceId,
  { limit = 50 } = {},
) {
  return AuditLog.find({ resourceType, resourceId })
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .lean();
}

/**
 * The administrative audit explorer (Phase J).
 *
 * WHY THERE IS NO WRITE, EDIT OR DELETE ANYWHERE IN THIS SERVICE
 * -------------------------------------------------------------
 * An audit trail an administrator can edit is not an audit trail. `recordAudit`
 * is the only way a row is ever created, it is called by the domain services
 * rather than by controllers, and nothing in the codebase updates or removes a
 * row afterwards. So this function reads, and that is the whole of the
 * administrative surface over the log.
 *
 * Every filter is a named, validated parameter — an actor id, an action from
 * the declared vocabulary, a resource type matching `/^[A-Za-z]+$/`, a date
 * range. No caller-supplied object reaches the query.
 *
 * `.lean()` because these rows are read and rendered, never mutated, and the
 * hydration cost on a hundred rows is pure waste.
 */
export async function search({
  page = 1,
  limit = 20,
  actor,
  action,
  resourceType,
  resourceId,
  from,
  to,
} = {}) {
  const filter = {};

  if (actor) filter.actor = actor;
  if (action) filter.action = action;
  if (resourceType) filter.resourceType = resourceType;
  if (resourceId) filter.resourceId = resourceId;

  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = from;
    if (to) filter.createdAt.$lte = to;
  }

  const [items, total] = await Promise.all([
    AuditLog.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("actor", "firstName lastName email")
      .lean(),
    AuditLog.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/**
 * The audit view of one row.
 *
 * `before`/`after` have already been scrubbed of credential-shaped fields by
 * `scrub()` on the way in, so what is stored is what is safe to show. The actor
 * is reduced to a name and an email rather than a whole user document.
 */
export function toAdminAuditJSON(entry) {
  const actor =
    entry.actor && typeof entry.actor === "object" ? entry.actor : null;

  return {
    id: entry._id.toString(),
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId?.toString?.() ?? null,
    message: entry.message ?? null,
    before: entry.before ?? null,
    after: entry.after ?? null,
    actor: actor
      ? {
          id: actor._id.toString(),
          name: `${actor.firstName ?? ""} ${actor.lastName ?? ""}`.trim(),
          email: actor.email,
        }
      : null,
    actorRoles: entry.actorRoles ?? [],
    seller: entry.seller?.toString?.() ?? null,
    // The request handles an incident review needs. No cookies, no headers,
    // no body — an audit row is not a request log.
    requestId: entry.metadata?.requestId ?? null,
    ip: entry.metadata?.ip ?? null,
    userAgent: entry.metadata?.userAgent ?? null,
    // Ids, counts and category names only (Security Fix 5).
    access: entry.access
      ? {
          scope: entry.access.scope,
          categories: entry.access.categories ?? [],
          permission: entry.access.permission ?? null,
          route: entry.access.route ?? null,
          method: entry.access.method ?? null,
          subjectUser: entry.access.subjectUser?.toString?.() ?? null,
          subjectSeller: entry.access.subjectSeller?.toString?.() ?? null,
          documentIds: (entry.access.documentIds ?? []).map((id) => id.toString()),
          resultCount: entry.access.resultCount ?? null,
          filters: entry.access.filters ?? [],
        }
      : null,
    at: entry.createdAt,
  };
}

/**
 * Read a seller's activity, newest first. Ties on createdAt (two entries in the
 * same millisecond) are broken by _id, which increases in creation order.
 */
export function getSellerHistory(sellerId, { limit = 50, action } = {}) {
  const filter = { seller: sellerId };
  if (action) filter.action = action;
  return AuditLog.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit).lean();
}

export const auditLogService = Object.freeze({
  recordAudit,
  diff,
  search,
  toAdminAuditJSON,
  getResourceHistory,
  getSellerHistory,
});

export default recordAudit;
