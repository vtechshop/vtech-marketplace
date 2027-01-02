import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  A PRODUCT HELD FOR AN ADMINISTRATOR — the seller and the admins are told
 * ==========================================================================
 *
 * Owner's decision (2027-01-02): a product the AI review does not let through
 * stays PENDING_REVIEW; the seller gets a notice with plain reasons, and the
 * administrators are told a product waits for approval. A product that goes
 * live by itself sends neither. Gemini and Cloudinary are stubbed at `fetch`.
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
const { default: Notification } = await import('../../src/models/Notification.js');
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


const held = (id) => Notification.find({ type: 'PRODUCT_HELD_FOR_REVIEW', link: `/vendor/products/${id}` }).lean();
const adminAlerts = () => Notification.find({ type: 'ADMIN_PRODUCT_AWAITING_REVIEW' }).lean();
const holdOf = async (vendor, id) => {
  const res = await authed(vendor.token).get(`${VP}/${id}`);
  expect(res.status).toBe(200);
  return res.body.data.reviewHold;
};

/* ========================================================================== */

describe('the product goes live by itself: nobody is told it waits', () => {
  it('sends no hold notice to the seller and no approval request to the admins', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);

    await reviews.processDueReviews();

    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(await held(id)).toHaveLength(0);
    expect(await adminAlerts()).toHaveLength(0);
    expect(await holdOf(vendor, id)).toBeNull();
  });
});

describe('the AI review holds it: the seller hears why, the admins are asked', () => {
  it('names each problem in plain words, once, and never repeats Gemini\'s own text', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    net.answer = {
      answer: { recommendation: 'REVIEW', confidence: 0.7, reasons: [{ code: 'CONTACT', message: 'GEMINI-FREE-TEXT call 98765' }] },
      perImage: [{ contactDetails: true, wrongItem: true, note: 'GEMINI-NOTE phone number painted' }],
    };
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);

    // Before the worker: still being checked.
    expect(await holdOf(vendor, id)).toMatchObject({ status: 'CHECKING', reasons: [] });

    await reviews.processDueReviews();
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);

    const notices = await held(id);
    expect(notices).toHaveLength(1);
    expect(String(notices[0].recipient)).toBe(String(vendor.user.id));
    expect(notices[0].channels).toEqual(expect.arrayContaining(['IN_APP', 'EMAIL']));
    expect(notices[0].title).toBe('Product waiting for an admin check');
    expect(notices[0].body).toContain('Stainless Steel Kettle needs an admin check before it goes live.');
    expect(notices[0].body).toContain('A photo shows a phone number or other contact details.');
    expect(notices[0].body).toContain('A photo seems to show a different item.');
    expect(notices[0].link).toBe(`/vendor/products/${id}`);
    for (const text of ['GEMINI-FREE-TEXT', 'GEMINI-NOTE', '98765']) expect(JSON.stringify(notices)).not.toContain(text);

    const alerts = await adminAlerts();
    expect(alerts).toHaveLength(1);
    expect(String(alerts[0].recipient)).toBe(String(admin.userId));
    expect(alerts[0].body).toBe(`Stainless Steel Kettle from ${vendor.seller.businessName} is waiting for approval.`);
    expect(alerts[0].link).toBe('/admin/products');

    const hold = await holdOf(vendor, id);
    expect(hold.status).toBe('WAITING_FOR_ADMIN');
    expect(hold.reasons.map((reason) => reason.code)).toEqual(expect.arrayContaining(['IMAGE_CONTACT_DETAILS', 'IMAGE_WRONG_ITEM']));
    expect(new Set(hold.reasons.map((reason) => reason.label)).size).toBe(hold.reasons.length);
    expect(JSON.stringify(hold)).not.toContain('GEMINI');
  });

  it('an unsure review with no flag says the check was not sure', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    net.answer = { answer: { recommendation: 'REVIEW', confidence: 0.6 } };
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    await reviews.processDueReviews();

    expect((await holdOf(vendor, id)).reasons).toEqual([
      { code: 'UNSURE', label: 'The automatic check was not sure about this listing.' },
    ]);
    expect((await held(id))[0].body).toContain('The automatic check was not sure about this listing.');
  });

  it('a prompt-injection flag is told only as a generic line', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    net.answer = { answer: { recommendation: 'REJECT', confidence: 0.95, flags: ['PROMPT_INJECTION'] } };
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    await reviews.processDueReviews();

    const hold = await holdOf(vendor, id);
    expect(hold.reasons).toEqual([{ code: 'PROMPT_INJECTION', label: 'Some wording in the listing needs a manual check.' }]);
    expect(JSON.stringify(await held(id))).not.toMatch(/inject/i);
  });

  it('with auto-approval off, a clean review still waits, and says nothing specific was noted', async () => {
    await adminSession();
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    await reviews.processDueReviews();

    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    expect((await holdOf(vendor, id))).toMatchObject({ status: 'WAITING_FOR_ADMIN', reasons: [] });
    const notices = await held(id);
    expect(notices).toHaveLength(1);
    expect(notices[0].body).toContain('No specific problem was noted.');
    expect(await adminAlerts()).toHaveLength(1);
  });

  it('a review that fails says the automatic check could not be completed', async () => {
    await adminSession();
    net.gemini = () => json(400, { error: { message: 'bad request' } });
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    await reviews.processDueReviews();

    expect(await reviewOf(id)).toMatchObject({ status: 'FAILED' });
    expect((await holdOf(vendor, id)).reasons).toEqual([
      { code: 'CHECK_FAILED', label: 'The automatic check could not be completed.' },
    ]);
    expect(await held(id)).toHaveLength(1);
    expect(await adminAlerts()).toHaveLength(1);
  });
});

describe('one notice per submission', () => {
  it('a second review of the same submission sends nothing again; a corrected resubmission is a new notice', async () => {
    await adminSession();
    net.answer = { answer: { recommendation: 'REVIEW', confidence: 0.6 } };
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    await reviews.processDueReviews();

    // The same submission reviewed again (a fresh review of unchanged content).
    const product = await Product.findById(id);
    const { DOMAIN_EVENTS, emit } = await import('../../src/domain/events.js');
    await emit(DOMAIN_EVENTS.PRODUCT_HELD_FOR_REVIEW, { productId: id, reviewId: String((await reviewOf(id))._id) });
    expect(product.status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    expect(await held(id)).toHaveLength(1);
    expect(await adminAlerts()).toHaveLength(1);

    // Withdraw, correct, resubmit: a new submission, so a new notice.
    expect((await authed(vendor.token).patch(`${VP}/${id}/status`).send({ status: 'DRAFT' })).status).toBe(200);
    expect((await authed(vendor.token).patch(`${VP}/${id}`).send({ description: 'A durable 1.5 litre steel kettle.' })).status).toBe(200);
    expect((await authed(vendor.token).post(`${VP}/${id}/submit`).send({})).status).toBe(200);
    await reviews.processDueReviews();
    expect(await held(id)).toHaveLength(2);
    expect(await adminAlerts()).toHaveLength(2);
  });

  it('a product no longer waiting is not announced', async () => {
    await adminSession();
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    expect((await authed(vendor.token).patch(`${VP}/${id}/status`).send({ status: 'DRAFT' })).status).toBe(200);
    const { DOMAIN_EVENTS, emit } = await import('../../src/domain/events.js');
    await emit(DOMAIN_EVENTS.PRODUCT_HELD_FOR_REVIEW, { productId: id, reviewId: null });
    expect(await adminAlerts()).toHaveLength(0);
    expect(await holdOf(vendor, id)).toBeNull();
  });
});

describe('no AI review configured', () => {
  it('the admins are asked at submission; the seller gets no reasons notice', async () => {
    ai.provider = 'off';
    const admin = await adminSession();
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);

    const alerts = await adminAlerts();
    expect(alerts).toHaveLength(1);
    expect(String(alerts[0].recipient)).toBe(String(admin.userId));
    expect(await held(id)).toHaveLength(0);
    expect(await holdOf(vendor, id)).toEqual({ status: 'WAITING_FOR_ADMIN', reasons: [], checkedAt: null });
  });
});
