import { describe, it, expect, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';

/**
 * /api/v1/catalog — the public storefront.
 *
 * The security question this file exists to answer: can a retail shopper, by
 * any route or query parameter, see a wholesale-only listing, an unpublished
 * listing, or wholesale pricing? Every other assertion here is secondary.
 */

const BASE = '/api/v1/catalog';

/** Publish a product so it is actually visible to the storefront. */
async function publish(product) {
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  return product;
}

let seller;

beforeEach(async () => {
  ({ seller } = await makeSeller());
});

async function seedRetail(overrides = {}, b2cOverrides = {}) {
  return publish(
    await makeProduct({
      seller,
      channels: [CHANNELS.B2C],
      b2c: b2cConfig(b2cOverrides),
      ...overrides,
    }),
  );
}

describe('public access', () => {
  it('serves the storefront without a token', async () => {
    await seedRetail({ name: 'Anonymous Visible' });

    const res = await api().get(`${BASE}/products`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveLength(1);
  });

  it('serves the same storefront to a signed-in customer', async () => {
    await seedRetail({ name: 'Signed In Visible' });
    const { token } = await registerAndLogin();

    const res = await authed(token).get(`${BASE}/products`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
  });

  it('ignores an invalid token rather than rejecting the visitor', async () => {
    await seedRetail();

    const res = await api().get(`${BASE}/products`).set('Authorization', 'Bearer garbage');
    // optionalAuthenticate treats a bad token as no token — a browsing shopper
    // with a stale token must not be shown an error page.
    expect(res.status).toBe(200);
  });
});

describe('B2C visibility is the security boundary (§14, §68.42)', () => {
  it('never lists a B2B-only product', async () => {
    await seedRetail({ name: 'Retail Item' });
    await publish(
      await makeProduct({ seller, channels: [CHANNELS.B2B], name: 'Wholesale Only', sku: 'WO-1' }),
    );

    const res = await api().get(`${BASE}/products`);

    const names = res.body.data.map((p) => p.name);
    expect(names).toContain('Retail Item');
    expect(names).not.toContain('Wholesale Only');
    expect(res.body.meta.pagination.total).toBe(1);
  });

  it('404s on the detail route for a B2B-only product', async () => {
    const wholesale = await publish(
      await makeProduct({ seller, channels: [CHANNELS.B2B], sku: 'WO-2' }),
    );

    const res = await api().get(`${BASE}/products/${wholesale._id}`);
    expect(res.status).toBe(404);
  });

  it('never lists an unpublished product', async () => {
    await makeProduct({ seller, channels: [CHANNELS.B2C], name: 'Still A Draft' });

    const res = await api().get(`${BASE}/products`);
    expect(res.body.data).toHaveLength(0);
  });

  it('404s identically for a draft and a nonexistent product', async () => {
    const draft = await makeProduct({ seller, channels: [CHANNELS.B2C], sku: 'DR-1' });

    const hidden = await api().get(`${BASE}/products/${draft._id}`);
    const missing = await api().get(`${BASE}/products/${new mongoose.Types.ObjectId()}`);

    expect(hidden.status).toBe(404);
    expect(hidden.body.message).toBe(missing.body.message);
  });

  it('no filter combination can widen visibility past B2C', async () => {
    await publish(
      await makeProduct({ seller, channels: [CHANNELS.B2B], brand: 'Acme', sku: 'WO-3' }),
    );

    // Narrowing can only remove; it must never surface a wholesale listing.
    for (const qs of [
      '?brand=Acme',
      '?q=Test',
      '?minPrice=0&maxPrice=99999999',
      '?sort=price_asc',
      '?sort=discount',
      `?category=${new mongoose.Types.ObjectId()}`,
    ]) {
      const res = await api().get(`${BASE}/products${qs}`);
      expect(res.status, qs).toBe(200);
      expect(res.body.data, qs).toHaveLength(0);
    }
  });
});

describe('B2B configuration never reaches a retail shopper (rule 7)', () => {
  it('nulls b2b on a BOTH-channel product', async () => {
    await publish(
      await makeProduct({
        seller,
        channels: [CHANNELS.B2C, CHANNELS.B2B],
        name: 'Sold Both Ways',
        b2c: b2cConfig(),
        b2b: b2bConfig(),
      }),
    );

    const list = await api().get(`${BASE}/products`);
    const product = list.body.data[0];

    expect(product.name).toBe('Sold Both Ways');
    expect(product.b2c).not.toBeNull();
    // The listing IS offered wholesale, and the shopper may know that...
    expect(product.channels).toContain('B2B');
    // ...but none of the wholesale terms travel.
    expect(product.b2b).toBeNull();
  });

  it('nulls b2b on the detail route too', async () => {
    const both = await publish(
      await makeProduct({
        seller,
        channels: [CHANNELS.B2C, CHANNELS.B2B],
        sku: 'BOTH-1',
      }),
    );

    const res = await api().get(`${BASE}/products/${both._id}`);

    expect(res.status).toBe(200);
    expect(res.body.data.product.b2b).toBeNull();
  });

  it('leaks no wholesale term anywhere in the serialised payload', async () => {
    await publish(
      await makeProduct({
        seller,
        channels: [CHANNELS.B2C, CHANNELS.B2B],
        sku: 'LEAK-1',
        b2b: b2bConfig({
          wholesalePrice: toMinor('180.00'),
          paymentTerms: 'SECRET-50-PERCENT-ADVANCE',
          terms: { payment: 'SECRET-NET-30' },
        }),
      }),
    );

    const raw = JSON.stringify((await api().get(`${BASE}/products`)).body);

    expect(raw).not.toContain('SECRET-50-PERCENT-ADVANCE');
    expect(raw).not.toContain('SECRET-NET-30');
    expect(raw).not.toContain('wholesalePrice');
    expect(raw).not.toContain('tierPrices');
    expect(raw).not.toContain('moq');
  });
});

describe('search', () => {
  it('matches on name, brand and sku', async () => {
    await seedRetail({ name: 'Stainless Steel Kettle', brand: 'Prestige', sku: 'KET-9911' });
    await seedRetail({ name: 'Cotton Bedsheet', brand: 'Bombay Dyeing', sku: 'BED-1' });

    for (const [term, expected] of [
      ['Kettle', 'Stainless Steel Kettle'],
      ['prestige', 'Stainless Steel Kettle'],
      ['KET-9911', 'Stainless Steel Kettle'],
      ['bedsheet', 'Cotton Bedsheet'],
    ]) {
      const res = await api().get(`${BASE}/products?q=${encodeURIComponent(term)}`);
      expect(res.body.data.map((p) => p.name), term).toContain(expected);
    }
  });

  it('is case-insensitive and returns nothing for no match', async () => {
    await seedRetail({ name: 'Ceramic Mug' });

    expect((await api().get(`${BASE}/products?q=CERAMIC`)).body.data).toHaveLength(1);
    expect((await api().get(`${BASE}/products?q=nothingmatchesthis`)).body.data).toHaveLength(0);
  });

  it('treats regex metacharacters as literal text', async () => {
    await seedRetail({ name: 'Plain Product' });

    // An unescaped `.*` would match everything and quietly turn search into
    // "show me the catalogue".
    const res = await api().get(`${BASE}/products?q=${encodeURIComponent('.*')}`);
    expect(res.body.data).toHaveLength(0);
  });
});

describe('filters', () => {
  it('filters by brand, exactly and case-insensitively', async () => {
    await seedRetail({ name: 'A', brand: 'Prestige', sku: 'F-1' });
    await seedRetail({ name: 'B', brand: 'Butterfly', sku: 'F-2' });

    const res = await api().get(`${BASE}/products?brand=prestige`);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].brand).toBe('Prestige');
  });

  it('filters on the EFFECTIVE price, not the list price', async () => {
    // Offer price ₹99 on a ₹500 list price. A filter of "under ₹150" must
    // include it; filtering on retailPrice would wrongly exclude it.
    await seedRetail(
      { name: 'Discounted', sku: 'P-1' },
      { mrp: toMinor('600.00'), retailPrice: toMinor('500.00'), offerPrice: toMinor('99.00') },
    );
    await seedRetail(
      { name: 'Full Price', sku: 'P-2' },
      { mrp: toMinor('300.00'), retailPrice: toMinor('300.00'), offerPrice: undefined },
    );

    const cheap = await api().get(`${BASE}/products?maxPrice=${toMinor('150.00')}`);
    expect(cheap.body.data.map((p) => p.name)).toEqual(['Discounted']);

    const dear = await api().get(`${BASE}/products?minPrice=${toMinor('200.00')}`);
    expect(dear.body.data.map((p) => p.name)).toEqual(['Full Price']);
  });

  it('rejects an inverted price range', async () => {
    const res = await api().get(`${BASE}/products?minPrice=50000&maxPrice=100`);
    expect(res.status).toBe(422);
  });

  it('rejects a non-integer price', async () => {
    const res = await api().get(`${BASE}/products?minPrice=99.5`);
    expect(res.status).toBe(422);
  });

  it('filters by category id at the Product.category boundary', async () => {
    const categoryA = new mongoose.Types.ObjectId();
    await seedRetail({ name: 'In Category A', category: categoryA, sku: 'C-1' });
    await seedRetail({ name: 'Elsewhere', sku: 'C-2' });

    const res = await api().get(`${BASE}/products?category=${categoryA}`);
    expect(res.body.data.map((p) => p.name)).toEqual(['In Category A']);
  });

  it('rejects a malformed category id', async () => {
    const res = await api().get(`${BASE}/products?category=not-an-id`);
    expect(res.status).toBe(422);
  });
});

describe('sorting', () => {
  beforeEach(async () => {
    await seedRetail(
      { name: 'Beta', sku: 'S-1' },
      { mrp: toMinor('300.00'), retailPrice: toMinor('300.00'), offerPrice: toMinor('200.00') },
    );
    await seedRetail(
      { name: 'Alpha', sku: 'S-2' },
      { mrp: toMinor('150.00'), retailPrice: toMinor('100.00'), offerPrice: undefined },
    );
    await seedRetail(
      { name: 'Gamma', sku: 'S-3' },
      { mrp: toMinor('900.00'), retailPrice: toMinor('900.00'), offerPrice: toMinor('450.00') },
    );
  });

  it('sorts by effective price ascending', async () => {
    const res = await api().get(`${BASE}/products?sort=price_asc`);
    // 100, 200, 450
    expect(res.body.data.map((p) => p.name)).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('sorts by effective price descending', async () => {
    const res = await api().get(`${BASE}/products?sort=price_desc`);
    expect(res.body.data.map((p) => p.name)).toEqual(['Gamma', 'Beta', 'Alpha']);
  });

  it('sorts by name', async () => {
    const res = await api().get(`${BASE}/products?sort=name_asc`);
    expect(res.body.data.map((p) => p.name)).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('sorts by discount, deepest first', async () => {
    // Gamma 50% off, Beta 33%, Alpha 33% (150 -> 100)
    const res = await api().get(`${BASE}/products?sort=discount`);
    expect(res.body.data[0].name).toBe('Gamma');
  });

  it('rejects an unknown sort key rather than silently defaulting', async () => {
    const res = await api().get(`${BASE}/products?sort=cheapest`);
    expect(res.status).toBe(422);
  });
});

describe('pagination', () => {
  beforeEach(async () => {
    for (let i = 0; i < 7; i += 1) {
      await seedRetail({ name: `Item ${String(i).padStart(2, '0')}`, sku: `PG-${i}` });
    }
  });

  it('pages with a correct envelope', async () => {
    const res = await api().get(`${BASE}/products?page=1&limit=3&sort=name_asc`);

    expect(res.body.data).toHaveLength(3);
    expect(res.body.meta.pagination).toMatchObject({
      page: 1,
      limit: 3,
      total: 7,
      totalPages: 3,
      hasNextPage: true,
      hasPrevPage: false,
    });
  });

  it('returns the tail on the last page', async () => {
    const res = await api().get(`${BASE}/products?page=3&limit=3&sort=name_asc`);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.meta.pagination.hasNextPage).toBe(false);
  });

  it('does not repeat or drop a product across pages', async () => {
    const seen = [];
    for (const page of [1, 2, 3]) {
      const res = await api().get(`${BASE}/products?page=${page}&limit=3&sort=name_asc`);
      seen.push(...res.body.data.map((p) => p.id));
    }
    expect(new Set(seen).size).toBe(7);
  });

  it('caps the page size so a visitor cannot request the whole catalogue', async () => {
    const res = await api().get(`${BASE}/products?limit=5000`);
    expect(res.status).toBe(422);
  });

  it('rejects page 0', async () => {
    expect((await api().get(`${BASE}/products?page=0`)).status).toBe(422);
  });
});

describe('facets', () => {
  it('reports brands and the price range of visible products only', async () => {
    await seedRetail(
      { name: 'A', brand: 'Prestige', sku: 'FA-1' },
      { mrp: toMinor('200.00'), retailPrice: toMinor('100.00'), offerPrice: undefined },
    );
    await seedRetail(
      { name: 'B', brand: 'Prestige', sku: 'FA-2' },
      { mrp: toMinor('900.00'), retailPrice: toMinor('800.00'), offerPrice: undefined },
    );
    // Wholesale-only and draft products must not shape the retail filter panel.
    await publish(
      await makeProduct({ seller, channels: [CHANNELS.B2B], brand: 'Hidden', sku: 'FA-3' }),
    );
    await makeProduct({ seller, channels: [CHANNELS.B2C], brand: 'Draft', sku: 'FA-4' });

    const res = await api().get(`${BASE}/facets`);

    expect(res.status).toBe(200);
    expect(res.body.data.brands).toEqual([{ name: 'Prestige', count: 2 }]);
    expect(res.body.data.priceRange).toEqual({
      min: toMinor('100.00'),
      max: toMinor('800.00'),
    });
    expect(res.body.data.total).toBe(2);
  });

  it('returns empty structures for an empty catalogue', async () => {
    const res = await api().get(`${BASE}/facets`);
    expect(res.body.data.brands).toEqual([]);
    expect(res.body.data.priceRange).toEqual({ min: null, max: null });
  });
});

describe('home sections', () => {
  it('returns new arrivals and genuine deals', async () => {
    await seedRetail(
      { name: 'Half Off', sku: 'H-1' },
      { mrp: toMinor('1000.00'), retailPrice: toMinor('1000.00'), offerPrice: toMinor('500.00') },
    );
    await seedRetail(
      { name: 'No Discount', sku: 'H-2' },
      { mrp: toMinor('100.00'), retailPrice: toMinor('100.00'), offerPrice: undefined },
    );

    const res = await api().get(`${BASE}/home`);

    expect(res.status).toBe(200);
    expect(res.body.data.newArrivals).toHaveLength(2);
    // A product at list price is not a deal.
    expect(res.body.data.deals.map((p) => p.name)).toEqual(['Half Off']);
    expect(res.body.data.totalPublished).toBe(2);
  });

  it('never puts a wholesale product on the homepage', async () => {
    await publish(await makeProduct({ seller, channels: [CHANNELS.B2B], sku: 'H-3' }));

    const res = await api().get(`${BASE}/home`);
    expect(res.body.data.newArrivals).toHaveLength(0);
    expect(res.body.data.deals).toHaveLength(0);
  });
});

describe('the DTO contract holds on the storefront', () => {
  it('returns frozen ids-as-strings with no Mongoose surface', async () => {
    await seedRetail({ name: 'Shape Check', sku: 'SC-1' });

    const product = (await api().get(`${BASE}/products`)).body.data[0];

    expect(typeof product.id).toBe('string');
    expect(product._id).toBeUndefined();
    expect(product.__v).toBeUndefined();
    expect(product.effectivePrice).toBeUndefined(); // aggregation scratch field
    expect(product.discountBasisPoints).toBeUndefined();
    expect(Number.isInteger(product.b2c.retailPrice)).toBe(true);
  });
});
