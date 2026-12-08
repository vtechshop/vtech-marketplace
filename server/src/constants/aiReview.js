/**
 * ==========================================================================
 *  SELLER PRODUCT AI REVIEW — the fixed vocabulary
 * ==========================================================================
 *
 * An AI review is ADVISORY. It is recorded on its own collection
 * (`ProductAiReview`) and read by administrators; it never moves a product's
 * status. Approving, rejecting and publishing stay the administrator's
 * decision, through `POST /admin/products/:productId/review`.
 */

/** Which service reviews. `off` (the default) queues nothing at all. */
export const AI_REVIEW_PROVIDERS = Object.freeze(['off', 'mock', 'gemini']);

export const AI_REVIEW_STATUS = Object.freeze({
  QUEUED: 'QUEUED',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
  /** Gave up: the last attempt failed and no retry is left. */
  FAILED: 'FAILED',
  /** Not reviewed: the product was no longer awaiting review. */
  SKIPPED: 'SKIPPED',
  /** Replaced by a newer submission of the same product. */
  SUPERSEDED: 'SUPERSEDED',
});
export const AI_REVIEW_STATUS_VALUES = Object.freeze(Object.values(AI_REVIEW_STATUS));

/** What queued a review. */
export const AI_REVIEW_TRIGGERS = Object.freeze({
  /** The seller submitted the product. */
  SUBMISSION: 'SUBMISSION',
  /**
   * The background reconciliation found a product awaiting review with no
   * review of its CURRENT content (submitted while reviews were off, or before
   * this content), and queued one.
   */
  RECONCILIATION: 'RECONCILIATION',
});
export const AI_REVIEW_TRIGGER_VALUES = Object.freeze(Object.values(AI_REVIEW_TRIGGERS));

/** States in which a review may still be worked on. */
export const AI_REVIEW_OPEN_STATUSES = Object.freeze([AI_REVIEW_STATUS.QUEUED, AI_REVIEW_STATUS.PROCESSING]);

export const AI_RECOMMENDATION = Object.freeze({
  APPROVE: 'APPROVE',
  REVIEW: 'REVIEW',
  REJECT: 'REJECT',
});
export const AI_RECOMMENDATION_VALUES = Object.freeze(Object.values(AI_RECOMMENDATION));

/** What a review may flag. A fixed list: anything else a provider says is discarded. */
export const AI_REVIEW_FLAGS = Object.freeze([
  'PROHIBITED_ITEM',
  'MISLEADING_CLAIM',
  'IMAGE_MISMATCH',
  'LOW_QUALITY_IMAGE',
  'PERSONAL_DATA',
  'OFF_PLATFORM_CONTACT',
  'PRICE_ANOMALY',
  'CATEGORY_MISMATCH',
  'INCOMPLETE_LISTING',
  'PROMPT_INJECTION',
  'PROVIDER_BLOCKED',
  'IMAGES_NOT_CHECKED',
  /** Phase 3: an image shows a different kind of product from the one listed. */
  'IMAGE_WRONG_ITEM',
  /** Phase 3: an image shows a phone number, email, website, handle or QR code for off-platform contact. */
  'IMAGE_CONTACT_DETAILS',
]);

/**
 * The flags the SERVER sets from an image review's per-image answers. A
 * provider's own say-so is never what puts one of these on a review.
 */
export const AI_IMAGE_FLAGS = Object.freeze({
  wrongItem: 'IMAGE_WRONG_ITEM',
  textMismatch: 'IMAGE_MISMATCH',
  lowQuality: 'LOW_QUALITY_IMAGE',
  contactDetails: 'IMAGE_CONTACT_DETAILS',
});

/**
 * Why an attempt failed — a CODE, never the provider's own text, which can
 * echo the request (and so product content or a key) back.
 */
export const AI_REVIEW_ERROR_CODES = Object.freeze({
  /** No answer within AI_REVIEW_TIMEOUT_MS. Retried. */
  TIMEOUT: 'TIMEOUT',
  /** 5xx or a network failure. Retried. */
  PROVIDER_UNAVAILABLE: 'PROVIDER_UNAVAILABLE',
  /** HTTP 429. Retried, no sooner than the provider's Retry-After. */
  PROVIDER_RATE_LIMITED: 'PROVIDER_RATE_LIMITED',
  /** HTTP 401/403: the key is wrong or not allowed. Not retried. */
  PROVIDER_AUTH_FAILED: 'PROVIDER_AUTH_FAILED',
  /** Any other 4xx: the request itself was refused. Not retried. */
  PROVIDER_BAD_REQUEST: 'PROVIDER_BAD_REQUEST',
  /** The provider's own safety filter declined to answer. Not retried. */
  PROVIDER_BLOCKED: 'PROVIDER_BLOCKED',
  /** Kept for compatibility; nothing in this release produces it. */
  PROVIDER_REJECTED: 'PROVIDER_REJECTED',
  /** No usable provider (for example, Gemini with no key). Not retried. */
  PROVIDER_NOT_AVAILABLE: 'PROVIDER_NOT_AVAILABLE',
  /** An answer that is not a valid review. Retried; never stored. */
  MALFORMED_RESPONSE: 'MALFORMED_RESPONSE',
  /**
   * Phase 3: a product image could not be fetched for a reason that may pass
   * (a timeout, Cloudinary 5xx/429). The attempt is retried BEFORE anything is
   * asked of the provider, so no provider request is spent on it.
   */
  IMAGE_FETCH_UNAVAILABLE: 'IMAGE_FETCH_UNAVAILABLE',
  PRODUCT_NOT_FOUND: 'PRODUCT_NOT_FOUND',
  PRODUCT_NOT_PENDING: 'PRODUCT_NOT_PENDING',
  CONTENT_CHANGED: 'CONTENT_CHANGED',
  UNEXPECTED: 'UNEXPECTED',
});
export const AI_REVIEW_ERROR_CODE_VALUES = Object.freeze(Object.values(AI_REVIEW_ERROR_CODES));

/**
 * Bumped whenever what is asked of a provider changes, so old results stay
 * attributable. v1 was Phase 1 (the offline mock, no prompt); v2 is the first
 * real moderation prompt (Gemini, product text only).
 */
export const AI_REVIEW_PROMPT_VERSION = 'product-review-v2';
/**
 * Phase 3: the prompt and schema used when product images are sent with the
 * text. A review records this version only when images actually went to the
 * provider; a text-only request is still exactly v2.
 *
 * v3: the first image prompt. v4: professionally edited product images
 * (background removed or replaced, cropped, resized, colour-corrected, cut
 * out) are acceptable; only the product shown is judged. Auto-approval accepts
 * the current version only, so a v3 review stays with a person.
 */
export const AI_REVIEW_IMAGE_PROMPT_VERSION = 'product-review-v4';

/* -------------------------------------------------------------------------- *
 * Phase 3 — image review
 * -------------------------------------------------------------------------- */

/** The most images one review may look at. Also the ceiling on AI_REVIEW_MAX_IMAGES. */
export const AI_REVIEW_IMAGE_CAP = 4;

/** How a review's images came out, as a whole. Only CHECKED means every image was looked at. */
export const AI_IMAGE_REVIEW_STATUS = Object.freeze({
  /** Every eligible image of the product was sent and answered for. */
  CHECKED: 'CHECKED',
  /** Some, not all, were. */
  PARTIAL: 'PARTIAL',
  /** None were. */
  NOT_CHECKED: 'NOT_CHECKED',
});
export const AI_IMAGE_REVIEW_STATUS_VALUES = Object.freeze(Object.values(AI_IMAGE_REVIEW_STATUS));

/** Why images are not (all) checked. Null when the status is CHECKED. */
export const AI_IMAGE_NOT_CHECKED_CODES = Object.freeze({
  IMAGE_REVIEW_DISABLED: 'IMAGE_REVIEW_DISABLED',
  STORAGE_NOT_CONFIGURED: 'STORAGE_NOT_CONFIGURED',
  NO_ELIGIBLE_IMAGES: 'NO_ELIGIBLE_IMAGES',
  IMAGE_FETCH_FAILED: 'IMAGE_FETCH_FAILED',
  PROVIDER_FAILED: 'PROVIDER_FAILED',
  /** The product has more images than a review looks at. */
  OVER_IMAGE_LIMIT: 'OVER_IMAGE_LIMIT',
});
export const AI_IMAGE_NOT_CHECKED_CODE_VALUES = Object.freeze(Object.values(AI_IMAGE_NOT_CHECKED_CODES));

/** What became of one image. */
export const AI_IMAGE_OUTCOMES = Object.freeze({
  CHECKED: 'CHECKED',
  FETCH_FAILED: 'FETCH_FAILED',
  UNSUPPORTED: 'UNSUPPORTED',
  TOO_LARGE: 'TOO_LARGE',
  NOT_IN_PRODUCT_FOLDER: 'NOT_IN_PRODUCT_FOLDER',
  /** Beyond the per-review image limit, or not sent because the review did not get that far. */
  NOT_SENT: 'NOT_SENT',
});
export const AI_IMAGE_OUTCOME_VALUES = Object.freeze(Object.values(AI_IMAGE_OUTCOMES));

/**
 * Bounds on fetching and sending images. Cloudinary is asked for a JPEG of at
 * most 1024px a side, which is normally 80–300 KB; anything far beyond that
 * is not what was asked for.
 */
export const AI_REVIEW_IMAGE_LIMITS = Object.freeze({
  maxDimension: 1024,
  minDimension: 64,
  maxBytesPerImage: 1_500_000,
  maxBytesTotal: 4_000_000,
  fetchTimeoutPerImageMs: 5_000,
  fetchTimeoutTotalMs: 12_000,
  note: 200,
  imageReasons: 5,
});

/* -------------------------------------------------------------------------- *
 * Phase 3.5 — AI auto-approval (decided by the SERVER, never by the model)
 * -------------------------------------------------------------------------- */

export const AI_AUTO_APPROVAL_OUTCOMES = Object.freeze({
  /** Every gate passed; the product was approved and published. */
  APPROVED: 'APPROVED',
  /** At least one gate failed; the product waits for an administrator. */
  BLOCKED: 'BLOCKED',
});
export const AI_AUTO_APPROVAL_OUTCOME_VALUES = Object.freeze(Object.values(AI_AUTO_APPROVAL_OUTCOMES));

/** The thresholds (decisions D3). Overall confidence must EXCEED these; each image must MEET its floor. */
export const AI_AUTO_APPROVE_THRESHOLDS = Object.freeze({
  confidence: 0.9,
  imageConfidence: 0.9,
  perImageConfidence: 0.8,
});

/** Why a review was not auto-approved. Codes only; several may apply at once. */
export const AI_AUTO_APPROVE_BLOCKERS = Object.freeze({
  NOT_ALLOWED: 'AUTO_APPROVE_NOT_ALLOWED',
  DISABLED: 'AUTO_APPROVE_DISABLED',
  COMPLETED_BEFORE_ENABLED: 'COMPLETED_BEFORE_ENABLED',
  REVIEW_NOT_FOUND: 'REVIEW_NOT_FOUND',
  PROVIDER_NOT_GEMINI: 'PROVIDER_NOT_GEMINI',
  REVIEW_NOT_COMPLETED: 'REVIEW_NOT_COMPLETED',
  NOT_RECOMMENDED: 'NOT_RECOMMENDED',
  LOW_CONFIDENCE: 'LOW_CONFIDENCE',
  PROMPT_VERSION: 'PROMPT_VERSION',
  IMAGES_NOT_CHECKED: 'IMAGES_NOT_CHECKED',
  IMAGE_COUNT_MISMATCH: 'IMAGE_COUNT_MISMATCH',
  IMAGE_NOT_CHECKED_REASON: 'IMAGE_NOT_CHECKED_REASON',
  LOW_IMAGE_CONFIDENCE: 'LOW_IMAGE_CONFIDENCE',
  LOW_PER_IMAGE_CONFIDENCE: 'LOW_PER_IMAGE_CONFIDENCE',
  IMAGE_FINDING: 'IMAGE_FINDING',
  FLAGS_PRESENT: 'FLAGS_PRESENT',
  LAST_ERROR: 'LAST_ERROR',
  PRODUCT_NOT_FOUND: 'PRODUCT_NOT_FOUND',
  PRODUCT_NOT_PENDING: 'PRODUCT_NOT_PENDING',
  NOT_CURRENT_SUBMISSION: 'NOT_CURRENT_SUBMISSION',
  NOT_NEWEST_REVIEW: 'NOT_NEWEST_REVIEW',
  SELLER_NOT_APPROVED: 'SELLER_NOT_APPROVED',
  // The platform team once took this listing down: a person decides its return.
  PREVIOUSLY_SUSPENDED: 'PREVIOUSLY_SUSPENDED',
  SUBMISSION_INVALID: 'SUBMISSION_INVALID',
  ALREADY_DECIDED: 'ALREADY_DECIDED',
  TRANSITION_REFUSED: 'TRANSITION_REFUSED',
});

/**
 * The per-image media resolution sent to Gemini: `Part.mediaResolution.level`
 * in the v1beta `generateContent` reference.
 */
export const GEMINI_IMAGE_MEDIA_RESOLUTION = 'MEDIA_RESOLUTION_MEDIUM';

/** The longest a provider's Retry-After may push a retry out. */
export const AI_REVIEW_MAX_RETRY_AFTER_MS = 60 * 60_000;

/** Attempts before a review is given up on, and the wait before each retry (minutes). */
export const AI_REVIEW_MAX_ATTEMPTS = 3;
export const AI_REVIEW_RETRY_MINUTES = Object.freeze([1, 5, 30]);
/** How long a worker holds a claimed review before another may take it. */
export const AI_REVIEW_LEASE_MINUTES = 5;

/** Bounds on what a result may contain. */
export const AI_REVIEW_LIMITS = Object.freeze({ reasons: 10, reasonMessage: 300, reasonCode: 60, field: 60 });
