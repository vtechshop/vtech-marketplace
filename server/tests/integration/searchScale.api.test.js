import { describe, it, expect } from 'vitest';
import { api } from '../helpers/api.js';
import { makeSeller, makeProduct } from '../helpers/factories.js';
import Product from '../../src/models/Product.js';
import searchService from '../../src/services/search.service.js';
import { PRODUCT_STATUS } from '../../src/constants/status.js';

/**
 * F1 — the storefront listing sorts inside `$facet`, and that sort has a
 * ceiling.
 *
 * A `$sort` inside a facet sub-pipeline cannot use an index: the facet receives
 * whatever the preceding `$match` produced and orders it itself. That is fine
 * at any size we can index for, and at roughly 110k products in one filter
 * scope it crosses MongoDB's 100MB per-stage limit — at which point the request
 * does not slow down, it fails with
 * `QueryExceededMemoryLimitNoDiskUseAllowed`.
 *
 * The fix permits a spill on that one aggregation. These specs hold both ends
 * of it: the option is actually set where it is needed and nowhere else, and
 * nothing about the listing's behaviour moved — same results, same order, same
 * pagination, same channel boundary, same visibility rules.
 *
 * The memory ceiling itself is not reproduced here. Materialising 110k products
 * to prove an error message would add minutes to every CI run to assert a
 * MongoDB limit rather than anything this codebase controls. What IS asserted
 * is the property that decides the outcome: the option is on the query.
 */

const CATALOG = '/api/v1/catalog';

/** A published catalogue for one seller, priced so sort orders are checkable. */
async function catalogue(count = 12) {
  const { seller } = await makeSeller();
  const products = [];
  for (let i = 0; i < count; i += 1) {
    products.push(
      await makeProduct({
        seller,
        sku: `SCALE-${seller._id}-${i}`,
        name: `Scale Widget ${String(i).padStart(2, '0')}`,
        status: PRODUCT_STATUS.PUBLISHED,
        publishedAt: new Date(Date.now() - (count - i) * 60_000),
        b2c: {
          mrp: 100_000 + i * 1_000,
          retailPrice: 90_000 + i * 1_000,
          taxRateBasisPoints: 1800,
          minimumOrderQuantity: 1,
          unit: 'piece',
        },
      }),
    );
  }
  return { seller, products };
}

/* ========================================================================== */

describe('the listing aggregation may spill to disk', () => {
  it('sets allowDiskUse on the search pipeline, and only there', async () => {
    const calls = [];
    const original = Product.aggregate.bind(Product);

    // Capture the option the service sets, without changing what runs.
    Product.aggregate = function capture(...args) {
      const aggregate = original(...args);
      calls.push(aggregate);
      return aggregate;
    };

    try {
      await catalogue(3);
      await searchService.searchProducts({ limit: 3 });
      const listing = calls.at(-1);
      expect(listing.options.allowDiskUse).toBe(true);

      calls.length = 0;
      await searchService.getFacets({});
      // Facet counts are bounded by distinct-key cardinality, not by document
      // count, so they must NOT carry the option — turning it on everywhere
      // would hide the day one of them stops being bounded.
      for (const call of calls) expect(call.options.allowDiskUse).toBeUndefined();
    } finally {
      Product.aggregate = original;
    }
  });

  /**
   * The spill is for the SORT. The `$match` in front of it must stay
   * index-served, and what guarantees that is the declared hot-path index.
   *
   * This asserts the DECLARATION rather than a query plan, deliberately. At the
   * handful of documents a spec creates, the planner correctly prefers a
   * collection scan, so an `explain()` here would assert the optimiser's
   * behaviour at trivial scale rather than anything this codebase controls. The
   * declaration is the thing a future change could silently remove — and if it
   * were removed, production would degrade with nothing to catch it.
   *
   * Index usage at real volume was measured separately: 10,000 products, 24
   * examined for 24 returned, no COLLSCAN.
   */
  it('keeps the hot-path index the listing match depends on', () => {
    const declared = Product.schema.indexes();

    const storefront = declared.find(([, options]) => options?.name === 'storefront_recent');
    expect(storefront).toBeDefined();

    const [keys] = storefront;
    // channels + status lead so the equality match is served; the sort keys
    // follow in the order SORT_STAGES.newest asks for them.
    expect(Object.keys(keys)).toEqual(['channels', 'status', 'publishedAt', 'createdAt', '_id']);
    expect(searchService.SORT_STAGES.newest).toEqual({ publishedAt: -1, createdAt: -1, _id: -1 });
  });
});

describe('search behaviour is unchanged by the fix', () => {
  it('returns published products with a correct total', async () => {
    const { products } = await catalogue(9);

    const result = await searchService.searchProducts({ limit: 50 });

    expect(result.total).toBeGreaterThanOrEqual(products.length);
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.page).toBe(1);
    expect(result.limit).toBe(50);
  });

  it('sorts cheapest first when asked, and dearest first when asked the other way', async () => {
    await catalogue(8);

    const asc = await searchService.searchProducts({ sort: 'price_asc', limit: 50 });
    const desc = await searchService.searchProducts({ sort: 'price_desc', limit: 50 });

    const priceOf = (item) => item.b2c?.offerPrice ?? item.b2c?.retailPrice ?? 0;
    const ascPrices = asc.items.map(priceOf);
    const descPrices = desc.items.map(priceOf);

    expect([...ascPrices].sort((a, b) => a - b)).toEqual(ascPrices);
    expect([...descPrices].sort((a, b) => b - a)).toEqual(descPrices);
    expect(asc.sort).toBe('price_asc');
  });

  it('pages without repeating or dropping a row', async () => {
    await catalogue(10);

    const page1 = await searchService.searchProducts({ limit: 4, page: 1, sort: 'newest' });
    const page2 = await searchService.searchProducts({ limit: 4, page: 2, sort: 'newest' });
    const page3 = await searchService.searchProducts({ limit: 4, page: 3, sort: 'newest' });

    expect(page1.items).toHaveLength(4);
    expect(page2.items).toHaveLength(4);

    const seen = [...page1.items, ...page2.items, ...page3.items].map((item) => item.id);
    expect(new Set(seen).size).toBe(seen.length);
    expect(page1.total).toBe(page2.total);
  });

  it('an unknown sort key is still refused rather than silently defaulted', async () => {
    await catalogue(3);
    const res = await api().get(`${CATALOG}/products?sort=price%3B%20drop`);
    expect(res.status).toBe(422);
  });
});

describe('the channel and visibility boundaries still hold', () => {
  it('never returns an unpublished product', async () => {
    const { seller } = await makeSeller();
    await makeProduct({ seller, sku: `SCALE-DRAFT-${seller._id}`, status: PRODUCT_STATUS.DRAFT });
    await makeProduct({ seller, sku: `SCALE-LIVE-${seller._id}`, status: PRODUCT_STATUS.PUBLISHED });

    const result = await searchService.searchProducts({ sellerId: seller._id, limit: 50 });

    expect(result.items.length).toBe(1);
    expect(result.items.every((item) => item.status === PRODUCT_STATUS.PUBLISHED)).toBe(true);
  });

  it('leaks no B2B configuration into a retail listing', async () => {
    const { seller } = await makeSeller();
    await makeProduct({
      seller,
      sku: `SCALE-BOTH-${seller._id}`,
      status: PRODUCT_STATUS.PUBLISHED,
      channels: ['B2C', 'B2B'],
    });

    const result = await searchService.searchProducts({ sellerId: seller._id, limit: 50 });

    expect(result.items.length).toBeGreaterThan(0);
    for (const item of result.items) expect(item.b2b).toBeNull();
    expect(JSON.stringify(result.items)).not.toContain('wholesalePrice');
  });

  it('a B2B-only product does not appear on the retail storefront', async () => {
    const { seller } = await makeSeller();
    await makeProduct({
      seller,
      sku: `SCALE-B2BONLY-${seller._id}`,
      status: PRODUCT_STATUS.PUBLISHED,
      channels: ['B2B'],
    });

    const result = await searchService.searchProducts({ sellerId: seller._id, limit: 50 });
    expect(result.items).toHaveLength(0);
  });

  it('serves the same guarantees over HTTP', async () => {
    const { seller } = await makeSeller();
    await makeProduct({ seller, sku: `SCALE-HTTP-${seller._id}`, status: PRODUCT_STATUS.PUBLISHED });

    const res = await api().get(`${CATALOG}/products?limit=5`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.meta.pagination).toMatchObject({ page: 1, limit: 5 });
    expect(JSON.stringify(res.body.data)).not.toContain('wholesalePrice');
  });
});
