import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  PUBLIC STORE PAGES (SaaS S4a)
 * ==========================================================================
 *
 * What these pin down:
 *
 *   a seller opens (publishes) and pauses their store; a suspended store
 *     cannot be reopened by its seller; each change is audited; the address
 *     locks once the store is open
 *   GET /stores/:slug shows only a PUBLISHED store of an APPROVED seller,
 *     while the `stores` switch is on; every other case is the SAME 404
 *   the public view shows only what the seller chose (address only with
 *     showAddress), never storage ids or the seller's account
 *   GET /stores/:slug/products lists that seller's visible retail products
 *     only, whatever the client sends, with no sponsored placements
 */

const flags = vi.hoisted(() => ({ preview: ['stores'] }));

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    default: {
      ...actual.default,
      get featurePreview() {
        return flags.preview;
      },
      isProduction: false,
    },
  };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { makeSeller, makeProduct, b2cConfig, b2bConfig } = await import('../helpers/factories.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { CHANNELS, PRODUCT_STATUS, SELLER_STATUS } = await import('../../src/constants/status.js');
const { STORE_STATUS } = await import('../../src/constants/stores.js');
const { toMinor } = await import('../../src/utils/money.js');
const { withStoreReady, READY_LOGO } = await import('../helpers/stores.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Store } = await import('../../src/models/Store.js');
const { default: SellerProfile } = await import('../../src/models/SellerProfile.js');
const { default: AuditLog, AUDIT_ACTIONS } = await import('../../src/models/AuditLog.js');
const { default: platformSettingsService } =
  await import('../../src/services/platformSettings.service.js');
const { default: sellerVisibility } =
  await import('../../src/services/sellerVisibility.service.js');

const VENDOR_STORE = '/api/v1/vendor/store';
const PUBLIC = '/api/v1/stores';

beforeEach(() => {
  flags.preview = ['stores'];
  platformSettingsService.invalidate();
  sellerVisibility.invalidate();
});

async function adminToken() {
  const account = await registerAndLogin();
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });
  return login.body.data.accessToken;
}

async function switchStores(enabled) {
  const res = await authed(await adminToken())
    .patch('/api/v1/admin/features/stores')
    .send({ enabled });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  platformSettingsService.invalidate();
}

async function sellerWithStore(businessName) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({
    user: { _id: account.user.id },
    ...(businessName && { businessName }),
  });
  const res = await authed(account.token).get(VENDOR_STORE);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { ...account, seller, store: res.body.data.store };
}

// S6a. With the readiness checks satisfied (tests/helpers/stores.js).
async function openStore(owner) {
  const res = await withStoreReady(owner.seller, () =>
    authed(owner.token).post(`${VENDOR_STORE}/publish`).send({}),
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.store;
}

async function product(seller, overrides = {}) {
  const doc = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({
      mrp: toMinor('599.00'),
      retailPrice: toMinor('499.00'),
      offerPrice: undefined,
    }),
    ...overrides,
  });
  doc.status = overrides.status ?? PRODUCT_STATUS.PUBLISHED;
  if (doc.status === PRODUCT_STATUS.PUBLISHED) doc.publishedAt = new Date();
  await doc.save();
  return doc;
}

const expectHidden = (res) => {
  expect(res.status).toBe(404);
  expect(res.body.code).toBe('STORE_NOT_FOUND');
  expect(res.body.message).toBe('Store not found');
};

/* ========================================================================== *
 * Opening and pausing
 * ========================================================================== */

describe('opening and pausing a store', () => {
  beforeEach(() => switchStores(true));

  it('publish opens it, locks the address, and is audited once', async () => {
    const owner = await sellerWithStore();

    const store = await openStore(owner);
    expect(store).toMatchObject({ status: STORE_STATUS.PUBLISHED, slugEditable: false });
    expect(store.publishedAt).toBeTruthy();

    // Again: a no-op.
    await openStore(owner);
    const audits = await AuditLog.find({ action: AUDIT_ACTIONS.STORE_PUBLISHED }).lean();
    expect(audits).toHaveLength(1);
    expect(audits[0].before.status).toBe(STORE_STATUS.DRAFT);

    const slug = await authed(owner.token)
      .put(`${VENDOR_STORE}/slug`)
      .send({ slug: 'new-address' });
    expect(slug.status).toBe(409);
    expect(slug.body.code).toBe('SLUG_LOCKED');
  });

  it('pause closes it, and publish reopens it', async () => {
    const owner = await sellerWithStore();
    await openStore(owner);

    const paused = await authed(owner.token).post(`${VENDOR_STORE}/pause`).send({});
    expect(paused.status).toBe(200);
    expect(paused.body.data.store.status).toBe(STORE_STATUS.PAUSED);
    expectHidden(await api().get(`${PUBLIC}/${owner.store.slug}`));

    const reopened = await openStore(owner);
    expect(reopened.status).toBe(STORE_STATUS.PUBLISHED);
    expect((await api().get(`${PUBLIC}/${owner.store.slug}`)).status).toBe(200);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.STORE_PAUSED })).toBe(1);
  });

  it('a draft cannot be paused, and a suspended store cannot be reopened by its seller', async () => {
    const owner = await sellerWithStore();
    const draftPause = await authed(owner.token).post(`${VENDOR_STORE}/pause`).send({});
    expect(draftPause.status).toBe(409);
    expect(draftPause.body.code).toBe('STORE_NOT_LIVE');

    await Store.updateOne({ _id: owner.store.id }, { $set: { status: STORE_STATUS.SUSPENDED } });
    const reopen = await authed(owner.token).post(`${VENDOR_STORE}/publish`).send({});
    expect(reopen.status).toBe(409);
    expect(reopen.body.code).toBe('STORE_SUSPENDED');
    expect((await Store.findById(owner.store.id)).status).toBe(STORE_STATUS.SUSPENDED);
  });

  it('a customer cannot publish, and publishing needs the stores switch', async () => {
    const customer = await registerAndLogin();
    expect((await authed(customer.token).post(`${VENDOR_STORE}/publish`).send({})).status).toBe(
      403,
    );

    const owner = await sellerWithStore();
    await switchStores(false);
    const res = await authed(owner.token).post(`${VENDOR_STORE}/publish`).send({});
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FEATURE_DISABLED');
    expect((await Store.findById(owner.store.id)).status).toBe(STORE_STATUS.DRAFT);
  });
});

/* ========================================================================== *
 * What shoppers see
 * ========================================================================== */

describe('GET /stores/:slug', () => {
  beforeEach(() => switchStores(true));

  it('shows a published store: only what the seller chose to show', async () => {
    const owner = await sellerWithStore('Anbu Fresh');
    await authed(owner.token)
      .patch(VENDOR_STORE)
      .send({
        description: 'Vegetables every morning.',
        contact: {
          email: 'shop@example.com',
          phone: '9876543210',
          addressLine: '12 Market Road',
          city: 'Madurai',
        },
      })
      .expect(200);
    await openStore(owner);

    const res = await api().get(`${PUBLIC}/ANBU-FRESH`);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.store).toEqual({
      slug: 'anbu-fresh',
      path: '/store/anbu-fresh',
      name: 'Anbu Fresh',
      description: 'Vegetables every morning.',
      contact: { email: 'shop@example.com', phone: '9876543210', address: null },
      branding: { logo: { url: READY_LOGO.url }, banner: null },
      publishedAt: expect.any(String),
      // S6a. No design published (and the builder switch is off): the marketplace look.
      theme: null,
      // S6b: no published home page sections (and the store builder is off).
      sections: null,
      // S6c. No menus while the store builder is off.
      navigation: null,
    });
    const body = JSON.stringify(res.body);
    for (const secret of ['12 Market Road', owner.seller.id, 'publicId', 'status', 'slugKey']) {
      expect(body).not.toContain(secret);
    }

    // The address appears only once the seller says so.
    await authed(owner.token)
      .patch(VENDOR_STORE)
      .send({ contact: { showAddress: true } })
      .expect(200);
    const shown = await api().get(`${PUBLIC}/anbu-fresh`);
    expect(shown.body.data.store.contact.address).toEqual({
      line: '12 Market Road',
      city: 'Madurai',
      state: null,
      pincode: null,
    });
  });

  it('answers the same 404 for every store a shopper may not see', async () => {
    const draft = await sellerWithStore();
    expectHidden(await api().get(`${PUBLIC}/${draft.store.slug}`));
    expectHidden(await api().get(`${PUBLIC}/no-such-store`));

    const open = await sellerWithStore();
    await openStore(open);
    expect((await api().get(`${PUBLIC}/${open.store.slug}`)).status).toBe(200);

    // The seller is suspended: hidden, though the store itself is PUBLISHED.
    await SellerProfile.updateOne(
      { _id: open.seller._id },
      { $set: { status: SELLER_STATUS.SUSPENDED } },
    );
    sellerVisibility.invalidate();
    expectHidden(await api().get(`${PUBLIC}/${open.store.slug}`));
    expectHidden(await api().get(`${PUBLIC}/${open.store.slug}/products`));
  });

  it('answers the same 404 while the stores switch is off, and keeps the store', async () => {
    const owner = await sellerWithStore();
    await openStore(owner);
    await switchStores(false);

    expectHidden(await api().get(`${PUBLIC}/${owner.store.slug}`));
    expectHidden(await api().get(`${PUBLIC}/${owner.store.slug}/products`));
    expect((await Store.findById(owner.store.id)).status).toBe(STORE_STATUS.PUBLISHED);
  });

  it('answers the same 404 in production, where the switch cannot be on', async () => {
    const owner = await sellerWithStore();
    await openStore(owner);
    flags.preview = [];
    platformSettingsService.invalidate();
    expectHidden(await api().get(`${PUBLIC}/${owner.store.slug}`));
  });

  it('refuses a malformed address without a database error', async () => {
    expectHidden(await api().get(`${PUBLIC}/${'a'.repeat(60)}`));
    expectHidden(await api().get(`${PUBLIC}/%24where`));
  });
});

describe('GET /stores/:slug/products', () => {
  beforeEach(() => switchStores(true));

  it('lists this seller’s visible retail products only, in the storefront shape', async () => {
    const owner = await sellerWithStore();
    await openStore(owner);
    const mine = await product(owner.seller, { name: 'Fresh Tomato' });
    await product(owner.seller, { name: 'Draft Potato', status: PRODUCT_STATUS.DRAFT });
    await product(owner.seller, {
      name: 'Wholesale Rice',
      channels: [CHANNELS.B2B],
      b2c: undefined,
      b2b: b2bConfig(),
    });
    const other = await sellerWithStore();
    await product(other.seller, { name: 'Someone Else Onion' });

    const res = await api().get(`${PUBLIC}/${owner.store.slug}/products`);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.map((item) => item.name)).toEqual(['Fresh Tomato']);
    expect(res.body.data[0].id).toBe(mine.id);
    expect(res.body.data[0].b2b ?? null).toBeNull();
    expect(res.body.meta.pagination.total).toBe(1);
    expect(res.body).not.toHaveProperty('sponsored');
  });

  it('searches within the store, and cannot be widened to another seller', async () => {
    const owner = await sellerWithStore();
    await openStore(owner);
    await product(owner.seller, { name: 'Fresh Tomato' });
    await product(owner.seller, { name: 'Green Chilli' });
    const other = await sellerWithStore();
    await product(other.seller, { name: 'Tomato Elsewhere' });

    const found = await api().get(`${PUBLIC}/${owner.store.slug}/products`).query({ q: 'tomato' });
    expect(found.body.data.map((item) => item.name)).toEqual(['Fresh Tomato']);

    const widened = await api()
      .get(`${PUBLIC}/${owner.store.slug}/products`)
      .query({ sellerId: other.seller.id });
    expect(widened.status).toBe(422);
  });

  it('caps the page size', async () => {
    const owner = await sellerWithStore();
    await openStore(owner);
    const res = await api().get(`${PUBLIC}/${owner.store.slug}/products`).query({ limit: 500 });
    expect(res.status).toBe(422);
  });
});
