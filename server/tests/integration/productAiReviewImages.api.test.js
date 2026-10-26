import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  SELLER PRODUCT AI REVIEW — Phase 3: image review, end to end
 * ==========================================================================
 *
 * The real submit endpoint, admin endpoints, models, audit log and worker,
 * with Cloudinary AND Gemini both stubbed at `fetch`: nothing leaves the
 * process, and any request to anywhere else fails the test.
 *
 * What must hold above all:
 *  - images are CHECKED only when every image of the product was sent and
 *    answered for; anything less says IMAGES_NOT_CHECKED;
 *  - an image that cannot be fetched for a passing reason costs a retry, not
 *    a provider request; a request is never made without a budget slot;
 *  - no image byte, URL or id is stored, logged or audited;
 *  - the product stays exactly where the seller's submission put it.
 */

const KEY = 'a-test-gemini-key-that-must-never-appear';
const CLOUD = 'testcloud';

const ai = vi.hoisted(() => ({}));
const DEFAULTS = {
  provider: 'gemini',
  key: 'a-test-gemini-key-that-must-never-appear',
  images: 'on',
  cloud: 'testcloud',
  requestLimit: 1000,
  daily: 500,
  perSeller: 50,
  maxImages: 4,
  timeoutMs: 20_000,
  imageTimeoutMs: 30_000,
  signed: false,
  apiKey: undefined,
  apiSecret: undefined,
};

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    default: {
      ...actual.default,
      CLOUDINARY_FOLDER: 'marketplace',
      get AI_REVIEW_IMAGE_SIGNED_URLS() {
        return ai.signed;
      },
      get CLOUDINARY_API_KEY() {
        return ai.apiKey;
      },
      get CLOUDINARY_API_SECRET() {
        return ai.apiSecret;
      },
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
      get AI_REVIEW_DAILY_LIMIT() {
        return ai.daily;
      },
      get AI_REVIEW_PER_SELLER_DAILY_LIMIT() {
        return ai.perSeller;
      },
      get AI_REVIEW_MAX_IMAGES() {
        return ai.maxImages;
      },
      get AI_REVIEW_TIMEOUT_MS() {
        return ai.timeoutMs;
      },
      get AI_REVIEW_IMAGE_TIMEOUT_MS() {
        return ai.imageTimeoutMs;
      },
      get aiReviewEnabled() {
        return ai.provider !== 'off';
      },
      get aiReviewLive() {
        return ai.provider === 'gemini' && Boolean(ai.key);
      },
    },
  };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Product } = await import('../../src/models/Product.js');
const { default: SellerProfile } = await import('../../src/models/SellerProfile.js');
const { default: ProductAiReview } = await import('../../src/models/ProductAiReview.js');
const { default: AiReviewUsage } = await import('../../src/models/AiReviewUsage.js');
const { default: AuditLog, AUDIT_ACTIONS } = await import('../../src/models/AuditLog.js');
const { default: categoryService } = await import('../../src/services/category.service.js');
const logger = (await import('../../src/config/logger.js')).default;
const { ROLES } = await import('../../src/constants/roles.js');
const { SELLER_STATUS, PRODUCT_STATUS } = await import('../../src/constants/status.js');
const { toMinor } = await import('../../src/utils/money.js');
const reviews = await import('../../src/services/productAiReview.service.js');
const { mockProvider } = await import('../../src/services/aiReview/providers.js');
const { AI_REVIEW_PROMPT_VERSION, AI_REVIEW_IMAGE_PROMPT_VERSION } = await import('../../src/constants/aiReview.js');

const VP = '/api/v1/vendor/products';
const ADMIN = '/api/v1/admin/products';
const GEMINI = 'https://generativelanguage.googleapis.com/';
const CLOUDINARY = `https://res.cloudinary.com/${CLOUD}/`;

/* ------------------------------------------------------------- JPEG fixture */

const segment = (marker, payload) => {
  const length = payload.length + 2;
  return Buffer.concat([Buffer.from([0xff, marker, length >> 8, length & 0xff]), payload]);
};
/** A small valid JPEG carrying EXIF/GPS and IPTC metadata that must never be sent. */
function jpeg({ width = 320, height = 240 } = {}) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe1, Buffer.from('Exif\0\0GPS-SECRET-12.9716N', 'latin1')),
    segment(0xed, Buffer.from('Photoshop 3.0\0IPTC-SECRET', 'latin1')),
    segment(0xc0, Buffer.from([8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0])),
    segment(0xda, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0])),
    Buffer.from([0x12, 0x34, 0x56, 0x78, 0xff, 0xd9]),
  ]);
}

/* ------------------------------------------------------------- the network */

const net = {};
let fetchSpy;
let unstubbedRequests;
let logged;
let category;

const inlineParts = (init) => JSON.parse(init.body).contents[0].parts.filter((part) => part.inlineData);
const imageAnswer = (count, overrides = {}) => ({
  confidence: 0.94,
  reasons: [],
  images: Array.from({ length: count }, (_, index) => ({
    index: index + 1,
    wrongItem: false,
    textMismatch: false,
    lowQuality: false,
    contactDetails: false,
    confidence: 0.92,
    note: '',
    ...(overrides.perImage?.[index] ?? {}),
  })),
});
/** Gemini's answer: one image answer per image the request actually carried. */
const geminiAnswer = (init, overrides = {}) => {
  const count = inlineParts(init).length;
  const value = { recommendation: 'APPROVE', confidence: 0.95, reasons: [], flags: [], ...overrides.answer };
  if (count > 0) value.imageReview = overrides.imageReview ?? imageAnswer(count, overrides);
  return { candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(value) }] }, finishReason: 'STOP' }] };
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(async () => {
  Object.assign(ai, DEFAULTS);
  category = await categoryService.createCategory({ name: `AI Image Category ${Math.random()}` });
  net.cloudinary = () => new Response(jpeg(), { status: 200, headers: { 'content-type': 'image/jpeg' } });
  net.gemini = (init) => json(200, geminiAnswer(init));
  net.cloudCalls = [];
  net.geminiCalls = [];
  unstubbedRequests = 0;
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
    const target = String(url);
    if (target.startsWith(CLOUDINARY)) {
      net.cloudCalls.push({ url: target, init });
      return net.cloudinary(target, init);
    }
    if (target.startsWith(GEMINI)) {
      net.geminiCalls.push({ url: target, init });
      return net.gemini(init, net.geminiCalls.length);
    }
    unstubbedRequests += 1;
    throw new Error(`network access is disabled in tests: ${target}`);
  });
  logged = [];
  for (const level of ['debug', 'info', 'warn', 'error']) {
    vi.spyOn(logger, level).mockImplementation((...args) => logged.push(JSON.stringify(args)));
  }
});

afterEach(() => {
  vi.useRealTimers();
  expect(unstubbedRequests).toBe(0);
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------ helpers */

async function approvedSeller() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.VENDOR } });
  const seller = await SellerProfile.create({
    user: session.user.id,
    businessName: `AI Image Seller ${Date.now().toString(36)}${Math.round(performance.now())}`,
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

async function adminToken() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: session.email, password: session.password });
  return login.body.data.accessToken;
}

/** A submitted product with `images` product-media images (or the given public ids). */
async function submittedProduct(vendor, { images = 2, publicIds } = {}) {
  const res = await authed(vendor.token)
    .post(VP)
    .send({
      name: 'Stainless Steel Kettle',
      sku: `AIM-${Math.round(performance.now() * 1000)}${Math.floor(Math.random() * 1000)}`,
      brand: 'Prestige',
      category: category.id,
      description: 'A durable 1.5 litre kettle.',
      channels: ['B2C'],
      b2c: { mrp: toMinor('500.00'), retailPrice: toMinor('400.00'), offerPrice: toMinor('350.00'), taxRateBasisPoints: 1800 },
    });
  if (res.status !== 201) throw new Error(`create failed: ${JSON.stringify(res.body)}`);
  const id = res.body.data.product.id;
  const ids = publicIds ?? Array.from({ length: images }, (_, index) => `marketplace/products/${id}-${index}`);
  for (const [position, publicId] of ids.entries()) {
    await Product.updateOne(
      { _id: id },
      {
        $push: {
          media: {
            url: `https://evil.example/steal/${id}-${position}.jpg`,
            publicId,
            kind: 'IMAGE',
            alt: `secret alt text ${position}`,
            position,
          },
        },
      },
    );
  }
  const submit = await authed(vendor.token).post(`${VP}/${id}/submit`).send({});
  expect(submit.status).toBe(200);
  return id;
}

const productSnapshot = async (id) => {
  const product = await Product.findById(id).lean();
  return JSON.stringify(product);
};
const reviewOf = (id) => ProductAiReview.findOne({ product: id }).lean();
const usageToday = async () => (await AiReviewUsage.findOne({ day: new Date().toISOString().slice(0, 10) }).lean())?.requests ?? 0;

/** Everything that must never be stored, logged or audited about an image. */
const imageSecrets = (id) => [
  'res.cloudinary.com',
  'marketplace/products/',
  `${id}-0`,
  'evil.example',
  'secret alt text',
  jpeg().toString('base64').slice(0, 24),
  'GPS-SECRET',
  KEY,
];

/* ========================================================================== */

describe('images checked', () => {
  it('every image sent and answered for → CHECKED; one Gemini request carries text and both JPEGs', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });
    const before = await productSnapshot(id);

    const counts = await reviews.processDueReviews();

    expect(counts).toMatchObject({ claimed: 1, completed: 1 });
    expect(net.cloudCalls).toHaveLength(2);
    expect(net.geminiCalls).toHaveLength(1);
    const { init } = net.geminiCalls[0];
    const parts = inlineParts(init);
    expect(parts).toHaveLength(2);
    for (const part of parts) {
      expect(part.inlineData.mimeType).toBe('image/jpeg');
      expect(part.mediaResolution).toEqual({ level: 'MEDIA_RESOLUTION_MEDIUM' });
      // The stripped image: no EXIF/GPS, no IPTC.
      const bytes = Buffer.from(part.inlineData.data, 'base64').toString('latin1');
      expect(bytes).not.toContain('GPS-SECRET');
      expect(bytes).not.toContain('IPTC-SECRET');
    }
    expect(init.headers['x-goog-api-key']).toBe(KEY);
    for (const secret of ['res.cloudinary.com', 'marketplace/products/', 'evil.example', 'secret alt text', 'owner-private@seller.example', '27AAPFU0939F1ZV', 'AAPFU0939F', vendor.seller.businessName, KEY]) {
      expect(init.body).not.toContain(secret);
    }

    const review = await reviewOf(id);
    expect(review).toMatchObject({
      status: 'COMPLETED',
      recommendation: 'APPROVE',
      flags: [],
      textFlags: [],
      imagesReviewed: 2,
      imagesSkipped: 0,
      promptVersion: AI_REVIEW_IMAGE_PROMPT_VERSION,
      imageReview: {
        status: 'CHECKED',
        notCheckedCode: null,
        eligible: 2,
        sent: 2,
        checked: 2,
        failed: 0,
        confidence: 0.94,
        flags: [],
      },
    });
    expect(review.imageReview.images).toEqual([
      { position: 0, outcome: 'CHECKED', wrongItem: false, textMismatch: false, lowQuality: false, contactDetails: false, confidence: 0.92, note: null },
      { position: 1, outcome: 'CHECKED', wrongItem: false, textMismatch: false, lowQuality: false, contactDetails: false, confidence: 0.92, note: null },
    ]);
    expect(await usageToday()).toBe(1);

    // Advice only: the product is byte-for-byte what the seller submitted.
    expect(await productSnapshot(id)).toBe(before);
    expect((await Product.findById(id)).status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('the image flags are the SERVER’s, from each image’s answers', async () => {
    net.gemini = (init) =>
      json(200, geminiAnswer(init, { perImage: [{ wrongItem: true, contactDetails: true }, { textMismatch: true, lowQuality: true }] }));
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });

    await reviews.processDueReviews();

    const review = await reviewOf(id);
    expect(review.imageReview.status).toBe('CHECKED');
    expect(review.imageReview.flags.sort()).toEqual(['IMAGE_CONTACT_DETAILS', 'IMAGE_MISMATCH', 'IMAGE_WRONG_ITEM', 'LOW_QUALITY_IMAGE']);
    expect(review.textFlags).toEqual([]);
    expect(review.flags.sort()).toEqual(['IMAGE_CONTACT_DETAILS', 'IMAGE_MISMATCH', 'IMAGE_WRONG_ITEM', 'LOW_QUALITY_IMAGE']);
    expect(review.imageReview.images[0]).toMatchObject({ position: 0, wrongItem: true, contactDetails: true, textMismatch: false });
  });

  it('a prompt-injection flag from the model is kept, next to the image flags', async () => {
    net.gemini = (init) =>
      json(200, geminiAnswer(init, { answer: { recommendation: 'REVIEW', flags: ['PROMPT_INJECTION'] }, perImage: [{ contactDetails: true }] }));
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });

    await reviews.processDueReviews();

    const review = await reviewOf(id);
    expect(review.textFlags).toEqual(['PROMPT_INJECTION']);
    expect(review.flags).toEqual(['PROMPT_INJECTION', 'IMAGE_CONTACT_DETAILS']);
  });
});

describe('images not (all) checked', () => {
  it('more than four images: four are sent, the review is PARTIAL with OVER_IMAGE_LIMIT', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 6 });

    await reviews.processDueReviews();

    expect(net.cloudCalls).toHaveLength(4);
    expect(inlineParts(net.geminiCalls[0].init)).toHaveLength(4);
    const review = await reviewOf(id);
    expect(review.imageReview).toMatchObject({ status: 'PARTIAL', notCheckedCode: 'OVER_IMAGE_LIMIT', eligible: 6, sent: 4, checked: 4 });
    expect(review.imageReview.images).toHaveLength(4);
    expect(review.flags).toContain('IMAGES_NOT_CHECKED');
    expect(review).toMatchObject({ imagesReviewed: 4, imagesSkipped: 2 });
  });

  it('an image Cloudinary does not have (404): the others are reviewed; PARTIAL, IMAGE_FETCH_FAILED, no retry', async () => {
    net.cloudinary = (url) =>
      url.endsWith('-1') ? new Response('', { status: 404 }) : new Response(jpeg(), { status: 200, headers: { 'content-type': 'image/jpeg' } });
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });

    expect(await reviews.processDueReviews()).toMatchObject({ completed: 1 });

    const review = await reviewOf(id);
    expect(review.attempts).toBe(1);
    expect(review.imageReview).toMatchObject({ status: 'PARTIAL', notCheckedCode: 'IMAGE_FETCH_FAILED', eligible: 2, sent: 1, checked: 1, failed: 1 });
    expect(review.imageReview.images[1]).toMatchObject({ position: 1, outcome: 'FETCH_FAILED', wrongItem: null, confidence: null });
    expect(review.flags).toContain('IMAGES_NOT_CHECKED');
  });

  it('no image usable at all (not JPEG): the text is still reviewed, text-only, NOT_CHECKED', async () => {
    net.cloudinary = () => new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } });
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });

    await reviews.processDueReviews();

    expect(net.geminiCalls).toHaveLength(1);
    expect(inlineParts(net.geminiCalls[0].init)).toHaveLength(0);
    const review = await reviewOf(id);
    expect(review).toMatchObject({ status: 'COMPLETED', promptVersion: AI_REVIEW_PROMPT_VERSION });
    expect(review.imageReview).toMatchObject({ status: 'NOT_CHECKED', notCheckedCode: 'IMAGE_FETCH_FAILED', sent: 0, checked: 0, failed: 2 });
    expect(review.imageReview.images.map((image) => image.outcome)).toEqual(['UNSUPPORTED', 'UNSUPPORTED']);
    expect(review.flags).toEqual(['IMAGES_NOT_CHECKED']);
  });

  it('a stored id outside the product folder, and a hostile media.url: neither is ever fetched', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, {
      publicIds: ['marketplace/sellers/documents/gst-certificate', 'marketplace/products/../sellers/verification/pan'],
    });

    await reviews.processDueReviews();

    expect(net.cloudCalls).toHaveLength(0);
    expect(fetchSpy.mock.calls.map(([url]) => String(url)).join(' ')).not.toMatch(/evil\.example|sellers\/|verification/);
    const review = await reviewOf(id);
    expect(review.imageReview.images.map((image) => image.outcome)).toEqual(['NOT_IN_PRODUCT_FOLDER', 'NOT_IN_PRODUCT_FOLDER']);
    expect(review.imageReview.status).toBe('NOT_CHECKED');
  });

  it('image review off: Phase 2 exactly — no Cloudinary request, a text-only Gemini request, IMAGE_REVIEW_DISABLED', async () => {
    ai.images = 'off';
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });

    await reviews.processDueReviews();

    expect(net.cloudCalls).toHaveLength(0);
    expect(net.geminiCalls).toHaveLength(1);
    const body = JSON.parse(net.geminiCalls[0].init.body);
    expect(body.contents[0].parts).toHaveLength(1);
    expect(body.generationConfig.responseSchema.properties).not.toHaveProperty('imageReview');
    const review = await reviewOf(id);
    expect(review).toMatchObject({ status: 'COMPLETED', promptVersion: AI_REVIEW_PROMPT_VERSION, imagesReviewed: 0, imagesSkipped: 2 });
    expect(review.imageReview).toMatchObject({ status: 'NOT_CHECKED', notCheckedCode: 'IMAGE_REVIEW_DISABLED', eligible: 2, sent: 0 });
    expect(review.flags).toContain('IMAGES_NOT_CHECKED');
  });

  it('images on but no Cloudinary cloud configured: STORAGE_NOT_CONFIGURED, text still reviewed', async () => {
    ai.cloud = undefined;
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });

    await reviews.processDueReviews();

    expect(net.cloudCalls).toHaveLength(0);
    expect(net.geminiCalls).toHaveLength(1);
    expect((await reviewOf(id)).imageReview).toMatchObject({ status: 'NOT_CHECKED', notCheckedCode: 'STORAGE_NOT_CONFIGURED' });
  });
});

describe('retries and failures', () => {
  it('Cloudinary unavailable: retried BEFORE Gemini — no request spent, no budget used — then text-only on the last attempt', async () => {
    net.cloudinary = () => new Response('', { status: 503 });
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.now();

    expect(await reviews.processDueReviews()).toMatchObject({ claimed: 1, retried: 1 });
    let review = await reviewOf(id);
    expect(review).toMatchObject({ status: 'QUEUED', attempts: 1, lastErrorCode: 'IMAGE_FETCH_UNAVAILABLE', imageReview: null });
    expect(review.nextAttemptAt.getTime()).toBe(t0 + 60_000);
    expect(net.geminiCalls).toHaveLength(0);
    expect(await AiReviewUsage.countDocuments()).toBe(0);

    vi.setSystemTime(t0 + 60_000);
    expect(await reviews.processDueReviews()).toMatchObject({ retried: 1 });
    expect(net.geminiCalls).toHaveLength(0);

    // The last attempt goes ahead with what it has — here, text only.
    vi.setSystemTime(t0 + 60_000 + 5 * 60_000);
    expect(await reviews.processDueReviews()).toMatchObject({ completed: 1 });
    expect(net.geminiCalls).toHaveLength(1);
    expect(inlineParts(net.geminiCalls[0].init)).toHaveLength(0);
    review = await reviewOf(id);
    expect(review).toMatchObject({ status: 'COMPLETED', attempts: 3, promptVersion: AI_REVIEW_PROMPT_VERSION });
    expect(review.imageReview).toMatchObject({ status: 'NOT_CHECKED', notCheckedCode: 'IMAGE_FETCH_FAILED', failed: 2 });
    expect(review.imageReview.images.map((image) => image.outcome)).toEqual(['FETCH_FAILED', 'FETCH_FAILED']);
    expect(review.flags).toContain('IMAGES_NOT_CHECKED');
  });

  it('an image answer that does not cover every image is malformed: retried, never stored as checked, and in the end FAILED', async () => {
    // Answers for one image when two were sent.
    net.gemini = (init) => json(200, geminiAnswer(init, { imageReview: imageAnswer(1) }));
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.now();

    await reviews.processDueReviews();
    let review = await reviewOf(id);
    expect(review).toMatchObject({ status: 'QUEUED', lastErrorCode: 'MALFORMED_RESPONSE', imageReview: null, recommendation: null });

    vi.setSystemTime(t0 + 60_000);
    await reviews.processDueReviews();
    vi.setSystemTime(t0 + 60_000 + 5 * 60_000);
    await reviews.processDueReviews();

    review = await reviewOf(id);
    expect(review).toMatchObject({ status: 'FAILED', attempts: 3, lastErrorCode: 'MALFORMED_RESPONSE', recommendation: null });
    expect(review.imageReview).toMatchObject({ status: 'NOT_CHECKED', notCheckedCode: 'PROVIDER_FAILED', checked: 0, sent: 2 });
    expect(review.imageReview.images.map((image) => image.outcome)).toEqual(['NOT_SENT', 'NOT_SENT']);
    expect(review.flags).toEqual(['IMAGES_NOT_CHECKED']);
    expect(net.geminiCalls).toHaveLength(3);
  });

  it('Gemini 5xx with images: retried from when the attempt ended', async () => {
    net.gemini = () => json(503, { error: { message: 'overloaded' } });
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.now();

    await reviews.processDueReviews();

    const review = await reviewOf(id);
    expect(review).toMatchObject({ status: 'QUEUED', lastErrorCode: 'PROVIDER_UNAVAILABLE', imageReview: null });
    expect(review.nextAttemptAt.getTime()).toBe(t0 + 60_000);
  });

  it('Gemini 429 with images: no sooner than its Retry-After', async () => {
    net.gemini = () => new Response('{}', { status: 429, headers: { 'retry-after': '600' } });
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.now();

    await reviews.processDueReviews();

    const review = await reviewOf(id);
    expect(review).toMatchObject({ status: 'QUEUED', lastErrorCode: 'PROVIDER_RATE_LIMITED' });
    expect(review.nextAttemptAt.getTime()).toBe(t0 + 600_000);
  });

  it('a safety block: FAILED at once, PROVIDER_BLOCKED and IMAGES_NOT_CHECKED, not retried', async () => {
    net.gemini = () => json(200, { promptFeedback: { blockReason: 'SAFETY' } });
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });

    expect(await reviews.processDueReviews()).toMatchObject({ failed: 1 });

    const review = await reviewOf(id);
    expect(review).toMatchObject({ status: 'FAILED', attempts: 1, lastErrorCode: 'PROVIDER_BLOCKED' });
    expect(review.flags.sort()).toEqual(['IMAGES_NOT_CHECKED', 'PROVIDER_BLOCKED']);
    expect(review.imageReview).toMatchObject({ status: 'NOT_CHECKED', notCheckedCode: 'PROVIDER_FAILED' });
    expect((await Product.findById(id)).status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('a worker that loses its lease while fetching images writes nothing', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });
    net.cloudinary = async () => {
      // Another worker takes the review over while this one is fetching.
      await ProductAiReview.updateOne({ product: id }, { $set: { leaseOwner: 'another-worker' } });
      return new Response(jpeg(), { status: 200, headers: { 'content-type': 'image/jpeg' } });
    };

    await reviews.processDueReviews();

    const review = await reviewOf(id);
    expect(review).toMatchObject({ status: 'PROCESSING', leaseOwner: 'another-worker', recommendation: null, imageReview: null });
  });
});

describe('the daily request budget', () => {
  it('a slot is reserved before every Gemini request; with none left the claim is handed back for tomorrow', async () => {
    ai.requestLimit = 1;
    const vendor = await approvedSeller();
    const first = await submittedProduct(vendor, { images: 1 });
    const second = await submittedProduct(vendor, { images: 1 });

    const counts = await reviews.processDueReviews();

    expect(counts).toMatchObject({ claimed: 2, completed: 1, deferred: 1, budgetExhausted: true });
    expect(net.geminiCalls).toHaveLength(1);
    expect(await usageToday()).toBe(1);
    const reviewed = await reviewOf(first);
    const waiting = await reviewOf(second);
    const done = [reviewed, waiting].find((review) => review.status === 'COMPLETED');
    const deferred = [reviewed, waiting].find((review) => review.status !== 'COMPLETED');
    expect(done).toBeTruthy();
    // Not a failure, and not an attempt: QUEUED again, attempts given back, due at the next UTC midnight.
    expect(deferred).toMatchObject({ status: 'QUEUED', attempts: 0, leaseOwner: null, lastErrorCode: null });
    const now = new Date();
    expect(deferred.nextAttemptAt.getTime()).toBe(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  });

  it('a ceiling of zero means no request at all', async () => {
    ai.requestLimit = 0;
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });

    expect(await reviews.processDueReviews()).toMatchObject({ deferred: 1, budgetExhausted: true });
    expect(net.geminiCalls).toHaveLength(0);
    expect((await reviewOf(id)).status).toBe('QUEUED');
  });

  it('two workers racing for the last slots cannot both get them', async () => {
    await AiReviewUsage.createIndexes();
    ai.requestLimit = 3;
    const at = new Date();
    const results = await Promise.all(Array.from({ length: 12 }, () => reviews.reserveProviderRequest(at)));
    expect(results.filter(Boolean)).toHaveLength(3);
    expect(await AiReviewUsage.countDocuments({ day: at.toISOString().slice(0, 10) })).toBe(1);
    expect(await usageToday()).toBe(3);
  });

  it('the offline mock makes no request and uses no budget', async () => {
    ai.provider = 'mock';
    ai.requestLimit = 0;
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });

    expect(await reviews.processDueReviews({ provider: mockProvider })).toMatchObject({ completed: 1 });
    expect(await AiReviewUsage.countDocuments()).toBe(0);
    // The mock answers for the images it was handed.
    expect((await reviewOf(id)).imageReview).toMatchObject({ status: 'CHECKED', checked: 2 });
  });

  it('the review limits still apply: over the daily review limit, nothing is claimed', async () => {
    ai.daily = 0;
    const vendor = await approvedSeller();
    await submittedProduct(vendor, { images: 1 });
    expect(await reviews.processDueReviews()).toMatchObject({ claimed: 0, budgetExhausted: true });
    expect(net.geminiCalls).toHaveLength(0);
  });
});

describe('nothing about an image is kept', () => {
  it('no image byte, URL, id or alt text in the review, the audit log or the logs', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });

    await reviews.processDueReviews();

    const stored = JSON.stringify(await reviewOf(id));
    const audits = JSON.stringify(await AuditLog.find({ resourceType: 'ProductAiReview' }).lean());
    const logs = logged.join(' ');
    for (const secret of imageSecrets(id)) {
      expect(stored).not.toContain(secret);
      expect(audits).not.toContain(secret);
      expect(logs).not.toContain(secret);
    }
    const completed = await AuditLog.findOne({ action: AUDIT_ACTIONS.PRODUCT_AI_REVIEW_COMPLETED }).lean();
    expect(completed.after.imageReview).toEqual({ status: 'CHECKED', notCheckedCode: null, eligible: 2, checked: 2, confidence: 0.94 });
    // No decision was recorded about the product.
    expect(await AuditLog.countDocuments({ resourceType: 'Product', action: { $in: ['PRODUCT_APPROVED', 'PRODUCT_PUBLISHED', 'PRODUCT_REJECTED'] } })).toBe(0);
  });

  it('logs on a fetch retry carry a code only', async () => {
    net.cloudinary = () => new Response('', { status: 503 });
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });

    await reviews.processDueReviews();

    const logs = logged.join(' ');
    expect(logs).toContain('IMAGE_FETCH_UNAVAILABLE');
    for (const secret of imageSecrets(id)) expect(logs).not.toContain(secret);
  });
});

describe('the admin view', () => {
  it('the product endpoint shows the image review, by position — never an id or URL', async () => {
    net.gemini = (init) => json(200, geminiAnswer(init, { perImage: [{}, { lowQuality: true, note: 'Blurry.' }] }));
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });
    await reviews.processDueReviews();

    const res = await authed(await adminToken()).get(`${ADMIN}/${id}`);

    expect(res.status).toBe(200);
    const { aiReview } = res.body.data;
    expect(aiReview).toMatchObject({
      status: 'COMPLETED',
      textFlags: [],
      flags: ['LOW_QUALITY_IMAGE'],
      imageReview: { status: 'CHECKED', eligible: 2, sent: 2, checked: 2, failed: 0, confidence: 0.94, flags: ['LOW_QUALITY_IMAGE'] },
    });
    expect(aiReview.imageReview.images[1]).toEqual({
      position: 1,
      outcome: 'CHECKED',
      wrongItem: false,
      textMismatch: false,
      lowQuality: true,
      contactDetails: false,
      confidence: 0.92,
      note: 'Blurry.',
    });
    expect(aiReview.latencyMs).toBeGreaterThanOrEqual(0);
    const text = JSON.stringify(aiReview);
    for (const secret of ['res.cloudinary.com', 'marketplace/products/', 'evil.example', 'secret alt text']) {
      expect(text).not.toContain(secret);
    }
    expect(res.body.data.product.status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('the pending queue carries each product’s image status', async () => {
    const vendor = await approvedSeller();
    const checked = await submittedProduct(vendor, { images: 1 });
    await reviews.processDueReviews();
    const waiting = await submittedProduct(vendor, { images: 1 });

    const res = await authed(await adminToken()).get(`${ADMIN}/pending`).query({ limit: 100 });

    const byId = Object.fromEntries(res.body.data.map((item) => [item.id, item.aiReview]));
    expect(byId[checked]).toEqual({ status: 'COMPLETED', recommendation: 'APPROVE', imageStatus: 'CHECKED' });
    expect(byId[waiting]).toEqual({ status: 'QUEUED', recommendation: null, imageStatus: 'NOT_CHECKED' });
  });

  it('a review from before Phase 3 (no image review) reads as NOT_CHECKED, never as checked', () => {
    const view = reviews.toAdminView({ _id: 'x', status: 'COMPLETED', provider: 'gemini', promptVersion: 'product-review-v2', flags: [] });
    expect(view.imageReview).toMatchObject({ status: 'NOT_CHECKED', checked: 0, images: [] });
  });
});

describe('the server builds the image review', () => {
  const entries = (outcomes) => outcomes.map((outcome, position) => ({ position, outcome }));
  const answered = (count) => ({ confidence: 0.9, images: imageAnswer(count).images });

  it('CHECKED only when every eligible image was checked', () => {
    expect(reviews.buildImageReview({ eligible: 2, entries: entries(['FETCHED', 'FETCHED']), answer: answered(2) }).status).toBe('CHECKED');
    expect(reviews.buildImageReview({ eligible: 3, entries: entries(['FETCHED', 'FETCHED', 'NOT_SENT']), answer: answered(2) })).toMatchObject({
      status: 'PARTIAL',
      notCheckedCode: 'OVER_IMAGE_LIMIT',
    });
    expect(reviews.buildImageReview({ eligible: 2, entries: entries(['FETCHED', 'TOO_LARGE']), answer: answered(1) })).toMatchObject({
      status: 'PARTIAL',
      notCheckedCode: 'IMAGE_FETCH_FAILED',
    });
  });

  it('fetched but never answered for is not checked', () => {
    const built = reviews.buildImageReview({ eligible: 2, entries: entries(['FETCHED', 'FETCHED']), answer: null });
    expect(built).toMatchObject({ status: 'NOT_CHECKED', notCheckedCode: 'PROVIDER_FAILED', sent: 2, checked: 0, confidence: null });
  });

  it('a product with no images at all is NOT_CHECKED, never CHECKED', () => {
    expect(reviews.buildImageReview({ eligible: 0, entries: [], answer: { confidence: null, images: [] } })).toMatchObject({
      status: 'NOT_CHECKED',
      notCheckedCode: 'NO_ELIGIBLE_IMAGES',
    });
  });
});

/* ========================================================================== *
 * Failing closed
 * ========================================================================== */

describe('failing closed', () => {
  it('an account that refuses every transformation (Strict Transformations): one text-only request, no extra inference, NOT_CHECKED with a reason', async () => {
    net.cloudinary = () => new Response('', { status: 401, headers: { 'x-cld-error': 'Transformation not allowed' } });
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });

    expect(await reviews.processDueReviews()).toMatchObject({ claimed: 1, completed: 1 });

    // Refusals are permanent: no retry, and exactly the one review request — text only.
    expect(net.cloudCalls).toHaveLength(2);
    expect(net.geminiCalls).toHaveLength(1);
    expect(inlineParts(net.geminiCalls[0].init)).toHaveLength(0);
    const review = await reviewOf(id);
    expect(review).toMatchObject({ attempts: 1, promptVersion: AI_REVIEW_PROMPT_VERSION });
    expect(review.imageReview).toMatchObject({ status: 'NOT_CHECKED', notCheckedCode: 'IMAGE_FETCH_FAILED', eligible: 2, sent: 0, checked: 0, failed: 2 });
    expect(review.flags).toContain('IMAGES_NOT_CHECKED');

    // What the administrator is told: why, image by image.
    const res = await authed(await adminToken()).get(`${ADMIN}/${id}`);
    expect(res.body.data.aiReview.imageReview).toMatchObject({
      status: 'NOT_CHECKED',
      notCheckedCode: 'IMAGE_FETCH_FAILED',
      images: [
        { position: 0, outcome: 'FETCH_FAILED', confidence: null },
        { position: 1, outcome: 'FETCH_FAILED', confidence: null },
      ],
    });
    expect(res.body.data.product.status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('an unexpected error preparing the images: retried with no request, then FAILED — never reviewed without them', async () => {
    // A response object the fetcher cannot read: not one of the known ways for an image to fail.
    net.cloudinary = () => ({
      status: 200,
      headers: {
        get() {
          throw new Error('unreadable response');
        },
      },
      body: null,
    });
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.now();

    expect(await reviews.processDueReviews()).toMatchObject({ retried: 1 });
    expect((await reviewOf(id))).toMatchObject({ status: 'QUEUED', lastErrorCode: 'UNEXPECTED', imageReview: null });
    vi.setSystemTime(t0 + 60_000);
    await reviews.processDueReviews();
    vi.setSystemTime(t0 + 60_000 + 5 * 60_000);
    expect(await reviews.processDueReviews()).toMatchObject({ failed: 1 });

    expect(net.geminiCalls).toHaveLength(0);
    expect(await AiReviewUsage.countDocuments()).toBe(0);
    const review = await reviewOf(id);
    expect(review).toMatchObject({ status: 'FAILED', attempts: 3, lastErrorCode: 'UNEXPECTED', recommendation: null });
    expect(review.imageReview).toMatchObject({ status: 'NOT_CHECKED', notCheckedCode: 'IMAGE_FETCH_FAILED' });
    expect(review.flags).toEqual(['IMAGES_NOT_CHECKED']);
    expect((await Product.findById(id)).status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('signed URLs required but no secret to sign with: nothing is fetched, STORAGE_NOT_CONFIGURED', async () => {
    Object.assign(ai, { signed: true, apiKey: 'test-key', apiSecret: undefined });
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });

    await reviews.processDueReviews();

    expect(net.cloudCalls).toHaveLength(0);
    expect((await reviewOf(id)).imageReview).toMatchObject({ status: 'NOT_CHECKED', notCheckedCode: 'STORAGE_NOT_CONFIGURED' });
  });

  it('signed URLs with a key and secret: the signed path is the one fetched', async () => {
    Object.assign(ai, { signed: true, apiKey: 'test-key', apiSecret: 'test-secret-not-real' });
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });

    await reviews.processDueReviews();

    expect(net.cloudCalls).toHaveLength(1);
    expect(net.cloudCalls[0].url).toMatch(/^https:\/\/res\.cloudinary\.com\/testcloud\/image\/upload\/s--[A-Za-z0-9_-]{8}--\//);
    expect(net.cloudCalls[0].url).not.toContain('test-secret-not-real');
    expect((await reviewOf(id)).imageReview.status).toBe('CHECKED');
  });
});

describe('advice only — Phase 3 approves, publishes and rejects nothing', () => {
  it('the strongest possible APPROVE, every image checked, a verified seller: still PENDING_REVIEW, sweep after sweep', async () => {
    net.gemini = (init) => json(200, geminiAnswer(init, { answer: { recommendation: 'APPROVE', confidence: 1 } }));
    const vendor = await approvedSeller();
    expect(vendor.seller.status).toBe(SELLER_STATUS.APPROVED);
    const id = await submittedProduct(vendor, { images: 2 });
    const before = await productSnapshot(id);

    for (let sweep = 0; sweep < 3; sweep += 1) await reviews.processDueReviews();

    const review = await reviewOf(id);
    expect(review).toMatchObject({ status: 'COMPLETED', recommendation: 'APPROVE', confidence: 1, flags: [] });
    expect(review.imageReview).toMatchObject({ status: 'CHECKED', checked: 2, eligible: 2 });
    expect(net.geminiCalls).toHaveLength(1);
    expect(await productSnapshot(id)).toBe(before);
    expect(await AuditLog.countDocuments({ resourceType: 'Product', resourceId: id, action: { $in: ['PRODUCT_APPROVED', 'PRODUCT_PUBLISHED', 'PRODUCT_REJECTED'] } })).toBe(0);
    // The storefront still cannot see it.
    expect((await api().get(`/api/v1/catalog/products/${id}`)).status).not.toBe(200);
  });

  it('a REJECT changes nothing either', async () => {
    net.gemini = (init) => json(200, geminiAnswer(init, { answer: { recommendation: 'REJECT', confidence: 0.99, flags: ['PROHIBITED_ITEM'] } }));
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });
    const before = await productSnapshot(id);

    await reviews.processDueReviews();

    expect((await reviewOf(id)).recommendation).toBe('REJECT');
    expect(await productSnapshot(id)).toBe(before);
  });
});

/* ========================================================================== *
 * Audit fixes: stale answers, forged outcomes
 * ========================================================================== */

describe('an answer about a submission that is no longer current is not stored as advice', () => {
  it('an administrator decides while the provider is answering: SKIPPED, no recommendation kept', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });
    net.gemini = async (init) => {
      // The decision lands mid-attempt.
      await Product.updateOne({ _id: id }, { $set: { status: PRODUCT_STATUS.REJECTED } });
      return json(200, geminiAnswer(init));
    };

    expect(await reviews.processDueReviews()).toMatchObject({ claimed: 1, skipped: 1, completed: 0 });

    const review = await reviewOf(id);
    expect(review).toMatchObject({ status: 'SKIPPED', lastErrorCode: 'PRODUCT_NOT_PENDING', recommendation: null, confidence: null, imageReview: null });
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_REVIEW_COMPLETED })).toBe(0);
    // The worker did not touch the product either way.
    expect((await Product.findById(id)).status).toBe(PRODUCT_STATUS.REJECTED);
  });

  it('the listing changes while the provider is answering: SUPERSEDED, no recommendation kept', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });
    net.gemini = async (init) => {
      await Product.updateOne({ _id: id }, { $set: { description: 'Changed while it was being reviewed.' } });
      return json(200, geminiAnswer(init));
    };

    expect(await reviews.processDueReviews()).toMatchObject({ superseded: 1, completed: 0 });
    expect(await reviewOf(id)).toMatchObject({ status: 'SUPERSEDED', lastErrorCode: 'CONTENT_CHANGED', recommendation: null, imageReview: null });
  });

  it('a resubmission while an attempt is running: the old attempt writes nothing, the new review is the one that counts', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });
    net.gemini = async (init) => {
      // The seller withdraws, edits and resubmits mid-attempt: a new submission, a new review.
      await Product.updateOne({ _id: id }, { $set: { status: PRODUCT_STATUS.DRAFT, shortDescription: 'Edited and resubmitted.' } });
      const again = await authed(vendor.token).post(`${VP}/${id}/submit`).send({});
      expect(again.status).toBe(200);
      return json(200, geminiAnswer(init));
    };

    await reviews.processDueReviews({ limit: 1 });

    const rows = await ProductAiReview.find({ product: id }).sort({ requestedAt: 1, _id: 1 }).lean();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ status: 'SUPERSEDED', recommendation: null, imageReview: null });
    expect(rows[1]).toMatchObject({ status: 'QUEUED', recommendation: null });
    expect(rows[1].submissionKey).not.toBe(rows[0].submissionKey);
    const latest = await reviews.latestForProduct(id);
    expect(String(latest._id)).toBe(String(rows[1]._id));
  });
});

describe('an image is checked only by an answer', () => {
  it('an entry that arrives already labelled CHECKED, with no answer, is NOT checked', () => {
    const built = reviews.buildImageReview({ eligible: 1, entries: [{ position: 0, outcome: 'CHECKED' }], answer: null });
    expect(built).toMatchObject({ status: 'NOT_CHECKED', checked: 0 });
    expect(built.images[0].outcome).toBe('NOT_SENT');
  });

  it('an unknown outcome is carried over as NOT_SENT, never as anything better', () => {
    const built = reviews.buildImageReview({ eligible: 1, entries: [{ position: 0, outcome: 'LOOKS_FINE' }], answer: null });
    expect(built.images[0].outcome).toBe('NOT_SENT');
  });

  it('the fetcher’s internal FETCHED label cannot be stored: the model refuses it', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 1 });
    const row = await ProductAiReview.findOne({ product: id });
    await expect(
      ProductAiReview.findOneAndUpdate(
        { _id: row._id },
        { $set: { imageReview: { status: 'CHECKED', eligible: 1, sent: 1, checked: 1, images: [{ position: 0, outcome: 'FETCHED' }] } } },
        { runValidators: true },
      ),
    ).rejects.toThrow(/outcome|enum|FETCHED/i);
  });
});
