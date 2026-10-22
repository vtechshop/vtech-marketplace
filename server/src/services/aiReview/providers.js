import { AI_RECOMMENDATION, AI_REVIEW_ERROR_CODES } from '../../constants/aiReview.js';

/**
 * ==========================================================================
 *  AI REVIEW PROVIDERS — who reviews a submitted product
 * ==========================================================================
 *
 * A provider is `{ name, review(input, { timeoutMs }) }`, and `review` resolves
 * to one of:
 *
 *   { ok: true,  result: { recommendation, confidence, reasons, flags },
 *                imagesReviewed, imagesSkipped, model }
 *   { ok: false, code, retryable }          — `code` from AI_REVIEW_ERROR_CODES
 *
 * It NEVER throws for an expected failure and never returns provider text in
 * an error: the worker stores the code alone. The worker validates every
 * result again before storing it, so a provider cannot write a malformed
 * review even by mistake.
 *
 * `input` is built by the worker from the product's own content only — never a
 * seller's name, contact details, tax numbers or documents.
 *
 * PHASE 1 makes no network request of any kind. `gemini` is a placeholder that
 * reports itself unavailable; the real adapter replaces it in Phase 2 without
 * any change to the worker.
 */

/**
 * The development and test reviewer. Deterministic, offline, and refused in
 * production (`productionSafety.js`): its advice describes nothing real.
 *
 * It sees the same `input` a real reviewer would, and says APPROVE for a
 * listing with text and images and REVIEW for one without images.
 */
export const mockProvider = Object.freeze({
  name: 'mock',
  async review(input) {
    const images = input.imageIds?.length ?? 0;
    const considered = Math.min(images, input.maxImages ?? images);

    if (images === 0) {
      return {
        ok: true,
        model: 'mock-reviewer',
        imagesReviewed: 0,
        imagesSkipped: 0,
        result: {
          recommendation: AI_RECOMMENDATION.REVIEW,
          confidence: 0.5,
          reasons: [{ code: 'NO_IMAGES', message: 'The listing has no images to check.', field: 'media' }],
          flags: ['IMAGES_NOT_CHECKED'],
        },
      };
    }

    return {
      ok: true,
      model: 'mock-reviewer',
      imagesReviewed: considered,
      imagesSkipped: images - considered,
      result: {
        recommendation: AI_RECOMMENDATION.APPROVE,
        confidence: 0.9,
        reasons: [{ code: 'MOCK_REVIEW', message: 'Placeholder review: no problems were looked for.', field: null }],
        flags: [],
      },
    };
  },
});

/**
 * Phase 1's Gemini slot: no request is made. A review routed here fails at once
 * with PROVIDER_NOT_AVAILABLE and is not retried, so nothing waits on a
 * reviewer that does not exist yet.
 */
export const geminiPlaceholder = Object.freeze({
  name: 'gemini',
  async review() {
    return { ok: false, code: AI_REVIEW_ERROR_CODES.PROVIDER_NOT_AVAILABLE, retryable: false };
  },
});

const PROVIDERS = Object.freeze({ mock: mockProvider, gemini: geminiPlaceholder });

/** The provider for a configured name, or null when reviews are off. */
export function providerFor(name) {
  return PROVIDERS[name] ?? null;
}

export default providerFor;
