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
]);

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

/** The longest a provider's Retry-After may push a retry out. */
export const AI_REVIEW_MAX_RETRY_AFTER_MS = 60 * 60_000;

/** Attempts before a review is given up on, and the wait before each retry (minutes). */
export const AI_REVIEW_MAX_ATTEMPTS = 3;
export const AI_REVIEW_RETRY_MINUTES = Object.freeze([1, 5, 30]);
/** How long a worker holds a claimed review before another may take it. */
export const AI_REVIEW_LEASE_MINUTES = 5;

/** Bounds on what a result may contain. */
export const AI_REVIEW_LIMITS = Object.freeze({ reasons: 10, reasonMessage: 300, reasonCode: 60, field: 60 });
