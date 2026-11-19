import env from '../config/env.js';
import logger from '../config/logger.js';
import Product from '../models/Product.js';
import SellerProfile from '../models/SellerProfile.js';
import ProductAiReview from '../models/ProductAiReview.js';
import PlatformSetting, { SETTINGS_KEY } from '../models/PlatformSetting.js';
import AuditLog, { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { recordAudit } from './auditLog.service.js';
import { withTransaction } from '../utils/withTransaction.js';
import { PRODUCT_STATUS, SELLER_STATUS } from '../constants/status.js';
import {
  AI_AUTO_APPROVAL_OUTCOMES,
  AI_AUTO_APPROVE_BLOCKERS as B,
  AI_AUTO_APPROVE_THRESHOLDS as T,
  AI_IMAGE_OUTCOMES,
  AI_IMAGE_REVIEW_STATUS,
  AI_RECOMMENDATION,
  AI_REVIEW_IMAGE_PROMPT_VERSION,
  AI_REVIEW_STATUS,
} from '../constants/aiReview.js';
import { AI_AUTO_APPROVE_ACTOR, systemActorRole } from '../constants/systemActors.js';
import { submissionKeyFor } from './productAiReview.service.js';
import { approveAndPublish, validateForSubmission } from './product.service.js';

/**
 * ==========================================================================
 *  PRODUCT AI AUTO-APPROVAL (Phase 3.5) — the SERVER's decision
 * ==========================================================================
 *
 * Gemini recommends; it decides nothing. This service decides whether a
 * product whose AI review has completed may be approved and published without
 * waiting for an administrator — by a fixed list of gates over data it reads
 * itself (`autoApproveBlockers`). Any gate failing leaves the product exactly
 * where it is, PENDING_REVIEW, and records which gates failed for the
 * administrator who will decide instead.
 *
 * ONE PUBLISHING PATH. An approval goes through `approveAndPublish` — the same
 * function an administrator's "Approve and publish" uses — as the
 * AI_AUTO_APPROVE system actor, so the state machine, its audit rows and its
 * notifications are the ones every approval has.
 *
 * RACES. The decision is made twice: once cheaply, then again INSIDE the
 * transaction from freshly read data. In that transaction the review is
 * claimed first (a conditional write that only one caller can win), then the
 * product is moved with a write that applies only if it is still in the status
 * it was read in. A competing administrator, a seller withdrawing, a second
 * worker: whichever commits second finds the world changed and does nothing.
 * A refused transaction is "not auto-approved" — never retried into success.
 */

/**
 * Every reason this review may NOT be auto-approved, from the state given.
 * Empty means every gate passed. Pure: no reads, no writes, no clock.
 */
export function autoApproveBlockers({ allowed, setting, review, newestReviewId, product, seller, submissionProblems, previouslySuspended }) {
  const blockers = [];

  // The two switches, and the window they open.
  if (!allowed) blockers.push(B.NOT_ALLOWED);
  if (!setting?.enabled) blockers.push(B.DISABLED);
  if (!review) return [...blockers, B.REVIEW_NOT_FOUND];
  const completedAt = review.completedAt ? new Date(review.completedAt).getTime() : null;
  const enabledAt = setting?.enabledAt ? new Date(setting.enabledAt).getTime() : null;
  // Only a review that COMPLETED after the switch was turned on (D5).
  if (!(completedAt !== null && enabledAt !== null && completedAt > enabledAt)) blockers.push(B.COMPLETED_BEFORE_ENABLED);

  // The review itself.
  if (review.provider !== 'gemini') blockers.push(B.PROVIDER_NOT_GEMINI);
  if (review.status !== AI_REVIEW_STATUS.COMPLETED) blockers.push(B.REVIEW_NOT_COMPLETED);
  if (review.recommendation !== AI_RECOMMENDATION.APPROVE) blockers.push(B.NOT_RECOMMENDED);
  if (!(typeof review.confidence === 'number' && review.confidence > T.confidence)) blockers.push(B.LOW_CONFIDENCE);
  if (review.promptVersion !== AI_REVIEW_IMAGE_PROMPT_VERSION) blockers.push(B.PROMPT_VERSION);
  if (review.lastErrorCode) blockers.push(B.LAST_ERROR);
  if (review.autoApproval?.outcome === AI_AUTO_APPROVAL_OUTCOMES.APPROVED) blockers.push(B.ALREADY_DECIDED);

  // The images: every one checked, every one confident, none with a finding.
  const images = review.imageReview ?? null;
  const results = images?.images ?? [];
  if (images?.status !== AI_IMAGE_REVIEW_STATUS.CHECKED) blockers.push(B.IMAGES_NOT_CHECKED);
  if (
    !(images?.eligible > 0) ||
    images.checked !== images.eligible ||
    images.sent !== images.eligible ||
    results.length !== images.eligible
  ) {
    blockers.push(B.IMAGE_COUNT_MISMATCH);
  }
  if (images?.notCheckedCode) blockers.push(B.IMAGE_NOT_CHECKED_REASON);
  if (!(typeof images?.confidence === 'number' && images.confidence > T.imageConfidence)) blockers.push(B.LOW_IMAGE_CONFIDENCE);
  if (
    results.length === 0 ||
    results.some(
      (image) =>
        image.outcome !== AI_IMAGE_OUTCOMES.CHECKED ||
        !(typeof image.confidence === 'number' && image.confidence >= T.perImageConfidence),
    )
  ) {
    blockers.push(B.LOW_PER_IMAGE_CONFIDENCE);
  }
  // Each check must be an explicit "no problem": a true — or anything not false — blocks.
  if (results.some((image) => [image.wrongItem, image.textMismatch, image.lowQuality, image.contactDetails].some((value) => value !== false))) {
    blockers.push(B.IMAGE_FINDING);
  }

  // No flag of any kind: combined, text-side or image-side.
  const flags = [...new Set([...(review.flags ?? []), ...(review.textFlags ?? []), ...(images?.flags ?? [])])];
  if (flags.length > 0) blockers.push(B.FLAGS_PRESENT, ...flags.map((flag) => `FLAG:${flag}`));

  // The product and submission, as they stand now.
  if (!product) {
    blockers.push(B.PRODUCT_NOT_FOUND);
  } else {
    if (product.status !== PRODUCT_STATUS.PENDING_REVIEW) blockers.push(B.PRODUCT_NOT_PENDING);
    if (submissionKeyFor(product, { freshness: review.freshness }) !== review.submissionKey) blockers.push(B.NOT_CURRENT_SUBMISSION);
    if ((submissionProblems ?? []).length > 0) blockers.push(B.SUBMISSION_INVALID);
  }
  if (!newestReviewId || String(newestReviewId) !== String(review._id)) blockers.push(B.NOT_NEWEST_REVIEW);
  if (!seller || seller.status !== SELLER_STATUS.APPROVED) blockers.push(B.SELLER_NOT_APPROVED);
  // A listing the platform team suspended comes back only by a person's decision:
  // the AI must not overrule a human takedown. Anything but an explicit false blocks.
  if (previouslySuspended !== false) blockers.push(B.PREVIOUSLY_SUSPENDED);

  return [...new Set(blockers)];
}

/** Everything the gates look at, read fresh (never the settings cache), inside `session` when given. */
async function loadState(reviewId, session = null) {
  const review = await ProductAiReview.findById(reviewId).session(session);
  const product = review ? await Product.findById(review.product).session(session) : null;
  const seller = product ? await SellerProfile.findById(product.seller).select('status').session(session) : null;
  const newest = review
    ? await ProductAiReview.findOne({ product: review.product }).sort({ requestedAt: -1, _id: -1 }).select('_id').session(session)
    : null;
  const settings = await PlatformSetting.findOne({ key: SETTINGS_KEY }).select('aiAutoApprove').session(session);
  const suspended = product
    ? await AuditLog.exists({ resourceType: 'Product', resourceId: product._id, action: AUDIT_ACTIONS.PRODUCT_SUSPENDED }).session(session)
    : null;
  return {
    allowed: env.AI_AUTO_APPROVE_ALLOWED === true,
    setting: settings?.aiAutoApprove ?? null,
    review,
    newestReviewId: newest?._id ?? null,
    product,
    seller,
    submissionProblems: product ? validateForSubmission(product) : [],
    previouslySuspended: Boolean(suspended),
  };
}

/** Record why a review was not auto-approved — never over a recorded approval. */
async function recordBlocked(reviewId, blockers) {
  await ProductAiReview.updateOne(
    { _id: reviewId, 'autoApproval.outcome': { $ne: AI_AUTO_APPROVAL_OUTCOMES.APPROVED } },
    {
      $set: {
        autoApproval: { outcome: AI_AUTO_APPROVAL_OUTCOMES.BLOCKED, blockers: blockers.slice(0, 60), evaluatedAt: new Date() },
      },
    },
    { runValidators: true },
  ).catch((error) => {
    logger.warn('Product AI auto-approval outcome could not be recorded', {
      reviewId: String(reviewId),
      code: error?.code ?? error?.name ?? 'UNKNOWN',
    });
  });
}

/**
 * Decide, and if every gate passes, approve and publish. Never throws.
 * Returns `{ approved, blockers }`.
 */
export async function evaluateAutoApproval(reviewId) {
  // The deployment's switch first: while it is off, nothing is evaluated or written.
  if (env.AI_AUTO_APPROVE_ALLOWED !== true) return { approved: false, blockers: [B.NOT_ALLOWED] };

  let outcome;
  try {
    const early = autoApproveBlockers(await loadState(reviewId));
    if (early.length > 0) {
      outcome = { approved: false, blockers: early };
    } else {
      outcome = await withTransaction(
        async (session) => {
          // Again, from what is true inside the transaction.
          const state = await loadState(reviewId, session);
          const blockers = autoApproveBlockers(state);
          if (blockers.length > 0) return { approved: false, blockers };

          // Claim the review: only one caller can move it to APPROVED.
          const claimed = await ProductAiReview.findOneAndUpdate(
            {
              _id: state.review._id,
              status: AI_REVIEW_STATUS.COMPLETED,
              submissionKey: state.review.submissionKey,
              'autoApproval.outcome': { $ne: AI_AUTO_APPROVAL_OUTCOMES.APPROVED },
            },
            { $set: { autoApproval: { outcome: AI_AUTO_APPROVAL_OUTCOMES.APPROVED, blockers: [], evaluatedAt: new Date() } } },
            { session, new: true, runValidators: true },
          );
          if (!claimed) return { approved: false, blockers: [B.ALREADY_DECIDED] };

          const afterCommit = [];
          await approveAndPublish(state.product._id, {
            systemActor: AI_AUTO_APPROVE_ACTOR,
            note: 'Approved automatically: the AI review passed every auto-approval check.',
            session,
            afterCommit,
          });

          // The one dedicated row: decision metadata only — no prompt, image, URL, id of an image, key or seller detail.
          const images = state.review.imageReview;
          await recordAudit({
            actor: null,
            actorRoles: [systemActorRole(AI_AUTO_APPROVE_ACTOR)],
            seller: state.product.seller,
            action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED,
            resourceType: 'Product',
            resourceId: state.product._id,
            message: 'Approved and published automatically after the AI review passed every check',
            before: { status: PRODUCT_STATUS.PENDING_REVIEW },
            after: {
              status: PRODUCT_STATUS.PUBLISHED,
              reviewId: String(state.review._id),
              provider: state.review.provider,
              model: state.review.model,
              promptVersion: state.review.promptVersion,
              recommendation: state.review.recommendation,
              confidence: state.review.confidence,
              imageConfidence: images.confidence,
              imagesChecked: images.checked,
              imagesEligible: images.eligible,
              flagCount: 0,
              reviewCompletedAt: state.review.completedAt,
            },
            session,
          });

          return { approved: true, blockers: [], afterCommit };
        },
        { label: 'aiAutoApprove' },
      );
    }
  } catch (error) {
    // A conflict, a refused transition, an unavailable database: not approved, and not retried.
    logger.warn('Product AI auto-approval did not go through', {
      reviewId: String(reviewId),
      code: error?.code ?? error?.name ?? 'UNKNOWN',
    });
    outcome = { approved: false, blockers: [B.TRANSITION_REFUSED] };
  }

  if (outcome.approved) {
    // The seller hears of it once it has committed.
    for (const send of outcome.afterCommit) await send().catch(() => {});
    return { approved: true, blockers: [] };
  }
  await recordBlocked(reviewId, outcome.blockers);
  return { approved: false, blockers: outcome.blockers };
}

export default { autoApproveBlockers, evaluateAutoApproval };
