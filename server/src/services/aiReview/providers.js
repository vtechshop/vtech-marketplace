import { AI_RECOMMENDATION } from '../../constants/aiReview.js';
import { geminiProvider } from './gemini.provider.js';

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
 * `gemini` (Phase 2, `gemini.provider.js`) reviews the listing's text over
 * REST — one request per attempt; the worker owns retries. `mock` never
 * touches the network.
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
  /** Makes no network request, so it does not count against the daily request budget. */
  metered: false,
  async review(input) {
    const images = input.imageIds?.length ?? 0;
    const considered = Math.min(images, input.maxImages ?? images);
    const sent = Array.isArray(input.images) ? input.images.length : 0;

    if (sent > 0) {
      // Phase 3: answers for exactly the images it was handed, finding nothing.
      return {
        ok: true,
        model: 'mock-reviewer',
        imagesReviewed: sent,
        imagesSkipped: Math.max(0, images - sent),
        result: {
          recommendation: AI_RECOMMENDATION.APPROVE,
          confidence: 0.9,
          reasons: [{ code: 'MOCK_REVIEW', message: 'Placeholder review: no problems were looked for.', field: null }],
          flags: [],
          imageReview: {
            confidence: 0.9,
            images: input.images.map((_, index) => ({
              index: index + 1,
              wrongItem: false,
              textMismatch: false,
              lowQuality: false,
              contactDetails: false,
              confidence: 0.9,
              note: null,
            })),
          },
        },
      };
    }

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

export { geminiProvider };

const PROVIDERS = Object.freeze({ mock: mockProvider, gemini: geminiProvider });

/** The provider for a configured name, or null when reviews are off. */
export function providerFor(name) {
  return PROVIDERS[name] ?? null;
}

export default providerFor;
