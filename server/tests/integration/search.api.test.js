import { describe, it, expect, beforeEach } from 'vitest';
import { authed, api, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, SELLER_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import mongoose from 'mongoose';
import User from '../../src/models/User.js';
import Product from '../../src/models/Product.js';
import Category from '../../src/models/Category.js';
import Inventory from '../../src/models/Inventory.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import inventoryService from '../../src/services/inventory.service.js';
import searchService from '../../src/services/search.service.js';
import sellerVisibilityService from '../../src/services/sellerVisibility.service.js';
import { normaliseQuery } from '../../src/services/search.service.js';

/**
 * ==========================================================================
 *  PHASE M — SEARCH AND DISCOVERY
 * ==========================================================================
 *
 * Ordered by what a wrong answer costs:
 *
 *   1. Can a search surface something it must not?   (M27 — no)
 *   2. Can a search term become a query operator?    (M4  — no)
 *   3. Can a vendor picker show another's catalogue? (M11 — no)
 *   4. Is sponsored content distinguishable?         (M14 — always)
 *   5. Is relevance deterministic?                   (M6  — yes)
 *   6. Do the A2 endpoints still behave?             (M28 — yes)
 *
 * Assertions read the DATABASE wherever visibility is claimed. An endpoint that
 * returns 200 with a filtered list looks identical to one that filtered nothing
 * when the fixture happens to be small — so the fixtures deliberately include
 * products that MUST NOT appear.
 */

const CATALOG = '/api/v1/catalog';
const VENDOR = '/api/v1/vendor';
const ADMIN = '/api/v1/admin';

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

/** A category tree with a real materialised path. */
async function makeCategory({ name, parent = null } = {}) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const parentDoc = parent ? await Category.findById(parent) : null;

  return Category.create({
    name,
    slug,
    parent: parent ?? null,
    path: parentDoc ? `${parentDoc.path}/${slug}` : `/${slug}`,
    depth: parentDoc ? (parentDoc.depth ?? 0) + 1 : 0,
    ancestors: parentDoc
      ? [
          ...(parentDoc.ancestors ?? []),
          { _id: parentDoc._id, name: parentDoc.name, slug: parentDoc.slug },
        ]
      : [],
    isActive: true,
  });
}

/** A published, visible B2C product. */
async function publishedProduct(seller, overrides = {}) {
  const { name, category, brand, retailPrice, offerPrice, mrp, ...rest } = overrides;

  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    ...(name && { name }),
    ...(category && { category }),
    ...(brand && { brand }),
    b2c: b2cConfig({
      ...(mrp !== undefined && { mrp }),
      ...(retailPrice !== undefined && { retailPrice }),
      ...(offerPrice !== undefined && { offerPrice }),
    }),
    ...rest,
  });

  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();

  return product;
}

async function withStock(product, available) {
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    {
      $set: {
        trackInventory: true,
        'buckets.ALL.onHand': available,
        'buckets.ALL.available': available,
      },
    },
  );
}

beforeEach(() => {
  // The hidden-seller set is cached; a spec that suspends a seller must see it.
  sellerVisibilityService.invalidate();
});

/* ========================================================================== *
 * M2 — query normalisation
 * ========================================================================== */

describe('query normalisation', () => {
  it('collapses whitespace and trims', () => {
    expect(normaliseQuery('  sony   wireless  ').text).toBe('sony wireless');
  });

  it('treats an empty or whitespace-only query as no query', () => {
    for (const value of ['', '   ', '\t\n', null, undefined, 42, {}]) {
      expect(normaliseQuery(value), JSON.stringify(value)).toBeNull();
    }
  });

  it('bounds an absurdly long query', () => {
    expect(normaliseQuery('x'.repeat(5000)).text.length).toBe(120);
  });

  it('strips control characters rather than querying with them', () => {
    // Escapes, not raw bytes: a control character pasted into a source file
    // is invisible to a reader and mangled by half the tools that touch it.
    const result = normaliseQuery('so\u0000ny\u0007 head');
    expect(result.text).not.toContain('\u0000');
    expect(result.text).not.toContain('\u0007');
    expect(result.text).toBe('so ny head');
  });

  it('normalises Unicode so composed and decomposed forms match', () => {
    // "café" typed two different ways must produce the same query.
    expect(normaliseQuery('café').text).toBe(normaliseQuery('café').text);
  });

  it('drops single characters and caps the token count', () => {
    const result = normaliseQuery('a bb c dd ee ff gg hh ii jj kk ll');
    expect(result.tokens).not.toContain('a');
    expect(result.tokens.length).toBeLessThanOrEqual(8);
  });
});

/* ========================================================================== *
 * M4/M27 — search cannot become a query
 * ========================================================================== */

describe('search input is data, never a query', () => {
  it('treats a regex metacharacter as a literal', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Ordinary Widget' });

    // `.*` must match NOTHING, not everything.
    const wildcard = await api().get(`${CATALOG}/search?q=.*`);
    expect(wildcard.status).toBe(200);
    expect(wildcard.body.data).toHaveLength(0);

    // A real term still works, so the escaping is not just breaking search.
    const real = await api().get(`${CATALOG}/search?q=Ordinary`);
    expect(real.body.data.length).toBeGreaterThan(0);
  });

  it('does not evaluate a catastrophic backtracking pattern', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'aaaaaaaaaaaaaaaaaaaaaaaa' });

    const started = Date.now();
    const response = await api().get(`${CATALOG}/search?q=${encodeURIComponent('(a+)+$')}`);
    const elapsed = Date.now() - started;

    expect(response.status).toBe(200);
    // Escaped, so it is matched as the literal text "(a+)+$" — instant.
    expect(elapsed).toBeLessThan(3000);
    expect(response.body.data).toHaveLength(0);
  });

  it('never lets an operator object reach the query', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Findable Thing' });

    const baseline = await api().get(`${CATALOG}/search`);

    // The sanitiser strips the operator object before validation sees it, so
    // the filter is absent rather than applied.
    const injected = await api().get(
      `${CATALOG}/search?q[$ne]=&category[$gt]=&minPrice[$lt]=0`,
    );
    expect(injected.status).toBe(200);
    expect(injected.body.data.length).toBe(baseline.body.data.length);

    // An operator STRING survives sanitising and is refused by the enum.
    expect((await api().get(`${CATALOG}/search?sort=$ne`)).status).toBe(422);
  });

  it('refuses an unknown sort key rather than sorting by it', async () => {
    for (const sort of ['createdBy', 'b2b.wholesalePrice', 'seller', '{"$gt":1}']) {
      const response = await api().get(`${CATALOG}/search?sort=${encodeURIComponent(sort)}`);
      expect(response.status, sort).toBe(422);
    }
  });

  it('caps the page size and the page number', async () => {
    expect((await api().get(`${CATALOG}/search?limit=1000000`)).status).toBe(422);
    expect((await api().get(`${CATALOG}/search?limit=61`)).status).toBe(422);
    expect((await api().get(`${CATALOG}/search?page=100000`)).status).toBe(422);
  });

  it('refuses a malformed category rather than ignoring it', async () => {
    expect((await api().get(`${CATALOG}/search?category=not-an-id`)).status).toBe(422);
  });

  it('returns nothing for a category that does not exist', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Somewhere Else' });

    const response = await api().get(
      `${CATALOG}/search?category=${new mongoose.Types.ObjectId()}`,
    );

    expect(response.status).toBe(200);
    // NOT the whole catalogue. An ignored filter is worse than an empty result.
    expect(response.body.data).toHaveLength(0);
  });
});

/* ========================================================================== *
 * M5/M27 — what search must never surface
 * ========================================================================== */

describe('search visibility', () => {
  it('never returns an unpublished product', async () => {
    const seller = await approvedSellerAccount();

    const draft = await makeProduct({ seller: seller.seller, channels: [CHANNELS.B2C] });
    draft.name = 'Secret Draft Widget';
    await draft.save();

    await publishedProduct(seller.seller, { name: 'Public Widget' });

    const response = await api().get(`${CATALOG}/search?q=Widget`);
    const names = response.body.data.map((product) => product.name);

    expect(names).toContain('Public Widget');
    expect(names).not.toContain('Secret Draft Widget');
  });

  /**
   * THE gap this phase closed. A seller suspended for fraud previously kept
   * every published listing on the storefront.
   */
  it('never returns a suspended seller product', async () => {
    const admin = await adminAccount();
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Suspended Shop Item' });

    // Visible while approved.
    const before = await api().get(`${CATALOG}/search?q=Suspended`);
    expect(before.body.data.length).toBe(1);

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${seller.seller.id}/suspension`)
      .send({ suspended: true, reason: 'fraud investigation' });

    const after = await api().get(`${CATALOG}/search?q=Suspended`);
    expect(after.body.data).toHaveLength(0);

    // The product itself was NOT modified — the filter is derived, so
    // reinstatement restores it without touching anything.
    const product = await Product.findOne({ name: 'Suspended Shop Item' });
    expect(product.status).toBe(PRODUCT_STATUS.PUBLISHED);

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${seller.seller.id}/suspension`)
      .send({ suspended: false, reason: 'cleared' });

    const restored = await api().get(`${CATALOG}/search?q=Suspended`);
    expect(restored.body.data.length).toBe(1);
  });

  it('hides a suspended seller product from the detail page too', async () => {
    const admin = await adminAccount();
    const seller = await approvedSellerAccount();
    const product = await publishedProduct(seller.seller, { name: 'Detail Item' });

    expect((await api().get(`${CATALOG}/products/${product.id}`)).status).toBe(200);

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${seller.seller.id}/suspension`)
      .send({ suspended: true, reason: 'x' });

    // 404, not 403 — indistinguishable from a product that never existed.
    expect((await api().get(`${CATALOG}/products/${product.id}`)).status).toBe(404);
  });

  it('never returns an unapproved seller product', async () => {
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    const { seller } = await makeSeller({
      user: { _id: account.user.id },
      status: SELLER_STATUS.PENDING,
    });

    await publishedProduct(seller, { name: 'Pending Seller Item' });
    sellerVisibilityService.invalidate();

    const response = await api().get(`${CATALOG}/search?q=Pending`);
    expect(response.body.data).toHaveLength(0);
  });

  it('never exposes B2B pricing in a B2C search result', async () => {
    const seller = await approvedSellerAccount();

    const product = await makeProduct({
      seller: seller.seller,
      channels: [CHANNELS.B2C, CHANNELS.B2B],
      b2c: b2cConfig(),
      b2b: b2bConfig({ wholesalePrice: toMinor('11.11') }),
    });
    product.status = PRODUCT_STATUS.PUBLISHED;
    product.publishedAt = new Date();
    await product.save();

    const response = await api().get(`${CATALOG}/search?q=Test`);
    const serialised = JSON.stringify(response.body);

    expect(response.body.data.length).toBeGreaterThan(0);
    for (const row of response.body.data) expect(row.b2b).toBeNull();

    // The wholesale figure appears nowhere in the payload.
    expect(serialised).not.toContain('1111');
    expect(serialised).not.toContain('wholesalePrice');
    expect(serialised).not.toContain('tierPrices');
  });

  it('never returns a raw Mongoose document', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Shaped Item' });

    const response = await api().get(`${CATALOG}/search?q=Shaped`);
    const row = response.body.data[0];

    expect(row).toHaveProperty('id');
    expect(row).not.toHaveProperty('_id');
    expect(row).not.toHaveProperty('__v');
    // Internal moderation and lifecycle detail stays internal.
    expect(row).not.toHaveProperty('statusHistory');
    expect(row).not.toHaveProperty('reviewNote');
  });

  /** Facets must obey the same rules, or the filter panel becomes the leak. */
  it('computes facets from visible products only', async () => {
    const admin = await adminAccount();
    const visible = await approvedSellerAccount();
    const suspended = await approvedSellerAccount();

    await publishedProduct(visible.seller, { name: 'Visible', brand: 'GoodBrand' });
    await publishedProduct(suspended.seller, { name: 'Hidden', brand: 'SecretBrand' });

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${suspended.seller.id}/suspension`)
      .send({ suspended: true, reason: 'x' });

    const response = await api().get(`${CATALOG}/search/facets`);
    const brands = response.body.data.brands.map((entry) => entry.name);

    expect(brands).toContain('GoodBrand');
    // A facet naming a brand whose only products are hidden is an inference leak.
    expect(brands).not.toContain('SecretBrand');
  });
});

/* ========================================================================== *
 * M6 — relevance
 * ========================================================================== */

describe('relevance ranking', () => {
  async function corpus() {
    const seller = await approvedSellerAccount();

    await publishedProduct(seller.seller, { name: 'Zephyr' });
    await publishedProduct(seller.seller, { name: 'Zephyr Wireless Headphones' });
    await publishedProduct(seller.seller, { name: 'Premium Zephyr Case' });
    await publishedProduct(seller.seller, { name: 'Unrelated Kettle', brand: 'Zephyr' });

    return seller;
  }

  it('ranks an exact name match first, then a prefix, then a contains', async () => {
    await corpus();

    const response = await api().get(`${CATALOG}/search?q=Zephyr&sort=relevance`);
    const names = response.body.data.map((product) => product.name);

    expect(names[0]).toBe('Zephyr');
    expect(names.indexOf('Zephyr Wireless Headphones')).toBeLessThan(
      names.indexOf('Premium Zephyr Case'),
    );
    // A brand-only match ranks below every name match.
    expect(names.indexOf('Unrelated Kettle')).toBe(names.length - 1);
  });

  it('is deterministic — the same search twice returns the same order', async () => {
    await corpus();

    const first = await api().get(`${CATALOG}/search?q=Zephyr&sort=relevance`);
    const second = await api().get(`${CATALOG}/search?q=Zephyr&sort=relevance`);

    expect(second.body.data.map((p) => p.id)).toEqual(first.body.data.map((p) => p.id));
  });

  it('ranks a product matching both terms above one matching either', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Solar Lantern Deluxe' });
    await publishedProduct(seller.seller, { name: 'Solar Panel' });

    const response = await api().get(`${CATALOG}/search?q=Solar%20Lantern&sort=relevance`);
    expect(response.body.data[0].name).toBe('Solar Lantern Deluxe');
  });

  it('falls back to newest when there is nothing to be relevant to', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Anything' });

    const response = await api().get(`${CATALOG}/search?sort=relevance`);
    expect(response.status).toBe(200);
    // Reported honestly rather than pretending relevance was applied.
    expect(response.body.meta.sort).toBe('newest');
  });

  it('paginates without repeating or losing an item', async () => {
    const seller = await approvedSellerAccount();
    for (let i = 0; i < 7; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await publishedProduct(seller.seller, { name: `Paged Item ${i}` });
    }

    const first = await api().get(`${CATALOG}/search?q=Paged&limit=3&page=1`);
    const second = await api().get(`${CATALOG}/search?q=Paged&limit=3&page=2`);

    const firstIds = first.body.data.map((p) => p.id);
    const secondIds = second.body.data.map((p) => p.id);

    expect(firstIds).toHaveLength(3);
    // No overlap: the total order makes pagination stable.
    expect(firstIds.filter((id) => secondIds.includes(id))).toHaveLength(0);
    expect(first.body.meta.pagination.total).toBe(7);
  });
});

/* ========================================================================== *
 * M8/M9 — filters and categories
 * ========================================================================== */

describe('filters and category discovery', () => {
  it('filters by price in integer paise', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, {
      name: 'Cheap Thing',
      mrp: toMinor('100.00'),
      retailPrice: toMinor('100.00'),
      offerPrice: toMinor('50.00'),
    });
    await publishedProduct(seller.seller, {
      name: 'Dear Thing',
      mrp: toMinor('900.00'),
      retailPrice: toMinor('900.00'),
      offerPrice: toMinor('800.00'),
    });

    const response = await api().get(
      `${CATALOG}/search?minPrice=${toMinor('40.00')}&maxPrice=${toMinor('60.00')}`,
    );

    const names = response.body.data.map((p) => p.name);
    expect(names).toContain('Cheap Thing');
    expect(names).not.toContain('Dear Thing');
  });

  it('refuses a reversed price range', async () => {
    const response = await api().get(`${CATALOG}/search?minPrice=5000&maxPrice=100`);
    expect(response.status).toBe(422);
  });

  it('refuses a fractional price', async () => {
    expect((await api().get(`${CATALOG}/search?minPrice=10.5`)).status).toBe(422);
  });

  it('includes descendants when filtering by a parent category', async () => {
    const seller = await approvedSellerAccount();
    const electronics = await makeCategory({ name: 'Electronics' });
    const audio = await makeCategory({ name: 'Audio', parent: electronics._id });

    await publishedProduct(seller.seller, { name: 'Deep Item', category: audio._id });

    const response = await api().get(`${CATALOG}/search?category=${electronics._id}`);

    // A parent category shows what is beneath it, or every top-level category
    // looks empty.
    expect(response.body.data.map((p) => p.name)).toContain('Deep Item');
    expect(response.body.meta.category.name).toBe('Electronics');
    expect(response.body.meta.category.children.map((c) => c.name)).toContain('Audio');
  });

  it('does not match a sibling whose path merely shares a prefix', async () => {
    const seller = await approvedSellerAccount();
    const audio = await makeCategory({ name: 'Audio' });
    const audioCables = await makeCategory({ name: 'Audio Cables' });

    await publishedProduct(seller.seller, { name: 'Cable Item', category: audioCables._id });

    const response = await api().get(`${CATALOG}/search?category=${audio._id}`);
    // `/audio` must not match `/audio-cables`.
    expect(response.body.data).toHaveLength(0);
  });

  it('returns a breadcrumb for a nested category', async () => {
    const electronics = await makeCategory({ name: 'Electronics' });
    const audio = await makeCategory({ name: 'Audio', parent: electronics._id });

    const response = await api().get(`${CATALOG}/search?category=${audio._id}`);
    const names = response.body.meta.category.breadcrumb.map((entry) => entry.name);

    expect(names).toEqual(['Electronics', 'Audio']);
  });

  it('counts only visible products in the category tree', async () => {
    const admin = await adminAccount();
    const visible = await approvedSellerAccount();
    const suspended = await approvedSellerAccount();
    const category = await makeCategory({ name: 'Counted' });

    await publishedProduct(visible.seller, { name: 'Counted A', category: category._id });
    await publishedProduct(suspended.seller, { name: 'Counted B', category: category._id });

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${suspended.seller.id}/suspension`)
      .send({ suspended: true, reason: 'x' });

    const response = await api().get(`${CATALOG}/categories/tree`);
    const entry = response.body.data.categories.find((row) => row.name === 'Counted');

    // One, not two. A count including hidden products makes an
    // empty-looking category the most confusing thing on the page.
    expect(entry.productCount).toBe(1);
  });

  it('filters to products actually in stock', async () => {
    const seller = await approvedSellerAccount();

    const inStock = await publishedProduct(seller.seller, { name: 'Available Item' });
    const outOfStock = await publishedProduct(seller.seller, { name: 'Sold Out Item' });

    await withStock(inStock, 5);
    await withStock(outOfStock, 0);

    const response = await api().get(`${CATALOG}/search?inStockOnly=true&q=Item`);
    const names = response.body.data.map((p) => p.name);

    expect(names).toContain('Available Item');
    expect(names).not.toContain('Sold Out Item');
  });

  /**
   * A product with NO inventory record is not in stock, because checkout will
   * not sell it.
   *
   * This test used to assert the opposite — "no row" counted as available, so a
   * new seller's catalogue was not hidden. But reservation calls `ensureFor`,
   * which creates the record at zero, and the atomic `available >= quantity`
   * update then refuses; so the filter listed products under "In stock only"
   * that no customer could buy. The storefront now agrees with checkout (the
   * checkout half of that is proven in storefrontAvailability.api.test.js).
   * Products created through the service get their record at creation, so a
   * new listing is not hidden by this. Untracked stock is still in stock.
   */
  it('does not treat a product with no inventory record as in stock', async () => {
    const seller = await approvedSellerAccount();
    const recordless = await publishedProduct(seller.seller, { name: 'Recordless Item' });

    // The premise, checked rather than assumed: this product really has no record.
    expect(await Inventory.countDocuments({ product: recordless._id })).toBe(0);

    const response = await api().get(`${CATALOG}/search?inStockOnly=true&q=Recordless`);
    expect(response.body.data.map((p) => p.name)).not.toContain('Recordless Item');
  });

  it('still treats untracked stock as in stock', async () => {
    const seller = await approvedSellerAccount();
    const untracked = await publishedProduct(seller.seller, { name: 'Untracked Item' });
    const inventory = await inventoryService.ensureFor(untracked._id);
    await Inventory.updateOne({ _id: inventory._id }, { $set: { trackInventory: false } });

    const response = await api().get(`${CATALOG}/search?inStockOnly=true&q=Untracked`);
    expect(response.body.data.map((p) => p.name)).toContain('Untracked Item');
  });
});

/* ========================================================================== *
 * M14/M15 — sponsored stays distinguishable
 * ========================================================================== */

/**
 * Categories made the way the application makes them.
 *
 * `makeCategory` above writes paths WITHOUT a trailing slash (`/electronics`,
 * `/electronics/audio`), but the category service stores them WITH one
 * (`/electronics/`, `/electronics/audio/`). Search appended a `/` to the
 * parent's path, which only matched the helper's format — so in the real app a
 * parent category found none of its children's products and counted zero.
 * These categories come from the real admin endpoint, in the real format.
 */
describe('nested categories created through the category service', () => {
  async function category(admin, name, parentId = null) {
    const response = await authed(admin.token)
      .post(`${ADMIN}/categories`)
      .send(parentId ? { name, parentId } : { name });
    expect(response.status).toBe(201);
    return response.body.data.category;
  }

  it('a parent category returns products from its child category', async () => {
    const admin = await adminAccount();
    const seller = await approvedSellerAccount();
    const kitchen = await category(admin, 'Kitchen');
    const mixers = await category(admin, 'Mixers', kitchen.id);
    expect(mixers.path).toBe(`${kitchen.path}mixers/`);

    await publishedProduct(seller.seller, { name: 'Nested Mixer', category: mixers.id });

    const response = await api().get(`${CATALOG}/search?category=${kitchen.id}`);

    expect(response.body.data.map((p) => p.name)).toEqual(['Nested Mixer']);
    expect(response.body.meta.category.children.map((c) => c.name)).toEqual(['Mixers']);
  });

  it('filtering by the child category directly still works', async () => {
    const admin = await adminAccount();
    const seller = await approvedSellerAccount();
    const kitchen = await category(admin, 'Kitchen');
    const mixers = await category(admin, 'Mixers', kitchen.id);
    const cutters = await category(admin, 'Cutters', kitchen.id);

    await publishedProduct(seller.seller, { name: 'Child Mixer', category: mixers.id });
    await publishedProduct(seller.seller, { name: 'Child Cutter', category: cutters.id });

    const response = await api().get(`${CATALOG}/search?category=${mixers.id}`);

    expect(response.body.data.map((p) => p.name)).toEqual(['Child Mixer']);
    expect(response.body.meta.category.children).toEqual([]);
  });

  it('counts a parent category’s own and its children’s products', async () => {
    const admin = await adminAccount();
    const seller = await approvedSellerAccount();
    const kitchen = await category(admin, 'Kitchen');
    const mixers = await category(admin, 'Mixers', kitchen.id);
    const unrelated = await category(admin, 'Garden');

    await publishedProduct(seller.seller, { name: 'In Parent', category: kitchen.id });
    await publishedProduct(seller.seller, { name: 'In Child A', category: mixers.id });
    await publishedProduct(seller.seller, { name: 'In Child B', category: mixers.id });
    await publishedProduct(seller.seller, { name: 'Elsewhere', category: unrelated.id });

    const roots = (await api().get(`${CATALOG}/categories/tree`)).body.data.categories;
    expect(roots.find((row) => row.name === 'Kitchen').productCount).toBe(3);
    expect(roots.find((row) => row.name === 'Garden').productCount).toBe(1);

    const children = (await api().get(`${CATALOG}/categories/tree?parent=${kitchen.id}`)).body.data.categories;
    expect(children.find((row) => row.name === 'Mixers').productCount).toBe(2);
  });

  it('still does not match a sibling whose path merely shares a prefix', async () => {
    const admin = await adminAccount();
    const seller = await approvedSellerAccount();
    const audio = await category(admin, 'Audio');
    const audioCables = await category(admin, 'Audio Cables');

    await publishedProduct(seller.seller, { name: 'Cable Item', category: audioCables.id });

    const response = await api().get(`${CATALOG}/search?category=${audio.id}`);
    expect(response.body.data).toHaveLength(0);

    const roots = (await api().get(`${CATALOG}/categories/tree`)).body.data.categories;
    expect(roots.find((row) => row.name === 'Audio').productCount).toBe(0);
    expect(roots.find((row) => row.name === 'Audio Cables').productCount).toBe(1);
  });
});

describe('sponsored and organic', () => {
  /**
   * STRONGER THAN IT USED TO BE.
   *
   * Search once returned a `sponsored` array beside the results, kept separate
   * by discipline. The pay-per-click system that filled it has been retired and
   * the fixed-placement system that replaced it is served from its own
   * endpoint, so this controller no longer knows advertising exists. There is
   * nothing to merge, mislabel or accidentally rank.
   */
  it('carries no sponsored content at all — it is a separate endpoint now', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Organic Item' });

    const response = await api().get(`${CATALOG}/search`);

    expect(response.status).toBe(200);
    expect(Array.isArray(response.body.data)).toBe(true);
    expect(response.body.meta).not.toHaveProperty('sponsored');
    expect(JSON.stringify(response.body)).not.toContain('isSponsored');
  });

  it('never exposes bid or spend internals in discovery', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Any Item' });

    for (const path of ['/search', '/discover']) {
      const response = await api().get(`${CATALOG}${path}`);
      const serialised = JSON.stringify(response.body);

      for (const secret of ['bidAmount', 'remainingBudget', 'spend', 'budget']) {
        expect(serialised, `${path} exposes ${secret}`).not.toContain(secret);
      }
    }
  });

  it('serves discovery sections from real catalogue data', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, {
      name: 'Discounted Item',
      mrp: toMinor('500.00'),
      retailPrice: toMinor('500.00'),
      offerPrice: toMinor('300.00'),
    });

    const response = await api().get(`${CATALOG}/discover`);
    expect(response.status).toBe(200);

    const { newArrivals, deals, categories } = response.body.data;
    expect(newArrivals.map((p) => p.name)).toContain('Discounted Item');
    // A deal is a genuine reduction, not a product at list price.
    for (const deal of deals) expect(deal.b2c.offerPrice).toBeLessThan(deal.b2c.mrp);
    expect(Array.isArray(categories)).toBe(true);
  });
});

/* ========================================================================== *
 * M16 — nothing found
 * ========================================================================== */

describe('empty results', () => {
  it('offers real alternatives when a search finds nothing', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Existing Thing' });

    const response = await api().get(`${CATALOG}/search?q=nothingmatchesthisatall`);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(0);

    // Real products from the real catalogue, never invented.
    const suggested = response.body.meta.suggestions;
    expect(suggested.products.map((p) => p.name)).toContain('Existing Thing');

    for (const product of suggested.products) {
      const real = await Product.findById(product.id);
      expect(real).not.toBeNull();
      expect(real.status).toBe(PRODUCT_STATUS.PUBLISHED);
    }
  });

  it('does not compute suggestions when results were found', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Found Item' });

    const response = await api().get(`${CATALOG}/search?q=Found`);
    expect(response.body.data.length).toBeGreaterThan(0);
    // Not computed — it would double the cost of the common case.
    expect(response.body.meta.suggestions).toBeNull();
  });
});

/* ========================================================================== *
 * M22 — related products
 * ========================================================================== */

describe('related products', () => {
  it('prefers the same category, then the same brand', async () => {
    const seller = await approvedSellerAccount();
    const category = await makeCategory({ name: 'Related Cat' });
    const other = await makeCategory({ name: 'Other Cat' });

    const source = await publishedProduct(seller.seller, {
      name: 'Source Product',
      category: category._id,
      brand: 'SharedBrand',
    });
    await publishedProduct(seller.seller, {
      name: 'Same Category',
      category: category._id,
      brand: 'DifferentBrand',
    });
    await publishedProduct(seller.seller, {
      name: 'Same Brand Only',
      category: other._id,
      brand: 'SharedBrand',
    });

    const response = await api().get(`${CATALOG}/products/${source.id}/related`);
    const names = response.body.data.products.map((p) => p.name);

    expect(names).not.toContain('Source Product');
    expect(names.indexOf('Same Category')).toBeLessThan(names.indexOf('Same Brand Only'));
  });

  it('never recommends a product a shopper cannot buy', async () => {
    const admin = await adminAccount();
    const seller = await approvedSellerAccount();
    const hidden = await approvedSellerAccount();
    const category = await makeCategory({ name: 'Rec Cat' });

    const source = await publishedProduct(seller.seller, {
      name: 'Rec Source',
      category: category._id,
    });
    await publishedProduct(hidden.seller, { name: 'Hidden Rec', category: category._id });

    const draft = await makeProduct({ seller: seller.seller, channels: [CHANNELS.B2C] });
    draft.name = 'Draft Rec';
    draft.category = category._id;
    await draft.save();

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${hidden.seller.id}/suspension`)
      .send({ suspended: true, reason: 'x' });

    const response = await api().get(`${CATALOG}/products/${source.id}/related`);
    const names = response.body.data.products.map((p) => p.name);

    expect(names).not.toContain('Hidden Rec');
    expect(names).not.toContain('Draft Rec');
  });
});

/* ========================================================================== *
 * M10/M11 — vendor pickers
 * ========================================================================== */

describe('vendor pickers', () => {
  it('lists only the vendor own products', async () => {
    const mine = await approvedSellerAccount();
    const theirs = await approvedSellerAccount();

    await publishedProduct(mine.seller, { name: 'My Product' });
    await publishedProduct(theirs.seller, { name: 'Their Product' });

    const response = await authed(mine.token).get(`${VENDOR}/pickers/products`);
    const names = response.body.data.products.map((p) => p.name);

    expect(response.status).toBe(200);
    expect(names).toContain('My Product');
    // THE cross-seller test.
    expect(names).not.toContain('Their Product');
  });

  it('ignores a seller id supplied by the caller', async () => {
    const mine = await approvedSellerAccount();
    const theirs = await approvedSellerAccount();

    await publishedProduct(mine.seller, { name: 'Mine Only' });
    await publishedProduct(theirs.seller, { name: 'Not Mine' });

    // Every shape of "show me their catalogue".
    const response = await authed(mine.token).get(
      `${VENDOR}/pickers/products?sellerId=${theirs.seller.id}&seller=${theirs.seller.id}`,
    );

    const names = response.body.data.products.map((p) => p.name);
    expect(names).toContain('Mine Only');
    expect(names).not.toContain('Not Mine');
  });

  it('narrows to sellable products when asked', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Live Product' });

    const draft = await makeProduct({ seller: seller.seller, channels: [CHANNELS.B2C] });
    draft.name = 'Draft Product';
    await draft.save();

    const all = await authed(seller.token).get(`${VENDOR}/pickers/products`);
    expect(all.body.data.products.map((p) => p.name)).toContain('Draft Product');

    const sellable = await authed(seller.token).get(
      `${VENDOR}/pickers/products?sellableOnly=true`,
    );
    const names = sellable.body.data.products.map((p) => p.name);
    expect(names).toContain('Live Product');
    expect(names).not.toContain('Draft Product');
  });

  it('escapes a search term in the picker too', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Picker Item' });

    const response = await authed(seller.token).get(`${VENDOR}/pickers/products?q=.*`);
    expect(response.status).toBe(200);
    expect(response.body.data.products).toHaveLength(0);
  });

  it('refuses the picker to a customer', async () => {
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    for (const path of ['/pickers/products', '/pickers/categories']) {
      const response = await authed(customer.token).get(`${VENDOR}${path}`);
      expect(response.status, path).toBeGreaterThanOrEqual(403);
    }
  });

  it('refuses the picker without a token', async () => {
    expect((await api().get(`${VENDOR}/pickers/products`)).status).toBe(401);
  });

  it('returns category paths so identically-named categories are distinguishable', async () => {
    const seller = await approvedSellerAccount();
    const electronics = await makeCategory({ name: 'Electronics' });
    const clothing = await makeCategory({ name: 'Clothing' });
    await makeCategory({ name: 'Accessories', parent: electronics._id });
    await makeCategory({ name: 'Accessories', parent: clothing._id });

    const response = await authed(seller.token).get(
      `${VENDOR}/pickers/categories?q=Accessories`,
    );

    const paths = response.body.data.categories.map((c) => c.path);
    expect(paths).toHaveLength(2);
    expect(new Set(paths).size).toBe(2);
  });

  /**
   * The picker authorises nothing. A vendor bypassing it and posting a
   * competitor's product id gets the same refusal they always did.
   */
  it('does not authorise anything — downstream still refuses a foreign product', async () => {
    const mine = await approvedSellerAccount();
    const theirs = await approvedSellerAccount();
    const foreign = await publishedProduct(theirs.seller, { name: 'Foreign Product' });

    // The campaign endpoint this used to post to was retired with the
    // pay-per-click system; the point it was making is unchanged, so it is made
    // against a route that still exists. A competitor's product is not theirs
    // to read, whatever the picker did or did not list.
    const response = await authed(mine.token).get(`${VENDOR}/products/${foreign.id}`);

    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});

/* ========================================================================== *
 * M28 — the A2 endpoints are unchanged
 * ========================================================================== */

describe('existing catalogue behaviour is preserved', () => {
  it('still serves the original products endpoint with its own shape', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Legacy Item' });

    const response = await api().get(`${CATALOG}/products`);

    expect(response.status).toBe(200);
    expect(response.body.data.map((p) => p.name)).toContain('Legacy Item');
    expect(response.body.meta.pagination).toBeDefined();
    // The A2 endpoint carries no sponsored field — its contract is unchanged.
    expect(response.body.meta.sponsored).toBeUndefined();
  });

  it('still serves the original facets and home endpoints', async () => {
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Home Item' });

    expect((await api().get(`${CATALOG}/facets`)).status).toBe(200);
    expect((await api().get(`${CATALOG}/home`)).status).toBe(200);
    expect((await api().get(`${CATALOG}/categories`)).status).toBe(200);
  });

  it('applies the new seller-visibility rule to the original endpoint too', async () => {
    const admin = await adminAccount();
    const seller = await approvedSellerAccount();
    await publishedProduct(seller.seller, { name: 'Legacy Visibility Item' });

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${seller.seller.id}/suspension`)
      .send({ suspended: true, reason: 'x' });

    // The fix is in the shared filter, so both surfaces get it — a storefront
    // where one endpoint leaks and the other does not is worse than neither.
    const response = await api().get(`${CATALOG}/products`);
    expect(response.body.data.map((p) => p.name)).not.toContain('Legacy Visibility Item');
  });
});

/* ========================================================================== *
 * Service-level behaviour
 * ========================================================================== */

describe('search service', () => {
  it('resolves a category to itself and its descendants', async () => {
    const electronics = await makeCategory({ name: 'Svc Electronics' });
    const audio = await makeCategory({ name: 'Svc Audio', parent: electronics._id });
    const headphones = await makeCategory({ name: 'Svc Headphones', parent: audio._id });

    const scope = await searchService.resolveCategoryScope(electronics._id);

    expect(scope.ids.map(String)).toContain(String(headphones._id));
    expect(scope.ids).toHaveLength(3);
    // Only DIRECT children, not the whole subtree.
    expect(scope.children.map((c) => c.name)).toEqual(['Svc Audio']);
  });

  it('returns null for an inactive category', async () => {
    const category = await makeCategory({ name: 'Inactive Cat' });
    await Category.updateOne({ _id: category._id }, { $set: { isActive: false } });

    expect(await searchService.resolveCategoryScope(category._id)).toBeNull();
  });

  it('excludes hidden sellers from the shared visibility set', async () => {
    const seller = await approvedSellerAccount();
    await SellerProfile.updateOne(
      { _id: seller.seller._id },
      { $set: { status: SELLER_STATUS.SUSPENDED } },
    );
    sellerVisibilityService.invalidate();

    const hidden = await sellerVisibilityService.hiddenSellerIds();
    expect(hidden.map(String)).toContain(String(seller.seller._id));
    expect(await sellerVisibilityService.isSellerSellable(seller.seller._id)).toBe(false);
  });
});
