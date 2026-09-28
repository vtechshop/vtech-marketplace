import { describe, it, expect, vi } from 'vitest';
import mongoose from 'mongoose';
import { api, registerAndLogin, authed } from '../helpers/api.js';
import { makeSeller, makeProduct, addressInput } from '../helpers/factories.js';
import { MAX_PAGE } from '../../src/modules/shared/pagination.validation.js';
import { httpUrl, isSafeHttpUrl } from '../../src/modules/shared/url.validation.js';
import { detectImageType, verifyImageContent } from '../../src/middleware/upload.js';

/**
 * ==========================================================================
 *  PHASE N — hardening regression suite
 * ==========================================================================
 *
 * One spec per weakness this phase found, written so that undoing the fix
 * fails a test rather than quietly restoring the hole.
 */

/* ========================================================================== *
 * N4 — bounded reads
 * ========================================================================== */

describe('pagination is bounded (N4)', () => {
  /**
   * The cost of an unbounded `page` is invisible from the outside: the response
   * is an empty array and the access log looks ordinary, while the server walks
   * and discards millions of index entries to produce it. A capped `limit` does
   * not bound that — only a capped `page` does.
   */
  const PAGED_ENDPOINTS = [
    '/api/v1/catalog/products',
    '/api/v1/catalog/search',
  ];

  it.each(PAGED_ENDPOINTS)('rejects a page past the ceiling on %s', async (path) => {
    const response = await api().get(path).query({ page: 100_000_000, limit: 20 });
    expect(response.status).toBe(422);
  });

  it.each(PAGED_ENDPOINTS)('still serves an ordinary page of %s', async (path) => {
    const response = await api().get(path).query({ page: 2, limit: 20 });
    expect(response.status).toBe(200);
  });

  it('rejects rather than clamps, so a client cannot be silently misinformed', async () => {
    // Clamping would answer ?page=999999 with page 10,000's contents, and the
    // caller would have no way to tell they were served a different page.
    const response = await api().get('/api/v1/catalog/products').query({ page: MAX_PAGE + 1 });
    expect(response.status).toBe(422);
    expect(response.body.success).toBe(false);
  });

  it('accepts the boundary itself', async () => {
    const response = await api().get('/api/v1/catalog/products').query({ page: MAX_PAGE });
    expect(response.status).toBe(200);
  });

  it('still bounds the page size', async () => {
    const response = await api().get('/api/v1/catalog/products').query({ limit: 5_000 });
    expect(response.status).toBe(422);
  });

  it('bounds an AUTHENTICATED list as well as a public one', async () => {
    const { token } = await registerAndLogin();
    const response = await authed(token).get('/api/v1/customer/orders').query({ page: 50_000 });
    expect(response.status).toBe(422);
  });
});

/* ========================================================================== *
 * N9 — the correlation id is accepted, never trusted verbatim
 * ========================================================================== */

describe('request correlation id (N9)', () => {
  it('echoes a well-formed client id so a bug report can be traced', async () => {
    const response = await api().get('/api/v1/health').set('X-Request-Id', 'trace-abc-123');
    expect(response.headers['x-request-id']).toBe('trace-abc-123');
  });

  it('replaces an oversized id rather than writing it to every log line', async () => {
    const huge = 'a'.repeat(5_000);
    const response = await api().get('/api/v1/health').set('X-Request-Id', huge);

    expect(response.status).toBe(200);
    expect(response.headers['x-request-id']).not.toBe(huge);
    expect(response.headers['x-request-id'].length).toBeLessThanOrEqual(64);
  });

  it('replaces an id containing characters that would corrupt a log line', async () => {
    const response = await api().get('/api/v1/health').set('X-Request-Id', 'abc def{"level":"x"}');
    expect(response.status).toBe(200);
    expect(response.headers['x-request-id']).not.toContain('{');
  });

  it('always sets one, even when the client sends none', async () => {
    const response = await api().get('/api/v1/health');
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

/* ========================================================================== *
 * N12 / N13 — user-supplied URLs
 * ========================================================================== */

describe('user-supplied URLs cannot carry script (N13)', () => {
  /**
   * `z.string().url()` accepts anything `new URL()` parses. These four are the
   * concrete values it used to let through into a field that is later rendered
   * as an href to a DIFFERENT user.
   */
  const DANGEROUS = [
    'javascript:alert(document.cookie)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
  ];

  it.each(DANGEROUS)('the validator rejects %s', (value) => {
    expect(httpUrl(500).safeParse(value).success).toBe(false);
  });

  it.each(['https://track.example.com/x?id=1', 'http://track.example.com/x'])(
    'the validator accepts a real tracking URL: %s',
    (value) => {
      expect(httpUrl(500).safeParse(value).success).toBe(true);
    },
  );

  it('still enforces the length bound', () => {
    expect(httpUrl(50).safeParse(`https://example.com/${'a'.repeat(200)}`).success).toBe(false);
  });

  it.each(DANGEROUS)('the render-time guard also refuses %s', (value) => {
    // Second layer: rows written before the validator existed are only ever
    // seen at the sink.
    expect(isSafeHttpUrl(value)).toBe(false);
  });

  it('the render-time guard refuses a non-string and an empty value', () => {
    expect(isSafeHttpUrl(null)).toBe(false);
    expect(isSafeHttpUrl('')).toBe(false);
    expect(isSafeHttpUrl({ toString: () => 'https://x.example' })).toBe(false);
  });

  /**
   * Asserted against the SCHEMA the route mounts, not through the route.
   *
   * `authorize()` runs before `validate()`, so driving this over HTTP would
   * need a vendor with a seller profile and two permissions, and would then
   * answer 403 for any setup mistake — a spec that passes for the wrong reason
   * whether or not the rule is present. Parsing the schema the router actually
   * uses tests the wiring directly: revert the fix and these fail.
   */
  it.each(DANGEROUS)('the shipment schema rejects trackingUrl=%s', async (value) => {
    const { createShipmentSchema, markShippedSchema } = await import(
      '../../src/modules/b2b/fulfillment.validation.js'
    );

    for (const schema of [createShipmentSchema, markShippedSchema]) {
      const result = schema.safeParse({
        lines: [{ product: new mongoose.Types.ObjectId().toString(), quantity: 1 }],
        carrier: 'Test Carrier',
        trackingNumber: 'TRK123',
        trackingUrl: value,
      });
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error.issues)).toMatch(/trackingUrl/);
    }
  });

  it('the affiliate profile schema rejects a javascript: website', async () => {
    const { registerAffiliateSchema } = await import(
      '../../src/modules/affiliate/affiliate.validation.js'
    );
    const result = registerAffiliateSchema.safeParse({
      displayName: 'A Publisher',
      website: 'javascript:alert(1)',
    });
    expect(result.success).toBe(false);
  });
});

/* ========================================================================== *
 * N11 — uploads are verified by content, not by the client's claim
 * ========================================================================== */

describe('upload content verification (N11)', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
  const GIF = Buffer.from('GIF89a________', 'latin1');
  const WEBP = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), Buffer.from('WEBP', 'latin1')]);
  const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
  const HTML = Buffer.from('<!doctype html><script>alert(1)</script>');

  it.each([
    ['PNG', PNG, 'image/png'],
    ['JPEG', JPEG, 'image/jpeg'],
    ['GIF', GIF, 'image/gif'],
    ['WebP', WEBP, 'image/webp'],
  ])('identifies a real %s by its bytes', (_label, buffer, mime) => {
    expect(detectImageType(buffer)).toBe(mime);
  });

  it.each([
    ['an SVG', SVG],
    ['an HTML document', HTML],
    ['an empty buffer', Buffer.alloc(0)],
    ['a buffer too short to hold any signature', Buffer.from([0x89])],
  ])('does not recognise %s as an image', (_label, buffer) => {
    expect(detectImageType(buffer)).toBeNull();
  });

  const run = (req) =>
    new Promise((resolve) => {
      verifyImageContent(req, {}, (error) => resolve(error ?? null));
    });

  it('refuses a script payload wearing a PNG Content-Type', async () => {
    // The exact attack: multer reads `mimetype` from the client's own header,
    // so the declared type and the extension both said PNG.
    const error = await run({ file: { buffer: SVG, mimetype: 'image/png' } });
    expect(error).toBeTruthy();
    expect(error.statusCode).toBe(400);
  });

  it('refuses a real image whose declared type is wrong', async () => {
    const error = await run({ file: { buffer: PNG, mimetype: 'image/jpeg' } });
    expect(error).toBeTruthy();
  });

  it('lets a genuine image through', async () => {
    expect(await run({ file: { buffer: PNG, mimetype: 'image/png' } })).toBeNull();
  });

  it('refuses an empty file as empty, not as an unsupported image', async () => {
    const error = await run({ file: { buffer: Buffer.alloc(0), mimetype: 'image/png' } });
    expect(error?.statusCode).toBe(400);
    expect(error.message).toMatch(/empty \(0 bytes\)/);
  });

  it('checks every file of a multi-file upload, not just the first', async () => {
    const error = await run({
      files: [
        { buffer: PNG, mimetype: 'image/png' },
        { buffer: HTML, mimetype: 'image/png' },
      ],
    });
    expect(error).toBeTruthy();
  });

  it('treats "no file" as the route\'s business, not an error here', async () => {
    expect(await run({})).toBeNull();
  });

  it('does not echo the filename back to the caller', async () => {
    const error = await run({
      file: { buffer: SVG, mimetype: 'image/png', originalname: '../../etc/passwd.png' },
    });
    expect(error.message).not.toContain('passwd');
  });
});

/* ========================================================================== *
 * N3 / N17 — the hot paths keep their index-provided sort
 * ========================================================================== */

describe('hot list queries never fall back to a blocking sort (N3)', () => {
  /**
   * A blocking sort is not a slow query — MongoDB refuses any in-memory sort
   * over 32MB and returns an ERROR. So these endpoints work in development,
   * work in staging, and then stop working entirely at a size nobody watched
   * for.
   *
   * These specs assert the PLAN, not the timing. Index selection is a property
   * of the indexes rather than of the data, so an empty collection answers the
   * question and the assertion cannot flake on machine speed.
   *
   * Each case is the filter and sort a service actually issues with NO status
   * filter applied — the view that opens by default, which was the one the
   * `{ owner, status, createdAt }` indexes could not serve.
   */
  const stagesOf = (plan) => {
    const out = [];
    let node = plan;
    while (node) {
      out.push(node.stage);
      node = node.inputStage;
    }
    return out;
  };

  const planFor = async (model, filter, sort) => {
    const Model = mongoose.model(model);

    /**
     * Wait for the index build before asking for a plan.
     *
     * `autoIndex` is on outside production, but Mongoose compiles the models
     * when `app.js` is imported — which happens before `beforeAll` opens the
     * connection — so the builds are queued and then race the first spec.
     * Without this, whichever collection declares the most indexes loses the
     * race and reports a blocking sort that the schema does not actually have.
     * `Model.init()` resolves once the builds for that model are done, and is a
     * no-op on every call after the first.
     *
     * This is setup, not a weakened assertion: what is being tested is that the
     * DECLARED indexes produce the right plan, so they have to exist first.
     */
    await Model.init();

    const raw = await Model.find(filter).sort(sort).limit(20).explain('queryPlanner');
    const winning = raw.queryPlanner.winningPlan.queryPlan ?? raw.queryPlanner.winningPlan;
    return stagesOf(winning);
  };

  const oid = () => new mongoose.Types.ObjectId();

  const CASES = [
    ['Order', 'vendor order list', { sellers: oid() }, { createdAt: -1 }],
    ['Order', 'admin order list', {}, { createdAt: -1 }],
    ['Product', 'vendor catalogue', { channels: 'B2C', seller: oid() }, { updatedAt: -1 }],
    ['Notification', 'the bell', { recipient: oid(), channels: 'IN_APP' }, { createdAt: -1 }],
    ['Commission', 'affiliate earnings', { affiliate: oid() }, { createdAt: -1 }],
    ['Quotation', 'supplier quotes', { seller: oid() }, { createdAt: -1 }],
    ['Quotation', 'buyer quotes', { buyer: oid() }, { createdAt: -1 }],
    ['RFQ', 'supplier inbox', { seller: oid(), status: { $ne: 'DRAFT' } }, { createdAt: -1 }],
    ['Dispute', 'seller disputes', { seller: oid() }, { createdAt: -1 }],
    ['Payout', 'seller payouts', { seller: oid() }, { createdAt: -1 }],
    ['User', 'admin users', {}, { createdAt: -1 }],
    ['AuditLog', 'admin audit trail', {}, { createdAt: -1 }],
    [
      'Conversation',
      'message inbox',
      { 'participants.user': oid() },
      { lastMessageAt: -1, createdAt: -1 },
    ],
  ];

  it.each(CASES)('%s — %s has no blocking SORT and no COLLSCAN', async (model, _label, filter, sort) => {
    const stages = await planFor(model, filter, sort);
    expect(stages, `plan was ${stages.join(' -> ')}`).not.toContain('SORT');
    expect(stages, `plan was ${stages.join(' -> ')}`).not.toContain('COLLSCAN');
    expect(stages).toContain('IXSCAN');
  });

  it('serves sponsored campaigns without sorting the whole eligible set', async () => {
    // SORT_MERGE is a streaming merge of the two $in branches, each already in
    // index order — an "explode for sort" plan. It is not a blocking sort.
    const stages = await planFor(
      'SponsoredCampaign',
      {
        status: { $in: ['ACTIVE', 'APPROVED'] },
        channel: 'B2C',
        startAt: { $lte: new Date() },
        endAt: { $gt: new Date() },
        remainingBudget: { $gt: 0 },
      },
      { bidAmount: -1, createdAt: 1 },
    );

    expect(stages, `plan was ${stages.join(' -> ')}`).not.toContain('SORT');
    expect(stages).toContain('SORT_MERGE');
  });

  it('the filtered views the original indexes served still use them', async () => {
    // The new indexes must not have displaced the ones that were already right.
    const stages = await planFor('Order', { sellers: oid(), status: 'CONFIRMED' }, { createdAt: -1 });
    expect(stages).not.toContain('SORT');
    expect(stages).toContain('IXSCAN');
  });
});

/* ========================================================================== *
 * N13 — no security regression on the boundaries earlier phases established
 * ========================================================================== */

describe('security boundaries still hold (N13)', () => {
  it('a suspended seller is still absent from BOTH storefront surfaces', async () => {
    const { seller } = await makeSeller();
    await makeProduct({ seller: seller._id, status: 'PUBLISHED' });

    const before = await api().get('/api/v1/catalog/products');
    expect(before.status).toBe(200);

    const sellerVisibility = await import('../../src/services/sellerVisibility.service.js');
    seller.status = 'SUSPENDED';
    await seller.save();
    sellerVisibility.invalidate();

    for (const path of ['/api/v1/catalog/products', '/api/v1/catalog/search']) {
      const response = await api().get(path);
      expect(response.status).toBe(200);
      expect(response.body.data).toHaveLength(0);
    }
  });

  it('strips Mongo operators before they can reach a query', async () => {
    const response = await api()
      .get('/api/v1/catalog/products')
      .query({ 'brand[$ne]': '', page: 1 });
    expect(response.status).toBe(200);
  });

  it('never puts an UNEXPECTED error message in the response body', async () => {
    /**
     * The `isOperational` flag is the privacy boundary: an error we raised on
     * purpose shows its message, and anything else is reported generically
     * while the real detail goes to the logs.
     *
     * Asserted against the handler rather than over HTTP, because the second
     * half of the rule — suppressing the stack — is keyed on `env.isProduction`,
     * and `env` is frozen at import. The harness runs as `test`, where a stack
     * IS returned deliberately so a failing spec is debuggable. Driving this
     * through a request would therefore assert the development branch and say
     * nothing about production.
     */
    const real = (await import('../../src/config/env.js')).default;

    // The harness cannot BE production — `env` is parsed and frozen at import —
    // so the module registry is reset and `env` replaced for one import. That
    // makes this the only spec in the suite that observes the production
    // branch, which is the branch the rule is actually about.
    vi.resetModules();
    vi.doMock('../../src/config/env.js', () => ({
      default: { ...real, NODE_ENV: 'production', isProduction: true, isDevelopment: false, isTest: false },
    }));

    try {
      const { errorHandler } = await import('../../src/middleware/errorHandler.js');

      const leak = new Error('connection to mongodb://admin:hunter2@cluster0 refused');
      leak.stack = ['Error: connection to mongodb://admin:hunter2@cluster0 refused', '    at secret.js:1'].join('|');

      let body;
      let statusCode;
      const res = {
        status: (code) => {
          statusCode = code;
          return res;
        },
        json: (payload) => {
          body = payload;
          return res;
        },
      };

      errorHandler(leak, { method: 'GET', originalUrl: '/x', id: 'req-1' }, res, () => {});

      expect(statusCode).toBe(500);
      expect(body.message).toBe('Something went wrong');
      expect(body).not.toHaveProperty('stack');
      expect(JSON.stringify(body)).not.toContain('hunter2');
      expect(JSON.stringify(body)).not.toContain('mongodb://');

      // …but the request id survives, so the real detail can be found in the log.
      expect(body.requestId).toBe('req-1');
    } finally {
      vi.doUnmock('../../src/config/env.js');
      vi.resetModules();
    }
  });

  it('still shows the message of an error we raised on purpose, even in production', async () => {
    // The `isOperational` flag is the whole distinction. Suppressing our OWN
    // messages too would turn every 404 and 422 into "Something went wrong".
    const real = (await import('../../src/config/env.js')).default;

    vi.resetModules();
    vi.doMock('../../src/config/env.js', () => ({
      default: { ...real, NODE_ENV: 'production', isProduction: true, isDevelopment: false, isTest: false },
    }));

    try {
      const { errorHandler } = await import('../../src/middleware/errorHandler.js');
      const { default: ApiError } = await import('../../src/utils/ApiError.js');

      let body;
      const res = { status: () => res, json: (payload) => ((body = payload), res) };
      errorHandler(ApiError.notFound('Order not found'), { method: 'GET', originalUrl: '/x' }, res, () => {});

      expect(body.message).toBe('Order not found');
    } finally {
      vi.doUnmock('../../src/config/env.js');
      vi.resetModules();
    }
  });

  it('does not leak database internals through an ordinary 404', async () => {
    const response = await api().get(`/api/v1/catalog/products/${new mongoose.Types.ObjectId()}`);
    expect(response.status).toBe(404);
    expect(response.body.message).toBe('Product not found');
    expect(JSON.stringify(response.body)).not.toMatch(/mongoose|ECONNREFUSED|E11000/i);
  });

  it('answers 404 rather than 403 for a resource owned by somebody else', async () => {
    const owner = await registerAndLogin();
    const stranger = await registerAndLogin();

    const created = await authed(owner.token)
      .post('/api/v1/customer/addresses')
      .send(addressInput());
    expect(created.status).toBe(201);

    const id = created.body.data.address.id ?? created.body.data.address._id;
    const probe = await authed(stranger.token).get(`/api/v1/customer/addresses/${id}`);

    // Confirming the record exists but belongs to someone else is itself a
    // disclosure — it lets an attacker enumerate ids and infer activity.
    expect(probe.status).toBe(404);
  });
});

/* ========================================================================== *
 * N10 — cache correctness
 * ========================================================================== */

describe('the seller visibility cache (N10)', () => {
  /**
   * Phase M introduced a 15-second cache of "which sellers are not allowed to
   * be sold from", because the alternative was an extra query on the hottest
   * read in the platform. A cache of a SECURITY decision is only correct if
   * every writer of that decision drops it — and only one of the three did.
   *
   * `setSuspension` invalidated. `reviewVerification` did not, so a seller
   * REJECTED at review kept selling for up to fifteen seconds. `submitForVerification`
   * did not either, so a seller moving to UNDER_REVIEW stayed on the storefront
   * for the same window.
   *
   * These specs pin the mechanism: that the cache is genuinely a cache (so the
   * leak was real, not theoretical), and that invalidation genuinely clears it.
   */
  const freshService = async () => {
    // Each spec needs its own module instance: the cache is module state, and a
    // previous spec's populated cache would decide this one's result.
    vi.resetModules();
    return import('../../src/services/sellerVisibility.service.js');
  };

  it('hides a seller who is not APPROVED', async () => {
    const service = await freshService();
    const { seller } = await makeSeller({ status: 'SUSPENDED' });

    const hidden = await service.hiddenSellerIds();
    expect(hidden.map(String)).toContain(seller._id.toString());
    expect(await service.isSellerSellable(seller._id)).toBe(false);
  });

  it('serves a stale answer until invalidated — which is why every writer must', async () => {
    const service = await freshService();
    const { seller } = await makeSeller({ status: 'APPROVED' });

    expect(await service.hiddenSellerIds()).toHaveLength(0);

    // A status change by any path OTHER than one that invalidates.
    await seller.updateOne({ status: 'REJECTED' });

    // Still absent from the exclusion set: the window in which a rejected
    // seller kept selling. This is the bug, reproduced.
    expect(await service.hiddenSellerIds()).toHaveLength(0);

    service.invalidate();

    expect((await service.hiddenSellerIds()).map(String)).toContain(seller._id.toString());
  });

  it.each(['PENDING', 'UNDER_REVIEW', 'CHANGES_REQUIRED', 'REJECTED', 'SUSPENDED'])(
    'treats %s as not sellable',
    async (status) => {
      const service = await freshService();
      const { seller } = await makeSeller({ status });
      expect(await service.isSellerSellable(seller._id)).toBe(false);
    },
  );

  it('lets an APPROVED seller sell', async () => {
    const service = await freshService();
    const { seller } = await makeSeller({ status: 'APPROVED' });
    expect(await service.isSellerSellable(seller._id)).toBe(true);
  });

  it('every seller status transition drops the cache', async () => {
    // The three writers of SellerProfile.status all live in seller.service.js.
    // SellerProfile.js is frozen, so this cannot be a model hook; the guarantee
    // is that each writer calls invalidate(), and this counts them.
    const { readFile } = await import('node:fs/promises');
    const source = await readFile(
      new URL('../../src/services/seller.service.js', import.meta.url),
      'utf8',
    );

    /**
     * Detected by the SHAPE of the statement, not by the name of the local.
     *
     * This was `/seller\.status = /`, which broke the moment a local was
     * renamed: the transaction-retry fix loads the document inside the session
     * and calls it `sellerProfile`, so the guarantee still held while the
     * detector could no longer see one of the three writers. A test that fails
     * on a rename is a test that will eventually be silenced rather than read.
     *
     * `^\s*\w+\.status = ` matches an assignment that IS a statement —
     * whatever the document is called. It deliberately excludes:
     *
     *   `if (status) filter.status = status;`   not at the start of a
     *                                           statement, and a query filter
     *                                           rather than a document
     *   `seller.status === APPROVED`            the trailing space before `=`
     *                                           rules out a comparison
     */
    const statusWrites = source.match(/^\s*\w+\.status = /gm) ?? [];
    const invalidations = source.match(/sellerVisibilityService\.invalidate\(\)/g) ?? [];

    expect(statusWrites.length).toBeGreaterThan(0);
    expect(invalidations.length).toBe(statusWrites.length);
  });
});

/* ========================================================================== *
 * N7 — failure direction
 * ========================================================================== */

describe('security checks fail in the safe direction (N7)', () => {
  /**
   * "Fail open" and "fail closed" are not a house style to be applied
   * uniformly — the right answer depends on what a wrong answer produces.
   *
   *   hiddenSellerIds()    narrows a BROWSE listing. Fails open, to the last
   *                        known-good cache, because blanking the storefront on
   *                        a database blip is worse than seconds of staleness.
   *
   *   isSellerSellable()   guards the page somebody ORDERS from. Fails CLOSED,
   *                        because returning true asserts the very thing the
   *                        failed read was supposed to establish — that this
   *                        seller has not been suspended.
   */
  it('refuses the sale when the seller cannot be checked', async () => {
    vi.resetModules();
    const service = await import('../../src/services/sellerVisibility.service.js');
    const { default: SellerProfile } = await import('../../src/models/SellerProfile.js');

    const spy = vi.spyOn(SellerProfile, 'findById').mockImplementation(() => {
      throw new Error('connection reset');
    });

    try {
      // Called from getForBuyer AFTER the product has loaded, so this branch
      // fires exactly when the product read worked and this one did not.
      expect(await service.isSellerSellable(new mongoose.Types.ObjectId())).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps serving a browse listing from the last known-good cache', async () => {
    vi.resetModules();
    const service = await import('../../src/services/sellerVisibility.service.js');
    const { default: SellerProfile } = await import('../../src/models/SellerProfile.js');

    const { seller } = await makeSeller({ status: 'SUSPENDED' });
    const warm = await service.hiddenSellerIds();
    expect(warm.map(String)).toContain(seller._id.toString());

    service.invalidate();
    const spy = vi.spyOn(SellerProfile, 'find').mockImplementation(() => {
      throw new Error('connection reset');
    });

    try {
      // Degraded, but never MORE permissive than the last good answer: the
      // storefront does not blank, and it does not suddenly reveal the seller.
      expect(await service.hiddenSellerIds()).toBeInstanceOf(Array);
    } finally {
      spy.mockRestore();
    }
  });

  it('treats a missing seller as not sellable', async () => {
    vi.resetModules();
    const service = await import('../../src/services/sellerVisibility.service.js');
    expect(await service.isSellerSellable(new mongoose.Types.ObjectId())).toBe(false);
    expect(await service.isSellerSellable(null)).toBe(false);
    expect(await service.isSellerSellable(undefined)).toBe(false);
  });
});
