import crypto from 'node:crypto';
import { z } from 'zod';
import env from '../config/env.js';
import logger from '../config/logger.js';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import ProductAiReview from '../models/ProductAiReview.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { recordAudit } from './auditLog.service.js';
import { PRODUCT_STATUS } from '../constants/status.js';
import {
  AI_RECOMMENDATION_VALUES,
  AI_REVIEW_ERROR_CODES,
  AI_REVIEW_FLAGS,
  AI_REVIEW_LEASE_MINUTES,
  AI_REVIEW_LIMITS,
  AI_REVIEW_MAX_ATTEMPTS,
  AI_REVIEW_MAX_RETRY_AFTER_MS,
  AI_REVIEW_OPEN_STATUSES,
  AI_REVIEW_PROMPT_VERSION,
  AI_REVIEW_RETRY_MINUTES,
  AI_REVIEW_STATUS,
} from '../constants/aiReview.js';
import { providerFor } from './aiReview/providers.js';

/**
 * ==========================================================================
 *  SELLER PRODUCT AI REVIEW — the queue and the worker
 * ==========================================================================
 *
 * When a seller submits a product (`product.service.js` `submitForApproval`),
 * a review is QUEUED here. A background job (`maintenance/index.js`) claims due
 * reviews one at a time, asks the configured provider, and stores the
 * structured result for administrators to read.
 *
 * ADVISORY, ALWAYS. This file writes `ProductAiReview` and the audit log and
 * nothing else. It does not import the product status machine and cannot
 * approve, reject, publish or move a product: that is an administrator's
 * decision, through the existing review endpoint.
 *
 * NEVER IN THE WAY. Queueing never fails a submission; a provider that is slow,
 * down or wrong costs a retry and, in the end, a FAILED review — the product
 * simply waits for its administrator as it always has.
 *
 * NOTHING SENSITIVE LEAVES OR IS LOGGED. A provider is given the product's own
 * content only (no seller details). Logs and audit entries carry ids, codes
 * and the structured outcome — never product text, prompts, images, provider
 * responses or keys.
 */

const MINUTE_MS = 60_000;
const WORKER_ID = `${process.pid}-${crypto.randomBytes(3).toString('hex')}`;

/* ========================================================================== *
 * The submission key
 * ========================================================================== */

/** JSON with sorted keys and no `_id`s, so the same content always hashes the same. */
function canonical(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value?.toHexString === 'function') return value.toHexString();
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .filter((key) => key !== '_id' && value[key] !== undefined)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

/**
 * A hash of exactly what is being reviewed: the listing's text, its images'
 * storage ids, and when it last changed. The same submission always gives the
 * same key — which is what makes a repeated request find the existing review —
 * and any edit or resubmission gives a new one. No seller detail is included.
 */
export function submissionKeyFor(product) {
  const doc = typeof product?.toObject === 'function' ? product.toObject() : product;
  const content = canonical({
    name: doc.name ?? null,
    brand: doc.brand ?? null,
    productCode: doc.productCode ?? null,
    category: doc.category ?? null,
    subcategory: doc.subcategory ?? null,
    description: doc.description ?? null,
    shortDescription: doc.shortDescription ?? null,
    features: doc.features ?? [],
    specifications: doc.specifications ?? [],
    warranty: doc.warranty ?? null,
    imageIds: (doc.media ?? []).filter((asset) => asset.kind === 'IMAGE').map((asset) => asset.publicId ?? asset.url),
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt) : null,
  });
  return crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

/**
 * What a provider is shown: the listing's content, and nothing about the
 * seller — no name, contact detail, tax number, address or document. The
 * category is given by NAME, not id. Image ids are here for a provider to
 * count; the Gemini provider sends none of them (images are Phase 3).
 */
export function reviewInputFor(product, { categoryName = null } = {}) {
  const doc = typeof product?.toObject === 'function' ? product.toObject() : product;
  return {
    name: doc.name ?? '',
    brand: doc.brand ?? null,
    categoryName,
    description: doc.description ?? '',
    shortDescription: doc.shortDescription ?? null,
    features: [...(doc.features ?? [])],
    specifications: (doc.specifications ?? []).map((spec) => canonical(spec)),
    imageIds: (doc.media ?? [])
      .filter((asset) => asset.kind === 'IMAGE' && asset.publicId)
      .map((asset) => asset.publicId),
    maxImages: env.AI_REVIEW_MAX_IMAGES,
  };
}

/* ========================================================================== *
 * Queueing — on a seller's submission
 * ========================================================================== */

/**
 * Queue a review of a product that has just been submitted.
 *
 * Does nothing when reviews are off. NEVER THROWS: a review that cannot be
 * queued is logged (by id and error code only) and the submission goes on as
 * it always did. A repeat for the same submission returns the existing review.
 * An earlier submission's open review is superseded.
 */
export async function enqueueReview(productId, { req } = {}) {
  if (env.AI_REVIEW_PROVIDER === 'off') return null;

  try {
    const product = await Product.findById(productId);
    if (!product || product.status !== PRODUCT_STATUS.PENDING_REVIEW) return null;

    const submissionKey = submissionKeyFor(product);

    await ProductAiReview.updateMany(
      { product: product._id, submissionKey: { $ne: submissionKey }, status: { $in: AI_REVIEW_OPEN_STATUSES } },
      { $set: { status: AI_REVIEW_STATUS.SUPERSEDED, leaseUntil: null, leaseOwner: null } },
    );

    let review;
    try {
      review = await ProductAiReview.create({
        product: product._id,
        seller: product.seller,
        submissionKey,
        status: AI_REVIEW_STATUS.QUEUED,
        provider: env.AI_REVIEW_PROVIDER,
        promptVersion: AI_REVIEW_PROMPT_VERSION,
        requestedAt: new Date(),
        nextAttemptAt: new Date(),
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      // The same submission, asked for again: the review already exists.
      return ProductAiReview.findOne({ product: product._id, submissionKey });
    }

    await recordAudit({
      req,
      actor: req?.auth?.userId ?? null,
      seller: product.seller,
      action: AUDIT_ACTIONS.PRODUCT_AI_REVIEW_QUEUED,
      resourceType: 'ProductAiReview',
      resourceId: review._id,
      after: { product: String(product._id), status: review.status, provider: review.provider },
    });

    return review;
  } catch (error) {
    logger.warn('Product AI review could not be queued; the submission is unaffected', {
      productId: String(productId),
      code: error?.code ?? error?.name ?? 'UNKNOWN',
    });
    return null;
  }
}

/* ========================================================================== *
 * The worker
 * ========================================================================== */

/** What a stored result may be. Anything else is MALFORMED_RESPONSE. Unknown flags are dropped. */
const resultSchema = z.object({
  recommendation: z.enum(AI_RECOMMENDATION_VALUES),
  confidence: z.number().min(0).max(1),
  reasons: z
    .array(
      z.object({
        code: z.string().trim().min(1).max(AI_REVIEW_LIMITS.reasonCode),
        message: z.string().trim().min(1).max(AI_REVIEW_LIMITS.reasonMessage),
        field: z.string().trim().max(AI_REVIEW_LIMITS.field).nullable().optional(),
      }),
    )
    .max(AI_REVIEW_LIMITS.reasons),
  flags: z
    .array(z.string())
    .max(50)
    .transform((flags) => [...new Set(flags.filter((flag) => AI_REVIEW_FLAGS.includes(flag)))]),
});

const startOfUtcDay = (now) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/**
 * Today's budgets: reviews that began an attempt since midnight UTC, overall
 * and per seller. Over the overall budget nothing is claimed; a seller over
 * theirs is passed over. Either way the work stays QUEUED for later.
 */
async function budgetState(now) {
  const since = startOfUtcDay(now);
  const used = await ProductAiReview.countDocuments({ lastAttemptAt: { $gte: since } });
  if (used >= env.AI_REVIEW_DAILY_LIMIT) return { exhausted: true, blockedSellers: [] };

  const busy = await ProductAiReview.aggregate([
    { $match: { lastAttemptAt: { $gte: since } } },
    { $group: { _id: '$seller', count: { $sum: 1 } } },
    { $match: { count: { $gte: env.AI_REVIEW_PER_SELLER_DAILY_LIMIT } } },
  ]);
  return { exhausted: false, blockedSellers: busy.map((row) => row._id) };
}

/**
 * Take exclusive ownership of the next due review — the notification outbox's
 * claim. Returns null when nothing is due. A PROCESSING review whose lease ran
 * out (its worker crashed) is picked up again by whichever worker reaches it.
 */
async function claimNext(now, blockedSellers) {
  const leaseUntil = new Date(now.getTime() + AI_REVIEW_LEASE_MINUTES * MINUTE_MS);
  return ProductAiReview.findOneAndUpdate(
    {
      $or: [
        { status: AI_REVIEW_STATUS.QUEUED, nextAttemptAt: { $lte: now } },
        { status: AI_REVIEW_STATUS.PROCESSING, leaseUntil: { $lt: now } },
      ],
      ...(blockedSellers.length ? { seller: { $nin: blockedSellers } } : {}),
    },
    {
      $set: { status: AI_REVIEW_STATUS.PROCESSING, leaseUntil, leaseOwner: WORKER_ID, lastAttemptAt: now },
      $inc: { attempts: 1 },
    },
    { new: true, sort: { nextAttemptAt: 1, _id: 1 } },
  );
}

/**
 * Write the outcome — but only while this worker still holds the claim. A
 * worker that overran its lease and lost the review to another writes nothing.
 */
async function settle(review, set) {
  return ProductAiReview.findOneAndUpdate(
    { _id: review._id, status: AI_REVIEW_STATUS.PROCESSING, leaseOwner: WORKER_ID, attempts: review.attempts },
    { $set: { leaseUntil: null, leaseOwner: null, ...set } },
    { new: true },
  );
}

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, code: AI_REVIEW_ERROR_CODES.TIMEOUT, retryable: true }),
      timeoutMs,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function auditOutcome(review, action, after) {
  await recordAudit({
    actor: null,
    seller: review.seller,
    action,
    resourceType: 'ProductAiReview',
    resourceId: review._id,
    after: { product: String(review.product), ...after },
  });
}

/**
 * One claimed review, start to finish. Returns what became of it.
 *
 * `clock()` is read whenever a time is needed, so every time written is when
 * that thing actually happened — above all the retry, which is scheduled from
 * when the attempt FINISHED. A provider that takes its full timeout must not
 * leave its own retry already due.
 */
async function processOne(review, reviewer, clock) {
  const product = await Product.findById(review.product);

  if (!product) {
    await settle(review, { status: AI_REVIEW_STATUS.SKIPPED, lastErrorCode: AI_REVIEW_ERROR_CODES.PRODUCT_NOT_FOUND, completedAt: clock() });
    return 'skipped';
  }
  if (product.status !== PRODUCT_STATUS.PENDING_REVIEW) {
    await settle(review, { status: AI_REVIEW_STATUS.SKIPPED, lastErrorCode: AI_REVIEW_ERROR_CODES.PRODUCT_NOT_PENDING, completedAt: clock() });
    return 'skipped';
  }
  if (submissionKeyFor(product) !== review.submissionKey) {
    await settle(review, { status: AI_REVIEW_STATUS.SUPERSEDED, lastErrorCode: AI_REVIEW_ERROR_CODES.CONTENT_CHANGED, completedAt: clock() });
    return 'superseded';
  }

  const category = product.category ? await Category.findById(product.category).select('name').lean() : null;

  const started = Date.now();
  let outcome;
  try {
    outcome = await withTimeout(
      reviewer.review(reviewInputFor(product, { categoryName: category?.name ?? null }), {
        timeoutMs: env.AI_REVIEW_TIMEOUT_MS,
      }),
      env.AI_REVIEW_TIMEOUT_MS,
    );
  } catch {
    outcome = { ok: false, code: AI_REVIEW_ERROR_CODES.UNEXPECTED, retryable: true };
  }
  const latencyMs = Date.now() - started;
  // When the attempt ended — the start of any retry's wait.
  const finishedAt = clock();

  if (outcome?.ok) {
    const parsed = resultSchema.safeParse(outcome.result);
    if (parsed.success) {
      const done = await settle(review, {
        status: AI_REVIEW_STATUS.COMPLETED,
        recommendation: parsed.data.recommendation,
        confidence: parsed.data.confidence,
        reasons: parsed.data.reasons.map((reason) => ({ ...reason, field: reason.field ?? null })),
        flags: parsed.data.flags,
        imagesReviewed: Math.max(0, Number(outcome.imagesReviewed) || 0),
        imagesSkipped: Math.max(0, Number(outcome.imagesSkipped) || 0),
        model: typeof outcome.model === 'string' ? outcome.model.slice(0, 120) : null,
        lastErrorCode: null,
        completedAt: finishedAt,
        latencyMs,
      });
      if (done) {
        await auditOutcome(done, AUDIT_ACTIONS.PRODUCT_AI_REVIEW_COMPLETED, {
          status: done.status,
          recommendation: done.recommendation,
          confidence: done.confidence,
          reasonCodes: done.reasons.map((reason) => reason.code),
          flags: done.flags,
          provider: done.provider,
          model: done.model,
          promptVersion: done.promptVersion,
        });
      }
      return 'completed';
    }
    outcome = { ok: false, code: AI_REVIEW_ERROR_CODES.MALFORMED_RESPONSE, retryable: true };
  }

  const code = Object.values(AI_REVIEW_ERROR_CODES).includes(outcome?.code)
    ? outcome.code
    : AI_REVIEW_ERROR_CODES.UNEXPECTED;

  if (outcome?.retryable && review.attempts < AI_REVIEW_MAX_ATTEMPTS) {
    const waitMinutes =
      AI_REVIEW_RETRY_MINUTES[Math.min(review.attempts - 1, AI_REVIEW_RETRY_MINUTES.length - 1)];
    // The worker's own backoff, unless the provider asked for longer (a 429's Retry-After).
    const askedMs = Math.min(Math.max(Number(outcome.retryAfterMs) || 0, 0), AI_REVIEW_MAX_RETRY_AFTER_MS);
    await settle(review, {
      status: AI_REVIEW_STATUS.QUEUED,
      lastErrorCode: code,
      latencyMs,
      nextAttemptAt: new Date(finishedAt.getTime() + Math.max(waitMinutes * MINUTE_MS, askedMs)),
    });
    return 'retried';
  }

  const failed = await settle(review, { status: AI_REVIEW_STATUS.FAILED, lastErrorCode: code, latencyMs, completedAt: finishedAt });
  if (failed) {
    await auditOutcome(failed, AUDIT_ACTIONS.PRODUCT_AI_REVIEW_FAILED, {
      status: failed.status,
      lastErrorCode: code,
      attempts: failed.attempts,
      provider: failed.provider,
    });
  }
  return 'failed';
}

/**
 * The background job: work through due reviews, up to `limit`.
 *
 * The time is read afresh for each step of each review: a sweep can take
 * minutes (a slow provider, up to `limit` reviews), and a claim, a lease, a
 * budget check or a retry computed from when the sweep BEGAN would be wrong by
 * that much. `now` (tests) sets where the clock starts; it then moves on with
 * real time, exactly as the service clock does.
 *
 * `now` and `provider` are for tests; in service the provider comes from
 * `AI_REVIEW_PROVIDER`. Returns counts only.
 */
export async function processDueReviews({ limit = 10, now, provider } = {}) {
  const startedAt = Date.now();
  const clock = now ? () => new Date(now.getTime() + (Date.now() - startedAt)) : () => new Date();
  const counts = { claimed: 0, completed: 0, retried: 0, failed: 0, skipped: 0, superseded: 0, budgetExhausted: false };
  if (env.AI_REVIEW_PROVIDER === 'off') return { ...counts, disabled: true };

  const reviewer = provider ?? providerFor(env.AI_REVIEW_PROVIDER);
  if (!reviewer) return { ...counts, disabled: true };

  for (let index = 0; index < limit; index += 1) {
    const at = clock();
    const budget = await budgetState(at);
    if (budget.exhausted) {
      counts.budgetExhausted = true;
      break;
    }

    const review = await claimNext(at, budget.blockedSellers);
    if (!review) break;

    counts.claimed += 1;
    const outcome = await processOne(review, reviewer, clock);
    counts[outcome] += 1;
  }

  return counts;
}

/* ========================================================================== *
 * Reading — administrators only (the admin product endpoints)
 * ========================================================================== */

/** A review as an administrator sees it. Never includes product text or provider output beyond the result. */
export function toAdminView(review) {
  if (!review) return null;
  return {
    id: String(review._id),
    status: review.status,
    recommendation: review.recommendation ?? null,
    confidence: review.confidence ?? null,
    reasons: (review.reasons ?? []).map((reason) => ({
      code: reason.code,
      message: reason.message,
      field: reason.field ?? null,
    })),
    flags: [...(review.flags ?? [])],
    imagesReviewed: review.imagesReviewed ?? 0,
    imagesSkipped: review.imagesSkipped ?? 0,
    attempts: review.attempts ?? 0,
    lastErrorCode: review.lastErrorCode ?? null,
    provider: review.provider,
    model: review.model ?? null,
    promptVersion: review.promptVersion,
    requestedAt: review.requestedAt ?? null,
    completedAt: review.completedAt ?? null,
  };
}

/** A product's latest review, or null. */
export async function latestForProduct(productId) {
  return ProductAiReview.findOne({ product: productId }).sort({ requestedAt: -1, _id: -1 });
}

/** The latest review's status and recommendation for each of these products, by id. */
export async function summariesFor(productIds) {
  if (!productIds.length) return new Map();
  const rows = await ProductAiReview.aggregate([
    { $match: { product: { $in: productIds } } },
    { $sort: { requestedAt: -1, _id: -1 } },
    { $group: { _id: '$product', status: { $first: '$status' }, recommendation: { $first: '$recommendation' } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), { status: row.status, recommendation: row.recommendation ?? null }]));
}

export default {
  submissionKeyFor,
  reviewInputFor,
  enqueueReview,
  processDueReviews,
  toAdminView,
  latestForProduct,
  summariesFor,
};
