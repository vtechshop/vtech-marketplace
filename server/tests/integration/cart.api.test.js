import { describe, it, expect, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';

/**
 * /api/v1/customer/cart
 *
 * Three questions this file answers, in order of how much they matter:
 *   1. Can a shopper influence what anything costs?          (rule 11)
 *   2. Can wholesale rules leak into a retail cart?          (§68.9-10)
 *   3. Can one customer touch another customer's cart?       (§33, rule 8)
 */

const CART = '/api/v1/customer/cart';

let seller;

beforeEach(async () => {
  ({ seller } = await makeSeller());
});

async function publishedProduct(overrides = {}, b2cOverrides = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig(b2cOverrides),
    ...overrides,
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  return product;
}

describe('authentication and ownership', () => {
  it('rejects every route without a token', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    for (const [method, url] of [
      ['get', CART],
      ['delete', CART],
      ['post', `${CART}/items`],
      ['patch', `${CART}/items/${id}`],
      ['delete', `${CART}/items/${id}`],
    ]) {
      const res = await api()[method](url).send({});
      expect(res.status, `${method} ${url}`).toBe(401);
    }
  });

  it('gives each customer their own cart', async () => {
    const alice = await registerAndLogin();
    const bob = await registerAndLogin();
    const product = await publishedProduct();

    await authed(alice.token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });

    const bobCart = await authed(bob.token).get(CART);
    expect(bobCart.body.data.cart.lines).toHaveLength(0);
  });

  it("404s when touching another customer's cart line", async () => {
    const alice = await registerAndLogin();
    const bob = await registerAndLogin();
    const product = await publishedProduct();

    const added = await authed(alice.token)
      .post(`${CART}/items`)
      .send({ productId: product.id, quantity: 1 });
    const aliceLineId = added.body.data.cart.lines[0].id;

    // Bob holds a real, valid line id — it is simply not in HIS cart.
    const patched = await authed(bob.token)
      .patch(`${CART}/items/${aliceLineId}`)
      .send({ quantity: 9 });
    const deleted = await authed(bob.token).delete(`${CART}/items/${aliceLineId}`);

    expect(patched.status).toBe(404);
    expect(deleted.status).toBe(404);

    const aliceCart = await authed(alice.token).get(CART);
    expect(aliceCart.body.data.cart.lines[0].quantity).toBe(1);
  });
});

describe('prices are resolved server-side (rule 11, §58)', () => {
  it('ignores a price sent by the client', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct({}, {
      mrp: toMinor('500.00'),
      retailPrice: toMinor('400.00'),
      offerPrice: toMinor('300.00'),
    });

    const res = await authed(token).post(`${CART}/items`).send({
      productId: product.id,
      quantity: 2,
      unitPrice: 1,
      lineTotal: 2,
      price: 1,
    });

    const line = res.body.data.cart.lines[0];
    // The real offer price, not the ₹0.01 the client claimed.
    expect(line.unitPrice).toBe(toMinor('300.00'));
    expect(line.lineTotal).toBe(toMinor('300.00') * 2);
    expect(res.body.data.cart.summary.subtotal).toBe(toMinor('300.00') * 2);
  });

  it('prices from the offer price when one is set', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct({}, {
      mrp: toMinor('900.00'),
      retailPrice: toMinor('800.00'),
      offerPrice: toMinor('650.00'),
    });

    const res = await authed(token).post(`${CART}/items`).send({ productId: product.id });
    expect(res.body.data.cart.lines[0].unitPrice).toBe(toMinor('650.00'));
  });

  it('reprices the cart when the seller changes the price', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct({}, {
      mrp: toMinor('500.00'),
      retailPrice: toMinor('500.00'),
      offerPrice: undefined,
    });

    await authed(token).post(`${CART}/items`).send({ productId: product.id, quantity: 3 });

    // The seller drops the price after the item was added.
    product.b2c.offerPrice = toMinor('250.00');
    await product.save();

    const res = await authed(token).get(CART);
    // A cart is not a quote: it shows today's price, not the price at add time.
    expect(res.body.data.cart.lines[0].unitPrice).toBe(toMinor('250.00'));
    expect(res.body.data.cart.summary.subtotal).toBe(toMinor('250.00') * 3);
  });

  it('keeps every amount an integer number of paise', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct({}, {
      mrp: toMinor('500.00'),
      retailPrice: toMinor('400.00'),
      offerPrice: toMinor('333.33'),
    });

    const res = await authed(token).post(`${CART}/items`).send({ productId: product.id, quantity: 3 });
    const { lines, summary } = res.body.data.cart;

    expect(Number.isInteger(lines[0].unitPrice)).toBe(true);
    expect(Number.isInteger(lines[0].lineTotal)).toBe(true);
    expect(Number.isInteger(summary.subtotal)).toBe(true);
    expect(summary.subtotal).toBe(99999); // ₹999.99 exactly, no float drift
  });
});

describe('wholesale rules never reach a retail cart (§68.9-10)', () => {
  it('uses the B2C minimum, not the B2B MOQ, on a BOTH-channel product', async () => {
    const { token } = await registerAndLogin();

    // MOQ 50 for wholesale; retail sells them one at a time.
    const product = await makeProduct({
      seller,
      channels: [CHANNELS.B2C, CHANNELS.B2B],
      b2c: b2cConfig({ minimumOrderQuantity: 1 }),
      b2b: b2bConfig({ moq: 50 }),
    });
    product.status = PRODUCT_STATUS.PUBLISHED;
    await product.save();

    const res = await authed(token).post(`${CART}/items`).send({ productId: product.id, quantity: 1 });

    // If b2b.moq leaked in, a quantity of 1 would have been rejected.
    expect(res.status).toBe(201);
    expect(res.body.data.cart.lines[0].quantity).toBe(1);
    expect(res.body.data.cart.lines[0].minimumQuantity).toBe(1);
  });

  it('prices retail from b2c, never from the wholesale tier table', async () => {
    const { token } = await registerAndLogin();

    const product = await makeProduct({
      seller,
      channels: [CHANNELS.B2C, CHANNELS.B2B],
      b2c: b2cConfig({
        mrp: toMinor('400.00'),
        retailPrice: toMinor('400.00'),
        offerPrice: undefined,
      }),
      b2b: b2bConfig({ wholesalePrice: toMinor('180.00'), moq: 50 }),
    });
    product.status = PRODUCT_STATUS.PUBLISHED;
    await product.save();

    const res = await authed(token).post(`${CART}/items`).send({ productId: product.id, quantity: 60 });

    expect(res.status).toBe(201);
    const line = res.body.data.cart.lines[0];

    // 60 units sits inside the 50-99 wholesale band at ₹210, and above it at
    // ₹180. A retail shopper pays the retail price regardless of quantity.
    expect(line.unitPrice).toBe(toMinor('400.00'));
    expect(line.unitPrice).not.toBe(toMinor('210.00'));
    expect(line.unitPrice).not.toBe(toMinor('180.00'));
    expect(line.lineTotal).toBe(toMinor('400.00') * 60);
  });

  it('honours a genuine B2C minimum quantity', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct({}, { minimumOrderQuantity: 4 });

    const tooFew = await authed(token)
      .post(`${CART}/items`)
      .send({ productId: product.id, quantity: 2 });
    expect(tooFew.status).toBe(400);
    expect(tooFew.body.message).toMatch(/minimums of 4/);

    const ok = await authed(token).post(`${CART}/items`).send({ productId: product.id, quantity: 4 });
    expect(ok.status).toBe(201);
  });

  it('never exposes b2b anywhere in a cart payload', async () => {
    const { token } = await registerAndLogin();
    const product = await makeProduct({
      seller,
      channels: [CHANNELS.B2C, CHANNELS.B2B],
      b2b: b2bConfig({ paymentTerms: 'SECRET-WHOLESALE-TERMS' }),
    });
    product.status = PRODUCT_STATUS.PUBLISHED;
    await product.save();

    await authed(token).post(`${CART}/items`).send({ productId: product.id });
    const raw = JSON.stringify((await authed(token).get(CART)).body);

    expect(raw).not.toContain('SECRET-WHOLESALE-TERMS');
    expect(raw).not.toContain('wholesalePrice');
    expect(raw).not.toContain('tierPrices');
  });
});

describe('product availability is revalidated', () => {
  it('refuses to add a wholesale-only product', async () => {
    const { token } = await registerAndLogin();
    const wholesale = await makeProduct({ seller, channels: [CHANNELS.B2B], sku: 'WO-C1' });
    wholesale.status = PRODUCT_STATUS.PUBLISHED;
    await wholesale.save();

    const res = await authed(token).post(`${CART}/items`).send({ productId: wholesale.id });
    expect(res.status).toBe(404);
  });

  it('refuses to add an unpublished product', async () => {
    const { token } = await registerAndLogin();
    const draft = await makeProduct({ seller, channels: [CHANNELS.B2C], sku: 'DR-C1' });

    const res = await authed(token).post(`${CART}/items`).send({ productId: draft.id });
    expect(res.status).toBe(404);
  });

  it('refuses a product that does not exist', async () => {
    const { token } = await registerAndLogin();
    const res = await authed(token)
      .post(`${CART}/items`)
      .send({ productId: new mongoose.Types.ObjectId().toString() });
    expect(res.status).toBe(404);
  });

  it('marks a line unavailable when the product is unpublished later', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();

    await authed(token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });

    product.status = PRODUCT_STATUS.ARCHIVED;
    await product.save();

    const res = await authed(token).get(CART);
    const line = res.body.data.cart.lines[0];

    // The cart still loads — a customer must be able to see and clear it.
    expect(res.status).toBe(200);
    expect(line.status).toBe('UNAVAILABLE');
    expect(line.unitPrice).toBeNull();
    // And an unbuyable line contributes nothing to the subtotal.
    expect(res.body.data.cart.summary.subtotal).toBe(0);
    expect(res.body.data.cart.summary.unavailableCount).toBe(1);
  });

  it('lets a customer remove an unavailable line', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();
    const added = await authed(token).post(`${CART}/items`).send({ productId: product.id });
    const lineId = added.body.data.cart.lines[0].id;

    product.status = PRODUCT_STATUS.ARCHIVED;
    await product.save();

    const res = await authed(token).delete(`${CART}/items/${lineId}`);
    expect(res.status).toBe(200);
    expect(res.body.data.cart.lines).toHaveLength(0);
  });
});

describe('quantity rules', () => {
  it('merges a repeat add into one line', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();

    await authed(token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });
    const res = await authed(token).post(`${CART}/items`).send({ productId: product.id, quantity: 3 });

    expect(res.body.data.cart.lines).toHaveLength(1);
    expect(res.body.data.cart.lines[0].quantity).toBe(5);
  });

  it('rejects zero, negative and fractional quantities', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();

    for (const quantity of [0, -1, 2.5]) {
      const res = await authed(token)
        .post(`${CART}/items`)
        .send({ productId: product.id, quantity });
      expect(res.status, `quantity ${quantity}`).toBe(422);
    }
  });

  it('caps a single line', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();

    const res = await authed(token).post(`${CART}/items`).send({ productId: product.id, quantity: 500 });
    expect(res.status).toBe(422);
  });

  it('caps a merge that would exceed the per-line limit', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();

    await authed(token).post(`${CART}/items`).send({ productId: product.id, quantity: 90 });
    const res = await authed(token).post(`${CART}/items`).send({ productId: product.id, quantity: 20 });

    expect(res.status).toBe(400);
    const cart = await authed(token).get(CART);
    expect(cart.body.data.cart.lines[0].quantity).toBe(90);
  });

  it('updates a line to an exact quantity', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();
    const added = await authed(token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });

    const res = await authed(token)
      .patch(`${CART}/items/${added.body.data.cart.lines[0].id}`)
      .send({ quantity: 7 });

    expect(res.status).toBe(200);
    expect(res.body.data.cart.lines[0].quantity).toBe(7);
  });
});

describe('cart lifecycle', () => {
  it('starts empty with a correct summary', async () => {
    const { token } = await registerAndLogin();
    const res = await authed(token).get(CART);

    expect(res.status).toBe(200);
    expect(res.body.data.cart.lines).toEqual([]);
    expect(res.body.data.cart.summary).toMatchObject({
      itemCount: 0,
      totalQuantity: 0,
      subtotal: 0,
    });
  });

  it('persists across requests for the same account', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();

    await authed(token).post(`${CART}/items`).send({ productId: product.id, quantity: 4 });

    const later = await authed(token).get(CART);
    expect(later.body.data.cart.lines[0].quantity).toBe(4);
  });

  it('clears the cart', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();
    await authed(token).post(`${CART}/items`).send({ productId: product.id });

    const res = await authed(token).delete(CART);
    expect(res.status).toBe(200);
    expect(res.body.data.cart.lines).toHaveLength(0);
    expect(res.body.data.cart.summary.subtotal).toBe(0);
  });

  it('sums a multi-line subtotal exactly', async () => {
    const { token } = await registerAndLogin();
    const a = await publishedProduct({ sku: 'M-1' }, { offerPrice: toMinor('199.99') });
    const b = await publishedProduct({ sku: 'M-2' }, { offerPrice: toMinor('49.50') });

    await authed(token).post(`${CART}/items`).send({ productId: a.id, quantity: 3 });
    const res = await authed(token).post(`${CART}/items`).send({ productId: b.id, quantity: 2 });

    // 3 × 19999 + 2 × 4950 = 59997 + 9900 = 69897 paise
    expect(res.body.data.cart.summary.subtotal).toBe(69897);
    expect(res.body.data.cart.summary.itemCount).toBe(2);
    expect(res.body.data.cart.summary.totalQuantity).toBe(5);
  });
});
