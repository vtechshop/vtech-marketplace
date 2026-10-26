import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  SELLER PRODUCT AI REVIEW — Phase 1: the queue, the worker, the admin view
 * ==========================================================================
 *
 * The real submit endpoint, admin endpoints, models, audit log and worker.
 * Only the AI settings are varied (through the frozen config, as the scheduler
 * suite varies its intervals), and only the mock or test reviewers are used:
 * no request leaves the process — `fetch` is watched and must never be called.
 *
 * What must hold above all: a review is ADVICE. Whatever it recommends, the
 * product stays exactly where the seller's submission put it until an
 * administrator decides.
 */

const ai = vi.hoisted(() => ({
  provider: 'mock',
  key: undefined,
  daily: 500,
  perSeller: 50,
  maxImages: 4,
  timeoutMs: 20_000,
}));

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    default: {
      ...actual.default,
      get AI_REVIEW_PROVIDER() {
        return ai.provider;
      },
      get GEMINI_API_KEY() {
        return ai.key;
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
const { default: AuditLog, AUDIT_ACTIONS } = await import('../../src/models/AuditLog.js');
const { default: categoryService } = await import('../../src/services/category.service.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { SELLER_STATUS, PRODUCT_STATUS } = await import('../../src/constants/status.js');
const { toMinor } = await import('../../src/utils/money.js');
const reviews = await import('../../src/services/productAiReview.service.js');
const { mockProvider } = await import('../../src/services/aiReview/providers.js');
const { AI_REVIEW_PROMPT_VERSION } = await import('../../src/constants/aiReview.js');

const VP = '/api/v1/vendor/products';
const ADMIN = '/api/v1/admin/products';
const DESCRIPTION = 'A durable kettle for daily use, with a secret phrase: zebra-quartz-1729.';

let category;
let fetchSpy;
let unstubbedRequests;

beforeEach(async () => {
  Object.assign(ai, { provider: 'mock', key: undefined, daily: 500, perSeller: 50, maxImages: 4, timeoutMs: 20_000 });
  category = await categoryService.createCategory({ name: `AI Category ${Math.random()}` });
  // No test may reach a real network. `fetch` refuses unless a test installs a stub.
  unstubbedRequests = 0;
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    unstubbedRequests += 1;
    throw new Error('network access is disabled in tests');
  });
});

afterEach(() => {
  vi.useRealTimers();
  expect(unstubbedRequests).toBe(0);
  fetchSpy.mockRestore();
});

/* ------------------------------------------------------------------ helpers */

async function approvedSeller() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.VENDOR } });
  const seller = await SellerProfile.create({
    user: session.user.id,
    businessName: `AI Seller ${Date.now().toString(36)}${Math.round(performance.now())}`,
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

async function draft(token, { images = 1 } = {}) {
  const res = await authed(token)
    .post(VP)
    .send({
      name: 'Stainless Steel Kettle',
      sku: `AIK-${Math.round(performance.now() * 1000)}${Math.floor(Math.random() * 1000)}`,
      brand: 'Prestige',
      category: category.id,
      description: DESCRIPTION,
      channels: ['B2C'],
      b2c: { mrp: toMinor('500.00'), retailPrice: toMinor('400.00'), offerPrice: toMinor('350.00'), taxRateBasisPoints: 1800 },
    });
  if (res.status !== 201) throw new Error(`create failed: ${JSON.stringify(res.body)}`);
  const id = res.body.data.product.id;
  // Media is a submission requirement; added directly, as the product suite does (no storage in tests).
  for (let index = 0; index < images; index += 1) {
    await Product.updateOne({ _id: id }, { $push: { media: { url: `https://cdn.test/${id}-${index}.jpg`, publicId: `products/${id}-${index}`, kind: 'IMAGE' } } });
  }
  return id;
}

const submit = (token, id) => authed(token).post(`${VP}/${id}/submit`).send({});

async function submittedProduct(vendor, options) {
  const id = await draft(vendor.token, options);
  const res = await submit(vendor.token, id);
  expect(res.status).toBe(200);
  return id;
}

/** Everything about a product that a review must never touch. */
const productState = async (id) => {
  const product = await Product.findById(id).lean();
  return { status: product.status, publishedAt: product.publishedAt ?? null };
};

const reviewer = (outcome) => ({ name: 'test', review: vi.fn(async () => outcome) });
const unavailable = () => reviewer({ ok: false, code: 'PROVIDER_NOT_AVAILABLE', retryable: false });
const result = (overrides = {}) => ({
  ok: true,
  model: 'test-model',
  imagesReviewed: 1,
  imagesSkipped: 0,
  result: { recommendation: 'REVIEW', confidence: 0.6, reasons: [{ code: 'CHECK', message: 'Check the photos.', field: 'media' }], flags: [], ...overrides },
});

/* ========================================================================== */

describe('queueing on a seller’s submission', () => {
  it('with a reviewer configured, submitting queues exactly one review — and the response is unchanged', async () => {
    const vendor = await approvedSeller();
    const id = await draft(vendor.token);

    const res = await submit(vendor.token, id);

    expect(res.status).toBe(200);
    expect(res.body.data.product.status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    expect(JSON.stringify(res.body)).not.toMatch(/aiReview/i);

    const queued = await ProductAiReview.find({ product: id }).lean();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      status: 'QUEUED',
      seller: vendor.seller._id,
      provider: 'mock',
      promptVersion: AI_REVIEW_PROMPT_VERSION,
      attempts: 0,
      recommendation: null,
    });
    expect(queued[0].submissionKey).toMatch(/^[0-9a-f]{64}$/);

    // The submission's own audit entry is still written, and the queueing has its own.
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_SUBMITTED, resourceId: id })).toBe(1);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_REVIEW_QUEUED, resourceId: queued[0]._id })).toBe(1);
  });

  it('with reviews off, submitting is exactly as before: nothing is queued', async () => {
    ai.provider = 'off';
    const vendor = await approvedSeller();
    const id = await draft(vendor.token);

    const res = await submit(vendor.token, id);

    expect(res.status).toBe(200);
    expect(res.body.data.product.status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    expect(await ProductAiReview.countDocuments({ product: id })).toBe(0);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_SUBMITTED, resourceId: id })).toBe(1);
    expect(await reviews.processDueReviews()).toMatchObject({ disabled: true, claimed: 0 });
  });

  it('a review that cannot be queued never fails the submission', async () => {
    const vendor = await approvedSeller();
    const id = await draft(vendor.token);
    const create = vi.spyOn(ProductAiReview, 'create').mockRejectedValueOnce(new Error('write refused'));
    try {
      const res = await submit(vendor.token, id);
      expect(res.status).toBe(200);
      expect(res.body.data.product.status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    } finally {
      create.mockRestore();
    }
    expect((await Product.findById(id)).status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    expect(await ProductAiReview.countDocuments({ product: id })).toBe(0);
  });

  it('asking again for the same submission finds the same review — never a second one', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    const first = await ProductAiReview.findOne({ product: id });

    const again = await Promise.all([reviews.enqueueReview(id), reviews.enqueueReview(id), reviews.enqueueReview(id)]);

    for (const review of again) expect(String(review._id)).toBe(String(first._id));
    expect(await ProductAiReview.countDocuments({ product: id })).toBe(1);
  });

  it('a resubmission supersedes the earlier submission’s open review', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    const first = await ProductAiReview.findOne({ product: id });

    expect((await authed(vendor.token).patch(`${VP}/${id}/status`).send({ status: 'DRAFT' })).status).toBe(200);
    expect((await submit(vendor.token, id)).status).toBe(200);

    const all = await ProductAiReview.find({ product: id }).sort({ requestedAt: 1 }).lean();
    expect(all).toHaveLength(2);
    expect(String(all[0]._id)).toBe(String(first._id));
    expect(all[0].status).toBe('SUPERSEDED');
    expect(all[1].status).toBe('QUEUED');
    expect(all[1].submissionKey).not.toBe(all[0].submissionKey);
  });

  it('the submission key is the product’s content — and no seller detail', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    const product = await Product.findById(id);

    expect(reviews.submissionKeyFor(product)).toBe(reviews.submissionKeyFor(product.toObject()));
    expect(reviews.submissionKeyFor({ ...product.toObject(), description: 'changed' })).not.toBe(reviews.submissionKeyFor(product));
    // A seller's details are not part of the content: changing them changes nothing.
    await SellerProfile.updateOne({ _id: vendor.seller._id }, { $set: { businessEmail: 'other@seller.example' } });
    expect(reviews.submissionKeyFor(await Product.findById(id))).toBe(reviews.submissionKeyFor(product));

    const input = JSON.stringify(reviews.reviewInputFor(product));
    for (const secret of ['owner-private@seller.example', '99999 00000', '27AAPFU0939F1ZV', 'AAPFU0939F', vendor.seller.businessName]) {
      expect(input).not.toContain(secret);
    }
  });
});

describe('the worker', () => {
  it('completes a review with the mock reviewer — and leaves the product exactly where it was', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });
    const before = await productState(id);

    const counts = await reviews.processDueReviews({ provider: mockProvider });

    expect(counts).toMatchObject({ claimed: 1, completed: 1 });
    const done = await ProductAiReview.findOne({ product: id }).lean();
    expect(done).toMatchObject({
      status: 'COMPLETED',
      recommendation: 'APPROVE',
      confidence: 0.9,
      // Image review is off: the server sent no image, so none counts as reviewed —
      // whatever a provider says — and the review says so.
      imagesReviewed: 0,
      imagesSkipped: 2,
      imageReview: { status: 'NOT_CHECKED', notCheckedCode: 'IMAGE_REVIEW_DISABLED', eligible: 2, checked: 0 },
      flags: ['IMAGES_NOT_CHECKED'],
      model: 'mock-reviewer',
      attempts: 1,
      lastErrorCode: null,
      leaseUntil: null,
    });
    expect(done.completedAt).toBeInstanceOf(Date);
    expect(done.latencyMs).toBeGreaterThanOrEqual(0);
    expect(await productState(id)).toEqual(before);
  });

  it('APPROVE, REVIEW or REJECT: the product stays PENDING_REVIEW, unpublished, with no decision recorded', async () => {
    for (const recommendation of ['APPROVE', 'REVIEW', 'REJECT']) {
      const vendor = await approvedSeller();
      const id = await submittedProduct(vendor);

      await reviews.processDueReviews({ provider: reviewer(result({ recommendation, confidence: 0.99 })) });

      expect((await ProductAiReview.findOne({ product: id })).recommendation).toBe(recommendation);
      expect(await productState(id)).toEqual({ status: PRODUCT_STATUS.PENDING_REVIEW, publishedAt: null });
      for (const action of [AUDIT_ACTIONS.PRODUCT_APPROVED, AUDIT_ACTIONS.PRODUCT_PUBLISHED, AUDIT_ACTIONS.PRODUCT_REJECTED]) {
        expect(await AuditLog.countDocuments({ action, resourceId: id })).toBe(0);
      }
    }
  });

  it('a lease means two workers never review the same submission twice', async () => {
    const vendor = await approvedSeller();
    await submittedProduct(vendor);
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const slow = { name: 'slow', review: vi.fn(async () => {
      await gate;
      return result();
    }) };

    const first = reviews.processDueReviews({ provider: slow });
    const second = reviews.processDueReviews({ provider: slow });
    await vi.waitFor(() => expect(slow.review).toHaveBeenCalledTimes(1));
    release();
    const counts = await Promise.all([first, second]);

    expect(slow.review).toHaveBeenCalledTimes(1);
    expect(counts.reduce((sum, count) => sum + count.claimed, 0)).toBe(1);
  });

  it('a review whose worker vanished is picked up again once its lease runs out', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    await ProductAiReview.updateOne(
      { product: id },
      { $set: { status: 'PROCESSING', leaseUntil: new Date(Date.now() - 1000), leaseOwner: 'gone', attempts: 1 } },
    );

    expect(await reviews.processDueReviews({ provider: mockProvider })).toMatchObject({ claimed: 1, completed: 1 });
    expect((await ProductAiReview.findOne({ product: id })).attempts).toBe(2);
  });

  it('a retryable failure waits 1, then 5 minutes, and gives up after the third attempt', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    const down = reviewer({ ok: false, code: 'PROVIDER_UNAVAILABLE', retryable: true });
    // Only Date is faked: time moves when the test moves it, and an attempt takes no simulated time.
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = new Date();

    expect(await reviews.processDueReviews({ provider: down, now: t0 })).toMatchObject({ claimed: 1, retried: 1 });
    let review = await ProductAiReview.findOne({ product: id });
    expect(review).toMatchObject({ status: 'QUEUED', attempts: 1, lastErrorCode: 'PROVIDER_UNAVAILABLE' });
    expect(review.nextAttemptAt.getTime()).toBe(t0.getTime() + 60_000);

    // Not yet due.
    expect(await reviews.processDueReviews({ provider: down, now: new Date(t0.getTime() + 59_000) })).toMatchObject({ claimed: 0 });

    const t1 = new Date(t0.getTime() + 60_000);
    await reviews.processDueReviews({ provider: down, now: t1 });
    review = await ProductAiReview.findOne({ product: id });
    expect(review).toMatchObject({ status: 'QUEUED', attempts: 2 });
    expect(review.nextAttemptAt.getTime()).toBe(t1.getTime() + 5 * 60_000);

    await reviews.processDueReviews({ provider: down, now: new Date(t1.getTime() + 5 * 60_000) });
    review = await ProductAiReview.findOne({ product: id });
    expect(review).toMatchObject({ status: 'FAILED', attempts: 3, lastErrorCode: 'PROVIDER_UNAVAILABLE' });
    expect(down.review).toHaveBeenCalledTimes(3);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRODUCT_AI_REVIEW_FAILED, resourceId: review._id })).toBe(1);

    // Given up: nothing more is attempted.
    expect(await reviews.processDueReviews({ provider: down, now: new Date(t1.getTime() + 60 * 60_000) })).toMatchObject({ claimed: 0 });
    expect(await productState(id)).toEqual({ status: PRODUCT_STATUS.PENDING_REVIEW, publishedAt: null });
  });

  it('a slow attempt waits its full backoff from when it ENDED — never already due when it finishes', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);

    // A provider that takes 60 seconds and then fails. Time is simulated: only Date is
    // faked, and the provider moves it on itself — nothing actually waits a minute.
    vi.useFakeTimers({ toFake: ['Date'] });
    const T0 = Date.now();
    const slow = {
      name: 'slow',
      review: vi.fn(async () => {
        vi.setSystemTime(Date.now() + 60_000);
        return { ok: false, code: 'TIMEOUT', retryable: true };
      }),
    };

    // Attempt 1: starts at T0, ends at T0 + 60s.
    expect(await reviews.processDueReviews({ provider: slow })).toMatchObject({ claimed: 1, retried: 1 });
    let review = await ProductAiReview.findOne({ product: id }).lean();
    expect(review).toMatchObject({ status: 'QUEUED', attempts: 1, lastErrorCode: 'TIMEOUT' });
    expect(review.lastAttemptAt.getTime()).toBe(T0);
    expect(review.latencyMs).toBe(60_000);
    // 1 minute from when it ENDED (T0 + 60s) — not from when it began, which would be due right now.
    expect(review.nextAttemptAt.getTime()).toBe(T0 + 60_000 + 60_000);
    expect(review.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

    // The moment it finished, and 59 seconds after: not due. Before the fix it was due at once.
    expect(await reviews.processDueReviews({ provider: slow })).toMatchObject({ claimed: 0 });
    vi.setSystemTime(T0 + 60_000 + 59_000);
    expect(await reviews.processDueReviews({ provider: slow })).toMatchObject({ claimed: 0 });
    expect(slow.review).toHaveBeenCalledTimes(1);

    // Attempt 2: due at T0 + 120s, ends at T0 + 180s; then 5 minutes from that end.
    vi.setSystemTime(T0 + 120_000);
    expect(await reviews.processDueReviews({ provider: slow })).toMatchObject({ claimed: 1, retried: 1 });
    review = await ProductAiReview.findOne({ product: id }).lean();
    expect(review).toMatchObject({ status: 'QUEUED', attempts: 2 });
    expect(review.lastAttemptAt.getTime()).toBe(T0 + 120_000);
    expect(review.nextAttemptAt.getTime()).toBe(T0 + 180_000 + 5 * 60_000);
    expect(await reviews.processDueReviews({ provider: slow })).toMatchObject({ claimed: 0 });

    // Attempt 3: the last allowed. It fails for good, at its own end time.
    vi.setSystemTime(T0 + 180_000 + 5 * 60_000);
    expect(await reviews.processDueReviews({ provider: slow })).toMatchObject({ claimed: 1, failed: 1 });
    review = await ProductAiReview.findOne({ product: id }).lean();
    expect(review).toMatchObject({ status: 'FAILED', attempts: 3, lastErrorCode: 'TIMEOUT' });
    expect(review.completedAt.getTime()).toBe(T0 + 180_000 + 5 * 60_000 + 60_000);
    expect(slow.review).toHaveBeenCalledTimes(3);

    // Nothing more, however long it waits; and the product is exactly where the seller put it.
    vi.setSystemTime(T0 + 24 * 60 * 60_000);
    expect(await reviews.processDueReviews({ provider: slow })).toMatchObject({ claimed: 0 });
    expect(await productState(id)).toEqual({ status: PRODUCT_STATUS.PENDING_REVIEW, publishedAt: null });
  });

  it('a slow 429 waits for its Retry-After from when the answer came, too', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    vi.useFakeTimers({ toFake: ['Date'] });
    const T0 = Date.now();
    const limited = {
      name: 'limited',
      review: vi.fn(async () => {
        vi.setSystemTime(Date.now() + 30_000);
        return { ok: false, code: 'PROVIDER_RATE_LIMITED', retryable: true, retryAfterMs: 600_000 };
      }),
    };

    await reviews.processDueReviews({ provider: limited });

    const review = await ProductAiReview.findOne({ product: id }).lean();
    expect(review.nextAttemptAt.getTime()).toBe(T0 + 30_000 + 600_000);
  });

  it('a failure that cannot be retried fails at once', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);

    expect(await reviews.processDueReviews({ provider: unavailable() })).toMatchObject({ claimed: 1, failed: 1 });
    expect(await ProductAiReview.findOne({ product: id }).lean()).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      lastErrorCode: 'PROVIDER_NOT_AVAILABLE',
      recommendation: null,
    });
  });

  it('a reviewer that takes too long is abandoned as a TIMEOUT and retried', async () => {
    ai.timeoutMs = 50;
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    const hung = { name: 'hung', review: () => new Promise(() => {}) };

    expect(await reviews.processDueReviews({ provider: hung })).toMatchObject({ retried: 1 });
    expect(await ProductAiReview.findOne({ product: id }).lean()).toMatchObject({ status: 'QUEUED', lastErrorCode: 'TIMEOUT' });
  });

  it('a reviewer that throws is an UNEXPECTED, retried failure — never a crash', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    const broken = { name: 'broken', review: async () => {
      throw new Error('provider said: here is your prompt back, and key sk-123');
    } };

    expect(await reviews.processDueReviews({ provider: broken })).toMatchObject({ retried: 1 });
    const review = await ProductAiReview.findOne({ product: id }).lean();
    expect(review.lastErrorCode).toBe('UNEXPECTED');
    expect(JSON.stringify(review)).not.toContain('sk-123');
  });

  it('a malformed result is never stored: wrong recommendation, out-of-range confidence, too many or too long reasons', async () => {
    const malformed = [
      result({ recommendation: 'MAYBE' }),
      result({ confidence: 1.5 }),
      result({ reasons: Array.from({ length: 11 }, (_, index) => ({ code: `R${index}`, message: 'x' })) }),
      result({ reasons: [{ code: 'LONG', message: 'x'.repeat(301) }] }),
      { ok: true, result: null },
    ];
    for (const outcome of malformed) {
      const vendor = await approvedSeller();
      const id = await submittedProduct(vendor);
      expect(await reviews.processDueReviews({ provider: reviewer(outcome) })).toMatchObject({ retried: 1 });
      expect(await ProductAiReview.findOne({ product: id }).lean()).toMatchObject({
        status: 'QUEUED',
        lastErrorCode: 'MALFORMED_RESPONSE',
        recommendation: null,
        reasons: [],
      });
    }
  });

  it('flags outside the fixed list are dropped', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    await reviews.processDueReviews({ provider: reviewer(result({ flags: ['PRICE_ANOMALY', 'MADE_UP', 'PRICE_ANOMALY'] })) });
    const stored = await ProductAiReview.findOne({ product: id });
    expect(stored.textFlags).toEqual(['PRICE_ANOMALY']);
    // Images were not checked (image review is off), and the flags say so.
    expect(stored.flags).toEqual(['PRICE_ANOMALY', 'IMAGES_NOT_CHECKED']);
  });

  it('the daily budget: over it, work waits QUEUED rather than failing', async () => {
    ai.daily = 1;
    const vendor = await approvedSeller();
    const first = await submittedProduct(vendor);
    const second = await submittedProduct(vendor);

    const counts = await reviews.processDueReviews({ provider: mockProvider });

    expect(counts).toMatchObject({ claimed: 1, completed: 1, budgetExhausted: true });
    const states = (await ProductAiReview.find({ product: { $in: [first, second] } }).lean()).map((review) => review.status).sort();
    expect(states).toEqual(['COMPLETED', 'QUEUED']);
  });

  it('the per-seller budget: one busy seller does not hold up another', async () => {
    ai.perSeller = 1;
    const busy = await approvedSeller();
    const other = await approvedSeller();
    const busyFirst = await submittedProduct(busy);
    const busySecond = await submittedProduct(busy);
    const otherOne = await submittedProduct(other);

    await reviews.processDueReviews({ provider: mockProvider });

    const statusOf = async (id) => (await ProductAiReview.findOne({ product: id })).status;
    expect([await statusOf(busyFirst), await statusOf(busySecond)].sort()).toEqual(['COMPLETED', 'QUEUED']);
    expect(await statusOf(otherOne)).toBe('COMPLETED');
  });

  it('a product no longer awaiting review is skipped; one whose content changed is superseded', async () => {
    const vendor = await approvedSeller();
    const withdrawn = await submittedProduct(vendor);
    await Product.updateOne({ _id: withdrawn }, { $set: { status: PRODUCT_STATUS.DRAFT } });
    const edited = await submittedProduct(vendor);
    await Product.updateOne({ _id: edited }, { $set: { description: 'Changed after submission.' } });

    const provider = reviewer(result());
    await reviews.processDueReviews({ provider });

    expect(await ProductAiReview.findOne({ product: withdrawn }).lean()).toMatchObject({ status: 'SKIPPED', lastErrorCode: 'PRODUCT_NOT_PENDING' });
    expect(await ProductAiReview.findOne({ product: edited }).lean()).toMatchObject({ status: 'SUPERSEDED', lastErrorCode: 'CONTENT_CHANGED' });
    expect(provider.review).not.toHaveBeenCalled();
    expect((await Product.findById(withdrawn)).status).toBe(PRODUCT_STATUS.DRAFT);
  });

  it('a reviewer is shown the product’s content only — never the seller', async () => {
    const vendor = await approvedSeller();
    await submittedProduct(vendor, { images: 6 });
    ai.maxImages = 4;
    const provider = reviewer(result());

    await reviews.processDueReviews({ provider });

    const [input] = provider.review.mock.calls[0];
    expect(Object.keys(input).sort()).toEqual(['brand', 'categoryName', 'description', 'features', 'imageIds', 'maxImages', 'name', 'shortDescription', 'specifications']);
    expect(input.categoryName).toBe(category.name);
    expect(input.maxImages).toBe(4);
    const sent = JSON.stringify(input);
    for (const secret of ['owner-private@seller.example', '27AAPFU0939F1ZV', 'AAPFU0939F', vendor.seller.businessName, String(vendor.seller._id)]) {
      expect(sent).not.toContain(secret);
    }
  });
});

describe('the admin view', () => {
  it('the product endpoint carries the latest review — and only for administrators', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    const token = await adminToken();

    const queued = await authed(token).get(`${ADMIN}/${id}`);
    expect(queued.status).toBe(200);
    expect(queued.body.data.aiReview).toMatchObject({ status: 'QUEUED', recommendation: null });

    await reviews.processDueReviews({ provider: reviewer(result({ recommendation: 'REJECT', confidence: 0.8 })) });
    const done = await authed(token).get(`${ADMIN}/${id}`);
    expect(done.body.data.aiReview).toMatchObject({
      status: 'COMPLETED',
      recommendation: 'REJECT',
      confidence: 0.8,
      reasons: [{ code: 'CHECK', message: 'Check the photos.', field: 'media' }],
      flags: ['IMAGES_NOT_CHECKED'],
      textFlags: [],
      imagesReviewed: 0,
      imageReview: { status: 'NOT_CHECKED', notCheckedCode: 'IMAGE_REVIEW_DISABLED', eligible: 1, checked: 0, images: [] },
      provider: 'mock',
      model: 'test-model',
      promptVersion: AI_REVIEW_PROMPT_VERSION,
    });
    expect(Object.keys(done.body.data.aiReview)).not.toContain('submissionKey');
    expect(Object.keys(done.body.data.aiReview)).not.toContain('leaseOwner');
    // The decision is still the administrator's to make.
    expect(done.body.data.product.status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('no review yet (reviews off): the field is there, and null', async () => {
    ai.provider = 'off';
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    const res = await authed(await adminToken()).get(`${ADMIN}/${id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.aiReview).toBeNull();
  });

  it('the pending queue carries each product’s review status and recommendation', async () => {
    const vendor = await approvedSeller();
    const reviewed = await submittedProduct(vendor);
    await reviews.processDueReviews({ provider: mockProvider });
    const waiting = await submittedProduct(vendor);
    ai.provider = 'off';
    const none = await submittedProduct(vendor);

    const res = await authed(await adminToken()).get(`${ADMIN}/pending`).query({ limit: 100 });
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.data.map((item) => [item.id, item.aiReview]));
    expect(byId[reviewed]).toEqual({ status: 'COMPLETED', recommendation: 'APPROVE', imageStatus: 'NOT_CHECKED' });
    expect(byId[waiting]).toEqual({ status: 'QUEUED', recommendation: null, imageStatus: 'NOT_CHECKED' });
    expect(byId[none]).toBeNull();
  });

  it('sellers, customers and signed-out callers never see a review', async () => {
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    await reviews.processDueReviews({ provider: mockProvider });
    const customer = await registerAndLogin();

    // The seller's own product endpoints carry no review.
    for (const path of [`${VP}/${id}`, VP]) {
      const res = await authed(vendor.token).get(path);
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(/aiReview|recommendation|MOCK_REVIEW/);
    }
    // The admin endpoints refuse them.
    for (const token of [vendor.token, customer.token]) {
      expect((await authed(token).get(`${ADMIN}/${id}`)).status).toBe(403);
      expect((await authed(token).get(`${ADMIN}/pending`)).status).toBe(403);
    }
    expect((await api().get(`${ADMIN}/${id}`)).status).toBe(401);
    expect((await api().get(`${ADMIN}/pending`)).status).toBe(401);
  });
});

describe('the audit trail', () => {
  it('records queued, completed and failed — with no product text, prompt, seller detail or key', async () => {
    ai.key = 'a-test-gemini-key-that-must-never-appear';
    const vendor = await approvedSeller();
    const good = await submittedProduct(vendor);
    await reviews.processDueReviews({ provider: mockProvider });
    const bad = await submittedProduct(vendor);
    await reviews.processDueReviews({ provider: unavailable() });

    const entries = await AuditLog.find({
      action: { $in: [AUDIT_ACTIONS.PRODUCT_AI_REVIEW_QUEUED, AUDIT_ACTIONS.PRODUCT_AI_REVIEW_COMPLETED, AUDIT_ACTIONS.PRODUCT_AI_REVIEW_FAILED] },
    }).lean();
    const actions = entries.map((entry) => entry.action);
    expect(actions.filter((action) => action === AUDIT_ACTIONS.PRODUCT_AI_REVIEW_QUEUED)).toHaveLength(2);
    expect(actions).toContain(AUDIT_ACTIONS.PRODUCT_AI_REVIEW_COMPLETED);
    expect(actions).toContain(AUDIT_ACTIONS.PRODUCT_AI_REVIEW_FAILED);

    const completed = entries.find((entry) => entry.action === AUDIT_ACTIONS.PRODUCT_AI_REVIEW_COMPLETED);
    expect(completed.after).toMatchObject({ product: good, recommendation: 'APPROVE', reasonCodes: ['MOCK_REVIEW'] });
    const failed = entries.find((entry) => entry.action === AUDIT_ACTIONS.PRODUCT_AI_REVIEW_FAILED);
    expect(failed.after).toMatchObject({ product: bad, lastErrorCode: 'PROVIDER_NOT_AVAILABLE' });

    const text = JSON.stringify(entries);
    for (const secret of ['zebra-quartz-1729', 'Stainless Steel Kettle', 'Placeholder review', 'owner-private@seller.example', 'AAPFU0939F', ai.key]) {
      expect(text).not.toContain(secret);
    }
  });

  it('the key never appears in any response', async () => {
    ai.key = 'a-test-gemini-key-that-must-never-appear';
    const vendor = await approvedSeller();
    const id = await draft(vendor.token);
    const token = await adminToken();
    const responses = [
      await submit(vendor.token, id),
      await authed(token).get(`${ADMIN}/${id}`),
      await authed(token).get(`${ADMIN}/pending`),
      await api().get('/api/v1/health'),
    ];
    for (const res of responses) expect(JSON.stringify(res.body)).not.toContain(ai.key);
  });
});

describe('Gemini through the worker (Phase 2, fetch stubbed)', () => {
  const KEY = 'a-test-gemini-key-that-must-never-appear';
  const geminiAnswer = (overrides = {}) => ({
    candidates: [
      {
        finishReason: 'STOP',
        content: {
          parts: [
            {
              text: JSON.stringify({
                recommendation: 'REVIEW',
                confidence: 0.65,
                reasons: [{ code: 'VERIFY_CLAIMS', message: 'Check the durability claim.', field: 'description' }],
                flags: [],
                ...overrides,
              }),
            },
          ],
        },
      },
    ],
  });
  const reply = (status, body, headers = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
  const geminiCalls = () =>
    fetchSpy.mock.calls.filter(([url]) => String(url).startsWith('https://generativelanguage.googleapis.com/'));

  beforeEach(() => {
    ai.provider = 'gemini';
    ai.key = KEY;
  });

  it('a submitted product is reviewed by gemini-3.6-flash and the advice stored — the product untouched', async () => {
    fetchSpy.mockImplementation(async () => reply(200, geminiAnswer()));
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor, { images: 2 });

    expect(await reviews.processDueReviews()).toMatchObject({ claimed: 1, completed: 1 });

    expect(geminiCalls()).toHaveLength(1);
    const [url, init] = geminiCalls()[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent');
    expect(init.headers['x-goog-api-key']).toBe(KEY);

    const sent = init.body;
    expect(sent).toContain('Stainless Steel Kettle');
    expect(sent).toContain(category.name);
    for (const secret of [
      vendor.seller.businessName,
      'owner-private@seller.example',
      '99999 00000',
      '27AAPFU0939F1ZV',
      'AAPFU0939F',
      vendor.email,
      String(vendor.seller._id),
      id,
      'https://cdn.test/',
      `products/${id}-0`,
      KEY,
    ]) {
      expect(sent).not.toContain(secret);
    }

    const stored = await ProductAiReview.findOne({ product: id }).lean();
    expect(stored).toMatchObject({
      status: 'COMPLETED',
      provider: 'gemini',
      model: 'gemini-3.6-flash',
      promptVersion: AI_REVIEW_PROMPT_VERSION,
      recommendation: 'REVIEW',
      confidence: 0.65,
      imagesReviewed: 0,
      imagesSkipped: 2,
    });
    expect(JSON.stringify(stored)).not.toContain(KEY);
    expect(await productState(id)).toEqual({ status: PRODUCT_STATUS.PENDING_REVIEW, publishedAt: null });

    const admin = await authed(await adminToken()).get(`${ADMIN}/${id}`);
    expect(admin.body.data.aiReview).toMatchObject({ status: 'COMPLETED', recommendation: 'REVIEW', provider: 'gemini' });
    expect(JSON.stringify(admin.body)).not.toContain(KEY);
  });

  it('whatever Gemini recommends, only the administrator’s decision moves the product', async () => {
    for (const recommendation of ['APPROVE', 'REJECT']) {
      fetchSpy.mockImplementation(async () => reply(200, geminiAnswer({ recommendation, confidence: 1 })));
      const vendor = await approvedSeller();
      const id = await submittedProduct(vendor);

      await reviews.processDueReviews();

      expect((await ProductAiReview.findOne({ product: id })).recommendation).toBe(recommendation);
      expect(await productState(id)).toEqual({ status: PRODUCT_STATUS.PENDING_REVIEW, publishedAt: null });
      for (const action of [AUDIT_ACTIONS.PRODUCT_APPROVED, AUDIT_ACTIONS.PRODUCT_PUBLISHED, AUDIT_ACTIONS.PRODUCT_REJECTED]) {
        expect(await AuditLog.countDocuments({ action, resourceId: id })).toBe(0);
      }
    }

    // The existing review endpoint is still the way — and still works.
    fetchSpy.mockImplementation(async () => reply(200, geminiAnswer({ recommendation: 'REJECT', confidence: 1 })));
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    await reviews.processDueReviews();
    const decided = await authed(await adminToken()).post(`${ADMIN}/${id}/review`).send({ decision: 'APPROVED' });
    expect(decided.status).toBe(200);
    expect((await Product.findById(id)).status).toBe(PRODUCT_STATUS.PUBLISHED);
  });

  it('a 5xx: one request per attempt, and the worker’s own backoff decides when to try again', async () => {
    fetchSpy.mockImplementation(async () => reply(503, { error: { message: 'overloaded' } }));
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    // Only Date is faked: time moves when the test moves it, and an attempt takes no simulated time.
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = new Date();

    await reviews.processDueReviews({ now: t0 });
    expect(geminiCalls()).toHaveLength(1);
    let review = await ProductAiReview.findOne({ product: id }).lean();
    expect(review).toMatchObject({ status: 'QUEUED', attempts: 1, lastErrorCode: 'PROVIDER_UNAVAILABLE' });
    expect(review.nextAttemptAt.getTime()).toBe(t0.getTime() + 60_000);

    await reviews.processDueReviews({ now: new Date(t0.getTime() + 60_000) });
    await reviews.processDueReviews({ now: new Date(t0.getTime() + 6 * 60_000) });
    expect(geminiCalls()).toHaveLength(3);
    review = await ProductAiReview.findOne({ product: id }).lean();
    expect(review).toMatchObject({ status: 'FAILED', attempts: 3, lastErrorCode: 'PROVIDER_UNAVAILABLE', recommendation: null });
    expect(JSON.stringify(review)).not.toContain('overloaded');
    expect(await productState(id)).toEqual({ status: PRODUCT_STATUS.PENDING_REVIEW, publishedAt: null });
  });

  it('a 429 waits at least as long as its Retry-After', async () => {
    fetchSpy.mockImplementation(async () => reply(429, {}, { 'retry-after': '600' }));
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);
    // Only Date is faked: time moves when the test moves it, and an attempt takes no simulated time.
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = new Date();

    await reviews.processDueReviews({ now: t0 });

    const review = await ProductAiReview.findOne({ product: id }).lean();
    expect(review).toMatchObject({ status: 'QUEUED', lastErrorCode: 'PROVIDER_RATE_LIMITED' });
    expect(review.nextAttemptAt.getTime()).toBe(t0.getTime() + 600_000);
  });

  it('an auth failure is not retried', async () => {
    fetchSpy.mockImplementation(async () => reply(403, { error: { message: 'API key not valid' } }));
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);

    await reviews.processDueReviews();
    await reviews.processDueReviews({ now: new Date(Date.now() + 60 * 60_000) });

    expect(geminiCalls()).toHaveLength(1);
    expect(await ProductAiReview.findOne({ product: id }).lean()).toMatchObject({
      status: 'FAILED',
      lastErrorCode: 'PROVIDER_AUTH_FAILED',
    });
  });

  it('a malformed answer is never stored as a recommendation', async () => {
    fetchSpy.mockImplementation(async () => reply(200, geminiAnswer({ recommendation: 'PUBLISH' })));
    const vendor = await approvedSeller();
    const id = await submittedProduct(vendor);

    await reviews.processDueReviews();

    expect(await ProductAiReview.findOne({ product: id }).lean()).toMatchObject({
      status: 'QUEUED',
      lastErrorCode: 'MALFORMED_RESPONSE',
      recommendation: null,
    });
  });

  it('with reviews off — even with a key — and with the mock, Gemini is never called', async () => {
    fetchSpy.mockImplementation(async () => reply(200, geminiAnswer()));
    ai.provider = 'off';
    const vendor = await approvedSeller();
    await submittedProduct(vendor);
    await reviews.processDueReviews();
    expect(geminiCalls()).toHaveLength(0);

    ai.provider = 'mock';
    await submittedProduct(vendor);
    expect(await reviews.processDueReviews()).toMatchObject({ completed: 1 });
    expect(geminiCalls()).toHaveLength(0);
  });
});
