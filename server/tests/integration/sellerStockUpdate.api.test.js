import { describe, it, expect, beforeEach } from 'vitest';
import { authed, registerAndLogin } from '../helpers/api.js';
import User from '../../src/models/User.js';
import Product from '../../src/models/Product.js';
import Inventory from '../../src/models/Inventory.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import inventoryService from '../../src/services/inventory.service.js';
import categoryService from '../../src/services/category.service.js';
import { ROLES } from '../../src/constants/roles.js';
import { SELLER_STATUS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';

/**
 * ==========================================================================
 *  THE ID THE INVENTORY LIST GIVES OUT MUST ADDRESS THE PRODUCT
 * ==========================================================================
 *
 * `Inventory.toSellerJSON()` returned `this.product.toString()`, but
 * `listForSeller` POPULATES `product` so a row can show the name and SKU.
 * Stringifying a populated Mongoose document yields its inspect dump, so the
 * list answered with a 373-character blob — `{ _id: new ObjectId('…'), name: …`
 * — under `productId`.
 *
 * The seller's stock dialog puts that value straight into a URL. The request
 * 404s, the query has no data, and the panel dereferenced it anyway: the seller
 * got an application error where the quantity form should have been.
 *
 * Nothing about inventory's rules changes here. The single-record read was
 * always correct, because nothing populates it; only the list was wrong, and
 * only in this one field.
 */

const INV = '/api/v1/vendor/inventory';

let category;

beforeEach(async () => {
  category = await categoryService.createCategory({ name: 'Stock Update' });
});

async function approvedSeller() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.VENDOR } });

  const seller = await SellerProfile.create({
    user: session.user.id,
    businessName: `Stock Seller ${Math.round(performance.now() * 1000)}`,
    sellerType: 'WHOLESALER',
    status: SELLER_STATUS.APPROVED,
    sellingChannels: ['B2C', 'B2B'],
  });

  return { ...session, seller };
}

async function stockedProduct(seller, onHand = 75) {
  const product = await Product.create({
    seller: seller._id,
    name: 'Cordless Drill',
    sku: `SKU-${Math.round(performance.now() * 1000)}`,
    category: category._id,
    description: 'A product the seller keeps stock of.',
    channels: ['B2C'],
    b2c: {
      mrp: toMinor('500.00'),
      retailPrice: toMinor('400.00'),
      taxRateBasisPoints: 0,
      deliveryChargeMinor: 0,
    },
    status: PRODUCT_STATUS.PUBLISHED,
    publishedAt: new Date(),
    media: [{ url: 'https://cdn.test/x.jpg', publicId: 'x', kind: 'IMAGE' }],
  });

  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': onHand, 'buckets.ALL.available': onHand } },
  );

  return product;
}

/** The row the seller's inventory table is built from. */
async function firstRow(session, product) {
  const list = await authed(session.token).get(`${INV}?limit=50`);
  expect(list.status).toBe(200);
  return list.body.data.find((row) => row.product?.id === product.id) ?? list.body.data[0];
}

/* ========================================================================== *
 * 1. The id itself
 * ========================================================================== */

describe('the product id in the inventory list', () => {
  it('is the id, not the populated document', async () => {
    const seller = await approvedSeller();
    const product = await stockedProduct(seller.seller);

    const row = await firstRow(seller, product);

    // THE REGRESSION: an inspect dump of the populated document.
    expect(row.productId).toBe(product._id.toString());
    expect(row.productId).toMatch(/^[0-9a-f]{24}$/);
    expect(row.productId).not.toContain('ObjectId');
    expect(row.productId).not.toContain('\n');
  });

  it('is still right on the single-record read, where nothing is populated', async () => {
    const seller = await approvedSeller();
    const product = await stockedProduct(seller.seller);

    const detail = await authed(seller.token).get(`${INV}/${product.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.inventory.productId).toBe(product._id.toString());
  });
});

/* ========================================================================== *
 * 2. The flow the seller actually performs
 * ========================================================================== */

describe('updating stock with the id the list gave', () => {
  it('opens the stock record', async () => {
    const seller = await approvedSeller();
    const product = await stockedProduct(seller.seller);
    const row = await firstRow(seller, product);

    // Exactly what the dialog does: take `productId` from the row and read it.
    const detail = await authed(seller.token).get(`${INV}/${row.productId}`);

    // THE REGRESSION: 404, and the dialog then crashed on the absent response.
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(detail.body.data.inventory.totals.onHand).toBe(75);
    expect(detail.body.data.inventory.id).toBe(row.id);
  });

  it('applies a change and persists it', async () => {
    const seller = await approvedSeller();
    const product = await stockedProduct(seller.seller);
    const row = await firstRow(seller, product);

    const adjusted = await authed(seller.token)
      .post(`${INV}/${row.productId}/adjust`)
      .send({ delta: 5, reason: 'Stock count' });

    expect(adjusted.status, JSON.stringify(adjusted.body)).toBe(200);
    expect(adjusted.body.data.inventory.totals.onHand).toBe(80);

    // Persisted, not just echoed.
    expect((await Inventory.findOne({ product: product._id })).buckets.ALL.onHand).toBe(80);

    // And the list the seller returns to shows the new figure.
    const after = await firstRow(seller, product);
    expect(after.totals.onHand).toBe(80);
  });

  it('sets an absolute count too', async () => {
    const seller = await approvedSeller();
    const product = await stockedProduct(seller.seller);
    const row = await firstRow(seller, product);

    const adjusted = await authed(seller.token)
      .post(`${INV}/${row.productId}/adjust`)
      .send({ setTo: 12 });

    expect(adjusted.status).toBe(200);
    expect(adjusted.body.data.inventory.totals.onHand).toBe(12);
  });
});

/* ========================================================================== *
 * 3. The rules that must not have moved
 * ========================================================================== */

describe('the inventory rules are unchanged', () => {
  it('still refuses another seller’s stock', async () => {
    const owner = await approvedSeller();
    const stranger = await approvedSeller();
    const product = await stockedProduct(owner.seller);

    const read = await authed(stranger.token).get(`${INV}/${product.id}`);
    const write = await authed(stranger.token)
      .post(`${INV}/${product.id}/adjust`)
      .send({ delta: 1000 });

    expect(read.status).toBe(404);
    expect(write.status).toBe(404);
    expect((await Inventory.findOne({ product: product._id })).buckets.ALL.onHand).toBe(75);
  });

  it('still refuses a signed-out caller', async () => {
    const seller = await approvedSeller();
    const product = await stockedProduct(seller.seller);

    const { api } = await import('../helpers/api.js');
    expect((await api().get(`${INV}/${product.id}`)).status).toBe(401);
  });

  it('still refuses a nonsense quantity', async () => {
    const seller = await approvedSeller();
    const product = await stockedProduct(seller.seller);
    const row = await firstRow(seller, product);

    const negative = await authed(seller.token)
      .post(`${INV}/${row.productId}/adjust`)
      .send({ setTo: -5 });
    const both = await authed(seller.token)
      .post(`${INV}/${row.productId}/adjust`)
      .send({ delta: 1, setTo: 1 });
    const neither = await authed(seller.token).post(`${INV}/${row.productId}/adjust`).send({});

    for (const response of [negative, both, neither]) {
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    }
    expect((await Inventory.findOne({ product: product._id })).buckets.ALL.onHand).toBe(75);
  });

  it('still refuses to take on-hand below what is reserved', async () => {
    const seller = await approvedSeller();
    const product = await stockedProduct(seller.seller);

    const inventory = await Inventory.findOne({ product: product._id });
    await Inventory.updateOne(
      { _id: inventory._id },
      { $set: { 'buckets.ALL.reserved': 20, 'buckets.ALL.available': 55 } },
    );

    const refused = await authed(seller.token)
      .post(`${INV}/${product.id}/adjust`)
      .send({ setTo: 10 });

    expect(refused.status).toBe(400);
    const after = await Inventory.findOne({ product: product._id });
    expect(after.buckets.ALL.onHand).toBe(75);
    expect(after.buckets.ALL.reserved).toBe(20);
  });

  it('still answers a nonsense product id with a client error, never a crash', async () => {
    const seller = await approvedSeller();

    // The shape the corrupted DTO used to produce, in case anything sends one.
    const nonsense = await authed(seller.token).get(
      `${INV}/${encodeURIComponent("{ _id: new ObjectId('x'), name: 'Drill' }")}`,
    );

    expect(nonsense.status).toBeGreaterThanOrEqual(400);
    expect(nonsense.status).toBeLessThan(500);
  });
});
