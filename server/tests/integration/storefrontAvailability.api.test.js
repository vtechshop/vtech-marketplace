import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, INVENTORY_MODE } from '../../src/constants/status.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
import sellerVisibilityService from '../../src/services/sellerVisibility.service.js';

/**
 * ==========================================================================
 *  STOCK STATE ON THE STOREFRONT
 * ==========================================================================
 *
 * A product with nothing in stock used to show "Quantity 1" and a live Add to
 * cart button, and the shopper only found out at checkout. The storefront
 * responses carried no availability at all, while inventory.service had the
 * functions for it with no callers.
 *
 * These tests hold three things in place:
 *
 *   · every storefront surface carries the stock BAND for each product
 *   · no surface ever carries a stock NUMBER — that privacy rule is the
 *     inventory contract's, and this change must not erode it
 *   · "In stock only" agrees with what checkout will actually sell
 */

const CATALOG = '/api/v1/catalog';
const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const ADDRESSES = '/api/v1/customer/addresses';
const BAND_KEYS = ['availabilityBand', 'inStock', 'lowStock', 'tracked'];

let seller;

beforeEach(async () => {
  sellerVisibilityService.invalidate();
  ({ seller } = await makeSeller());
});

async function published(name) {
  const product = await makeProduct({ seller, name, channels: [CHANNELS.B2C], b2c: b2cConfig() });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  return product;
}

/** Set stock the way the seller's inventory would hold it. */
async function stock(product, { all = 0, b2c, mode = INVENTORY_MODE.SHARED, tracked = true } = {}) {
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    {
      $set: {
        mode,
        trackInventory: tracked,
        'buckets.ALL.onHand': all,
        'buckets.ALL.available': all,
        ...(b2c !== undefined && { 'buckets.B2C.onHand': b2c, 'buckets.B2C.available': b2c }),
      },
    },
  );
}

const byName = (items, name) => items.find((item) => item.name === name);

describe('every storefront surface carries the stock band', () => {
  it('a listing labels out-of-stock, low and plentiful stock', async () => {
    await stock(await published('Band Zero'), { all: 0 });
    await stock(await published('Band Few'), { all: 3 });
    await stock(await published('Band Plenty'), { all: 50 });

    const response = await api().get(`${CATALOG}/products`).query({ limit: 50 });
    expect(response.status).toBe(200);

    expect(byName(response.body.data, 'Band Zero').availability.availabilityBand).toBe('OUT_OF_STOCK');
    expect(byName(response.body.data, 'Band Zero').availability.inStock).toBe(false);
    expect(byName(response.body.data, 'Band Few').availability.availabilityBand).toBe('LOW');
    expect(byName(response.body.data, 'Band Plenty').availability.availabilityBand).toBe('IN_STOCK');
  });

  it('the product page carries its band', async () => {
    const product = await published('Detail Zero');
    await stock(product, { all: 0 });

    const response = await api().get(`${CATALOG}/products/${product._id}`);
    expect(response.status).toBe(200);
    expect(response.body.data.product.availability.availabilityBand).toBe('OUT_OF_STOCK');
  });

  it('home sections, search results and related products carry it too', async () => {
    const product = await published('Surface Widget');
    await stock(product, { all: 2 });
    const sibling = await published('Surface Widget Sibling');
    await stock(sibling, { all: 2 });

    const home = await api().get(`${CATALOG}/home`);
    expect(byName(home.body.data.newArrivals, 'Surface Widget').availability.availabilityBand).toBe('LOW');

    const search = await api().get(`${CATALOG}/search`).query({ q: 'Surface Widget' });
    expect(byName(search.body.data, 'Surface Widget').availability.availabilityBand).toBe('LOW');

    const related = await api().get(`${CATALOG}/products/${sibling._id}/related`);
    expect(related.status).toBe(200);
    for (const item of related.body.data.products) {
      expect(item.availability, `related product ${item.name} has no availability`).toBeTruthy();
    }
  });

  it('shows untracked stock as in stock, and a product with no record as out of stock', async () => {
    const untracked = await published('Untracked Thing');
    await stock(untracked, { tracked: false });
    const recordless = await published('Recordless Thing');

    const untrackedView = await api().get(`${CATALOG}/products/${untracked._id}`);
    expect(untrackedView.body.data.product.availability).toMatchObject({ inStock: true, tracked: false });

    expect(await Inventory.countDocuments({ product: recordless._id })).toBe(0);
    const recordlessView = await api().get(`${CATALOG}/products/${recordless._id}`);
    expect(recordlessView.body.data.product.availability.availabilityBand).toBe('OUT_OF_STOCK');
  });

  it('reads the retail bucket for a product whose seller splits stock by channel', async () => {
    const product = await published('Split Retail Empty');
    // Plenty on the shared bucket, none set aside for retail.
    await stock(product, { mode: INVENTORY_MODE.SPLIT, all: 50, b2c: 0 });

    const response = await api().get(`${CATALOG}/products/${product._id}`);
    expect(response.body.data.product.availability.availabilityBand).toBe('OUT_OF_STOCK');
  });
});

describe('no storefront surface ever exposes a stock number', () => {
  it('carries a band with exactly the customer-facing fields, and no quantities', async () => {
    const product = await published('Private Stock');
    await stock(product, { all: 7 });

    const detail = await api().get(`${CATALOG}/products/${product._id}`);
    const listing = await api().get(`${CATALOG}/products`).query({ limit: 50 });

    for (const item of [detail.body.data.product, byName(listing.body.data, 'Private Stock')]) {
      expect(Object.keys(item.availability).sort()).toEqual(BAND_KEYS);
      for (const value of Object.values(item.availability)) {
        expect(typeof value, 'a numeric stock figure reached the storefront').not.toBe('number');
      }
      // Nothing resembling the seller's own bucket figures, anywhere on the item.
      expect(JSON.stringify(item)).not.toMatch(/"(onHand|reserved)"\s*:/);
      expect(JSON.stringify(item)).not.toMatch(/"available"\s*:\s*\d/);
    }
  });
});

describe('"In stock only" agrees with what checkout will sell', () => {
  it('excludes a split product with no retail stock, and includes one with some', async () => {
    await stock(await published('Filter Split Empty'), { mode: INVENTORY_MODE.SPLIT, all: 50, b2c: 0 });
    await stock(await published('Filter Split Stocked'), { mode: INVENTORY_MODE.SPLIT, all: 0, b2c: 4 });

    const response = await api().get(`${CATALOG}/search`).query({ q: 'Filter Split', inStockOnly: true });
    const names = response.body.data.map((item) => item.name);

    expect(names, 'a split product with no retail stock passed the filter').not.toContain('Filter Split Empty');
    expect(names).toContain('Filter Split Stocked');
  });

  /**
   * The premise behind excluding a record-less product from "In stock only",
   * proven against the real checkout rather than asserted in a comment.
   */
  it('checkout refuses a product that has no inventory record', async () => {
    const product = await published('Checkout Recordless');
    expect(await Inventory.countDocuments({ product: product._id })).toBe(0);

    const session = await registerAndLogin();
    const address = await authed(session.token).post(ADDRESSES).send(addressInput());
    await authed(session.token).post(`${CART}/items`).send({ productId: product.id, quantity: 1 });

    const placed = await authed(session.token)
      .post(ORDERS)
      .send({ shippingAddressId: address.body.data.address.id });

    expect(placed.status).toBe(400);
    expect(placed.body.message).toMatch(/does not have enough stock/i);
  });
});

describe('the cart shows stock, and still leaves checkout to decide', () => {
  it('labels each line with its band without changing the line status', async () => {
    const soldOut = await published('Cart Sold Out');
    await stock(soldOut, { all: 0 });

    const session = await registerAndLogin();
    const added = await authed(session.token)
      .post(`${CART}/items`)
      .send({ productId: soldOut.id, quantity: 1 });
    expect(added.status).toBeLessThan(400);

    const cart = await authed(session.token).get(CART);
    const [line] = cart.body.data.cart.lines;

    expect(line.availability.availabilityBand).toBe('OUT_OF_STOCK');
    // Informational only: the line is not re-classified, nothing is blocked here.
    expect(line.status).toBe('AVAILABLE');
    expect(Object.keys(line.availability).sort()).toEqual(BAND_KEYS);
  });
});
