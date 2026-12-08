import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  PRODUCT AI AUTO-APPROVAL (Phase 3.5) — end to end
 * ==========================================================================
 *
 * The real submit endpoint, settings endpoint, admin review endpoint, worker,
 * state machine and audit log. Gemini and Cloudinary are stubbed at `fetch`;
 * any other request fails the test.
 *
 * What must hold above all:
 *  - only the SERVER approves, and only when every gate passes;
 *  - an approval goes through the one normal approve-and-publish path;
 *  - whatever races it, a product is approved and published at most once,
 *    with at most one PRODUCT_AI_AUTO_APPROVED row;
 *  - nothing that fails a gate moves.
 */

const KEY = 'a-test-gemini-key-that-must-never-appear';
const CLOUD = 'testcloud';

const ai = vi.hoisted(() => ({}));
const DEFAULTS = {
  provider: 'gemini',
  key: 'a-test-gemini-key-that-must-never-appear',
  images: 'on',
  cloud: 'testcloud',
  autoAllowed: true,
  requestLimit: 1000,
};

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    default: {
      ...actual.default,
      CLOUDINARY_FOLDER: 'marketplace',
      AI_REVIEW_IMAGE_SIGNED_URLS: false,
      AI_REVIEW_DAILY_LIMIT: 500,
      AI_REVIEW_PER_SELLER_DAILY_LIMIT: 50,
      AI_REVIEW_MAX_IMAGES: 4,
      AI_REVIEW_TIMEOUT_MS: 20_000,
      AI_REVIEW_IMAGE_TIMEOUT_MS: 30_000,
      get AI_REVIEW_PROVIDER() {
        return ai.provider;
      },
      get GEMINI_API_KEY() {
        return ai.key;
      },
      get AI_REVIEW_IMAGES() {
        return ai.images;
      },
      get aiReviewImagesEnabled() {
        return ai.provider !== 'off' && ai.images === 'on';
      },
      get CLOUDINARY_CLOUD_NAME() {
        return ai.cloud;
      },
      get AI_REVIEW_DAILY_REQUEST_LIMIT() {
        return ai.requestLimit;
      },
      get AI_AUTO_APPROVE_ALLOWED() {
        return ai.autoAllowed;
      },
      get aiReviewEnabled() {
        return ai.provider !== 'off';
      },
    },
  };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Product } = await import('../../src/models/Product.js');
const { default: SellerProfile } = await import('../../src/models/SellerProfile.js');
const { default: ProductAiReview } = await import('../../src/models/ProductAiReview.js');
const { default: AuditLog, AUDIT_ACTIONS } = await import('../../src/models/AuditLog.js');
const { default: categoryService } = await import('../../src/services/category.service.js');
const platformSettings = (await import('../../src/services/platformSettings.service.js')).default;
const productService = (await import('../../src/services/product.service.js')).default;
const { ROLES } = await import('../../src/constants/roles.js');
const { SELLER_STATUS, PRODUCT_STATUS } = await import('../../src/constants/status.js');
const { toMinor } = await import('../../src/utils/money.js');
const reviews = await import('../../src/services/productAiReview.service.js');
const { evaluateAutoApproval } = await import('../../src/services/productAiAutoApprove.service.js');
const { AI_AUTO_APPROVE_ACTOR } = await import('../../src/constants/systemActors.js');

const VP = '/api/v1/vendor/products';
const ADMIN = '/api/v1/admin/products';
const SETTINGS = '/api/v1/admin/settings';
const GEMINI = 'https://generativelanguage.googleapis.com/';
const CLOUDINARY = `https://res.cloudinary.com/${CLOUD}/`;
const DECISIONS = ['PRODUCT_APPROVED', 'PRODUCT_PUBLISHED', 'PRODUCT_REJECTED'];

/* ------------------------------------------------------------- the network */

const segment = (marker, payload) => {
  const length = payload.length + 2;
  return Buffer.concat([Buffer.from([0xff, marker, length >> 8, length & 0xff]), payload]);
};
const jpeg = () =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xc0, Buffer.from([8, 0, 240, 1, 64, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0])),
    segment(0xda, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0xd9]),
  ]);

const net = {};
let fetchSpy;
let unstubbedRequests;
let category;

const inlineCount = (init) => JSON.parse(init.body).contents[0].parts.filter((part) => part.inlineData).length;
/** A Gemini answer for exactly the images the request carried; `answer` and `perImage` adjust it. */
const geminiAnswer = (init, { answer = {}, imageConfidence = 0.95, perImage = [] } = {}) => {
  const count = inlineCount(init);
  const value = { recommendation: 'APPROVE', confidence: 0.96, reasons: [], flags: [], ...answer };
  if (count > 0) {
    value.imageReview = {
      confidence: imageConfidence,
      reasons: [],
      images: Array.from({ length: count }, (_, index) => ({
        index: index + 1,
        wrongItem: false,
        textMismatch: false,
        lowQuality: false,
        contactDetails: false,
        confidence: 0.92,
        note: '',
        ...(perImage[index] ?? {}),
      })),
    };
  }
  return { candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(value) }] }, finishReason: 'STOP' }] };
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(async () => {
  Object.assign(ai, DEFAULTS);
  category = await categoryService.createCategory({ name: `Auto Category ${Math.random()}` });
  net.cloudinary = () => new Response(jpeg(), { status: 200, headers: { 'content-type': 'image/jpeg' } });
  net.answer = {};
  net.gemini = (init) => json(200, geminiAnswer(init, net.answer));
  unstubbedRequests = 0;
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
    const target = String(url);
    if (target.startsWith(CLOUDINARY)) return net.cloudinary(target, init);
    if (target.startsWith(GEMINI)) return net.gemini(init);
    unstubbedRequests += 1;
    throw new Error(`network access is disabled in tests: ${target}`);
  });
});

afterEach(() => {
  expect(unstubbedRequests).toBe(0);
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------ helpers */

async function approvedSeller() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.VENDOR } });
  const seller = await SellerProfile.create({
    user: session.user.id,
    businessName: `Auto Seller ${Date.now().toString(36)}${Math.round(performance.now())}`,
    sellerType: 'WHOLESALER',
    status: SELLER_STATUS.APPROVED,
    sellingChannels: ['B2C', 'B2B'],
    businessEmail: 'owner-private@seller.example',
    businessPhone: '+91 99999 00000',
    gstNumber: '27AAPFU0939F1ZV',
    panNumber: 'AAPFU0939F',
  });
  return { ...session, seller };
}

async function adminSession() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: session.email, password: session.password });
  return { token: login.body.data.accessToken, userId: session.user.id };
}

async function submittedProduct(vendor, { images = 1 } = {}) {
  const res = await authed(vendor.token)
    .post(VP)
    .send({
      name: 'Stainless Steel Kettle',
      sku: `AUT-${Math.round(performance.now() * 1000)}${Math.floor(Math.random() * 1000)}`,
      brand: 'Prestige',
      category: category.id,
      description: 'A durable 1.5 litre kettle.',
      channels: ['B2C'],
      b2c: { mrp: toMinor('500.00'), retailPrice: toMinor('400.00'), offerPrice: toMinor('350.00'), taxRateBasisPoints: 1800 },
    });
  if (res.status !== 201) throw new Error(`create failed: ${JSON.stringify(res.body)}`);
  const id = res.body.data.product.id;
  for (let position = 0; position < images; position += 1) {
    await Product.updateOne(
      { _id: id },
      { $push: { media: { url: `https://cdn.test/${id}-${position}.jpg`, publicId: `marketplace/products/${id}-${position}`, kind: 'IMAGE', position } } },
    );
  }
  const submit = await authed(vendor.token).post(`${VP}/${id}/submit`).send({});
  expect(submit.status).toBe(200);
  return id;
}

const enableAutoApprove = async (token) => {
  const res = await authed(token).patch(SETTINGS).send({ aiAutoApprove: { enabled: true } });
  expect(res.status).toBe(200);
  return res.body.data.settings.aiAutoApprove;
};
const statusOf = async (id) => (await Product.findById(id).lean()).status;
const reviewOf = (id) => ProductAiReview.findOne({ product: id }).sort({ requestedAt: -1, _id: -1 }).lean();
const auditCount = (id, action) => AuditLog.countDocuments({ resourceType: 'Product', resourceId: id, action });

/** A completed review that auto-approval has NOT looked at yet: the worker runs with the deployment switch off. */
async function completedButNotEvaluated(vendor, options) {
  const id = await submittedProduct(vendor, options);
  ai.autoAllowed = false;
  expect(await reviews.processDueReviews()).toMatchObject({ completed: 1 });
  ai.autoAllowed = true;
  const review = await reviewOf(id);
  expect(review).toMatchObject({ status: 'COMPLETED', autoApproval: null });
  return { id, review };
}

/* ========================================================================== */

describe('every gate passes: the server approves and publishes', () => {
  it('through the normal path, as the AI system actor, with exactly one PRODUCT_AI_AUTO_APPROVED row', async () => {
    const admin = await adminSession();
    const switchState = await enableAutoApprove(admin.token);
    expect(switchState).toMatchObject({ enabled: true, allowedByDeployment: true });
    expect(new Date(switchState.enabledAt).getTime()).toBeLessThanOrEqual(Date.now());
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);

    await reviews.processDueReviews();

    const product = await Product.findById(id).lean();
    expect(product.status).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(product.publishedAt).toBeInstanceOf(Date);
    // The same rows a manual approval writes, by the system actor (no user).
    for (const action of ['PRODUCT_APPROVED', 'PRODUCT_PUBLISHED']) {
      const rows = await AuditLog.find({ resourceType: 'Product', resourceId: id, action }).lean();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actor: null, actorRoles: ['SYSTEM:AI_AUTO_APPROVE'] });
    }
    const dedicated = await AuditLog.find({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED }).lean();
    expect(dedicated).toHaveLength(1);
    expect(dedicated[0]).toMatchObject({
      actor: null,
      actorRoles: ['SYSTEM:AI_AUTO_APPROVE'],
      resourceType: 'Product',
      after: { status: 'PUBLISHED', provider: 'gemini', promptVersion: 'product-review-v4', recommendation: 'APPROVE', confidence: 0.96, imageConfidence: 0.95, imagesChecked: 2, imagesEligible: 2, flagCount: 0 },
    });
    expect(String(dedicated[0].resourceId)).toBe(id);
    // Decision metadata only.
    const text = JSON.stringify(dedicated);
    for (const secret of [KEY, 'marketplace/products/', 'cdn.test', 'res.cloudinary', 'owner-private@seller.example', '27AAPFU0939F1ZV', 'AAPFU0939F', vendor.seller.businessName]) {
      expect(text).not.toContain(secret);
    }
    expect(await reviewOf(id)).toMatchObject({ status: 'COMPLETED', autoApproval: { outcome: 'APPROVED', blockers: [] } });
    // Live on the storefront.
    expect((await api().get(`/api/v1/catalog/products/${id}`)).status).toBe(200);
    // The administrator sees what happened.
    const view = await authed(admin.token).get(`${ADMIN}/${id}`);
    expect(view.body.data.aiReview.autoApproval).toMatchObject({ outcome: 'APPROVED', blockers: [] });
    // The approval time is the shared PRODUCT_APPROVED row's, as for a manual approval.
    const approvedRow = await AuditLog.findOne({ resourceType: 'Product', resourceId: id, action: 'PRODUCT_APPROVED' }).lean();
    expect(view.body.data.approvedAt).toBe(approvedRow.createdAt.toISOString());
  });

  it('a professionally edited image (background removed, cut out on white) of the right product is approved, under the v4 instruction', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const instructions = [];
    net.gemini = (init) => {
      instructions.push(JSON.parse(init.body).systemInstruction.parts[0].text);
      return json(200, geminiAnswer(init, net.answer));
    };
    net.answer = {
      perImage: [
        { note: 'Background removed; product cut out on white.' },
        { note: 'Cropped, resized and colour-corrected studio image.' },
      ],
    };
    const id = await submittedProduct(await approvedSeller(), { images: 2 });
    await reviews.processDueReviews();

    expect(instructions).toHaveLength(1);
    expect(instructions[0]).toMatch(/EDITED IMAGES ARE ACCEPTABLE/);
    expect(instructions[0]).toMatch(/NOT "mostly blank"/);
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(await reviewOf(id)).toMatchObject({
      promptVersion: 'product-review-v4',
      flags: [],
      imageReview: { status: 'CHECKED', flags: [] },
      autoApproval: { outcome: 'APPROVED', blockers: [] },
    });
  });

  it('confidence just over 0.90 is enough', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    net.answer = { answer: { confidence: 0.91 }, imageConfidence: 0.91, perImage: [{ confidence: 0.8 }] };
    const id = await submittedProduct(await approvedSeller());
    await reviews.processDueReviews();
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);
  });
});

describe('a gate fails: nothing moves, and the reason is kept', () => {
  const blockedWith = async (setup, expected, { images = 1 } = {}) => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const vendor = await approvedSeller();
    setup?.(vendor);
    const id = await submittedProduct(vendor, { images });
    await reviews.processDueReviews();
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    for (const action of DECISIONS) expect(await auditCount(id, action)).toBe(0);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(0);
    const review = await reviewOf(id);
    expect(review.autoApproval).toMatchObject({ outcome: 'BLOCKED' });
    expect(review.autoApproval.blockers).toEqual(expect.arrayContaining(expected));
    // The AI's advice is still there for the administrator.
    expect(review.recommendation).not.toBeNull();
    return { id, review, admin };
  };

  it('confidence exactly 0.90', async () => {
    await blockedWith(() => (net.answer = { answer: { confidence: 0.9 } }), ['LOW_CONFIDENCE']);
  });
  it('a REVIEW recommendation', async () => {
    await blockedWith(() => (net.answer = { answer: { recommendation: 'REVIEW' } }), ['NOT_RECOMMENDED']);
  });
  it('one image at 0.79', async () => {
    await blockedWith(() => (net.answer = { perImage: [{}, { confidence: 0.79 }] }), ['LOW_PER_IMAGE_CONFIDENCE'], { images: 2 });
  });
  it('image-review confidence 0.90', async () => {
    await blockedWith(() => (net.answer = { imageConfidence: 0.9 }), ['LOW_IMAGE_CONFIDENCE']);
  });
  for (const check of ['wrongItem', 'textMismatch', 'lowQuality', 'contactDetails']) {
    it(`an image finding: ${check}`, async () => {
      await blockedWith(() => (net.answer = { perImage: [{ [check]: true }] }), ['IMAGE_FINDING', 'FLAGS_PRESENT']);
    });
  }
  it('a prompt-injection flag', async () => {
    await blockedWith(() => (net.answer = { answer: { flags: ['PROMPT_INJECTION'] } }), ['FLAG:PROMPT_INJECTION']);
  });
  it('an edited image that shows a DIFFERENT product (wrongItem) stays with a person', async () => {
    const { review } = await blockedWith(
      () => (net.answer = { answer: { recommendation: 'REVIEW' }, perImage: [{ wrongItem: true, note: 'Background removed, but this is a toaster, not a kettle.' }] }),
      ['IMAGE_FINDING', 'FLAGS_PRESENT', 'FLAG:IMAGE_WRONG_ITEM'],
    );
    expect(review.imageReview.flags).toContain('IMAGE_WRONG_ITEM');
    expect(review.imageReview.images[0]).toMatchObject({ wrongItem: true });
  });
  it('an edited image of a clearly different colour variant (textMismatch) stays with a person', async () => {
    const { review } = await blockedWith(
      () => (net.answer = { perImage: [{ textMismatch: true, note: 'Listing says black; the kettle shown is red.' }] }),
      ['IMAGE_FINDING', 'FLAGS_PRESENT', 'FLAG:IMAGE_MISMATCH'],
    );
    expect(review.imageReview.flags).toContain('IMAGE_MISMATCH');
  });
  // Option A: Gemini's own top-level image flags are kept, and still block.
  for (const flag of ['IMAGE_MISMATCH', 'LOW_QUALITY_IMAGE', 'IMAGE_WRONG_ITEM']) {
    it(`Gemini's own top-level ${flag} flag still blocks, even with every per-image check false`, async () => {
      const { review } = await blockedWith(() => (net.answer = { answer: { flags: [flag] } }), ['FLAGS_PRESENT', `FLAG:${flag}`]);
      expect(review.textFlags).toContain(flag);
      expect(review.imageReview.images.every((image) => image.wrongItem === false && image.textMismatch === false)).toBe(true);
    });
  }
  it('images NOT_CHECKED (Cloudinary does not have them)', async () => {
    await blockedWith(() => (net.cloudinary = () => new Response('', { status: 404 })), ['IMAGES_NOT_CHECKED', 'FLAG:IMAGES_NOT_CHECKED']);
  });
  it('images PARTIAL (one of two missing)', async () => {
    await blockedWith(
      () =>
        (net.cloudinary = (url) =>
          url.endsWith('-1') ? new Response('', { status: 404 }) : new Response(jpeg(), { status: 200, headers: { 'content-type': 'image/jpeg' } })),
      ['IMAGES_NOT_CHECKED', 'IMAGE_COUNT_MISMATCH'],
      { images: 2 },
    );
  });
  it('more than four images: OVER_IMAGE_LIMIT', async () => {
    await blockedWith(null, ['IMAGES_NOT_CHECKED', 'IMAGE_NOT_CHECKED_REASON', 'IMAGE_COUNT_MISMATCH'], { images: 5 });
  });
  it('image review switched off (a text-only review)', async () => {
    await blockedWith(() => (ai.images = 'off'), ['PROMPT_VERSION', 'IMAGES_NOT_CHECKED']);
  });
  it('the admin setting off (deployment allows it)', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    await reviews.processDueReviews();
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    expect((await reviewOf(id)).autoApproval.blockers).toEqual(expect.arrayContaining(['AUTO_APPROVE_DISABLED']));
  });
  it('the deployment switch off: not even evaluated, nothing written', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    ai.autoAllowed = false;
    const id = await submittedProduct(await approvedSeller());
    await reviews.processDueReviews();
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    expect((await reviewOf(id)).autoApproval).toBeNull();
    expect(await evaluateAutoApproval((await reviewOf(id))._id)).toEqual({ approved: false, blockers: ['AUTO_APPROVE_NOT_ALLOWED'] });
  });
  it('a seller who is no longer approved', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    await SellerProfile.updateOne({ _id: vendor.seller._id }, { $set: { status: SELLER_STATUS.SUSPENDED } });
    await reviews.processDueReviews();
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    expect((await reviewOf(id)).autoApproval.blockers).toContain('SELLER_NOT_APPROVED');
  });
  it('a listing the platform team suspended before: corrected and resubmitted, it waits for a person', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const id = await submittedProduct(await approvedSeller());
    // Its history: the platform team once took it down (the row a suspension writes).
    await AuditLog.create({
      action: AUDIT_ACTIONS.PRODUCT_SUSPENDED,
      resourceType: 'Product',
      resourceId: id,
      actor: admin.userId,
      message: 'Counterfeit labels reported by the brand owner.',
      before: { status: 'PUBLISHED' },
      after: { status: 'SUSPENDED' },
    });
    await reviews.processDueReviews();
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    // The only gate it fails: everything else about the review passed.
    expect((await reviewOf(id)).autoApproval.blockers).toEqual(['PREVIOUSLY_SUSPENDED']);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(0);
  });
  it('through the real routes: auto-approved, suspended, corrected to Draft, resubmitted — the AI cannot put it back; a person can', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    await reviews.processDueReviews();
    // A listing with no suspension history follows the ordinary AI rules.
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);

    const suspended = await authed(admin.token).post(`${ADMIN}/${id}/suspend`).send({ reason: 'Counterfeit labels reported by the brand owner.' });
    expect(suspended.status).toBe(200);
    const corrected = await authed(vendor.token).patch(`${VP}/${id}`).send({ shortDescription: 'Labels corrected by the seller' });
    expect(corrected.status).toBe(200);
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.DRAFT);
    expect((await authed(vendor.token).post(`${VP}/${id}/submit`)).status).toBe(200);

    await reviews.processDueReviews();

    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    // The new review passed everything else: this gate alone holds it.
    expect((await reviewOf(id)).autoApproval.blockers).toEqual(['PREVIOUSLY_SUSPENDED']);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(1);
    // Asked directly, it still refuses.
    expect((await evaluateAutoApproval((await reviewOf(id))._id)).approved).toBe(false);
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);

    // The administrator's own decision is not blocked by it.
    const approved = await authed(admin.token).post(`${ADMIN}/${id}/review`).send({ decision: 'APPROVED' });
    expect(approved.status).toBe(200);
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);
  });
});

describe('the enablement window: never retroactive', () => {
  it('a review completed BEFORE the switch was turned on is not approved when it is', async () => {
    const admin = await adminSession();
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    await reviews.processDueReviews(); // setting off: completed, blocked
    expect((await reviewOf(id)).autoApproval.blockers).toContain('AUTO_APPROVE_DISABLED');

    await enableAutoApprove(admin.token);
    const result = await evaluateAutoApproval((await reviewOf(id))._id);

    expect(result.approved).toBe(false);
    expect(result.blockers).toEqual(['COMPLETED_BEFORE_ENABLED']);
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('off and on again opens a new window: a review from the gap is not approved', async () => {
    const admin = await adminSession();
    const first = await enableAutoApprove(admin.token);
    expect((await authed(admin.token).patch(SETTINGS).send({ aiAutoApprove: { enabled: false } })).body.data.settings.aiAutoApprove).toMatchObject({ enabled: false, enabledAt: null });
    const id = await submittedProduct(await approvedSeller());
    await reviews.processDueReviews();
    const again = await enableAutoApprove(admin.token);
    expect(new Date(again.enabledAt).getTime()).toBeGreaterThan(new Date(first.enabledAt).getTime());
    expect((await evaluateAutoApproval((await reviewOf(id))._id)).blockers).toEqual(['COMPLETED_BEFORE_ENABLED']);
  });

  it('turning it OFF stops the next approval at once (no stale cache)', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const { id, review } = await completedButNotEvaluated(await approvedSeller());
    await authed(admin.token).patch(SETTINGS).send({ aiAutoApprove: { enabled: false } });
    expect((await evaluateAutoApproval(review._id)).blockers).toContain('AUTO_APPROVE_DISABLED');
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });
});

describe('the submission must be the current one', () => {
  it('the product changed after its review: blocked', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const { id, review } = await completedButNotEvaluated(await approvedSeller());
    await Product.updateOne({ _id: id }, { $set: { description: 'Changed after the review.' } });
    expect((await evaluateAutoApproval(review._id)).blockers).toContain('NOT_CURRENT_SUBMISSION');
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('a newer submission exists: the older review cannot approve', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const vendor = await approvedSeller();
    const { id, review } = await completedButNotEvaluated(vendor);
    expect((await authed(vendor.token).patch(`${VP}/${id}/status`).send({ status: 'DRAFT' })).status).toBe(200);
    await Product.updateOne({ _id: id }, { $set: { shortDescription: 'Resubmitted.' } });
    expect((await authed(vendor.token).post(`${VP}/${id}/submit`).send({})).status).toBe(200);

    const result = await evaluateAutoApproval(review._id);

    expect(result.approved).toBe(false);
    expect(result.blockers).toEqual(expect.arrayContaining(['NOT_NEWEST_REVIEW', 'NOT_CURRENT_SUBMISSION']));
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('the administrator already rejected it: blocked, and the rejection stands', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const { id, review } = await completedButNotEvaluated(await approvedSeller());
    expect((await authed(admin.token).post(`${ADMIN}/${id}/review`).send({ decision: 'REJECTED', reviewNote: 'No.' })).status).toBe(200);
    expect((await evaluateAutoApproval(review._id)).blockers).toContain('PRODUCT_NOT_PENDING');
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.REJECTED);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(0);
  });
});

describe('races: approved and published at most once', () => {
  it('duplicate workers evaluating the same review at once: exactly one approval', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const { id, review } = await completedButNotEvaluated(await approvedSeller());

    const results = await Promise.all(Array.from({ length: 5 }, () => evaluateAutoApproval(review._id)));

    expect(results.filter((result) => result.approved)).toHaveLength(1);
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(1);
    expect(await auditCount(id, 'PRODUCT_APPROVED')).toBe(1);
    expect(await auditCount(id, 'PRODUCT_PUBLISHED')).toBe(1);
    // The approval is never overwritten by a losing worker's "blocked".
    expect((await reviewOf(id)).autoApproval.outcome).toBe('APPROVED');
  });

  it('a second evaluation after an approval does nothing', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const { id, review } = await completedButNotEvaluated(await approvedSeller());
    expect((await evaluateAutoApproval(review._id)).approved).toBe(true);
    const again = await evaluateAutoApproval(review._id);
    expect(again.approved).toBe(false);
    expect(again.blockers).toEqual(expect.arrayContaining(['ALREADY_DECIDED', 'PRODUCT_NOT_PENDING']));
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(1);
    expect((await reviewOf(id)).autoApproval.outcome).toBe('APPROVED');
  });

  it('an administrator approving at the same moment: published once, one set of rows', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const { id, review } = await completedButNotEvaluated(await approvedSeller());

    const [auto, manual] = await Promise.all([
      evaluateAutoApproval(review._id),
      authed(admin.token).post(`${ADMIN}/${id}/review`).send({ decision: 'APPROVED' }),
    ]);

    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(await auditCount(id, 'PRODUCT_APPROVED')).toBe(1);
    expect(await auditCount(id, 'PRODUCT_PUBLISHED')).toBe(1);
    const autoRows = await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED });
    // Exactly one of the two decided.
    expect(Number(auto.approved) + Number(manual.status === 200)).toBe(1);
    expect(autoRows).toBe(auto.approved ? 1 : 0);
    if (!auto.approved) expect((await reviewOf(id)).autoApproval.outcome).toBe('BLOCKED');
    else expect([400, 409]).toContain(manual.status);
  });

  it('an administrator rejecting at the same moment: one decision wins, never both', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const { id, review } = await completedButNotEvaluated(await approvedSeller());

    const [auto, manual] = await Promise.all([
      evaluateAutoApproval(review._id),
      authed(admin.token).post(`${ADMIN}/${id}/review`).send({ decision: 'REJECTED', reviewNote: 'No.' }),
    ]);

    const final = await statusOf(id);
    if (auto.approved) {
      expect(final).toBe(PRODUCT_STATUS.PUBLISHED);
      expect(manual.status).not.toBe(200);
      expect(await auditCount(id, 'PRODUCT_REJECTED')).toBe(0);
    } else {
      expect(final).toBe(PRODUCT_STATUS.REJECTED);
      expect(manual.status).toBe(200);
      expect(await auditCount(id, 'PRODUCT_PUBLISHED')).toBe(0);
      expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(0);
    }
  });

  it('the seller withdrawing at the same moment: published or withdrawn, never both', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const vendor = await approvedSeller();
    const { id, review } = await completedButNotEvaluated(vendor);

    const [auto, withdraw] = await Promise.all([
      evaluateAutoApproval(review._id),
      authed(vendor.token).patch(`${VP}/${id}/status`).send({ status: 'DRAFT' }),
    ]);

    const final = await statusOf(id);
    if (auto.approved) {
      expect(final).toBe(PRODUCT_STATUS.PUBLISHED);
      expect(withdraw.status).not.toBe(200);
    } else {
      expect(final).toBe(PRODUCT_STATUS.DRAFT);
      expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(0);
      expect(await auditCount(id, 'PRODUCT_PUBLISHED')).toBe(0);
    }
  });

  it('a rejection read before an approval committed cannot overwrite it (the transition guard)', async () => {
    const admin = await adminSession();
    const id = await submittedProduct(await approvedSeller());
    // The race, made exact: the administrator's rejection has read PENDING_REVIEW,
    // and just before it writes, an approval commits (PUBLISHED).
    const realSave = Product.prototype.save;
    let raced = false;
    vi.spyOn(Product.prototype, 'save').mockImplementation(async function save(...args) {
      if (!raced && String(this._id) === id && this.status === PRODUCT_STATUS.REJECTED) {
        raced = true;
        await Product.updateOne({ _id: id }, { $set: { status: PRODUCT_STATUS.PUBLISHED, publishedAt: new Date() } });
      }
      return realSave.apply(this, args);
    });

    const res = await authed(admin.token).post(`${ADMIN}/${id}/review`).send({ decision: 'REJECTED', reviewNote: 'No.' });

    expect(raced).toBe(true);
    // Refused as a conflict — not a published product silently turned REJECTED.
    expect(res.status).toBe(409);
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(await auditCount(id, 'PRODUCT_REJECTED')).toBe(0);
  });

  it('two administrators approving at once: the second is refused, not applied twice (the transition guard)', async () => {
    const first = await adminSession();
    const second = await adminSession();
    const id = await submittedProduct(await approvedSeller());

    const results = await Promise.all([
      authed(first.token).post(`${ADMIN}/${id}/review`).send({ decision: 'APPROVED' }),
      authed(second.token).post(`${ADMIN}/${id}/review`).send({ decision: 'APPROVED' }),
    ]);

    expect(results.filter((res) => res.status === 200)).toHaveLength(1);
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(await auditCount(id, 'PRODUCT_APPROVED')).toBe(1);
    expect(await auditCount(id, 'PRODUCT_PUBLISHED')).toBe(1);
  });
});

describe('who may change the switch, and who may approve', () => {
  it('signed out → 401; a seller or customer → 403', async () => {
    expect((await api().patch(SETTINGS).send({ aiAutoApprove: { enabled: true } })).status).toBe(401);
    const vendor = await approvedSeller();
    expect((await authed(vendor.token).patch(SETTINGS).send({ aiAutoApprove: { enabled: true } })).status).toBe(403);
    const customer = await registerAndLogin();
    expect((await authed(customer.token).patch(SETTINGS).send({ aiAutoApprove: { enabled: true } })).status).toBe(403);
  });

  it('an administrator without product:approve cannot change it (checked in the service, before anything changes)', async () => {
    await expect(
      platformSettings.update({ aiAutoApprove: { enabled: true } }, { req: { auth: { roles: [ROLES.VENDOR] } } }),
    ).rejects.toMatchObject({ statusCode: 403 });
    const admin = await adminSession();
    expect((await authed(admin.token).get(SETTINGS)).body.data.settings.aiAutoApprove).toMatchObject({ enabled: false, enabledAt: null });
  });

  it('it cannot be turned on where the deployment does not allow it', async () => {
    ai.autoAllowed = false;
    const admin = await adminSession();
    const res = await authed(admin.token).patch(SETTINGS).send({ aiAutoApprove: { enabled: true } });
    expect(res.status).toBe(409);
    const view = (await authed(admin.token).get(SETTINGS)).body.data.settings.aiAutoApprove;
    expect(view).toMatchObject({ enabled: false, allowedByDeployment: false });
  });

  it('on, then the deployment switch goes off: still reported on (and not allowed), and it can still be turned off', async () => {
    const admin = await adminSession();
    const on = await enableAutoApprove(admin.token);
    expect(on).toMatchObject({ enabled: true, allowedByDeployment: true });
    expect(on.enabledAt).toBeTruthy();

    ai.autoAllowed = false;
    try {
      // What the admin page reads to show "ON · Not operating".
      const view = (await authed(admin.token).get(SETTINGS)).body.data.settings.aiAutoApprove;
      expect(view).toMatchObject({ enabled: true, allowedByDeployment: false });
      expect(view.enabledAt).toBe(on.enabledAt);

      const off = await authed(admin.token).patch(SETTINGS).send({ aiAutoApprove: { enabled: false } });
      expect(off.status).toBe(200);
      expect(off.body.data.settings.aiAutoApprove).toMatchObject({ enabled: false, enabledAt: null, allowedByDeployment: false });
      // Persisted, not just echoed.
      expect((await authed(admin.token).get(SETTINGS)).body.data.settings.aiAutoApprove).toMatchObject({ enabled: false, enabledAt: null });
    } finally {
      ai.autoAllowed = true;
    }
  });

  it('only the switch may be sent: enabledAt is the server’s', async () => {
    const admin = await adminSession();
    const res = await authed(admin.token).patch(SETTINGS).send({ aiAutoApprove: { enabled: true, enabledAt: '2000-01-01T00:00:00Z' } });
    // Refused by the strict schema (this API answers a malformed body with 422), and nothing changes.
    expect(res.status).toBe(422);
    expect((await authed(admin.token).get(SETTINGS)).body.data.settings.aiAutoApprove).toMatchObject({ enabled: false, enabledAt: null });
  });

  it('turning it on and off is audited, with who and when', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    await authed(admin.token).patch(SETTINGS).send({ aiAutoApprove: { enabled: false } });
    const rows = await AuditLog.find({ action: AUDIT_ACTIONS.AI_AUTO_APPROVE_SETTING_CHANGED }).sort({ createdAt: 1 }).lean();
    expect(rows.map((row) => row.after.enabled)).toEqual([true, false]);
    expect(String(rows[0].actor)).toBe(admin.userId);
    // Repeating "off" is not a change, and writes no row.
    await authed(admin.token).patch(SETTINGS).send({ aiAutoApprove: { enabled: false } });
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.AI_AUTO_APPROVE_SETTING_CHANGED })).toBe(2);
  });

  it('approval cannot bypass product:approve: no actor, or a lookalike of the system actor, is refused', async () => {
    const id = await submittedProduct(await approvedSeller());
    await expect(productService.approveAndPublish(id, {})).rejects.toMatchObject({ statusCode: 403 });
    const lookalike = JSON.parse(JSON.stringify(AI_AUTO_APPROVE_ACTOR));
    await expect(productService.approveAndPublish(id, { systemActor: lookalike })).rejects.toMatchObject({ statusCode: 403 });
    await expect(productService.transitionStatus(id, PRODUCT_STATUS.APPROVED, { systemActor: lookalike })).rejects.toMatchObject({ statusCode: 403 });
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    // A seller still cannot approve their own product.
    const vendor = await approvedSeller();
    const own = await submittedProduct(vendor);
    expect((await authed(vendor.token).post(`${ADMIN}/${own}/review`).send({ decision: 'APPROVED' })).status).toBe(403);
  });
});

describe('manual review is unchanged', () => {
  it('Approve and publish, Reject and Request changes all still work — with auto-approval on and the product blocked', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    net.answer = { answer: { recommendation: 'REVIEW' } };
    const vendor = await approvedSeller();
    const [approve, reject, changes] = [await submittedProduct(vendor), await submittedProduct(vendor), await submittedProduct(vendor)];
    await reviews.processDueReviews();
    for (const id of [approve, reject, changes]) expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);

    expect((await authed(admin.token).post(`${ADMIN}/${approve}/review`).send({ decision: 'APPROVED' })).status).toBe(200);
    expect((await authed(admin.token).post(`${ADMIN}/${reject}/review`).send({ decision: 'REJECTED', reviewNote: 'No.' })).status).toBe(200);
    expect((await authed(admin.token).post(`${ADMIN}/${changes}/review`).send({ decision: 'CHANGES_REQUIRED', reviewNote: 'Fix it.' })).status).toBe(200);

    expect(await statusOf(approve)).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(await statusOf(reject)).toBe(PRODUCT_STATUS.REJECTED);
    expect(await statusOf(changes)).toBe(PRODUCT_STATUS.DRAFT);
    const manual = await AuditLog.findOne({ resourceType: 'Product', resourceId: approve, action: 'PRODUCT_PUBLISHED' }).lean();
    expect(String(manual.actor)).toBe(admin.userId);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(0);
  });
});
