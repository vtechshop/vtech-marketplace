import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  PRODUCT HANDLES AND THE STORE DIRECTORY (SaaS S4b)
 * ==========================================================================
 *
 * What these pin down:
 *
 *   handles live in their own collection: NO product document is written by
 *     any of this (Product.js is a frozen contract)
 *   a product approved while `stores` is ON gets a handle; while OFF, none
 *   handles are unique per seller (numbered on a clash), shared across
 *     sellers, set once, and safe to ask for twice at once
 *   the 037 plan is read-only and deterministic; applying it creates handles
 *     for products without one, keeps existing ones, and a second run does
 *     nothing; 037 is held by the owner gate; 036 builds the indexes
 *   GET /stores/:slug/products/:ref finds a product by handle or id, only if
 *     it is this store's and on sale; the store list carries the handles
 *   GET /stores (directory) needs BOTH switches, lists only open stores of
 *     sellers who may sell, searches by name
 */

const flags = vi.hoisted(() => ({ preview: ['stores', 'storeDirectory'] }));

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

const mongoose = (await import('mongoose')).default;
const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { makeSeller, makeProduct, b2cConfig } = await import('../helpers/factories.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { CHANNELS, PRODUCT_STATUS, SELLER_STATUS } = await import('../../src/constants/status.js');
const { toMinor } = await import('../../src/utils/money.js');
const { withStoreReady, READY_LOGO } = await import('../helpers/stores.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Product } = await import('../../src/models/Product.js');
const { default: ProductHandle } = await import('../../src/models/ProductHandle.js');
const { default: SellerProfile } = await import('../../src/models/SellerProfile.js');
const { default: platformSettingsService } =
  await import('../../src/services/platformSettings.service.js');
const { default: sellerVisibility } =
  await import('../../src/services/sellerVisibility.service.js');
const { ensureHandle } = await import('../../src/services/productHandles.service.js');
const { planProductHandles, applyProductHandles } =
  await import('../../src/services/productHandleMigration.service.js');
const { OWNER_GATED_MIGRATIONS, partitionPending } =
  await import('../../scripts/lib/migrationGates.js');
const { formatReport } = await import('../../scripts/product-handles-dry-run.js');

const PUBLIC = '/api/v1/stores';
const VENDOR_STORE = '/api/v1/vendor/store';

beforeEach(async () => {
  flags.preview = ['stores', 'storeDirectory'];
  platformSettingsService.invalidate();
  sellerVisibility.invalidate();
  await ProductHandle.createIndexes();
});

async function admin() {
  const account = await registerAndLogin();
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });
  return login.body.data.accessToken;
}

async function setSwitch(key, enabled) {
  const res = await authed(await admin())
    .patch(`/api/v1/admin/features/${key}`)
    .send({ enabled });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  platformSettingsService.invalidate();
}

async function seller(businessName) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller: profile } = await makeSeller({
    user: { _id: account.user.id },
    ...(businessName && { businessName }),
  });
  return { ...account, seller: profile };
}

async function openStore(owner) {
  const store = (await authed(owner.token).get(VENDOR_STORE)).body.data.store;
  // S6a. With the readiness checks satisfied (tests/helpers/stores.js).
  await withStoreReady(owner.seller, () =>
    authed(owner.token).post(`${VENDOR_STORE}/publish`).send({}).expect(200),
  );
  return store;
}

async function product(sellerDoc, { name, status = PRODUCT_STATUS.PUBLISHED, ...rest } = {}) {
  const doc = await makeProduct({
    seller: sellerDoc,
    name,
    slug: null,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({
      mrp: toMinor('599.00'),
      retailPrice: toMinor('499.00'),
      offerPrice: undefined,
    }),
    ...rest,
  });
  doc.status = status;
  if (status === PRODUCT_STATUS.PUBLISHED) doc.publishedAt = new Date();
  await doc.save();
  return doc;
}

const productSnapshot = async () => JSON.stringify(await Product.find({}).sort({ _id: 1 }).lean());

/* ========================================================================== *
 * Handles for new products
 * ========================================================================== */

describe('a product approved by an administrator', () => {
  async function approve(sellerDoc, name) {
    const pending = await product(sellerDoc, { name, status: PRODUCT_STATUS.PENDING_REVIEW });
    const res = await authed(await admin())
      .post(`/api/v1/admin/products/${pending._id}/review`)
      .send({ decision: 'APPROVED' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return pending;
  }

  it('gets a store handle while stores is on, and its product is not written', async () => {
    await setSwitch('stores', true);
    const { seller: shop } = await seller();
    const approved = await approve(shop, 'Fresh Tomato');

    const row = await ProductHandle.findOne({ product: approved._id }).lean();
    expect(row).toMatchObject({ handle: 'fresh-tomato' });
    expect(String(row.seller)).toBe(String(shop._id));
    const raw = await Product.collection.findOne({ _id: approved._id });
    expect(raw).not.toHaveProperty('handle');
  });

  it('gets none while stores is off', async () => {
    const { seller: shop } = await seller();
    const approved = await approve(shop, 'Fresh Tomato');
    expect(await ProductHandle.countDocuments({ product: approved._id })).toBe(0);
  });
});

describe('ensureHandle', () => {
  it('numbers a clash within one seller, shares across sellers, and is set once', async () => {
    const { seller: a } = await seller();
    const { seller: b } = await seller();
    const first = await product(a, { name: 'Fresh Tomato' });
    const second = await product(a, { name: 'Fresh  Tomato!' });
    const other = await product(b, { name: 'Fresh Tomato' });

    expect(await ensureHandle(first._id)).toBe('fresh-tomato');
    expect(await ensureHandle(second._id)).toBe('fresh-tomato-2');
    expect(await ensureHandle(other._id)).toBe('fresh-tomato');

    // Renamed later: the handle stays.
    await Product.updateOne({ _id: first._id }, { $set: { name: 'Hybrid Tomato' } });
    expect(await ensureHandle(first._id)).toBe('fresh-tomato');
    expect(await ProductHandle.countDocuments({ product: first._id })).toBe(1);
  });

  it('asked for twice at once, makes one handle', async () => {
    const { seller: a } = await seller();
    const doc = await product(a, { name: 'Green Chilli' });
    const results = await Promise.all(Array.from({ length: 5 }, () => ensureHandle(doc._id)));
    expect(new Set(results)).toEqual(new Set(['green-chilli']));
    expect(await ProductHandle.countDocuments({ product: doc._id })).toBe(1);
  });

  it('returns null for no such product', async () => {
    expect(await ensureHandle(new mongoose.Types.ObjectId())).toBeNull();
    expect(await ensureHandle('not-an-id')).toBeNull();
  });
});

/* ========================================================================== *
 * Migration 037 and its dry run
 * ========================================================================== */

describe('the 037 plan and run', () => {
  it('the plan reads only, and is the same twice', async () => {
    const { seller: a } = await seller();
    await product(a, { name: 'Fresh Tomato' });
    await product(a, { name: 'Fresh Tomato' });
    const before = await productSnapshot();

    const plan = await planProductHandles();
    const again = await planProductHandles();

    expect(plan.summary).toMatchObject({
      products: 2,
      alreadyHandled: 0,
      toCreate: 2,
      numbered: 1,
      invalid: 0,
    });
    expect(plan.assignments.map((entry) => entry.handle)).toEqual([
      'fresh-tomato',
      'fresh-tomato-2',
    ]);
    expect(again.assignments).toEqual(plan.assignments);
    expect(await ProductHandle.countDocuments()).toBe(0);
    expect(await productSnapshot()).toBe(before);

    const report = formatReport(plan);
    expect(report).toContain('DRY RUN (nothing was changed)');
    expect(report).toContain('fresh-tomato-2');
    expect(report).not.toMatch(/₹|price/i);
  });

  it('applying creates handles, keeps existing ones, writes no product, and is idempotent', async () => {
    const { seller: a } = await seller();
    const kept = await product(a, { name: 'Fresh Tomato' });
    await ProductHandle.create({ seller: a._id, product: kept._id, handle: 'fresh-tomato' });
    const fresh = await product(a, { name: 'Fresh Tomato' });
    const onion = await product(a, { name: 'Onion' });
    const before = await productSnapshot();

    const result = await applyProductHandles({ logger: { info: () => {} } });

    expect(result).toEqual({ created: 2, skipped: 0, planned: 2 });
    const handles = Object.fromEntries(
      (await ProductHandle.find({}).lean()).map((row) => [String(row.product), row.handle]),
    );
    expect(handles).toEqual({
      [kept.id]: 'fresh-tomato',
      [fresh.id]: 'fresh-tomato-2',
      [onion.id]: 'onion',
    });
    expect(await productSnapshot()).toBe(before);

    expect(await applyProductHandles({ logger: { info: () => {} } })).toEqual({
      created: 0,
      skipped: 0,
      planned: 0,
    });
  });

  it('037 is held by the owner gate; 036 builds the unique indexes', async () => {
    expect(OWNER_GATED_MIGRATIONS['037-product-handles-backfill']).toBeTruthy();
    expect(
      partitionPending([{ name: '037-product-handles-backfill' }], new Set()).runnable,
    ).toEqual([]);
    expect(OWNER_GATED_MIGRATIONS['036-product-handle-indexes']).toBeUndefined();

    const m036 = await import('../../migrations/036-product-handle-indexes.js');
    const m037 = await import('../../migrations/037-product-handles-backfill.js');
    expect(m036.name).toBe('036-product-handle-indexes');
    expect(m037.name).toBe('037-product-handles-backfill');

    await ProductHandle.collection.dropIndexes().catch(() => {});
    await m036.up({ logger: { info: () => {} } });
    const names = (await ProductHandle.collection.indexes()).map((index) => index.name);
    expect(names).toEqual(
      expect.arrayContaining(['product_handle_seller_unique', 'product_handle_product_unique']),
    );
  });
});

/* ========================================================================== *
 * A product by its handle
 * ========================================================================== */

describe('GET /stores/:slug/products/:ref', () => {
  beforeEach(() => setSwitch('stores', true));

  it('finds a product by handle, or by id, and the list carries the handles', async () => {
    const owner = await seller();
    const store = await openStore(owner);
    const tomato = await product(owner.seller, { name: 'Fresh Tomato' });
    const chilli = await product(owner.seller, { name: 'Green Chilli' });
    await ensureHandle(tomato._id);

    const byHandle = await api().get(`${PUBLIC}/${store.slug}/products/fresh-tomato`);
    expect(byHandle.status, JSON.stringify(byHandle.body)).toBe(200);
    expect(byHandle.body.data.product.id).toBe(tomato.id);
    expect(byHandle.body.data.handle).toBe('fresh-tomato');
    expect(byHandle.body.data.store.slug).toBe(store.slug);

    const byId = await api().get(`${PUBLIC}/${store.slug}/products/${chilli.id}`);
    expect(byId.status).toBe(200);
    expect(byId.body.data.handle).toBeNull();

    const list = await api().get(`${PUBLIC}/${store.slug}/products`);
    expect(list.body.meta.handles).toEqual({ [tomato.id]: 'fresh-tomato' });
  });

  it('is 404 for another seller’s product, a product not on sale, or a hidden store', async () => {
    const owner = await seller();
    const store = await openStore(owner);
    const other = await seller();
    const theirs = await product(other.seller, { name: 'Their Onion' });
    await ensureHandle(theirs._id);
    const draft = await product(owner.seller, {
      name: 'Draft Potato',
      status: PRODUCT_STATUS.DRAFT,
    });
    await ensureHandle(draft._id);

    expect((await api().get(`${PUBLIC}/${store.slug}/products/${theirs.id}`)).status).toBe(404);
    expect((await api().get(`${PUBLIC}/${store.slug}/products/their-onion`)).status).toBe(404);
    expect((await api().get(`${PUBLIC}/${store.slug}/products/draft-potato`)).status).toBe(404);
    expect((await api().get(`${PUBLIC}/${store.slug}/products/no-such-thing`)).status).toBe(404);

    const mine = await product(owner.seller, { name: 'Mine' });
    await authed(owner.token).post(`${VENDOR_STORE}/pause`).send({}).expect(200);
    const hidden = await api().get(`${PUBLIC}/${store.slug}/products/${mine.id}`);
    expect(hidden.status).toBe(404);
    expect(hidden.body.code).toBe('STORE_NOT_FOUND');
  });
});

/* ========================================================================== *
 * The directory
 * ========================================================================== */

describe('GET /stores (the directory)', () => {
  it('needs both switches', async () => {
    expect((await api().get(PUBLIC)).status).toBe(404);
    await setSwitch('stores', true);
    expect((await api().get(PUBLIC)).status).toBe(404);
    await setSwitch('storeDirectory', true);
    expect((await api().get(PUBLIC)).status).toBe(200);
    await setSwitch('stores', false);
    expect((await api().get(PUBLIC)).status).toBe(404);
  });

  it('lists only open stores of sellers who may sell, and searches by name', async () => {
    await setSwitch('stores', true);
    await setSwitch('storeDirectory', true);
    const anbu = await seller('Anbu Fresh');
    await openStore(anbu);
    const kumar = await seller('Kumar Agencies');
    await openStore(kumar);
    const draft = await seller('Draft Shop');
    await authed(draft.token).get(VENDOR_STORE).expect(200);
    const paused = await seller('Paused Shop');
    await openStore(paused);
    await authed(paused.token).post(`${VENDOR_STORE}/pause`).send({}).expect(200);
    const suspended = await seller('Suspended Shop');
    await openStore(suspended);
    await SellerProfile.updateOne(
      { _id: suspended.seller._id },
      { $set: { status: SELLER_STATUS.SUSPENDED } },
    );
    sellerVisibility.invalidate();

    const all = await api().get(PUBLIC).query({ sort: 'name' });
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.body.data.map((entry) => entry.name)).toEqual(['Anbu Fresh', 'Kumar Agencies']);
    expect(all.body.data[0]).toEqual({
      slug: 'anbu-fresh',
      path: '/store/anbu-fresh',
      name: 'Anbu Fresh',
      description: '',
      // S6a. Every open store has a logo (a readiness check).
      logo: { url: READY_LOGO.url },
    });
    expect(all.body.meta.pagination.total).toBe(2);

    const found = await api().get(PUBLIC).query({ q: 'kum' });
    expect(found.body.data.map((entry) => entry.name)).toEqual(['Kumar Agencies']);
    const regex = await api().get(PUBLIC).query({ q: '.*' });
    expect(regex.body.data).toEqual([]);
  });

  it('caps the page size and refuses unknown filters', async () => {
    await setSwitch('stores', true);
    await setSwitch('storeDirectory', true);
    expect((await api().get(PUBLIC).query({ limit: 500 })).status).toBe(422);
    expect((await api().get(PUBLIC).query({ status: 'DRAFT' })).status).toBe(422);
  });
});
