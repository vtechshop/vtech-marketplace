import crypto from 'node:crypto';
import { z } from 'zod';
import env from '../config/env.js';
import logger from '../config/logger.js';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import ProductAiReview from '../models/ProductAiReview.js';
import PlatformSetting, { SETTINGS_KEY } from '../models/PlatformSetting.js';
import AiReviewUsage from '../models/AiReviewUsage.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { recordAudit } from './auditLog.service.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import { PRODUCT_STATUS } from '../constants/status.js';
import {
  AI_IMAGE_FLAGS,
  AI_IMAGE_NOT_CHECKED_CODES,
  AI_IMAGE_OUTCOMES,
  AI_IMAGE_REVIEW_STATUS,
  AI_RECOMMENDATION_VALUES,
  AI_REVIEW_ERROR_CODES,
  AI_REVIEW_FLAGS,
  AI_REVIEW_IMAGE_CAP,
  AI_REVIEW_IMAGE_LIMITS,
  AI_REVIEW_IMAGE_PROMPT_VERSION,
  AI_REVIEW_LEASE_MINUTES,
  AI_REVIEW_LIMITS,
  AI_REVIEW_MAX_ATTEMPTS,
  AI_REVIEW_MAX_RETRY_AFTER_MS,
  AI_REVIEW_OPEN_STATUSES,
  AI_REVIEW_PROMPT_VERSION,
  AI_REVIEW_RETRY_MINUTES,
  AI_REVIEW_STATUS,
  AI_REVIEW_TRIGGERS,
} from '../constants/aiReview.js';
import { providerFor } from './aiReview/providers.js';
import { FETCHED, collectReviewImages, deliveryConfigured, eligibleImages } from './aiReview/productImages.js';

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
export function submissionKeyFor(product, { freshness = null } = {}) {
  const doc = typeof product?.toObject === 'function' ? product.toObject() : product;
  const content = canonical({
    /**
     * A FRESH review of unchanged content carries a token (see
     * `reconcilePendingReviews`), so it gets a new key — a new review, never
     * the old one found again. Present only when set: every other key is
     * exactly what it always was.
     */
    ...(freshness ? { freshness } : {}),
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
export async function enqueueReview(productId, { req, trigger = AI_REVIEW_TRIGGERS.SUBMISSION, freshness = null } = {}) {
  if (env.AI_REVIEW_PROVIDER === 'off') return null;

  try {
    const product = await Product.findById(productId);
    if (!product || product.status !== PRODUCT_STATUS.PENDING_REVIEW) return null;

    const submissionKey = submissionKeyFor(product, { freshness });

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
        trigger,
        freshness,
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
      after: { product: String(product._id), status: review.status, provider: review.provider, trigger: review.trigger },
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
 * Reconciliation — every product awaiting review gets a review of its CURRENT content
 * ========================================================================== */

/** Where the last reconciliation sweep stopped, so the next one carries on from there. */
let reconcileCursor = null;

/** Tests only: start the next sweep from the first product again. */
export function resetReconciliation() {
  reconcileCursor = null;
}

/**
 * Queue a review for each product awaiting review that has NO review of its
 * current content — one submitted while reviews were off, or one whose review
 * is of an older version of the listing. Run by the scheduler next to the
 * worker; nobody has to ask for it.
 *
 * BOUNDED. Each sweep looks at no more than `limit` products, in _id order,
 * carrying on next time from where it stopped and starting again from the
 * first once it reaches the end. It never loops on its own.
 *
 * NEVER A RERUN — WITH ONE EXCEPTION. "Has a review of its current content"
 * is a review row with the product's current submission key, whatever its
 * outcome. Such a product is left alone, except once per AI auto-approval
 * window: if its newest review COMPLETED before auto-approval was switched on
 * (so, by the enablement rule, can never auto-approve), it gets ONE fresh
 * review — keyed to that window, so it is never queued twice. The old review
 * stays exactly as it was, and stays ineligible.
 *
 * NEVER A DUPLICATE. The review is queued by `enqueueReview`, the very
 * function a submission uses, under the unique (product, submissionKey)
 * index: two workers reconciling at once, or a reconciliation racing the
 * seller's own submission, end with one review. Older open reviews of the
 * product are superseded there, as on any submission.
 *
 * NOTHING ELSE. The product is only read. Approving stays the worker's and
 * the auto-approval gate's business, exactly as for a submitted product.
 */
export async function reconcilePendingReviews({ limit = 25 } = {}) {
  const counts = { checked: 0, current: 0, queued: 0, fresh: 0 };
  if (env.AI_REVIEW_PROVIDER === 'off') return { ...counts, disabled: true };
  const window = await autoApprovalWindow();

  const batch = await Product.find({
    status: PRODUCT_STATUS.PENDING_REVIEW,
    ...(reconcileCursor ? { _id: { $gt: reconcileCursor } } : {}),
  })
    .sort({ _id: 1 })
    .limit(limit);
  // A full batch: carry on after it next time. A short one: the end — start again.
  reconcileCursor = batch.length === limit ? batch[batch.length - 1]._id : null;

  for (const product of batch) {
    counts.checked += 1;
    // eslint-disable-next-line no-await-in-loop
    const current = await ProductAiReview.exists({ product: product._id, submissionKey: submissionKeyFor(product) });
    if (!current) {
      // eslint-disable-next-line no-await-in-loop
      const queued = await enqueueReview(product._id, { trigger: AI_REVIEW_TRIGGERS.RECONCILIATION });
      if (queued) counts.queued += 1;
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    if (window && (await needsFreshReview(product, window))) {
      // eslint-disable-next-line no-await-in-loop
      const queued = await enqueueReview(product._id, {
        trigger: AI_REVIEW_TRIGGERS.RECONCILIATION,
        freshness: window.freshness,
      });
      if (queued) counts.fresh += 1;
      continue;
    }
    counts.current += 1;
  }
  return counts;
}

/**
 * The current AI auto-approval window — only when auto-approval can actually
 * happen (allowed by the deployment AND switched on by an administrator, with
 * the moment it was switched on). Read fresh, never from the settings cache.
 * Null otherwise.
 */
async function autoApprovalWindow() {
  if (env.AI_AUTO_APPROVE_ALLOWED !== true) return null;
  const settings = await PlatformSetting.findOne({ key: SETTINGS_KEY }).select('aiAutoApprove').lean();
  const enabledAt = settings?.aiAutoApprove?.enabled ? settings.aiAutoApprove.enabledAt : null;
  if (!enabledAt) return null;
  const at = new Date(enabledAt);
  return { enabledAt: at, freshness: `auto-approve:${at.toISOString()}` };
}

/**
 * Whether a product awaiting review, already reviewed for its current content,
 * should get ONE fresh review in this auto-approval window.
 *
 * Yes only when its newest review is a COMPLETED review of its current content
 * that finished BEFORE auto-approval was switched on — a review that, by the
 * enablement rule, can never auto-approve. The fresh review is a new review,
 * from scratch; the old one stays exactly as it was, and stays ineligible.
 *
 * No otherwise — and so never twice: once the fresh review exists (its key
 * names this window) it is found and nothing more is queued; a review still
 * queued or running will itself finish after the switch; a FAILED review is
 * left for an administrator, not retried in a loop; a review of older
 * content is replaced by the ordinary reconciliation above.
 */
async function needsFreshReview(product, window) {
  const freshKey = submissionKeyFor(product, { freshness: window.freshness });
  if (await ProductAiReview.exists({ product: product._id, submissionKey: freshKey })) return false;
  const newest = await latestForProduct(product._id);
  if (!newest || newest.status !== AI_REVIEW_STATUS.COMPLETED || !newest.completedAt) return false;
  if (submissionKeyFor(product, { freshness: newest.freshness }) !== newest.submissionKey) return false;
  return new Date(newest.completedAt).getTime() <= window.enabledAt.getTime();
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
  /** Phase 3: present exactly when images were sent; matched against them in `imageAnswerFor`. */
  imageReview: z
    .object({
      confidence: z.number().min(0).max(1),
      images: z
        .array(
          z.object({
            index: z.number().int().min(1).max(AI_REVIEW_IMAGE_CAP),
            wrongItem: z.boolean(),
            textMismatch: z.boolean(),
            lowQuality: z.boolean(),
            contactDetails: z.boolean(),
            confidence: z.number().min(0).max(1),
            note: z.string().trim().max(AI_REVIEW_IMAGE_LIMITS.note).nullable().optional(),
          }),
        )
        .max(AI_REVIEW_IMAGE_CAP),
    })
    .optional(),
});

/**
 * The provider's image answer, IF it answers for exactly the `sent` images —
 * one each, indexed 1..n, none repeated — sorted by index. Otherwise null,
 * and the whole answer is malformed: a partial image answer must never be
 * stored as if the images had been checked.
 */
function imageAnswerFor(imageReview, sent) {
  if (sent === 0) return imageReview?.images?.length ? null : { confidence: null, images: [] };
  const images = imageReview?.images ?? [];
  if (images.length !== sent) return null;
  const indices = new Set(images.map((image) => image.index));
  if (indices.size !== sent || [...indices].some((index) => index < 1 || index > sent)) return null;
  return { confidence: imageReview.confidence, images: [...images].sort((a, b) => a.index - b.index) };
}

const FAILED_IMAGE_OUTCOMES = new Set([
  AI_IMAGE_OUTCOMES.FETCH_FAILED,
  AI_IMAGE_OUTCOMES.UNSUPPORTED,
  AI_IMAGE_OUTCOMES.TOO_LARGE,
  AI_IMAGE_OUTCOMES.NOT_IN_PRODUCT_FOLDER,
]);

const unchecked = (position, outcome) => ({
  position,
  outcome,
  wrongItem: null,
  textMismatch: null,
  lowQuality: null,
  contactDetails: null,
  confidence: null,
  note: null,
});

/**
 * The stored image review, built by the SERVER from what was actually sent
 * and answered — never from a provider's own counts or image flags.
 *
 * CHECKED only when every eligible image of the product was sent and answered
 * for. `gateCode` is why images were not fetched at all (off, no storage, no
 * images); `answer` is null when no valid image answer came back.
 */
export function buildImageReview({ gateCode = null, eligible = 0, entries = [], answer = null }) {
  const images = [];
  let next = 0;
  for (const entry of entries) {
    if (entry.outcome === FETCHED) {
      const found = answer?.images?.[next];
      next += 1;
      images.push(
        found
          ? {
              position: entry.position,
              outcome: AI_IMAGE_OUTCOMES.CHECKED,
              wrongItem: found.wrongItem,
              textMismatch: found.textMismatch,
              lowQuality: found.lowQuality,
              contactDetails: found.contactDetails,
              confidence: found.confidence,
              note: found.note ?? null,
            }
          : unchecked(entry.position, AI_IMAGE_OUTCOMES.NOT_SENT),
      );
    } else {
      // Only a known failure, or NOT_SENT, is carried over. Nothing arrives
      // here already CHECKED: an image is checked only by an answer above.
      const outcome = FAILED_IMAGE_OUTCOMES.has(entry.outcome) ? entry.outcome : AI_IMAGE_OUTCOMES.NOT_SENT;
      images.push(unchecked(entry.position, outcome));
    }
  }
  const sent = next;
  const checked = images.filter((image) => image.outcome === AI_IMAGE_OUTCOMES.CHECKED).length;
  const failed = entries.filter((entry) => FAILED_IMAGE_OUTCOMES.has(entry.outcome)).length;

  let status = AI_IMAGE_REVIEW_STATUS.NOT_CHECKED;
  if (checked > 0 && checked === eligible) status = AI_IMAGE_REVIEW_STATUS.CHECKED;
  else if (checked > 0) status = AI_IMAGE_REVIEW_STATUS.PARTIAL;

  let notCheckedCode = null;
  if (status !== AI_IMAGE_REVIEW_STATUS.CHECKED) {
    if (gateCode) notCheckedCode = gateCode;
    else if (sent > 0 && checked === 0) notCheckedCode = AI_IMAGE_NOT_CHECKED_CODES.PROVIDER_FAILED;
    else if (failed > 0) notCheckedCode = AI_IMAGE_NOT_CHECKED_CODES.IMAGE_FETCH_FAILED;
    else if (eligible > checked && eligible > 0) notCheckedCode = AI_IMAGE_NOT_CHECKED_CODES.OVER_IMAGE_LIMIT;
    else notCheckedCode = AI_IMAGE_NOT_CHECKED_CODES.NO_ELIGIBLE_IMAGES;
  }

  const flags = Object.entries(AI_IMAGE_FLAGS)
    .filter(([check]) => images.some((image) => image.outcome === AI_IMAGE_OUTCOMES.CHECKED && image[check] === true))
    .map(([, flag]) => flag);

  return {
    status,
    notCheckedCode,
    eligible,
    sent,
    checked,
    failed,
    images: images.slice(0, AI_REVIEW_IMAGE_CAP),
    confidence: checked > 0 ? (answer?.confidence ?? null) : null,
    flags,
  };
}

/** A review's flags: the text flags, the image flags, and IMAGES_NOT_CHECKED unless every image was checked. */
function combinedFlags(textFlags, imageReview) {
  const flags = [...textFlags, ...imageReview.flags];
  if (imageReview.status !== AI_IMAGE_REVIEW_STATUS.CHECKED) flags.push('IMAGES_NOT_CHECKED');
  return [...new Set(flags)];
}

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

/** The next UTC midnight after `now`. */
const nextUtcDay = (now) => new Date(startOfUtcDay(now).getTime() + 24 * 60 * MINUTE_MS);

/**
 * Reserve one real provider request against today's ceiling
 * (`AI_REVIEW_DAILY_REQUEST_LIMIT`). One conditional, atomic `$inc` on the
 * day's counter: it succeeds only while the count is under the limit, so two
 * workers racing for the last slot cannot both get it. The first reservation
 * of a day creates the counter; a race to create it is settled by its unique
 * index and the loser simply tries the increment again.
 */
export async function reserveProviderRequest(now = new Date()) {
  const limit = env.AI_REVIEW_DAILY_REQUEST_LIMIT;
  if (!(limit > 0)) return false;
  const day = now.toISOString().slice(0, 10);
  const take = (upsert) =>
    AiReviewUsage.findOneAndUpdate({ day, requests: { $lt: limit } }, { $inc: { requests: 1 } }, { upsert, new: true });
  try {
    return Boolean(await take(true));
  } catch (error) {
    if (error?.code !== 11000) throw error;
    return Boolean(await take(false));
  }
}

/**
 * Hand a claimed review back untouched, for later — when the request budget is
 * spent. The attempt it was claimed for is given back: it was never made.
 */
async function releaseClaim(review, nextAttemptAt) {
  return ProductAiReview.findOneAndUpdate(
    { _id: review._id, status: AI_REVIEW_STATUS.PROCESSING, leaseOwner: WORKER_ID, attempts: review.attempts },
    {
      $set: { status: AI_REVIEW_STATUS.QUEUED, leaseUntil: null, leaseOwner: null, nextAttemptAt },
      $inc: { attempts: -1 },
    },
    { new: true },
  );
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
    // The model's own rules (enums, lengths, bounds) hold for every write, not only for creates.
    { new: true, runValidators: true },
  );
}

/**
 * Is the review still about the product as it stands? Checked again AFTER the
 * provider answers: an attempt can take most of a minute, and in that time an
 * administrator may decide or the seller may withdraw and edit. Advice about
 * a submission that is no longer the one awaiting review is not stored as if
 * it were current.
 */
async function stillCurrent(review) {
  const product = await Product.findById(review.product);
  if (!product) return AI_REVIEW_ERROR_CODES.PRODUCT_NOT_FOUND;
  if (product.status !== PRODUCT_STATUS.PENDING_REVIEW) return AI_REVIEW_ERROR_CODES.PRODUCT_NOT_PENDING;
  if (submissionKeyFor(product, { freshness: review.freshness }) !== review.submissionKey) return AI_REVIEW_ERROR_CODES.CONTENT_CHANGED;
  return null;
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
  if (submissionKeyFor(product, { freshness: review.freshness }) !== review.submissionKey) {
    await settle(review, { status: AI_REVIEW_STATUS.SUPERSEDED, lastErrorCode: AI_REVIEW_ERROR_CODES.CONTENT_CHANGED, completedAt: clock() });
    return 'superseded';
  }

  const category = product.category ? await Category.findById(product.category).select('name').lean() : null;

  /*
   * Phase 3 — the product's images, fetched BEFORE anything is asked of the
   * provider. `gateCode` says why none are fetched at all.
   */
  const eligible = eligibleImages(product).length;
  let gateCode = null;
  let fetched = null;
  if (!env.aiReviewImagesEnabled) gateCode = AI_IMAGE_NOT_CHECKED_CODES.IMAGE_REVIEW_DISABLED;
  else if (!deliveryConfigured()) gateCode = AI_IMAGE_NOT_CHECKED_CODES.STORAGE_NOT_CONFIGURED;
  else if (eligible === 0) gateCode = AI_IMAGE_NOT_CHECKED_CODES.NO_ELIGIBLE_IMAGES;
  else {
    try {
      fetched = await collectReviewImages(product, { maxImages: env.AI_REVIEW_MAX_IMAGES });
    } catch {
      // Not a known way for an image to fail: fail closed. Retried with no
      // provider request; on the last attempt the review FAILS — it never
      // falls back to reviewing without the images.
      logger.warn('Product AI review images could not be prepared', {
        reviewId: String(review._id),
        code: AI_REVIEW_ERROR_CODES.UNEXPECTED,
      });
      return retryOrFail(review, {
        outcome: { ok: false, code: AI_REVIEW_ERROR_CODES.UNEXPECTED, retryable: true },
        finishedAt: clock(),
        imageContext: { gateCode: AI_IMAGE_NOT_CHECKED_CODES.IMAGE_FETCH_FAILED, eligible, entries: [] },
      });
    }
    if (fetched.transientFailure && review.attempts < AI_REVIEW_MAX_ATTEMPTS) {
      // It may pass: try the whole attempt again later, with no provider request spent on it.
      logger.warn('Product AI review images could not all be fetched; retrying', {
        reviewId: String(review._id),
        code: AI_REVIEW_ERROR_CODES.IMAGE_FETCH_UNAVAILABLE,
      });
      return retryOrFail(review, {
        outcome: { ok: false, code: AI_REVIEW_ERROR_CODES.IMAGE_FETCH_UNAVAILABLE, retryable: true },
        finishedAt: clock(),
      });
    }
  }
  const images = fetched?.images ?? [];
  const imageContext = { gateCode, eligible, entries: fetched?.entries ?? [] };

  /*
   * The daily request budget: a slot is reserved before EVERY real provider
   * request. With none left the claim is handed back for tomorrow — not a
   * failure, and not an attempt.
   */
  if (reviewer.metered !== false) {
    let reserved;
    try {
      reserved = await reserveProviderRequest(clock());
    } catch {
      return retryOrFail(review, {
        outcome: { ok: false, code: AI_REVIEW_ERROR_CODES.UNEXPECTED, retryable: true },
        finishedAt: clock(),
        imageContext,
      });
    }
    if (!reserved) {
      await releaseClaim(review, nextUtcDay(clock()));
      return 'deferred';
    }
  }

  const input = reviewInputFor(product, { categoryName: category?.name ?? null });
  if (env.aiReviewImagesEnabled) input.images = images.map(({ mimeType, data }) => ({ mimeType, data }));
  const timeoutMs = images.length > 0 ? env.AI_REVIEW_IMAGE_TIMEOUT_MS : env.AI_REVIEW_TIMEOUT_MS;

  const started = Date.now();
  let outcome;
  try {
    outcome = await withTimeout(reviewer.review(input, { timeoutMs }), timeoutMs);
  } catch {
    outcome = { ok: false, code: AI_REVIEW_ERROR_CODES.UNEXPECTED, retryable: true };
  }
  const latencyMs = Date.now() - started;
  // When the attempt ended — the start of any retry's wait.
  const finishedAt = clock();

  if (outcome?.ok) {
    const parsed = resultSchema.safeParse(outcome.result);
    const answer = parsed.success ? imageAnswerFor(parsed.data.imageReview, images.length) : null;
    if (parsed.success && answer) {
      // The answer is about the submission as it was when the attempt began. If
      // that is no longer the one awaiting review, it is not stored as advice.
      const changed = await stillCurrent(review);
      if (changed) {
        const contentChanged = changed === AI_REVIEW_ERROR_CODES.CONTENT_CHANGED;
        await settle(review, {
          status: contentChanged ? AI_REVIEW_STATUS.SUPERSEDED : AI_REVIEW_STATUS.SKIPPED,
          lastErrorCode: changed,
          completedAt: finishedAt,
          latencyMs,
        });
        return contentChanged ? 'superseded' : 'skipped';
      }
      const imageReview = buildImageReview({ ...imageContext, answer });
      const textFlags = parsed.data.flags;
      const done = await settle(review, {
        status: AI_REVIEW_STATUS.COMPLETED,
        recommendation: parsed.data.recommendation,
        confidence: parsed.data.confidence,
        reasons: parsed.data.reasons.map((reason) => ({ ...reason, field: reason.field ?? null })),
        textFlags,
        flags: combinedFlags(textFlags, imageReview),
        imageReview,
        // What the server sent and had answered — never a provider's own count.
        imagesReviewed: imageReview.checked,
        imagesSkipped: Math.max(0, imageReview.eligible - imageReview.checked),
        model: typeof outcome.model === 'string' ? outcome.model.slice(0, 120) : null,
        promptVersion: images.length > 0 ? AI_REVIEW_IMAGE_PROMPT_VERSION : AI_REVIEW_PROMPT_VERSION,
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
          imageReview: {
            status: imageReview.status,
            notCheckedCode: imageReview.notCheckedCode,
            eligible: imageReview.eligible,
            checked: imageReview.checked,
            confidence: imageReview.confidence,
          },
          provider: done.provider,
          model: done.model,
          promptVersion: done.promptVersion,
        });
        /*
         * Phase 3.5: the SERVER decides whether this review lets the product be
         * approved without waiting for an administrator. Only when the
         * deployment allows it; never throws, and never fails the review.
         * Imported here, not at the top, because that service builds on this one.
         */
        if (env.AI_AUTO_APPROVE_ALLOWED === true) {
          try {
            const { evaluateAutoApproval } = await import('./productAiAutoApprove.service.js');
            await evaluateAutoApproval(done._id);
          } catch (error) {
            logger.warn('Product AI auto-approval could not be evaluated', {
              reviewId: String(done._id),
              code: error?.code ?? error?.name ?? 'UNKNOWN',
            });
          }
        }
        // Still waiting after all that: the seller and the administrators are
        // told (the subscriber does nothing for a product that went live).
        await announceHold(done);
      }
      return 'completed';
    }
    outcome = { ok: false, code: AI_REVIEW_ERROR_CODES.MALFORMED_RESPONSE, retryable: true };
  }

  return retryOrFail(review, {
    outcome,
    finishedAt,
    latencyMs,
    imageContext,
    promptVersion: images.length > 0 ? AI_REVIEW_IMAGE_PROMPT_VERSION : AI_REVIEW_PROMPT_VERSION,
  });
}

/**
 * An attempt that did not produce a review: try again later if it may pass
 * and attempts are left, measured from when the attempt FINISHED; otherwise
 * the review FAILS — and records its images as not checked.
 */
async function retryOrFail(review, { outcome, finishedAt, latencyMs, imageContext = null, promptVersion }) {
  const code = Object.values(AI_REVIEW_ERROR_CODES).includes(outcome?.code)
    ? outcome.code
    : AI_REVIEW_ERROR_CODES.UNEXPECTED;
  const timing = latencyMs === undefined ? {} : { latencyMs };

  if (outcome?.retryable && review.attempts < AI_REVIEW_MAX_ATTEMPTS) {
    const waitMinutes =
      AI_REVIEW_RETRY_MINUTES[Math.min(review.attempts - 1, AI_REVIEW_RETRY_MINUTES.length - 1)];
    // The worker's own backoff, unless the provider asked for longer (a 429's Retry-After).
    const askedMs = Math.min(Math.max(Number(outcome.retryAfterMs) || 0, 0), AI_REVIEW_MAX_RETRY_AFTER_MS);
    await settle(review, {
      status: AI_REVIEW_STATUS.QUEUED,
      lastErrorCode: code,
      ...timing,
      nextAttemptAt: new Date(finishedAt.getTime() + Math.max(waitMinutes * MINUTE_MS, askedMs)),
    });
    return 'retried';
  }

  // No answer was usable, so no image was checked, whatever was fetched.
  const imageReview = buildImageReview({
    gateCode: imageContext?.gateCode ?? null,
    eligible: imageContext?.eligible ?? 0,
    entries: imageContext?.entries ?? [],
    answer: null,
  });
  const flags = ['IMAGES_NOT_CHECKED'];
  if (code === AI_REVIEW_ERROR_CODES.PROVIDER_BLOCKED) flags.push('PROVIDER_BLOCKED');

  const failed = await settle(review, {
    status: AI_REVIEW_STATUS.FAILED,
    lastErrorCode: code,
    ...timing,
    completedAt: finishedAt,
    imageReview,
    flags,
    ...(promptVersion ? { promptVersion } : {}),
  });
  if (failed) {
    await auditOutcome(failed, AUDIT_ACTIONS.PRODUCT_AI_REVIEW_FAILED, {
      status: failed.status,
      lastErrorCode: code,
      attempts: failed.attempts,
      provider: failed.provider,
      imageReview: { status: imageReview.status, notCheckedCode: imageReview.notCheckedCode },
    });
    await announceHold(failed);
  }
  return 'failed';
}

/**
 * The review is over and the product still waits for an administrator. Never
 * throws: a notice that could not be sent must not undo the review.
 */
async function announceHold(review) {
  try {
    await emit(DOMAIN_EVENTS.PRODUCT_HELD_FOR_REVIEW, { productId: String(review.product), reviewId: String(review._id) });
  } catch (error) {
    logger.warn('Product hold notice could not be sent', {
      reviewId: String(review._id),
      code: error?.code ?? error?.name ?? 'UNKNOWN',
    });
  }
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
  const counts = {
    claimed: 0,
    completed: 0,
    retried: 0,
    failed: 0,
    skipped: 0,
    superseded: 0,
    deferred: 0,
    budgetExhausted: false,
  };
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
    // The day's provider requests are spent: everything else waits too.
    if (outcome === 'deferred') {
      counts.budgetExhausted = true;
      break;
    }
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
    textFlags: [...(review.textFlags ?? [])],
    imageReview: imageReviewView(review.imageReview),
    // What queued it: the seller's submission, or an administrator's fresh-review request.
    trigger: review.trigger ?? AI_REVIEW_TRIGGERS.SUBMISSION,
    // Phase 3.5: whether the server approved it by itself, or why not. Null: not considered.
    autoApproval: review.autoApproval
      ? {
          outcome: review.autoApproval.outcome,
          blockers: [...(review.autoApproval.blockers ?? [])],
          evaluatedAt: review.autoApproval.evaluatedAt ?? null,
        }
      : null,
    imagesReviewed: review.imagesReviewed ?? 0,
    imagesSkipped: review.imagesSkipped ?? 0,
    attempts: review.attempts ?? 0,
    lastErrorCode: review.lastErrorCode ?? null,
    provider: review.provider,
    model: review.model ?? null,
    promptVersion: review.promptVersion,
    requestedAt: review.requestedAt ?? null,
    completedAt: review.completedAt ?? null,
    latencyMs: review.latencyMs ?? null,
  };
}

/**
 * The image review as an administrator sees it. A review from before Phase 3
 * (no image review at all) reads as NOT_CHECKED — never as checked.
 */
function imageReviewView(imageReview) {
  if (!imageReview) {
    return {
      status: AI_IMAGE_REVIEW_STATUS.NOT_CHECKED,
      notCheckedCode: null,
      eligible: null,
      sent: 0,
      checked: 0,
      failed: 0,
      images: [],
      confidence: null,
      flags: [],
    };
  }
  return {
    status: imageReview.status,
    notCheckedCode: imageReview.notCheckedCode ?? null,
    eligible: imageReview.eligible ?? 0,
    sent: imageReview.sent ?? 0,
    checked: imageReview.checked ?? 0,
    failed: imageReview.failed ?? 0,
    images: (imageReview.images ?? []).map((image) => ({
      position: image.position,
      outcome: image.outcome,
      wrongItem: image.wrongItem ?? null,
      textMismatch: image.textMismatch ?? null,
      lowQuality: image.lowQuality ?? null,
      contactDetails: image.contactDetails ?? null,
      confidence: image.confidence ?? null,
      note: image.note ?? null,
    })),
    confidence: imageReview.confidence ?? null,
    flags: [...(imageReview.flags ?? [])],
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
    {
      $group: {
        _id: '$product',
        status: { $first: '$status' },
        recommendation: { $first: '$recommendation' },
        imageStatus: { $first: '$imageReview.status' },
      },
    },
  ]);
  return new Map(
    rows.map((row) => [
      String(row._id),
      {
        status: row.status,
        recommendation: row.recommendation ?? null,
        // A review with no image review (before Phase 3, or still queued) is not checked.
        imageStatus: row.imageStatus ?? AI_IMAGE_REVIEW_STATUS.NOT_CHECKED,
      },
    ]),
  );
}

export default {
  submissionKeyFor,
  reviewInputFor,
  enqueueReview,
  reconcilePendingReviews,
  processDueReviews,
  reserveProviderRequest,
  buildImageReview,
  toAdminView,
  latestForProduct,
  summariesFor,
};
