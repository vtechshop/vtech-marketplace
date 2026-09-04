import { describe, it, expect, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';

const WISHLIST = '/api/v1/customer/wishlist';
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
  await product.save();
  return product;
}

describe('authentication and ownership (§33, rule 8)', () => {
  it('rejects every route without a token', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    for (const [method, url] of [
      ['get', WISHLIST],
      ['post', WISHLIST],
      ['get', `${WISHLIST}/${id}/status`],
      ['post', `${WISHLIST}/${id}/move-to-cart`],
      ['delete', `${WISHLIST}/${id}`],
    ]) {
      const res = await api()[method](url).send({});
      expect(res.status, `${method} ${url}`).toBe(401);
    }
  });

  it("one customer's wishlist is invisible to another", async () => {
    const alice = await registerAndLogin();
    const bob = await registerAndLogin();
    const product = await publishedProduct();

    await authed(alice.token).post(WISHLIST).send({ productId: product.id });

    const bobList = await authed(bob.token).get(WISHLIST);
    expect(bobList.body.data.items).toHaveLength(0);

    const bobStatus = await authed(bob.token).get(`${WISHLIST}/${product.id}/status`);
    expect(bobStatus.body.data.saved).toBe(false);
  });

  it("cannot remove another customer's saved product", async () => {
    const alice = await registerAndLogin();
    const bob = await registerAndLogin();
    const product = await publishedProduct();

    await authed(alice.token).post(WISHLIST).send({ productId: product.id });

    // Bob holds a valid product id — but no row of his own matches it.
    const res = await authed(bob.token).delete(`${WISHLIST}/${product.id}`);
    expect(res.status).toBe(404);

    const aliceList = await authed(alice.token).get(WISHLIST);
    expect(aliceList.body.data.items).toHaveLength(1);
  });
});

describe('saving products', () => {
  it('saves a product and returns 201', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct({ name: 'Saved Item' });

    const res = await authed(token).post(WISHLIST).send({ productId: product.id });

    expect(res.status).toBe(201);
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0].product.name).toBe('Saved Item');
    expect(res.body.data.items[0].available).toBe(true);
  });

  it('is idempotent — a double tap does not duplicate', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();

    const first = await authed(token).post(WISHLIST).send({ productId: product.id });
    const second = await authed(token).post(WISHLIST).send({ productId: product.id });

    expect(first.status).toBe(201);
    // Already saved is a success, not an error — a person taps hearts twice.
    expect(second.status).toBe(200);
    expect(second.body.data.items).toHaveLength(1);
  });

  it('survives concurrent saves without a duplicate row', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();

    await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        authed(token).post(WISHLIST).send({ productId: product.id }),
      ),
    );

    const list = await authed(token).get(WISHLIST);
    expect(list.body.data.items).toHaveLength(1);
  });

  it('refuses a wholesale-only product', async () => {
    const { token } = await registerAndLogin();
    const wholesale = await makeProduct({ seller, channels: [CHANNELS.B2B], sku: 'WO-W1' });
    wholesale.status = PRODUCT_STATUS.PUBLISHED;
    await wholesale.save();

    const res = await authed(token).post(WISHLIST).send({ productId: wholesale.id });
    expect(res.status).toBe(404);
  });

  it('refuses an unpublished product', async () => {
    const { token } = await registerAndLogin();
    const draft = await makeProduct({ seller, channels: [CHANNELS.B2C], sku: 'DR-W1' });

    const res = await authed(token).post(WISHLIST).send({ productId: draft.id });
    expect(res.status).toBe(404);
  });

  it('rejects a malformed product id', async () => {
    const { token } = await registerAndLogin();
    const res = await authed(token).post(WISHLIST).send({ productId: 'nope' });
    expect(res.status).toBe(422);
  });

  it('accepts an optional note', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();

    const res = await authed(token)
      .post(WISHLIST)
      .send({ productId: product.id, note: 'Buy before Diwali' });

    expect(res.body.data.items[0].note).toBe('Buy before Diwali');
  });
});

describe('listing', () => {
  it('shows the live price, not a snapshot', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct({}, {
      mrp: toMinor('500.00'),
      retailPrice: toMinor('500.00'),
      offerPrice: undefined,
    });

    await authed(token).post(WISHLIST).send({ productId: product.id });

    product.b2c.offerPrice = toMinor('299.00');
    await product.save();

    const res = await authed(token).get(WISHLIST);
    expect(res.body.data.items[0].product.price).toBe(toMinor('299.00'));
  });

  it('keeps a saved item visible but flagged when it goes unavailable', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();
    await authed(token).post(WISHLIST).send({ productId: product.id });

    product.status = PRODUCT_STATUS.ARCHIVED;
    await product.save();

    const res = await authed(token).get(WISHLIST);
    // Silently dropping a saved item would look like data loss to the shopper.
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0].available).toBe(false);
    expect(res.body.data.items[0].product).toBeNull();
  });

  it('returns newest first', async () => {
    const { token } = await registerAndLogin();
    const first = await publishedProduct({ name: 'First', sku: 'O-1' });
    const second = await publishedProduct({ name: 'Second', sku: 'O-2' });

    await authed(token).post(WISHLIST).send({ productId: first.id });
    await authed(token).post(WISHLIST).send({ productId: second.id });

    const res = await authed(token).get(WISHLIST);
    expect(res.body.data.items[0].product.name).toBe('Second');
  });

  it('never leaks b2b configuration', async () => {
    const { token } = await registerAndLogin();
    const both = await makeProduct({ seller, channels: [CHANNELS.B2C, CHANNELS.B2B], sku: 'BW-1' });
    both.status = PRODUCT_STATUS.PUBLISHED;
    await both.save();

    await authed(token).post(WISHLIST).send({ productId: both.id });
    const raw = JSON.stringify((await authed(token).get(WISHLIST)).body);

    expect(raw).not.toContain('wholesalePrice');
    expect(raw).not.toContain('tierPrices');
  });
});

describe('status check', () => {
  it('reports saved and not-saved', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();

    const before = await authed(token).get(`${WISHLIST}/${product.id}/status`);
    expect(before.body.data.saved).toBe(false);

    await authed(token).post(WISHLIST).send({ productId: product.id });

    const after = await authed(token).get(`${WISHLIST}/${product.id}/status`);
    expect(after.body.data.saved).toBe(true);
  });
});

describe('removal', () => {
  it('removes by product id', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();
    await authed(token).post(WISHLIST).send({ productId: product.id });

    const res = await authed(token).delete(`${WISHLIST}/${product.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.items).toHaveLength(0);
  });

  it('404s when the product was never saved', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();

    const res = await authed(token).delete(`${WISHLIST}/${product.id}`);
    expect(res.status).toBe(404);
  });
});

describe('move to cart', () => {
  it('moves a saved product into the cart and unsaves it', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct({}, { offerPrice: toMinor('120.00') });
    await authed(token).post(WISHLIST).send({ productId: product.id });

    const res = await authed(token).post(`${WISHLIST}/${product.id}/move-to-cart`).send({ quantity: 2 });

    expect(res.status).toBe(200);
    expect(res.body.data.cart.lines).toHaveLength(1);
    expect(res.body.data.cart.lines[0].quantity).toBe(2);
    // Priced server-side on the way in, like any other cart add.
    expect(res.body.data.cart.lines[0].unitPrice).toBe(toMinor('120.00'));

    const list = await authed(token).get(WISHLIST);
    expect(list.body.data.items).toHaveLength(0);
  });

  it('leaves the item saved when the move fails validation', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct({}, { minimumOrderQuantity: 5 });
    await authed(token).post(WISHLIST).send({ productId: product.id });

    // Below the retail minimum — the cart add must fail.
    const res = await authed(token).post(`${WISHLIST}/${product.id}/move-to-cart`).send({ quantity: 1 });
    expect(res.status).toBe(400);

    // The item must not vanish into a failed move.
    const list = await authed(token).get(WISHLIST);
    expect(list.body.data.items).toHaveLength(1);
    const cart = await authed(token).get(CART);
    expect(cart.body.data.cart.lines).toHaveLength(0);
  });

  it('refuses to move a product that has become unavailable', async () => {
    const { token } = await registerAndLogin();
    const product = await publishedProduct();
    await authed(token).post(WISHLIST).send({ productId: product.id });

    product.status = PRODUCT_STATUS.ARCHIVED;
    await product.save();

    const res = await authed(token).post(`${WISHLIST}/${product.id}/move-to-cart`).send({});
    expect(res.status).toBe(404);

    // Still saved, so the shopper can see what happened to it.
    const list = await authed(token).get(WISHLIST);
    expect(list.body.data.items).toHaveLength(1);
  });
});
