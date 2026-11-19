import { describe, it, expect } from 'vitest';
import { autoApproveBlockers } from '../../src/services/productAiAutoApprove.service.js';
import { submissionKeyFor } from '../../src/services/productAiReview.service.js';
import { AI_REVIEW_FLAGS } from '../../src/constants/aiReview.js';
import { AI_AUTO_APPROVE_ACTOR, isSystemActor, systemActorCan, systemActorRole } from '../../src/constants/systemActors.js';
import { PERMISSIONS } from '../../src/constants/permissions.js';
import env from '../../src/config/env.js';
import { inspectConfiguration } from '../../src/config/productionSafety.js';

/**
 * ==========================================================================
 *  PRODUCT AI AUTO-APPROVAL (Phase 3.5) — every gate, one at a time
 * ==========================================================================
 *
 * The gates are a pure function of the state they are given. Each test starts
 * from a state that passes EVERY gate, changes exactly one thing, and expects
 * exactly that gate to block.
 */

const ENABLED_AT = new Date('2026-10-24T10:00:00Z');
const COMPLETED_AT = new Date('2026-10-24T10:05:00Z');

const product = (overrides = {}) => ({
  _id: 'p1',
  status: 'PENDING_REVIEW',
  name: 'Stainless Steel Kettle',
  brand: 'Prestige',
  description: 'A durable kettle.',
  features: [],
  specifications: [],
  media: [{ kind: 'IMAGE', publicId: 'marketplace/products/k_1' }],
  updatedAt: new Date('2026-10-24T09:00:00Z'),
  ...overrides,
});

const image = (overrides = {}) => ({
  position: 0,
  outcome: 'CHECKED',
  wrongItem: false,
  textMismatch: false,
  lowQuality: false,
  contactDetails: false,
  confidence: 0.85,
  note: null,
  ...overrides,
});

function passing() {
  const current = product();
  return {
    allowed: true,
    setting: { enabled: true, enabledAt: ENABLED_AT },
    review: {
      _id: 'r1',
      provider: 'gemini',
      status: 'COMPLETED',
      recommendation: 'APPROVE',
      confidence: 0.95,
      promptVersion: 'product-review-v4',
      lastErrorCode: null,
      completedAt: COMPLETED_AT,
      submissionKey: submissionKeyFor(current),
      flags: [],
      textFlags: [],
      autoApproval: null,
      imageReview: {
        status: 'CHECKED',
        notCheckedCode: null,
        eligible: 2,
        sent: 2,
        checked: 2,
        failed: 0,
        confidence: 0.93,
        flags: [],
        images: [image({ position: 0 }), image({ position: 1, confidence: 0.8 })],
      },
    },
    newestReviewId: 'r1',
    product: current,
    seller: { status: 'APPROVED' },
    submissionProblems: [],
    previouslySuspended: false,
  };
}

const blockersAfter = (change) => {
  const state = passing();
  change(state);
  return autoApproveBlockers(state);
};

describe('the gates', () => {
  it('a state that meets every condition has no blocker', () => {
    expect(autoApproveBlockers(passing())).toEqual([]);
  });

  it('a listing the platform team once suspended always waits for a person', () => {
    expect(blockersAfter((s) => (s.previouslySuspended = true))).toEqual(['PREVIOUSLY_SUSPENDED']);
    // Unknown is not "never suspended".
    expect(blockersAfter((s) => delete s.previouslySuspended)).toEqual(['PREVIOUSLY_SUSPENDED']);
  });

  describe('confidence', () => {
    it('exactly 0.90 blocks — it must EXCEED 0.90', () => {
      expect(blockersAfter((s) => (s.review.confidence = 0.9))).toEqual(['LOW_CONFIDENCE']);
    });
    it('0.9001 is enough', () => {
      expect(blockersAfter((s) => (s.review.confidence = 0.9001))).toEqual([]);
    });
    it('no confidence at all blocks', () => {
      expect(blockersAfter((s) => (s.review.confidence = null))).toEqual(['LOW_CONFIDENCE']);
    });
    it('image-review confidence exactly 0.90 blocks; above it passes', () => {
      expect(blockersAfter((s) => (s.review.imageReview.confidence = 0.9))).toEqual(['LOW_IMAGE_CONFIDENCE']);
      expect(blockersAfter((s) => (s.review.imageReview.confidence = 0.91))).toEqual([]);
      expect(blockersAfter((s) => (s.review.imageReview.confidence = null))).toEqual(['LOW_IMAGE_CONFIDENCE']);
    });
    it('one image at 0.79 blocks; every image at 0.80 or more passes', () => {
      expect(blockersAfter((s) => (s.review.imageReview.images[1].confidence = 0.79))).toEqual(['LOW_PER_IMAGE_CONFIDENCE']);
      expect(blockersAfter((s) => s.review.imageReview.images.forEach((i) => (i.confidence = 0.8)))).toEqual([]);
      expect(blockersAfter((s) => (s.review.imageReview.images[0].confidence = null))).toEqual(['LOW_PER_IMAGE_CONFIDENCE']);
    });
  });

  describe('images', () => {
    it('NOT_CHECKED blocks', () => {
      expect(
        blockersAfter((s) => Object.assign(s.review.imageReview, { status: 'NOT_CHECKED', notCheckedCode: 'IMAGE_FETCH_FAILED' })),
      ).toEqual(expect.arrayContaining(['IMAGES_NOT_CHECKED', 'IMAGE_NOT_CHECKED_REASON']));
    });
    it('PARTIAL blocks', () => {
      expect(blockersAfter((s) => (s.review.imageReview.status = 'PARTIAL'))).toContain('IMAGES_NOT_CHECKED');
    });
    it('eligible ≠ checked blocks, even if the status says CHECKED', () => {
      expect(blockersAfter((s) => (s.review.imageReview.eligible = 3))).toContain('IMAGE_COUNT_MISMATCH');
      expect(blockersAfter((s) => (s.review.imageReview.checked = 1))).toContain('IMAGE_COUNT_MISMATCH');
      expect(blockersAfter((s) => (s.review.imageReview.sent = 1))).toContain('IMAGE_COUNT_MISMATCH');
      expect(blockersAfter((s) => s.review.imageReview.images.pop())).toContain('IMAGE_COUNT_MISMATCH');
    });
    it('zero images blocks', () => {
      const blockers = blockersAfter((s) =>
        Object.assign(s.review.imageReview, { eligible: 0, sent: 0, checked: 0, images: [] }),
      );
      expect(blockers).toEqual(expect.arrayContaining(['IMAGE_COUNT_MISMATCH', 'LOW_PER_IMAGE_CONFIDENCE']));
    });
    it('no image review at all (a review from before Phase 3) blocks', () => {
      expect(blockersAfter((s) => (s.review.imageReview = null))).toEqual(
        expect.arrayContaining(['IMAGES_NOT_CHECKED', 'IMAGE_COUNT_MISMATCH', 'LOW_IMAGE_CONFIDENCE', 'LOW_PER_IMAGE_CONFIDENCE']),
      );
    });
    it('OVER_IMAGE_LIMIT blocks', () => {
      expect(
        blockersAfter((s) => Object.assign(s.review.imageReview, { status: 'PARTIAL', notCheckedCode: 'OVER_IMAGE_LIMIT', eligible: 5 })),
      ).toEqual(expect.arrayContaining(['IMAGES_NOT_CHECKED', 'IMAGE_COUNT_MISMATCH', 'IMAGE_NOT_CHECKED_REASON']));
    });
    it('an image whose outcome is not CHECKED blocks', () => {
      expect(blockersAfter((s) => (s.review.imageReview.images[0].outcome = 'NOT_SENT'))).toContain('LOW_PER_IMAGE_CONFIDENCE');
    });
    for (const check of ['wrongItem', 'textMismatch', 'lowQuality', 'contactDetails']) {
      it(`an image finding — ${check} — blocks, even with no flag recorded`, () => {
        expect(blockersAfter((s) => (s.review.imageReview.images[1][check] = true))).toEqual(['IMAGE_FINDING']);
      });
      it(`${check} missing (null) is not "no problem": it blocks`, () => {
        expect(blockersAfter((s) => (s.review.imageReview.images[0][check] = null))).toEqual(['IMAGE_FINDING']);
      });
    }
  });

  describe('flags', () => {
    for (const flag of AI_REVIEW_FLAGS) {
      it(`${flag} — on the combined flags — blocks`, () => {
        expect(blockersAfter((s) => (s.review.flags = [flag]))).toEqual(['FLAGS_PRESENT', `FLAG:${flag}`]);
      });
      it(`${flag} — on the text flags only — blocks`, () => {
        expect(blockersAfter((s) => (s.review.textFlags = [flag]))).toEqual(['FLAGS_PRESENT', `FLAG:${flag}`]);
      });
      it(`${flag} — on the image flags only — blocks`, () => {
        expect(blockersAfter((s) => (s.review.imageReview.flags = [flag]))).toEqual(['FLAGS_PRESENT', `FLAG:${flag}`]);
      });
    }
  });

  describe('the review', () => {
    it('a provider other than Gemini (the mock) blocks', () => {
      expect(blockersAfter((s) => (s.review.provider = 'mock'))).toEqual(['PROVIDER_NOT_GEMINI']);
    });
    for (const status of ['QUEUED', 'PROCESSING', 'FAILED', 'SKIPPED', 'SUPERSEDED']) {
      it(`a review that is ${status} blocks`, () => {
        expect(blockersAfter((s) => (s.review.status = status))).toEqual(['REVIEW_NOT_COMPLETED']);
      });
    }
    for (const recommendation of ['REVIEW', 'REJECT', null]) {
      it(`a ${recommendation} recommendation blocks`, () => {
        expect(blockersAfter((s) => (s.review.recommendation = recommendation))).toEqual(['NOT_RECOMMENDED']);
      });
    }
    it('a text-only (v2) review blocks', () => {
      expect(blockersAfter((s) => (s.review.promptVersion = 'product-review-v2'))).toEqual(['PROMPT_VERSION']);
    });
    it('a review under the previous image prompt (v3) blocks: only the current (v4) rules can approve', () => {
      expect(blockersAfter((s) => (s.review.promptVersion = 'product-review-v3'))).toEqual(['PROMPT_VERSION']);
    });
    it('an edited image (background removed, cut out) with every check false passes — the gates read the checks, not the editing', () => {
      expect(
        blockersAfter((s) => {
          s.review.imageReview.images[0].note = 'Background removed; product cut out on white.';
          s.review.imageReview.images[1].note = 'Cropped and colour-corrected studio image.';
        }),
      ).toEqual([]);
    });
    it('an edited image that shows a different product is still blocked', () => {
      expect(
        blockersAfter((s) => {
          s.review.imageReview.images[0].note = 'Background removed; but this is a hammer, not a drill.';
          s.review.imageReview.images[0].wrongItem = true;
          s.review.imageReview.flags = ['IMAGE_WRONG_ITEM'];
          s.review.flags = ['IMAGE_WRONG_ITEM'];
        }),
      ).toEqual(['IMAGE_FINDING', 'FLAGS_PRESENT', 'FLAG:IMAGE_WRONG_ITEM']);
    });
    it('an unresolved error code blocks', () => {
      expect(blockersAfter((s) => (s.review.lastErrorCode = 'TIMEOUT'))).toEqual(['LAST_ERROR']);
    });
    it('a review already auto-approved cannot approve again', () => {
      expect(blockersAfter((s) => (s.review.autoApproval = { outcome: 'APPROVED' }))).toEqual(['ALREADY_DECIDED']);
    });
    it('no review at all blocks', () => {
      expect(blockersAfter((s) => (s.review = null))).toEqual(['REVIEW_NOT_FOUND']);
    });
  });

  describe('the submission and the product', () => {
    it('a product changed since the review (stale submission) blocks', () => {
      expect(blockersAfter((s) => (s.product.description = 'Edited after the review.'))).toEqual(['NOT_CURRENT_SUBMISSION']);
    });
    it('a newer review of the product exists: the older one cannot approve', () => {
      expect(blockersAfter((s) => (s.newestReviewId = 'r2'))).toEqual(['NOT_NEWEST_REVIEW']);
    });
    for (const status of ['DRAFT', 'APPROVED', 'PUBLISHED', 'REJECTED', 'SUSPENDED', 'ARCHIVED']) {
      it(`a product that is ${status} blocks`, () => {
        expect(blockersAfter((s) => (s.product.status = status))).toEqual(['PRODUCT_NOT_PENDING']);
      });
    }
    it('a product that no longer passes its submission checks blocks', () => {
      expect(blockersAfter((s) => (s.submissionProblems = [{ field: 'media', message: 'Add an image' }]))).toEqual(['SUBMISSION_INVALID']);
    });
    it('no product blocks', () => {
      expect(blockersAfter((s) => (s.product = null))).toContain('PRODUCT_NOT_FOUND');
    });
  });

  describe('the seller', () => {
    it('APPROVED passes', () => {
      expect(blockersAfter((s) => (s.seller = { status: 'APPROVED' }))).toEqual([]);
    });
    for (const status of ['PENDING', 'UNDER_REVIEW', 'REJECTED', 'CHANGES_REQUIRED', 'SUSPENDED']) {
      it(`a ${status} seller blocks`, () => {
        expect(blockersAfter((s) => (s.seller = { status }))).toEqual(['SELLER_NOT_APPROVED']);
      });
    }
    it('no seller blocks', () => {
      expect(blockersAfter((s) => (s.seller = null))).toEqual(['SELLER_NOT_APPROVED']);
    });
  });

  describe('configuration and the enablement window', () => {
    it('the deployment switch off blocks', () => {
      expect(blockersAfter((s) => (s.allowed = false))).toEqual(['AUTO_APPROVE_NOT_ALLOWED']);
    });
    it('the deployment switch on, the admin setting off, blocks', () => {
      expect(blockersAfter((s) => (s.setting = { enabled: false, enabledAt: null }))).toEqual(
        expect.arrayContaining(['AUTO_APPROVE_DISABLED', 'COMPLETED_BEFORE_ENABLED']),
      );
    });
    it('both on passes', () => {
      expect(blockersAfter((s) => ((s.allowed = true), (s.setting.enabled = true)))).toEqual([]);
    });
    it('enabled AFTER the review completed: no retroactive approval', () => {
      expect(blockersAfter((s) => (s.setting.enabledAt = new Date('2026-10-24T10:06:00Z')))).toEqual(['COMPLETED_BEFORE_ENABLED']);
    });
    it('enabled at the very moment it completed is not "after"', () => {
      expect(blockersAfter((s) => (s.setting.enabledAt = COMPLETED_AT))).toEqual(['COMPLETED_BEFORE_ENABLED']);
    });
    it('completed after enablement passes', () => {
      expect(blockersAfter((s) => (s.review.completedAt = new Date('2026-10-24T10:00:01Z')))).toEqual([]);
    });
    it('enabled with no recorded time, or a review with no completion time, blocks', () => {
      expect(blockersAfter((s) => (s.setting.enabledAt = null))).toEqual(['COMPLETED_BEFORE_ENABLED']);
      expect(blockersAfter((s) => (s.review.completedAt = null))).toEqual(['COMPLETED_BEFORE_ENABLED']);
    });
  });
});

describe('the system actor', () => {
  it('is recognised by identity — a lookalike object is not it', () => {
    expect(isSystemActor(AI_AUTO_APPROVE_ACTOR)).toBe(true);
    const lookalike = JSON.parse(JSON.stringify(AI_AUTO_APPROVE_ACTOR));
    expect(lookalike).toEqual(AI_AUTO_APPROVE_ACTOR);
    expect(isSystemActor(lookalike)).toBe(false);
    expect(isSystemActor({ ...AI_AUTO_APPROVE_ACTOR })).toBe(false);
    expect(systemActorCan(lookalike, PERMISSIONS.PRODUCT_APPROVE)).toBe(false);
  });

  it('holds product:approve and nothing else; it cannot be changed', () => {
    expect(systemActorCan(AI_AUTO_APPROVE_ACTOR, PERMISSIONS.PRODUCT_APPROVE)).toBe(true);
    expect(systemActorCan(AI_AUTO_APPROVE_ACTOR, PERMISSIONS.PLATFORM_SETTINGS_MANAGE)).toBe(false);
    expect(AI_AUTO_APPROVE_ACTOR.permissions).toEqual([PERMISSIONS.PRODUCT_APPROVE]);
    expect(Object.isFrozen(AI_AUTO_APPROVE_ACTOR)).toBe(true);
    expect(Object.isFrozen(AI_AUTO_APPROVE_ACTOR.permissions)).toBe(true);
    expect(systemActorRole(AI_AUTO_APPROVE_ACTOR)).toBe('SYSTEM:AI_AUTO_APPROVE');
  });

  it('has no user id: it cannot be a signed-in user', () => {
    expect(AI_AUTO_APPROVE_ACTOR).not.toHaveProperty('id');
    expect(AI_AUTO_APPROVE_ACTOR).not.toHaveProperty('_id');
    expect(AI_AUTO_APPROVE_ACTOR).not.toHaveProperty('userId');
  });
});

describe('configuration', () => {
  it('the deployment switch is OFF by default', () => {
    expect(env.AI_AUTO_APPROVE_ALLOWED).toBe(false);
  });

  it('allowed where it can never apply is said at boot, as a warning', () => {
    const base = {
      NODE_ENV: 'development',
      AI_AUTO_APPROVE_ALLOWED: true,
      AI_REVIEW_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'a-gemini-key-of-some-length',
      CLOUDINARY_CLOUD_NAME: 'cloud',
    };
    const warning = (config) => inspectConfiguration(config).warnings.filter((message) => /AI_AUTO_APPROVE_ALLOWED/.test(message));
    expect(warning({ ...base, AI_REVIEW_IMAGES: 'off' })).toHaveLength(1);
    expect(warning({ ...base, AI_REVIEW_IMAGES: 'on' })).toHaveLength(0);
    expect(warning({ ...base, AI_AUTO_APPROVE_ALLOWED: false, AI_REVIEW_IMAGES: 'off' })).toHaveLength(0);
  });
});
