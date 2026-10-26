import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  AUTOMATIC AI REVIEW — on submission, and reconciliation for the rest
 * ==========================================================================
 *
 * Nobody starts an AI review by hand. A seller's submission queues one; the
 * background reconciliation queues one for any product awaiting review that
 * has no review of its CURRENT content. The worker reviews; the Phase 3.5 gate
 * decides. Gemini and Cloudinary are stubbed at `fetch`.
 */

const CLOUD = 'testcloud';
const ai = vi.hoisted(() => ({}));
const DEFAULTS = { provider: 'gemini', key: 'a-test-gemini-key-that-must-never-appear', images: 'on', cloud: 'testcloud', autoAllowed: true };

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
      AI_REVIEW_DAILY_REQUEST_LIMIT: 1000,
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
const { ROLES } = await import('../../src/constants/roles.js');
const { SELLER_STATUS, PRODUCT_STATUS } = await import('../../src/constants/status.js');
const { toMinor } = await import('../../src/utils/money.js');
const reviews = await import('../../src/services/productAiReview.service.js');
const { evaluateAutoApproval } = await import('../../src/services/productAiAutoApprove.service.js');

const VP = '/api/v1/vendor/products';
const ADMIN = '/api/v1/admin/products';
const SETTINGS = '/api/v1/admin/settings';
const GEMINI = 'https://generativelanguage.googleapis.com/';
const CLOUDINARY = `https://res.cloudinary.com/${CLOUD}/`;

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
let unstubbedRequests;
let category;

const inlineCount = (init) => JSON.parse(init.body).contents[0].parts.filter((part) => part.inlineData).length;
const geminiAnswer = (init, { answer = {} } = {}) => {
  const count = inlineCount(init);
  const value = { recommendation: 'APPROVE', confidence: 0.96, reasons: [], flags: [], ...answer };
  if (count > 0) {
    value.imageReview = {
      confidence: 0.95,
      reasons: [],
      images: Array.from({ length: count }, (_, index) => ({
        index: index + 1, wrongItem: false, textMismatch: false, lowQuality: false, contactDetails: false, confidence: 0.92, note: '',
      })),
    };
  }
  return { candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(value) }] }, finishReason: 'STOP' }] };
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(async () => {
  Object.assign(ai, DEFAULTS);
  reviews.resetReconciliation();
  category = await categoryService.createCategory({ name: `Reconcile Category ${Math.random()}` });
  net.answer = {};
  net.calls = [];
  net.hold = null;
  net.status = 200;
  unstubbedRequests = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
    const target = String(url);
    if (target.startsWith(CLOUDINARY)) return new Response(jpeg(), { status: 200, headers: { 'content-type': 'image/jpeg' } });
    if (target.startsWith(GEMINI)) {
      net.calls.push(init);
      if (net.hold) {
        net.hold.reached();
        await net.hold.released;
      }
      if (net.status !== 200) return json(net.status, { error: { message: 'unavailable' } });
      return json(200, geminiAnswer(init, net.answer));
    }
    unstubbedRequests += 1;
    throw new Error(`network access is disabled in tests: ${target}`);
  });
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
    businessName: `Reconcile Seller ${Date.now().toString(36)}${Math.round(performance.now())}`,
    sellerType: 'WHOLESALER',
    status: SELLER_STATUS.APPROVED,
    sellingChannels: ['B2C', 'B2B'],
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
      sku: `REC-${Math.round(performance.now() * 1000)}${Math.floor(Math.random() * 1000)}`,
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
  expect((await authed(vendor.token).post(`${VP}/${id}/submit`).send({})).status).toBe(200);
  return id;
}

/** A product that has been waiting since before AI review was on: no review at all. */
async function oldPendingWithoutReview(vendor, options) {
  ai.provider = 'off';
  const id = await submittedProduct(vendor, options);
  ai.provider = 'gemini';
  expect(await ProductAiReview.countDocuments({ product: id })).toBe(0);
  return id;
}

const rowsFor = (id) => ProductAiReview.find({ product: id }).sort({ requestedAt: 1, _id: 1 }).lean();
const statusOf = async (id) => (await Product.findById(id).lean()).status;
const snapshot = async (id) => JSON.stringify(await Product.findById(id).lean());
const enableAutoApprove = async (token) => expect((await authed(token).patch(SETTINGS).send({ aiAutoApprove: { enabled: true } })).status).toBe(200);

function holdGemini() {
  let reached;
  let release;
  const arrived = new Promise((resolve) => (reached = resolve));
  net.hold = { reached: () => reached(), released: new Promise((resolve) => (release = resolve)) };
  return { arrived, release: () => ((net.hold = null), release()) };
}

/* ========================================================================== */

describe('automatic on submission', () => {
  it('the seller submits: a review is queued by itself, and the worker processes it by itself', async () => {
    const id = await submittedProduct(await approvedSeller());
    expect(await rowsFor(id)).toEqual([expect.objectContaining({ status: 'QUEUED', trigger: 'SUBMISSION' })]);
    await reviews.processDueReviews();
    expect((await rowsFor(id))[0]).toMatchObject({ status: 'COMPLETED', recommendation: 'APPROVE', imageReview: { status: 'CHECKED' } });
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW); // auto-approval off
  });

  it('there is no manual "run again" endpoint any more', async () => {
    const admin = await adminSession();
    const id = await submittedProduct(await approvedSeller());
    expect((await authed(admin.token).post(`${ADMIN}/${id}/ai-review`).send({})).status).toBe(404);
    expect(await rowsFor(id)).toHaveLength(1);
  });
});

describe('reconciliation: old products awaiting review', () => {
  it('a product with no review at all is picked up, reviewed and left PENDING_REVIEW — the product untouched by it', async () => {
    const id = await oldPendingWithoutReview(await approvedSeller());
    const before = await snapshot(id);

    expect(await reviews.reconcilePendingReviews()).toMatchObject({ checked: 1, queued: 1, current: 0 });

    const [queued] = await rowsFor(id);
    expect(queued).toMatchObject({ status: 'QUEUED', trigger: 'RECONCILIATION' });
    expect(queued.submissionKey).toBe(reviews.submissionKeyFor(await Product.findById(id)));
    expect(await snapshot(id)).toBe(before);
    await reviews.processDueReviews();
    expect((await rowsFor(id))[0]).toMatchObject({ status: 'COMPLETED', trigger: 'RECONCILIATION', imageReview: { status: 'CHECKED' } });
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_REVIEW_QUEUED, 'after.trigger': 'RECONCILIATION' })).toBe(1);
  });

  it('a review of an OLDER version of the listing: a fresh one for the current content; the old one untouched', async () => {
    const id = await submittedProduct(await approvedSeller());
    await reviews.processDueReviews();
    const [old] = await rowsFor(id);
    await Product.updateOne({ _id: id }, { $set: { description: 'The listing as it stands now.' } });

    expect(await reviews.reconcilePendingReviews()).toMatchObject({ queued: 1 });

    const [first, fresh] = await rowsFor(id);
    expect(first).toEqual(old);
    expect(fresh).toMatchObject({ status: 'QUEUED', trigger: 'RECONCILIATION' });
    expect(fresh.submissionKey).not.toBe(old.submissionKey);
    expect(String((await reviews.latestForProduct(id))._id)).toBe(String(fresh._id));
  });

  it('a product already reviewed for its current content is never rerun — completed or failed', async () => {
    const vendor = await approvedSeller();
    const completed = await submittedProduct(vendor);
    await reviews.processDueReviews({ limit: 1 });
    net.status = 400; // a request Gemini refuses: FAILED at once, not retried
    const failed = await submittedProduct(vendor);
    await reviews.processDueReviews({ limit: 1 });
    expect((await rowsFor(completed))[0].status).toBe('COMPLETED');
    expect((await rowsFor(failed))[0]).toMatchObject({ status: 'FAILED', lastErrorCode: 'PROVIDER_BAD_REQUEST' });

    for (let sweep = 0; sweep < 3; sweep += 1) {
      expect(await reviews.reconcilePendingReviews()).toMatchObject({ queued: 0, current: 2 });
    }
    expect(await rowsFor(completed)).toHaveLength(1);
    expect(await rowsFor(failed)).toHaveLength(1);
    // A failure leaves the product exactly where it was.
    expect(await statusOf(failed)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('a queued review of the current content is not duplicated', async () => {
    const id = await submittedProduct(await approvedSeller());
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ queued: 0, current: 1 });
    expect(await rowsFor(id)).toHaveLength(1);
  });

  it('several reconciliations at once (and the seller’s own submission path): exactly one review per product', async () => {
    const vendor = await approvedSeller();
    const ids = [await oldPendingWithoutReview(vendor), await oldPendingWithoutReview(vendor)];

    await Promise.all([
      ...Array.from({ length: 6 }, () => reviews.reconcilePendingReviews()),
      reviews.enqueueReview(ids[0]),
      reviews.enqueueReview(ids[1]),
    ]);

    for (const id of ids) expect(await rowsFor(id)).toHaveLength(1);
  });

  it('bounded: each sweep looks at no more than its limit, carrying on where it stopped, then starting again', async () => {
    const vendor = await approvedSeller();
    const ids = [];
    for (let index = 0; index < 5; index += 1) ids.push(await oldPendingWithoutReview(vendor));

    expect(await reviews.reconcilePendingReviews({ limit: 2 })).toMatchObject({ checked: 2, queued: 2 });
    expect(await reviews.reconcilePendingReviews({ limit: 2 })).toMatchObject({ checked: 2, queued: 2 });
    expect(await reviews.reconcilePendingReviews({ limit: 2 })).toMatchObject({ checked: 1, queued: 1 });
    // Round again: everything is current now, nothing more is queued.
    expect(await reviews.reconcilePendingReviews({ limit: 2 })).toMatchObject({ checked: 2, queued: 0, current: 2 });
    for (const id of ids) expect(await rowsFor(id)).toHaveLength(1);
  });

  it('only products awaiting review are looked at', async () => {
    const vendor = await approvedSeller();
    const draft = await oldPendingWithoutReview(vendor);
    await Product.updateOne({ _id: draft }, { $set: { status: PRODUCT_STATUS.DRAFT } });
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ checked: 0, queued: 0 });
    expect(await rowsFor(draft)).toHaveLength(0);
  });

  it('AI review off: nothing is queued', async () => {
    const id = await oldPendingWithoutReview(await approvedSeller());
    ai.provider = 'off';
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ disabled: true, queued: 0 });
    expect(await rowsFor(id)).toHaveLength(0);
  });
});

describe('stale results, failures and the Phase 3.5 gate', () => {
  it('a review of an older version still running when reconciliation queues the current one writes nothing when it returns', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const id = await submittedProduct(await approvedSeller());
    const gate = holdGemini();
    const sweep = reviews.processDueReviews({ limit: 1 }); // the old content's review is in flight
    await gate.arrived;
    await Product.updateOne({ _id: id }, { $set: { description: 'Changed while it was being reviewed.' } });
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ queued: 1 });
    gate.release();
    await sweep;

    const [old, current] = await rowsFor(id);
    expect(old).toMatchObject({ status: 'SUPERSEDED', recommendation: null, autoApproval: null });
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(0);
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    // The current content's review goes through the gate normally.
    await reviews.processDueReviews();
    expect((await rowsFor(id))[1]).toMatchObject({ _id: current._id, status: 'COMPLETED', autoApproval: { outcome: 'APPROVED' } });
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(1);
  });

  it('an old product picked up by reconciliation, every gate passing: approved and published by the server, once', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    const id = await oldPendingWithoutReview(await approvedSeller());

    await reviews.reconcilePendingReviews();
    await reviews.processDueReviews();

    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(1);
    for (const action of ['PRODUCT_APPROVED', 'PRODUCT_PUBLISHED']) {
      const rows = await AuditLog.find({ resourceType: 'Product', resourceId: id, action }).lean();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actor: null, actorRoles: ['SYSTEM:AI_AUTO_APPROVE'] });
    }
    // And nothing more happens on later sweeps.
    await reviews.reconcilePendingReviews();
    await reviews.processDueReviews();
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(1);
  });

  it('while auto-approval is OFF, a completed review of the current content is never rerun; manual review decides', async () => {
    const admin = await adminSession();
    const id = await submittedProduct(await approvedSeller());
    await reviews.processDueReviews(); // completed; auto-approval off
    for (let sweep = 0; sweep < 3; sweep += 1) {
      expect(await reviews.reconcilePendingReviews()).toMatchObject({ queued: 0, fresh: 0, current: 1 });
    }
    expect(await rowsFor(id)).toHaveLength(1);
    // Manual review is unchanged.
    expect((await authed(admin.token).post(`${ADMIN}/${id}/review`).send({ decision: 'APPROVED' })).status).toBe(200);
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);
  });

  it('AI failing for good: FAILED, the product stays PENDING_REVIEW, nothing approved, nothing rerun', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    net.status = 503;
    const id = await oldPendingWithoutReview(await approvedSeller());
    await reviews.reconcilePendingReviews();
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = Date.now();
    await reviews.processDueReviews();
    vi.setSystemTime(t0 + 60_000);
    await reviews.processDueReviews();
    vi.setSystemTime(t0 + 60_000 + 5 * 60_000);
    await reviews.processDueReviews();
    vi.useRealTimers();

    expect((await rowsFor(id))[0]).toMatchObject({ status: 'FAILED', attempts: 3, lastErrorCode: 'PROVIDER_UNAVAILABLE', recommendation: null });
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(0);
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ queued: 0, current: 1 });
    expect(await rowsFor(id)).toHaveLength(1);
  });

  it('manual Reject and Request changes still work on a product with an automatic review', async () => {
    const admin = await adminSession();
    const vendor = await approvedSeller();
    const [reject, changes] = [await submittedProduct(vendor), await submittedProduct(vendor)];
    await reviews.processDueReviews();
    expect((await authed(admin.token).post(`${ADMIN}/${reject}/review`).send({ decision: 'REJECTED', reviewNote: 'No.' })).status).toBe(200);
    expect((await authed(admin.token).post(`${ADMIN}/${changes}/review`).send({ decision: 'CHANGES_REQUIRED', reviewNote: 'Fix it.' })).status).toBe(200);
    expect(await statusOf(reject)).toBe(PRODUCT_STATUS.REJECTED);
    expect(await statusOf(changes)).toBe(PRODUCT_STATUS.DRAFT);
    // Reconciliation leaves decided products alone.
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ checked: 0 });
  });
});

/* ========================================================================== *
 * One fresh review per pending product when auto-approval is switched on
 * ========================================================================== */

describe('auto-approval switched on: ONE fresh automatic review for products reviewed before it', () => {
  /** A pending product whose review COMPLETED before auto-approval was enabled. */
  async function reviewedBeforeEnabling(vendor, options) {
    const id = await submittedProduct(vendor, options);
    await reviews.processDueReviews(); // completed while auto-approval is off
    const [old] = await rowsFor(id);
    expect(old).toMatchObject({ status: 'COMPLETED', autoApproval: { outcome: 'BLOCKED' } });
    return { id, old };
  }

  it('exactly one fresh review is queued by itself — a new review with a new key; the old one untouched and still ineligible', async () => {
    const admin = await adminSession();
    const { id, old } = await reviewedBeforeEnabling(await approvedSeller());
    await enableAutoApprove(admin.token);
    const before = await snapshot(id);

    expect(await reviews.reconcilePendingReviews()).toMatchObject({ fresh: 1, queued: 0 });

    const [first, fresh] = await rowsFor(id);
    expect(first).toEqual(old); // the old review, exactly as it was
    expect(fresh).toMatchObject({ status: 'QUEUED', trigger: 'RECONCILIATION', recommendation: null, imageReview: null });
    expect(fresh.freshness).toMatch(/^auto-approve:\d{4}-\d{2}-\d{2}T/);
    expect(fresh.submissionKey).not.toBe(old.submissionKey);
    expect(fresh.submissionKey).toBe(reviews.submissionKeyFor(await Product.findById(id), { freshness: fresh.freshness }));
    expect(String((await reviews.latestForProduct(id))._id)).toBe(String(fresh._id));
    expect(await snapshot(id)).toBe(before); // the product is only read
    // The old review can still never approve: the enablement rule stands, and it is no longer the newest.
    expect((await evaluateAutoApproval(old._id)).blockers).toEqual(expect.arrayContaining(['COMPLETED_BEFORE_ENABLED', 'NOT_NEWEST_REVIEW']));
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('the fresh review completes after enablement and, every gate passing, the server approves and publishes — once', async () => {
    const admin = await adminSession();
    const { id } = await reviewedBeforeEnabling(await approvedSeller());
    await enableAutoApprove(admin.token);

    await reviews.reconcilePendingReviews();
    await reviews.processDueReviews();

    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);
    const fresh = (await rowsFor(id))[1];
    expect(fresh).toMatchObject({ status: 'COMPLETED', promptVersion: 'product-review-v3', imageReview: { status: 'CHECKED' }, autoApproval: { outcome: 'APPROVED' } });
    const audits = await AuditLog.find({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED }).lean();
    expect(audits).toHaveLength(1);
    expect(audits[0].after.reviewId).toBe(String(fresh._id));
  });

  it('a fresh review that fails a gate leaves the product PENDING_REVIEW — and is not followed by another', async () => {
    const admin = await adminSession();
    const { id } = await reviewedBeforeEnabling(await approvedSeller());
    await enableAutoApprove(admin.token);
    net.answer = { answer: { confidence: 0.9 } };

    await reviews.reconcilePendingReviews();
    await reviews.processDueReviews();

    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    expect((await rowsFor(id))[1].autoApproval).toMatchObject({ outcome: 'BLOCKED', blockers: ['LOW_CONFIDENCE'] });
    for (let sweep = 0; sweep < 3; sweep += 1) {
      expect(await reviews.reconcilePendingReviews()).toMatchObject({ fresh: 0, queued: 0, current: 1 });
    }
    expect(await rowsFor(id)).toHaveLength(2);
  });

  it('repeated reconciliation never queues a second fresh review — queued, running or done', async () => {
    const admin = await adminSession();
    const { id } = await reviewedBeforeEnabling(await approvedSeller());
    await enableAutoApprove(admin.token);
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ fresh: 1 });
    for (let sweep = 0; sweep < 3; sweep += 1) {
      expect(await reviews.reconcilePendingReviews()).toMatchObject({ fresh: 0, queued: 0 });
    }
    await reviews.processDueReviews();
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ fresh: 0, queued: 0 });
    expect(await rowsFor(id)).toHaveLength(2);
  });

  it('several reconciliations at once: exactly one fresh review per product', async () => {
    const admin = await adminSession();
    const vendor = await approvedSeller();
    const a = await reviewedBeforeEnabling(vendor);
    const b = await reviewedBeforeEnabling(vendor);
    await enableAutoApprove(admin.token);

    await Promise.all(Array.from({ length: 6 }, () => reviews.reconcilePendingReviews()));

    for (const { id } of [a, b]) expect(await rowsFor(id)).toHaveLength(2);
  });

  it('a FAILED review from before enablement is not retried in a loop: it is left for an administrator', async () => {
    const admin = await adminSession();
    net.status = 400; // refused at once: FAILED, not retried
    const id = await submittedProduct(await approvedSeller());
    await reviews.processDueReviews();
    expect((await rowsFor(id))[0].status).toBe('FAILED');
    net.status = 200;
    await enableAutoApprove(admin.token);
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ fresh: 0, queued: 0, current: 1 });
    expect(await rowsFor(id)).toHaveLength(1);
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('a review still QUEUED when auto-approval is enabled is not duplicated — it finishes after the switch by itself', async () => {
    const admin = await adminSession();
    const id = await submittedProduct(await approvedSeller());
    await enableAutoApprove(admin.token);
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ fresh: 0, queued: 0, current: 1 });
    expect(await rowsFor(id)).toHaveLength(1);
    await reviews.processDueReviews();
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED); // completed after enablement: eligible on its own
  });

  it('a review that completed AFTER enablement and was blocked gets no fresh review — it already had its chance', async () => {
    const admin = await adminSession();
    await enableAutoApprove(admin.token);
    net.answer = { answer: { recommendation: 'REVIEW' } };
    const id = await submittedProduct(await approvedSeller());
    await reviews.processDueReviews(); // completes after enablement, blocked (NOT_RECOMMENDED)
    expect((await rowsFor(id))[0].autoApproval).toMatchObject({ outcome: 'BLOCKED', blockers: ['NOT_RECOMMENDED'] });
    for (let sweep = 0; sweep < 3; sweep += 1) {
      expect(await reviews.reconcilePendingReviews()).toMatchObject({ fresh: 0, queued: 0, current: 1 });
    }
    expect(await rowsFor(id)).toHaveLength(1);
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('auto-approval not actually possible (the setting off, or the deployment switch off): no fresh review', async () => {
    const admin = await adminSession();
    const { id } = await reviewedBeforeEnabling(await approvedSeller());
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ fresh: 0 }); // setting off
    await enableAutoApprove(admin.token);
    ai.autoAllowed = false; // deployment switch off
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ fresh: 0 });
    expect(await rowsFor(id)).toHaveLength(1);
  });

  it('a stale fresh review cannot approve: the seller resubmits while it runs — it writes nothing; the newest submission decides', async () => {
    const admin = await adminSession();
    const vendor = await approvedSeller();
    const { id } = await reviewedBeforeEnabling(vendor);
    await enableAutoApprove(admin.token);
    await reviews.reconcilePendingReviews();
    const gate = holdGemini();
    const sweep = reviews.processDueReviews({ limit: 1 }); // the fresh review is in flight
    await gate.arrived;
    expect((await authed(vendor.token).patch(`${VP}/${id}/status`).send({ status: 'DRAFT' })).status).toBe(200);
    await Product.updateOne({ _id: id }, { $set: { shortDescription: 'Edited and resubmitted.' } });
    expect((await authed(vendor.token).post(`${VP}/${id}/submit`).send({})).status).toBe(200);
    gate.release();
    await sweep;

    const rows = await rowsFor(id);
    expect(rows[1]).toMatchObject({ status: 'SUPERSEDED', recommendation: null, autoApproval: null });
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(0);
    expect(rows[2]).toMatchObject({ trigger: 'SUBMISSION', status: 'QUEUED' });
    await reviews.processDueReviews();
    expect(await statusOf(id)).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(1);
  });

  it('off and on again opens a new window: at most one more fresh review', async () => {
    const admin = await adminSession();
    const { id } = await reviewedBeforeEnabling(await approvedSeller());
    await enableAutoApprove(admin.token);
    net.answer = { answer: { recommendation: 'REVIEW' } }; // the fresh one does not qualify either
    await reviews.reconcilePendingReviews();
    await reviews.processDueReviews();
    expect(await rowsFor(id)).toHaveLength(2);
    expect((await authed(admin.token).patch(SETTINGS).send({ aiAutoApprove: { enabled: false } })).status).toBe(200);
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ fresh: 0 });
    await enableAutoApprove(admin.token);
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ fresh: 1 });
    expect(await reviews.reconcilePendingReviews()).toMatchObject({ fresh: 0 });
    expect(await rowsFor(id)).toHaveLength(3);
  });

  it('manual Approve, Reject and Request changes still work alongside it', async () => {
    const admin = await adminSession();
    const vendor = await approvedSeller();
    net.answer = { answer: { recommendation: 'REVIEW' } };
    const ids = [await submittedProduct(vendor), await submittedProduct(vendor), await submittedProduct(vendor)];
    await reviews.processDueReviews();
    await enableAutoApprove(admin.token);
    await reviews.reconcilePendingReviews();
    await reviews.processDueReviews();
    for (const id of ids) expect(await statusOf(id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    expect((await authed(admin.token).post(`${ADMIN}/${ids[0]}/review`).send({ decision: 'APPROVED' })).status).toBe(200);
    expect((await authed(admin.token).post(`${ADMIN}/${ids[1]}/review`).send({ decision: 'REJECTED', reviewNote: 'No.' })).status).toBe(200);
    expect((await authed(admin.token).post(`${ADMIN}/${ids[2]}/review`).send({ decision: 'CHANGES_REQUIRED', reviewNote: 'Fix.' })).status).toBe(200);
    expect([await statusOf(ids[0]), await statusOf(ids[1]), await statusOf(ids[2])]).toEqual([
      PRODUCT_STATUS.PUBLISHED,
      PRODUCT_STATUS.REJECTED,
      PRODUCT_STATUS.DRAFT,
    ]);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_AUTO_APPROVED })).toBe(0);
  });
});
