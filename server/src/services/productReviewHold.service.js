import ProductAiReview from '../models/ProductAiReview.js';
import { PRODUCT_STATUS } from '../constants/status.js';
import { AI_AUTO_APPROVE_THRESHOLDS as T, AI_RECOMMENDATION, AI_REVIEW_OPEN_STATUSES, AI_REVIEW_STATUS } from '../constants/aiReview.js';
import { submissionKeyFor } from './productAiReview.service.js';

/**
 * ==========================================================================
 *  A PRODUCT HELD FOR AN ADMINISTRATOR — what the SELLER is told
 * ==========================================================================
 *
 * When the AI review does not let a submitted product go live by itself, the
 * product waits in PENDING_REVIEW for an administrator (owner's decision,
 * 2027-01-02). The seller is told that it is waiting and, in plain words, what
 * the check noticed, so they can correct it.
 *
 * The reasons come ONLY from the review's fixed flag codes, each with wording
 * written here. Gemini's own free text (reason messages, image notes) is never
 * shown to a seller: it is unvetted, and the listing it describes is the
 * seller's own input. A flag that must not be explained in detail (prompt
 * injection) reads as a generic line.
 */

/** Vendor-facing wording for each review flag. Full sentences. */
export const HOLD_REASON_LABELS = Object.freeze({
  PROHIBITED_ITEM: 'The product may be one that cannot be sold on the marketplace.',
  MISLEADING_CLAIM: 'The title or description may contain a claim that needs checking.',
  IMAGE_MISMATCH: 'A photo does not seem to match the product name or description.',
  IMAGE_WRONG_ITEM: 'A photo seems to show a different item.',
  LOW_QUALITY_IMAGE: 'A photo is blurry, dark or hard to see.',
  IMAGE_CONTACT_DETAILS: 'A photo shows a phone number or other contact details.',
  PERSONAL_DATA: 'The listing may contain personal information.',
  OFF_PLATFORM_CONTACT: 'The listing contains a phone number, email or link for contacting you outside the marketplace.',
  PRICE_ANOMALY: 'The price looks unusual for this product.',
  CATEGORY_MISMATCH: 'The chosen category may not fit this product.',
  INCOMPLETE_LISTING: 'Some product details are missing or unclear.',
  PROMPT_INJECTION: 'Some wording in the listing needs a manual check.',
  IMAGES_NOT_CHECKED: 'The photos could not be checked automatically.',
  PROVIDER_BLOCKED: 'The automatic check could not be completed.',
  // Not review flags: the two outcomes that carry no flag.
  CHECK_FAILED: 'The automatic check could not be completed.',
  UNSURE: 'The automatic check was not sure about this listing.',
});

/** What the seller's product page shows while the product waits. */
export const HOLD_STATUS = Object.freeze({
  /** The automatic check has not finished yet. */
  CHECKING: 'CHECKING',
  /** Waiting for an administrator to approve or reject it. */
  WAITING_FOR_ADMIN: 'WAITING_FOR_ADMIN',
});

/**
 * The plain reasons a finished review gives, in a stable order, without
 * repeating the same sentence. Pure. `[]` means nothing specific was noticed
 * (for example auto-approval is off, or the review never ran).
 */
export function holdReasonsFor(review) {
  if (!review) return [];
  const codes = [];

  if (review.status === AI_REVIEW_STATUS.FAILED) {
    codes.push('CHECK_FAILED');
  } else if (review.status === AI_REVIEW_STATUS.COMPLETED) {
    const flags = [...(review.flags ?? []), ...(review.textFlags ?? []), ...(review.imageReview?.flags ?? [])];
    for (const flag of flags) if (HOLD_REASON_LABELS[flag]) codes.push(flag);

    if (codes.length === 0) {
      const images = review.imageReview?.images ?? [];
      const unsure =
        review.recommendation !== AI_RECOMMENDATION.APPROVE ||
        !(typeof review.confidence === 'number' && review.confidence > T.confidence) ||
        (images.length > 0 && !(typeof review.imageReview?.confidence === 'number' && review.imageReview.confidence > T.imageConfidence));
      if (unsure) codes.push('UNSURE');
    }
  }

  const seen = new Set();
  const reasons = [];
  for (const code of codes) {
    const label = HOLD_REASON_LABELS[code];
    if (seen.has(label)) continue;
    seen.add(label);
    reasons.push({ code, label });
  }
  return reasons;
}

/** The reasons as one line of notification text. */
export function holdReasonsText(reasons) {
  if (!reasons?.length) return 'No specific problem was noted.';
  return `What the check noticed: ${reasons.map((reason) => reason.label).join(' ')}`;
}

/**
 * One notice per submission: the key is the product's current content, so an
 * edit and resubmission is a new notice and a repeated review is not.
 */
export function holdKeyFor(product) {
  return `${product._id}:${submissionKeyFor(product).slice(0, 24)}`;
}

/**
 * The hold as the seller's product page shows it, or null when the product is
 * not waiting for review. `product` is the seller's own document.
 */
export async function holdForSeller(product) {
  if (!product || product.status !== PRODUCT_STATUS.PENDING_REVIEW) return null;

  const review = await ProductAiReview.findOne({ product: product._id })
    .sort({ requestedAt: -1, _id: -1 })
    .select('status submissionKey freshness flags textFlags imageReview recommendation confidence completedAt')
    .lean();
  const current = review && submissionKeyFor(product, { freshness: review.freshness ?? null }) === review.submissionKey;

  if (current && AI_REVIEW_OPEN_STATUSES.includes(review.status)) {
    return { status: HOLD_STATUS.CHECKING, reasons: [], checkedAt: null };
  }
  return {
    status: HOLD_STATUS.WAITING_FOR_ADMIN,
    reasons: current ? holdReasonsFor(review) : [],
    checkedAt: current ? (review.completedAt ?? null) : null,
  };
}

export default { HOLD_REASON_LABELS, HOLD_STATUS, holdReasonsFor, holdReasonsText, holdKeyFor, holdForSeller };
