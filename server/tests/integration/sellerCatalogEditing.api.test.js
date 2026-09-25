import { describe, it, expect, beforeEach } from 'vitest';
import { authed, registerAndLogin } from '../helpers/api.js';
import User from '../../src/models/User.js';
import Product from '../../src/models/Product.js';
import Inventory from '../../src/models/Inventory.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import inventoryService from '../../src/services/inventory.service.js';
import categoryService from '../../src/services/category.service.js';
import { ROLES } from '../../src/constants/roles.js';
import { SELLER_STATUS, PRODUCT_STATUS, CHANNELS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';

/**
 * ==========================================================================
 *  A SELLER CAN STILL RUN THE CATALOGUE THEY ALREADY PUBLISHED
 * ==========================================================================
 *
 * Two defects, both of which made a working catalogue unmanageable, and both of
 * which the API was innocent of — the vendor UI was refusing work the server
 * accepts, and a DTO was handing back an id that was not an id.
 *
 *   1. EDITING A LIVE PRODUCT. `assertEditable` refuses only ARCHIVED and
 *      PENDING_REVIEW, and `demoteIfPublished` exists precisely so that editing
 *      a live listing sends it back for re-review. The editor nevertheless
 *      gated every field on `status ∈ {DRAFT, REJECTED}`, so a seller whose
 *      products were published — which is to say, a seller with a business —
 *      could change nothing, and the wholesale Enable button never rendered.
 *
 *   2. THE INVENTORY LIST'S `productId`. `Inventory.toSellerJSON()` returned
 *      `this.product.toString()`, but the list populates `product`. Stringifying
 *      a populated document yields its inspect dump, so the field every caller
 *      uses to address the product came back as a multi-line
 *      "{ _id: new ObjectId('…'), name: …" blob. The stock modal fed it
 *      straight into a URL and got a 404.
 *
 * These are held here as API-level facts so the UI cannot drift from them
 * again: what the server permits, and what the DTO promises.
 *
 * What must NOT change, and is asserted below: the per-product channel model
 * (a BOTH seller still enables wholesale one product at a time), seller
 * ownership, and the states that really are closed to editing.
 */

const VENDOR = '/api/v1/vendor/products';
const INV = '/api/v1/vendor/inventory';

let category;

beforeEach(async () => {
  category = await categoryService.createCategory({ name: 'Catalog Editing' });
});

/** A seller approved for BOTH channels — the account in the bug report. */
async function bothChannelSeller() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.VENDOR } });

  const seller = await SellerProfile.create({
    user: session.user.id,
    businessName: `Catalog Seller ${Math.round(performance.now() * 1000)}`,
    sellerType: 'WHOLESALER',
    status: SELLER_STATUS.APPROVED,
    sellingChannels: [CHANNELS.B2C, CHANNELS.B2B],
  });

  return { ...session, seller };
}

/** A live retail-only listing: published, selling, wholesale not configured. */
async function publishedRetailProduct(seller, overrides = {}) {
  const product = await Product.create({
    seller: seller._id,
    name: 'Cordless Drill',
    sku: `SKU-${Math.round(performance.now() * 1000)}`,
    category: category._id,
    description: 'A live listing the seller now wants to change.',
    shortDescription: 'Original short description',
    channels: [CHANNELS.B2C],
    b2c: {
      mrp: toMinor('5000.00'),
      retailPrice: toMinor('4200.00'),
      taxRateBasisPoints: 1800,
      deliveryChargeMinor: 0,
    },
    status: PRODUCT_STATUS.PUBLISHED,
    publishedAt: new Date(),
    media: [{ url: 'https://cdn.test/drill.jpg', publicId: 'drill', kind: 'IMAGE' }],
    ...overrides,
  });

  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': 75, 'buckets.ALL.available': 75 } },
  );

  return product;
}

/* -------------------------------------------------------------------------- *
 * 1. Editing a product that is already live
 * -------------------------------------------------------------------------- */

describe('editing a PUBLISHED product', () => {
  it('accepts the edit and returns the product to DRAFT for re-review', async () => {
    const seller = await bothChannelSeller();
    const product = await publishedRetailProduct(seller.seller);

    const patched = await authed(seller.token)
      .patch(`${VENDOR}/${product.id}`)
      .send({ shortDescription: 'Corrected short description' });

    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    expect(patched.body.data.product.shortDescription).toBe('Corrected short description');

    // The demotion is the point of the flow, not a side effect to be avoided.
    expect(patched.body.data.product.status).toBe(PRODUCT_STATUS.DRAFT);

    const stored = await Product.findById(product._id);
    expect(stored.shortDescription).toBe('Corrected short description');
    expect(stored.status).toBe(PRODUCT_STATUS.DRAFT);
    expect(stored.publishedAt).toBeNull();
  });

  it('edits a DRAFT product without changing its status', async () => {
    const seller = await bothChannelSeller();
    const product = await publishedRetailProduct(seller.seller, {
      status: PRODUCT_STATUS.DRAFT,
      publishedAt: null,
    });

    const patched = await authed(seller.token).patch(`${VENDOR}/${product.id}`).send({ brand: 'Acme' });

    expect(patched.status).toBe(200);
    expect(patched.body.data.product.status).toBe(PRODUCT_STATUS.DRAFT);
  });

  it('still refuses an ARCHIVED product', async () => {
    const seller = await bothChannelSeller();
    const product = await publishedRetailProduct(seller.seller, {
      status: PRODUCT_STATUS.ARCHIVED,
    });

    const patched = await authed(seller.token).patch(`${VENDOR}/${product.id}`).send({ brand: 'Acme' });

    expect(patched.status).toBe(400);
    expect((await Product.findById(product._id)).brand).not.toBe('Acme');
  });

  it('still refuses a product sitting in the review queue', async () => {
    const seller = await bothChannelSeller();
    const product = await publishedRetailProduct(seller.seller, {
      status: PRODUCT_STATUS.PENDING_REVIEW,
    });

    const patched = await authed(seller.token).patch(`${VENDOR}/${product.id}`).send({ brand: 'Acme' });

    expect(patched.status).toBe(400);
    expect((await Product.findById(product._id)).status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('refuses another seller’s live product', async () => {
    const owner = await bothChannelSeller();
    const stranger = await bothChannelSeller();
    const product = await publishedRetailProduct(owner.seller);

    const patched = await authed(stranger.token)
      .patch(`${VENDOR}/${product.id}`)
      .send({ shortDescription: 'Not yours' });

    expect(patched.status).toBe(404);
    expect((await Product.findById(product._id)).shortDescription).toBe(
      'Original short description',
    );
  });

  it('refuses a signed-out caller', async () => {
    const seller = await bothChannelSeller();
    const product = await publishedRetailProduct(seller.seller);

    const { api } = await import('../helpers/api.js');
    expect((await api().patch(`${VENDOR}/${product.id}`).send({ brand: 'Acme' })).status).toBe(401);
  });
});

/* -------------------------------------------------------------------------- *
 * 2. Turning wholesale on for one product
 * -------------------------------------------------------------------------- */

describe('enabling wholesale on a live product, for a seller approved for BOTH', () => {
  it('adds B2B to that product and leaves retail exactly as it was', async () => {
    const seller = await bothChannelSeller();
    const product = await publishedRetailProduct(seller.seller);
    const retailBefore = (await Product.findById(product._id)).b2c.toObject();

    const configured = await authed(seller.token)
      .put(`${VENDOR}/${product.id}/channels/B2B`)
      .send({ wholesalePrice: toMinor('3600.00'), moq: 25, leadTimeDays: 7 });

    expect(configured.status, JSON.stringify(configured.body)).toBe(200);
    expect(configured.body.data.product.channels).toEqual(
      expect.arrayContaining([CHANNELS.B2C, CHANNELS.B2B]),
    );

    const stored = await Product.findById(product._id);
    expect(stored.b2b.wholesalePrice).toBe(toMinor('3600.00'));
    expect(stored.b2b.moq).toBe(25);
    // Configuring one channel must never disturb the other.
    expect(stored.b2c.toObject()).toEqual(retailBefore);
  });

  it('is a PER-PRODUCT decision, not an account-wide one', async () => {
    const seller = await bothChannelSeller();
    const enabled = await publishedRetailProduct(seller.seller);
    const untouched = await publishedRetailProduct(seller.seller);

    await authed(seller.token)
      .put(`${VENDOR}/${enabled.id}/channels/B2B`)
      .send({ wholesalePrice: toMinor('3600.00'), moq: 25 });

    // The seller's account has always been BOTH. That must not, by itself,
    // wholesale every product they own.
    const other = await Product.findById(untouched._id);
    expect(other.channels).toEqual([CHANNELS.B2C]);
    expect(other.b2b?.wholesalePrice ?? null).toBeNull();
  });

  it('refuses a seller whose account is not enabled for wholesale', async () => {
    const seller = await bothChannelSeller();
    await SellerProfile.updateOne(
      { _id: seller.seller._id },
      { $set: { sellingChannels: [CHANNELS.B2C] } },
    );
    const product = await publishedRetailProduct(seller.seller);

    const configured = await authed(seller.token)
      .put(`${VENDOR}/${product.id}/channels/B2B`)
      .send({ wholesalePrice: toMinor('3600.00'), moq: 25 });

    expect(configured.status).toBe(400);
    expect((await Product.findById(product._id)).channels).toEqual([CHANNELS.B2C]);
  });

  it('refuses another seller’s product', async () => {
    const owner = await bothChannelSeller();
    const stranger = await bothChannelSeller();
    const product = await publishedRetailProduct(owner.seller);

    const configured = await authed(stranger.token)
      .put(`${VENDOR}/${product.id}/channels/B2B`)
      .send({ wholesalePrice: toMinor('1.00'), moq: 1 });

    expect(configured.status).toBe(404);
    expect((await Product.findById(product._id)).channels).toEqual([CHANNELS.B2C]);
  });
});

/* -------------------------------------------------------------------------- *
 * 3. The inventory DTO's product id
 * -------------------------------------------------------------------------- */

describe('the product id the inventory list hands back', () => {
  it('is the id itself, not a populated document', async () => {
    const seller = await bothChannelSeller();
    const product = await publishedRetailProduct(seller.seller);

    const list = await authed(seller.token).get(`${INV}?limit=50`);
    expect(list.status).toBe(200);

    const row = list.body.data.find((entry) => entry.product?.id === product.id);
    expect(row, 'the seller’s product should be in their inventory list').toBeTruthy();

    // THE REGRESSION: `String(populatedDoc)` is an inspect dump. A 24-character
    // hex id is the whole contract, and anything else breaks every caller.
    expect(row.productId).toBe(product.id);
    expect(row.productId).toMatch(/^[0-9a-f]{24}$/);
    expect(row.productId).not.toContain('ObjectId');
    expect(row.productId).not.toContain('\n');
  });

  it('round-trips: the id from the list addresses the same record', async () => {
    const seller = await bothChannelSeller();
    const product = await publishedRetailProduct(seller.seller);

    const list = await authed(seller.token).get(`${INV}?limit=50`);
    const row = list.body.data.find((entry) => entry.product?.id === product.id);

    // Exactly what the stock modal does: take `productId` from the row and read
    // the detail with it. This 404'd.
    const detail = await authed(seller.token).get(`${INV}/${row.productId}`);
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(detail.body.data.inventory.id).toBe(row.id);
    expect(detail.body.data.inventory.totals.onHand).toBe(75);
  });

  it('is still correct on the single-record read, where product is not populated', async () => {
    const seller = await bothChannelSeller();
    const product = await publishedRetailProduct(seller.seller);

    const detail = await authed(seller.token).get(`${INV}/${product.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.inventory.productId).toBe(product.id);
  });
});

/* -------------------------------------------------------------------------- *
 * 4. Completing a stock update
 * -------------------------------------------------------------------------- */

describe('updating stock from the inventory list', () => {
  it('applies a delta addressed by the id the list gave', async () => {
    const seller = await bothChannelSeller();
    const product = await publishedRetailProduct(seller.seller);

    const list = await authed(seller.token).get(`${INV}?limit=50`);
    const row = list.body.data.find((entry) => entry.product?.id === product.id);

    const adjusted = await authed(seller.token)
      .post(`${INV}/${row.productId}/adjust`)
      .send({ delta: 5, reason: 'Stock count' });

    expect(adjusted.status, JSON.stringify(adjusted.body)).toBe(200);
    expect(adjusted.body.data.inventory.totals.onHand).toBe(80);
    expect(adjusted.body.data.inventory.totals.available).toBe(80);

    const stored = await Inventory.findOne({ product: product._id });
    expect(stored.buckets.ALL.onHand).toBe(80);
  });

  it('sets an absolute count addressed by the same id', async () => {
    const seller = await bothChannelSeller();
    const product = await publishedRetailProduct(seller.seller);

    const list = await authed(seller.token).get(`${INV}?limit=50`);
    const row = list.body.data.find((entry) => entry.product?.id === product.id);

    const adjusted = await authed(seller.token)
      .post(`${INV}/${row.productId}/adjust`)
      .send({ setTo: 12 });

    expect(adjusted.status).toBe(200);
    expect(adjusted.body.data.inventory.totals.onHand).toBe(12);
  });

  it('still refuses another seller’s stock', async () => {
    const owner = await bothChannelSeller();
    const stranger = await bothChannelSeller();
    const product = await publishedRetailProduct(owner.seller);

    const adjusted = await authed(stranger.token)
      .post(`${INV}/${product.id}/adjust`)
      .send({ delta: 1000 });

    expect(adjusted.status).toBe(404);
    expect((await Inventory.findOne({ product: product._id })).buckets.ALL.onHand).toBe(75);
  });

  it('still answers a nonsense product id with a client error, never a crash', async () => {
    const seller = await bothChannelSeller();

    // The shape the corrupted DTO used to produce, in case anything ever sends
    // one again: the API must answer, not fall over.
    const nonsense = await authed(seller.token).get(
      `${INV}/${encodeURIComponent("{ _id: new ObjectId('x'), name: 'Drill' }")}`,
    );

    expect(nonsense.status).toBeGreaterThanOrEqual(400);
    expect(nonsense.status).toBeLessThan(500);
  });
});
