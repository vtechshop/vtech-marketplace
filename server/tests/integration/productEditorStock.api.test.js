import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import User from '../../src/models/User.js';
import Product from '../../src/models/Product.js';
import Inventory from '../../src/models/Inventory.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import inventoryService from '../../src/services/inventory.service.js';
import categoryService from '../../src/services/category.service.js';
import { ROLES } from '../../src/constants/roles.js';
import { SELLER_STATUS, PRODUCT_STATUS, INVENTORY_MODE } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';

/**
 * ==========================================================================
 *  THE STOCK FIELD ON THE PRODUCT EDITOR SENDS A CHANNEL
 * ==========================================================================
 *
 * The Retail (B2C) panel of the product editor now carries an on-hand stock
 * field. It adds no inventory logic: it reads
 * `GET /vendor/inventory/:productId` and writes
 * `POST /vendor/inventory/:productId/adjust` — the endpoints the inventory page
 * already uses, through the same hooks.
 *
 * WHY THIS FILE EXISTS, GIVEN INVENTORY IS ALREADY WELL COVERED
 * -------------------------------------------------------------
 * `inventory.api.test.js` and `sellerStockUpdate.api.test.js` cover `setTo`
 * thoroughly — negatives, fractions, the reserved floor, `delta` and `setTo`
 * together. What NO existing test sends is `channel`, and the editor sends it
 * on every save, because it is a retail panel and must say so.
 *
 * That makes one untested thing load-bearing: which bucket a channelled `setTo`
 * lands in. `adjustStock` resolves it from `mode` — SHARED pools both channels
 * in `ALL` and ignores the channel; SPLIT keeps a separate `B2C`. The editor
 * READS the bucket by the same rule. If those two rules ever drift apart, the
 * editor would write one bucket and display another: the seller sets 40, the
 * field still reads 75, and `/vendor/inventory` shows a third number. Nothing
 * would throw. These specs pin the rule from the outside so it cannot drift
 * quietly.
 *
 * The last spec is the one that matters for the inventory page: a save made the
 * way the editor makes it must show up in the list that page renders, with the
 * same figure. That is requirement 6 asserted rather than assumed.
 */

const INV = '/api/v1/vendor/inventory';

let category;

beforeEach(async () => {
  category = await categoryService.createCategory({
    name: `Editor Stock ${Math.round(performance.now() * 1000)}`,
  });
});

async function approvedSeller() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.VENDOR } });

  const seller = await SellerProfile.create({
    user: session.user.id,
    businessName: `Editor Seller ${Math.round(performance.now() * 1000)}`,
    sellerType: 'WHOLESALER',
    status: SELLER_STATUS.APPROVED,
    sellingChannels: ['B2C', 'B2B'],
  });

  return { ...session, seller };
}

async function product(seller) {
  return Product.create({
    seller: seller._id,
    name: 'Bench Vice',
    sku: `SKU-${Math.round(performance.now() * 1000)}`,
    category: category._id,
    description: 'A product edited from the product editor.',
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
}

/** A SHARED record — the default, one pool in `ALL`. */
async function shared(seller, onHand = 75) {
  const item = await product(seller);
  const inventory = await inventoryService.ensureFor(item._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    {
      $set: {
        mode: INVENTORY_MODE.SHARED,
        'buckets.ALL.onHand': onHand,
        'buckets.ALL.available': onHand,
      },
    },
  );
  return item;
}

/** A SPLIT record — retail and wholesale hold separate stock. */
async function split(seller, { b2c = 30, b2b = 200 } = {}) {
  const item = await product(seller);
  const inventory = await inventoryService.ensureFor(item._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    {
      $set: {
        mode: INVENTORY_MODE.SPLIT,
        'buckets.B2C.onHand': b2c,
        'buckets.B2C.available': b2c,
        'buckets.B2B.onHand': b2b,
        'buckets.B2B.available': b2b,
      },
    },
  );
  return item;
}

/** Exactly the request the Retail panel makes: an absolute count, for B2C. */
const saveStock = (token, item, setTo) =>
  authed(token)
    .post(`${INV}/${item._id}/adjust`)
    .send({ setTo, channel: 'B2C', reason: 'Set from the product editor' });

/* ========================================================================== *
 * 1. Where a channelled absolute set actually lands
 * ========================================================================== */

describe('the editor saves retail stock with a channel', () => {
  it('writes the SHARED pool, which is the figure it displays', async () => {
    const session = await approvedSeller();
    const item = await shared(session.seller, 75);

    const res = await saveStock(session.token, item, 40);

    expect(res.status).toBe(200);

    /**
     * `channel: 'B2C'` is accepted and then DISREGARDED, because a shared pool
     * has no per-channel stock to address. Had it landed in `buckets.B2C`, this
     * record would hold 75 in the pool the storefront sells from and 40 in a
     * bucket nothing reads.
     */
    expect(res.body.data.inventory.buckets.ALL.onHand).toBe(40);
    expect(res.body.data.inventory.totals.onHand).toBe(40);

    const stored = await Inventory.findOne({ product: item._id });
    expect(stored.buckets.ALL.onHand).toBe(40);
    expect(stored.buckets.ALL.available).toBe(40);
    expect(stored.buckets.B2C.onHand, 'the channel bucket was written instead').toBe(0);
  });

  it('writes the B2C bucket when stock is SPLIT, leaving wholesale alone', async () => {
    const session = await approvedSeller();
    const item = await split(session.seller, { b2c: 30, b2b: 200 });

    const res = await saveStock(session.token, item, 55);

    expect(res.status).toBe(200);
    expect(res.body.data.inventory.buckets.B2C.onHand).toBe(55);

    /**
     * The channel is not decoration. Saving the RETAIL panel must not touch
     * wholesale stock, and on a split record only the channel distinguishes
     * them — this is the spec that fails if the editor ever stops sending it,
     * since `adjustStock` refuses a channel-less adjustment in SPLIT mode.
     */
    expect(res.body.data.inventory.buckets.B2B.onHand, 'wholesale stock moved').toBe(200);

    const stored = await Inventory.findOne({ product: item._id });
    expect(stored.buckets.B2C.onHand).toBe(55);
    expect(stored.buckets.B2B.onHand).toBe(200);
    expect(stored.buckets.ALL.onHand).toBe(0);
  });

  it('is an absolute count, not an increment', async () => {
    const session = await approvedSeller();
    const item = await shared(session.seller, 75);

    // 40 means forty, not a hundred and fifteen. The field shows a quantity,
    // so what it sends has to replace the figure rather than add to it.
    await saveStock(session.token, item, 40);
    const stored = await Inventory.findOne({ product: item._id });

    expect(stored.buckets.ALL.onHand).toBe(40);
  });

  it('accepts zero — out of stock is a quantity a seller may set', async () => {
    const session = await approvedSeller();
    const item = await shared(session.seller, 75);

    const res = await saveStock(session.token, item, 0);

    expect(res.status).toBe(200);
    expect(res.body.data.inventory.buckets.ALL.onHand).toBe(0);
  });
});

/* ========================================================================== *
 * 2. The rules still apply with a channel in the body
 * ========================================================================== */

describe('the existing rules hold for the editor’s request shape', () => {
  it('refuses a negative quantity', async () => {
    const session = await approvedSeller();
    const item = await shared(session.seller, 75);

    const res = await saveStock(session.token, item, -5);

    expect(res.status).toBe(422);

    const stored = await Inventory.findOne({ product: item._id });
    expect(stored.buckets.ALL.onHand, 'a refused save still changed stock').toBe(75);
  });

  it('refuses a fractional quantity', async () => {
    const session = await approvedSeller();
    const item = await shared(session.seller, 75);

    const res = await saveStock(session.token, item, 2.5);

    expect(res.status).toBe(422);
    const stored = await Inventory.findOne({ product: item._id });
    expect(stored.buckets.ALL.onHand).toBe(75);
  });

  it('refuses to push on-hand below units reserved by live orders', async () => {
    const session = await approvedSeller();
    const item = await shared(session.seller, 75);

    // Twelve units promised to real orders; the floor is twelve, not zero.
    await Inventory.updateOne(
      { product: item._id },
      { $set: { 'buckets.ALL.reserved': 12, 'buckets.ALL.available': 63 } },
    );

    const res = await saveStock(session.token, item, 5);

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/reserved/i);

    const stored = await Inventory.findOne({ product: item._id });
    expect(stored.buckets.ALL.onHand).toBe(75);
  });

  it('refuses another seller’s product, as a 404 rather than a 403', async () => {
    const owner = await approvedSeller();
    const intruder = await approvedSeller();
    const item = await shared(owner.seller, 75);

    const res = await saveStock(intruder.token, item, 999);

    expect(res.status).toBe(404);

    const stored = await Inventory.findOne({ product: item._id });
    expect(stored.buckets.ALL.onHand).toBe(75);
  });

  it('refuses a signed-out caller', async () => {
    const session = await approvedSeller();
    const item = await shared(session.seller, 75);

    const res = await api().post(`${INV}/${item._id}/adjust`).send({
      setTo: 999,
      channel: 'B2C',
    });

    expect(res.status).toBe(401);
  });
});

/* ========================================================================== *
 * 3. The inventory page agrees with the editor
 * ========================================================================== */

describe('a save from the editor is visible on the inventory page', () => {
  it('shows the same figure in the list that page renders', async () => {
    const session = await approvedSeller();
    const item = await shared(session.seller, 75);

    const before = await authed(session.token).get(`${INV}?limit=50`);
    const beforeRow = before.body.data.find((row) => row.productId === item._id.toString());
    expect(beforeRow.totals.onHand).toBe(75);

    await saveStock(session.token, item, 40);

    /**
     * Both surfaces read the same record through the same endpoint, so this is
     * the assertion that `/vendor/inventory` keeps working rather than merely
     * keeping its code unchanged.
     */
    const after = await authed(session.token).get(`${INV}?limit=50`);
    const afterRow = after.body.data.find((row) => row.productId === item._id.toString());

    expect(afterRow.totals.onHand).toBe(40);
    expect(afterRow.totals.available).toBe(40);
  });

  it('refetching the single record gives the editor back what it saved', async () => {
    const session = await approvedSeller();
    const item = await shared(session.seller, 75);

    await saveStock(session.token, item, 40);

    // The field shows the SERVER's figure after a save, not the typed one, so
    // the read it falls back to has to carry the new quantity.
    const read = await authed(session.token).get(`${INV}/${item._id}`);

    expect(read.status).toBe(200);
    expect(read.body.data.inventory.buckets.ALL.onHand).toBe(40);
    expect(read.body.data.inventory.mode).toBe(INVENTORY_MODE.SHARED);
  });
});
