import { describe, it, expect } from 'vitest';
import { authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct } from '../helpers/factories.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import User from '../../src/models/User.js';
import { ROLES } from '../../src/constants/roles.js';
import { SELLER_STATUS } from '../../src/constants/status.js';

/**
 * F2 — the low-stock filter must run in the DATABASE.
 *
 * THE BUG THIS FILE PINS DOWN
 * ---------------------------
 * `listForSeller` used to page the seller's whole inventory and then drop
 * non-matching rows from the page in JavaScript. Two things followed, and the
 * second is the one that costs money:
 *
 *   1. `total` counted the unfiltered set, so the paginator advertised pages
 *      that came back empty.
 *   2. A low-stock row beyond page one was never shown at all. The bigger the
 *      catalogue, the more reliably a restock alert was hidden from the only
 *      person who could act on it.
 *
 * The fixture below is built so the low-stock row is deliberately NOT on the
 * first page under the default sort — which is the case the old code failed.
 */

const VENDOR = '/api/v1/vendor';

/** An APPROVED seller with a signed-in session, so the real routes are usable. */
async function approvedSeller() {
  const session = await registerAndLogin({ role: 'VENDOR' });
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.VENDOR } });
  // makeSeller reads `user._id`, and registerAndLogin returns a plain object.
  const { seller } = await makeSeller({
    user: { _id: session.user.id },
    status: SELLER_STATUS.APPROVED,
  });
  return { ...session, seller };
}

/**
 * `count` products for one seller. `lowStockAt` names the indexes that should
 * be low, and rows are written oldest-first so a later index sorts LAST under
 * `updatedAt: -1`.
 */
async function stockedCatalogue(seller, { count, lowStockAt = [] }) {
  const products = [];
  for (let i = 0; i < count; i += 1) {
    const product = await makeProduct({ seller: seller._id, sku: `LOWSTOCK-${seller._id}-${i}` });
    const low = lowStockAt.includes(i);
    await Inventory.create({
      product: product._id,
      seller: seller._id,
      mode: 'SHARED',
      buckets: {
        ALL: { onHand: low ? 2 : 500, reserved: 0, available: low ? 2 : 500 },
        B2C: { onHand: 0, reserved: 0, available: 0 },
        B2B: { onHand: 0, reserved: 0, available: 0 },
      },
      trackInventory: true,
      lowStockThreshold: low ? 10 : 0,
      // Oldest first, so index 0 sorts last under `updatedAt: -1`.
      updatedAt: new Date(Date.now() - (count - i) * 60_000),
    });
    products.push(product);
  }
  return products;
}

/* ========================================================================== */

describe('the low-stock filter runs in the database', () => {
  it('returns a total that counts the FILTERED set, not the whole catalogue', async () => {
    const vendor = await approvedSeller();
    await stockedCatalogue(vendor.seller, { count: 9, lowStockAt: [0, 1] });

    const all = await inventoryService.listForSeller(vendor.seller._id, { limit: 20 });
    const low = await inventoryService.listForSeller(vendor.seller._id, { limit: 20, lowStockOnly: true });

    expect(all.total).toBe(9);
    expect(low.total).toBe(2);
    expect(low.items).toHaveLength(2);
  });

  it('finds a low-stock row that does not fall on the first page', async () => {
    const vendor = await approvedSeller();
    // Index 0 is low AND sorts LAST — page 1 of an unfiltered listing misses it.
    await stockedCatalogue(vendor.seller, { count: 9, lowStockAt: [0] });

    const unfilteredPageOne = await inventoryService.listForSeller(vendor.seller._id, { limit: 3, page: 1 });
    const lowIsOnPageOne = unfilteredPageOne.items.some((row) => row.lowStockThreshold > 0);
    expect(lowIsOnPageOne).toBe(false); // the fixture is arranged as intended

    const low = await inventoryService.listForSeller(vendor.seller._id, { limit: 3, page: 1, lowStockOnly: true });
    expect(low.total).toBe(1);
    expect(low.items).toHaveLength(1);
    expect(low.items[0].lowStockThreshold).toBe(10);
  });

  it('never advertises a page it cannot fill', async () => {
    const vendor = await approvedSeller();
    await stockedCatalogue(vendor.seller, { count: 12, lowStockAt: [3] });

    const limit = 3;
    const first = await inventoryService.listForSeller(vendor.seller._id, { limit, page: 1, lowStockOnly: true });
    const pages = Math.ceil(first.total / limit);

    expect(first.total).toBe(1);
    expect(pages).toBe(1);

    // Every page the metadata claims exists must carry rows.
    for (let page = 1; page <= pages; page += 1) {
      const result = await inventoryService.listForSeller(vendor.seller._id, { limit, page, lowStockOnly: true });
      expect(result.items.length).toBeGreaterThan(0);
    }
  });

  it('paginates the filtered set correctly across pages', async () => {
    const vendor = await approvedSeller();
    await stockedCatalogue(vendor.seller, { count: 10, lowStockAt: [0, 2, 4, 6, 8] });

    const page1 = await inventoryService.listForSeller(vendor.seller._id, { limit: 2, page: 1, lowStockOnly: true });
    const page2 = await inventoryService.listForSeller(vendor.seller._id, { limit: 2, page: 2, lowStockOnly: true });
    const page3 = await inventoryService.listForSeller(vendor.seller._id, { limit: 2, page: 3, lowStockOnly: true });

    expect(page1.total).toBe(5);
    expect([page1.items.length, page2.items.length, page3.items.length]).toEqual([2, 2, 1]);

    const ids = [...page1.items, ...page2.items, ...page3.items].map((row) => row._id.toString());
    expect(new Set(ids).size).toBe(5); // no row repeated across pages
  });

  it('matches the model\'s own isLowStock rule, including SPLIT mode', async () => {
    const vendor = await approvedSeller();
    const product = await makeProduct({ seller: vendor.seller._id, sku: `SPLIT-${vendor.seller._id}` });
    await Inventory.create({
      product: product._id,
      seller: vendor.seller._id,
      mode: 'SPLIT',
      buckets: {
        ALL: { onHand: 0, reserved: 0, available: 0 },
        // 3 + 4 = 7 available, at a threshold of 10 — low.
        B2C: { onHand: 3, reserved: 0, available: 3 },
        B2B: { onHand: 4, reserved: 0, available: 4 },
      },
      trackInventory: true,
      lowStockThreshold: 10,
    });

    const low = await inventoryService.listForSeller(vendor.seller._id, { lowStockOnly: true });

    expect(low.total).toBe(1);
    // The query and the serialiser must agree, or the UI labels a row the
    // filter did not select.
    expect(low.items[0].toSellerJSON().isLowStock).toBe(true);
  });

  it('excludes a row that does not track inventory, and one with no threshold', async () => {
    const vendor = await approvedSeller();
    const untracked = await makeProduct({ seller: vendor.seller._id, sku: `UNTRACKED-${vendor.seller._id}` });
    const noThreshold = await makeProduct({ seller: vendor.seller._id, sku: `NOTHRESH-${vendor.seller._id}` });

    await Inventory.create({
      product: untracked._id,
      seller: vendor.seller._id,
      mode: 'SHARED',
      buckets: { ALL: { onHand: 1, reserved: 0, available: 1 }, B2C: { onHand: 0, reserved: 0, available: 0 }, B2B: { onHand: 0, reserved: 0, available: 0 } },
      trackInventory: false,
      lowStockThreshold: 10,
    });
    await Inventory.create({
      product: noThreshold._id,
      seller: vendor.seller._id,
      mode: 'SHARED',
      buckets: { ALL: { onHand: 1, reserved: 0, available: 1 }, B2C: { onHand: 0, reserved: 0, available: 0 }, B2B: { onHand: 0, reserved: 0, available: 0 } },
      trackInventory: true,
      lowStockThreshold: 0,
    });

    const low = await inventoryService.listForSeller(vendor.seller._id, { lowStockOnly: true });
    expect(low.total).toBe(0);
  });
});

describe('the ordinary inventory listing is unchanged', () => {
  it('returns every row, newest movement first, with the same response shape', async () => {
    const vendor = await approvedSeller();
    await stockedCatalogue(vendor.seller, { count: 5, lowStockAt: [1] });

    const result = await inventoryService.listForSeller(vendor.seller._id, { limit: 20 });

    expect(result).toMatchObject({ total: 5, page: 1, limit: 20 });
    expect(result.items).toHaveLength(5);

    const times = result.items.map((row) => new Date(row.updatedAt).getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  it('is reachable over HTTP with the same envelope', async () => {
    const vendor = await approvedSeller();
    await stockedCatalogue(vendor.seller, { count: 4, lowStockAt: [0] });

    const plain = await authed(vendor.token).get(`${VENDOR}/inventory?limit=10`);
    const low = await authed(vendor.token).get(`${VENDOR}/inventory?lowStockOnly=true&limit=10`);

    expect(plain.status).toBe(200);
    expect(low.status).toBe(200);
    expect(plain.body.meta.pagination.total).toBe(4);
    expect(low.body.meta.pagination.total).toBe(1);
    expect(low.body.meta.pagination.totalPages).toBe(1);
    expect(low.body.data).toHaveLength(1);
  });
});

describe('seller isolation survives the new filter', () => {
  it('one seller never sees another seller\'s low stock', async () => {
    const a = await approvedSeller();
    const b = await approvedSeller();
    await stockedCatalogue(a.seller, { count: 3, lowStockAt: [0, 1] });
    await stockedCatalogue(b.seller, { count: 3, lowStockAt: [0, 1, 2] });

    const lowA = await inventoryService.listForSeller(a.seller._id, { lowStockOnly: true });
    const lowB = await inventoryService.listForSeller(b.seller._id, { lowStockOnly: true });

    expect(lowA.total).toBe(2);
    expect(lowB.total).toBe(3);

    const sellersInA = new Set(lowA.items.map((row) => row.seller.toString()));
    expect([...sellersInA]).toEqual([a.seller._id.toString()]);
  });

  it('the HTTP route is scoped by the token, not by a query parameter', async () => {
    const a = await approvedSeller();
    const b = await approvedSeller();
    await stockedCatalogue(a.seller, { count: 2, lowStockAt: [0] });
    await stockedCatalogue(b.seller, { count: 2, lowStockAt: [0, 1] });

    // Ask, as seller A, for seller B's inventory. The parameter is ignored.
    const res = await authed(a.token).get(
      `${VENDOR}/inventory?lowStockOnly=true&limit=10&sellerId=${b.seller._id}&seller=${b.seller._id}`,
    );

    expect(res.status).toBe(200);
    expect(res.body.meta.pagination.total).toBe(1); // A's count, not B's

    const rows = await Inventory.find({ seller: b.seller._id }).select('_id').lean();
    const bIds = new Set(rows.map((row) => row._id.toString()));
    for (const item of res.body.data) expect(bIds.has(item.id)).toBe(false);
  });
});

describe('the seller profile and its scoping are untouched', () => {
  it('still resolves the seller from the session', async () => {
    const vendor = await approvedSeller();
    const profile = await SellerProfile.findById(vendor.seller._id).lean();
    expect(profile.status).toBe(SELLER_STATUS.APPROVED);
  });
});
