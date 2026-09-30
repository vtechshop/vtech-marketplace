import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import { CHANNELS, ORDER_STATUS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';
import Order from '../../src/models/Order.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
import ProductReview from '../../src/models/ProductReview.js';
import { createProductSchema, updateProductSchema } from '../../src/modules/vendor/products/vendorProducts.validation.js';

const REVIEWS = (id) => `/api/v1/catalog/products/${id}/reviews`;
const WRITE = (id) => `/api/v1/customer/reviews/products/${id}`;
const ELIGIBILITY = (id) => `/api/v1/customer/reviews/products/${id}/eligibility`;

let seller;

beforeEach(async () => {
  ({ seller } = await makeSeller());
});

async function publishedProduct(overrides = {}) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig(), ...overrides });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  return product;
}

const address = { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' };

/** An order of this customer's containing the product, in the given state. */
async function orderFor(customer, product, { status = ORDER_STATUS.DELIVERED, channel = CHANNELS.B2C } = {}) {
  return Order.create({
    orderNumber: `ORD-REV-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    user: customer.user.id,
    channel,
    status,
    items: [
      {
        product: product._id,
        seller: seller._id,
        name: product.name,
        sku: product.sku,
        quantity: 1,
        unitPrice: toMinor('100.00'),
        lineSubtotal: toMinor('100.00'),
        taxRateBasisPoints: 0,
        taxAmount: 0,
        lineTotal: toMinor('100.00'),
      },
    ],
    sellers: [seller._id],
    shippingAddress: address,
    billingAddress: address,
    totals: { subtotal: toMinor('100.00'), taxTotal: 0, deliveryTotal: 0, discountTotal: 0, grandTotal: toMinor('100.00') },
    paymentStatus: 'VERIFIED',
  });
}

const good = { rating: 5, title: 'Solid machine', body: 'Kneads a full batch without straining.' };

describe('reading reviews', () => {
  it('a product nobody has reviewed has no average — not zero', async () => {
    const product = await publishedProduct();
    const res = await api().get(REVIEWS(product.id));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.meta.summary).toEqual({ count: 0, average: null, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } });
    expect(res.body.meta.pagination.total).toBe(0);
  });

  it('an unpublished or unknown product has no reviews to read', async () => {
    const draft = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig() });
    expect((await api().get(REVIEWS(draft.id))).status).toBe(404);
    expect((await api().get(REVIEWS('0123456789abcdef01234567'))).status).toBe(404);
  });

  it('the summary is computed from the stored reviews: count, mean and per-star counts', async () => {
    const product = await publishedProduct();
    for (const rating of [5, 4, 4]) {
      const customer = await registerAndLogin();
      await orderFor(customer, product);
      const res = await authed(customer.token).post(WRITE(product.id)).send({ ...good, rating });
      expect(res.status).toBe(201);
    }
    const res = await api().get(REVIEWS(product.id));
    expect(res.body.meta.summary).toEqual({ count: 3, average: 4.3, distribution: { 1: 0, 2: 0, 3: 0, 4: 2, 5: 1 } });
    // Newest first.
    expect(res.body.data.map((r) => r.rating)).toEqual([4, 4, 5]);
  });

  it('pages a few at a time, with the real total', async () => {
    const product = await publishedProduct();
    for (let i = 0; i < 3; i++) {
      const customer = await registerAndLogin();
      await orderFor(customer, product);
      await authed(customer.token).post(WRITE(product.id)).send(good);
    }
    const first = await api().get(`${REVIEWS(product.id)}?limit=2`);
    expect(first.body.data).toHaveLength(2);
    expect(first.body.meta.pagination).toMatchObject({ total: 3, totalPages: 2, hasNextPage: true });
    const second = await api().get(`${REVIEWS(product.id)}?limit=2&page=2`);
    expect(second.body.data).toHaveLength(1);
    expect(second.body.meta.pagination.hasNextPage).toBe(false);
    // Different reviews on different pages.
    expect(second.body.data[0].id).not.toBe(first.body.data[0].id);
  });
});

describe('writing a review', () => {
  it('needs a signed-in account', async () => {
    const product = await publishedProduct();
    expect((await api().post(WRITE(product.id)).send(good)).status).toBe(401);
    expect((await api().get(ELIGIBILITY(product.id))).status).toBe(401);
  });

  it('is refused to a customer who has not received the product', async () => {
    const product = await publishedProduct();
    const customer = await registerAndLogin();

    const none = await authed(customer.token).get(ELIGIBILITY(product.id));
    expect(none.body.data).toMatchObject({ canReview: false, reason: 'NOT_RECEIVED' });
    expect((await authed(customer.token).post(WRITE(product.id)).send(good)).status).toBe(403);

    // An order that has not arrived is not a purchase to review.
    for (const status of [ORDER_STATUS.PAYMENT_PENDING, ORDER_STATUS.CONFIRMED, ORDER_STATUS.SHIPPED, ORDER_STATUS.CANCELLED]) {
      await orderFor(customer, product, { status });
    }
    const res = await authed(customer.token).post(WRITE(product.id)).send(good);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NOT_RECEIVED');
    expect(await ProductReview.countDocuments()).toBe(0);
  });

  it('a delivered order makes a verified review, shown without the customer’s identity', async () => {
    const product = await publishedProduct();
    const customer = await registerAndLogin();
    await orderFor(customer, product);

    const eligible = await authed(customer.token).get(ELIGIBILITY(product.id));
    expect(eligible.body.data).toMatchObject({ canReview: true, reason: 'ELIGIBLE' });

    const res = await authed(customer.token).post(WRITE(product.id)).send(good);
    expect(res.status).toBe(201);
    const review = res.body.data.review;
    expect(review).toMatchObject({ rating: 5, title: 'Solid machine', body: good.body, verifiedPurchase: true, authorName: 'Api T.' });
    expect(Object.keys(review).sort()).toEqual(['authorName', 'body', 'createdAt', 'id', 'rating', 'title', 'verifiedPurchase']);
  });

  it('a wholesale delivery counts too: reviews are the product’s, not a channel’s', async () => {
    const product = await publishedProduct({ channels: [CHANNELS.B2C] });
    const customer = await registerAndLogin();
    await orderFor(customer, product, { channel: CHANNELS.B2B });
    expect((await authed(customer.token).post(WRITE(product.id)).send(good)).status).toBe(201);
  });

  it('one review per customer per product', async () => {
    const product = await publishedProduct();
    const customer = await registerAndLogin();
    await orderFor(customer, product);
    await authed(customer.token).post(WRITE(product.id)).send(good);

    const again = await authed(customer.token).post(WRITE(product.id)).send({ ...good, rating: 1 });
    expect(again.status).toBe(409);
    const state = await authed(customer.token).get(ELIGIBILITY(product.id));
    expect(state.body.data).toMatchObject({ canReview: false, reason: 'ALREADY_REVIEWED' });
    expect(state.body.data.review.rating).toBe(5);
    expect(await ProductReview.countDocuments({ product: product._id })).toBe(1);
  });

  it('validates the rating and the text', async () => {
    const product = await publishedProduct();
    const customer = await registerAndLogin();
    await orderFor(customer, product);
    for (const body of [
      { ...good, rating: 0 },
      { ...good, rating: 6 },
      { ...good, rating: 4.5 },
      { title: 'x', body: good.body },
      { rating: 4, body: 'too short' },
      { rating: 4 },
      { rating: 4, body: 'x'.repeat(2001) },
      { ...good, title: 'x'.repeat(121) },
    ]) {
      const res = await authed(customer.token).post(WRITE(product.id)).send(body);
      expect([400, 422], JSON.stringify(body)).toContain(res.status);
    }
    expect(await ProductReview.countDocuments()).toBe(0);
  });
});

describe('warranty', () => {
  it('the seller schemas accept a warranty, clear it with null, and refuse nonsense', () => {
    const base = { name: 'Kneader', sku: 'KN-1', category: '0123456789abcdef01234567', channels: ['B2C'], b2c: undefined };
    const ok = createProductSchema.safeParse({ ...base, channels: ['B2B'], b2b: {}, warranty: { months: 12, coverage: 'Motor and gearbox' } });
    // The channel config is not what is under test; only the warranty's issues matter.
    const warrantyIssues = (result) => (result.success ? [] : result.error.issues.filter((i) => i.path[0] === 'warranty'));
    expect(warrantyIssues(ok)).toEqual([]);
    expect(updateProductSchema.parse({ warranty: null }).warranty).toBeNull();
    expect(updateProductSchema.parse({ warranty: { months: 24 } }).warranty).toEqual({ months: 24, provider: 'MANUFACTURER' });
    for (const warranty of [{ months: 0 }, { months: 601 }, { months: 1.5 }, { months: 12, provider: 'SOMEONE' }, { months: 12, coverage: 'x'.repeat(1001) }]) {
      expect(updateProductSchema.safeParse({ warranty }).success, JSON.stringify(warranty)).toBe(false);
    }
  });

  it('is shown on the product, carried on the cart line and snapshotted on the order', async () => {
    const warranty = { months: 12, provider: 'MANUFACTURER', coverage: 'Motor and gearbox' };
    const product = await publishedProduct({ warranty });
    const plain = await publishedProduct({ sku: 'PLAIN-1' });
    // An order holds stock, so the product needs some — as a real listing would.
    const inventory = await inventoryService.ensureFor(product._id);
    await Inventory.updateOne({ _id: inventory._id }, { $set: { 'buckets.ALL.onHand': 50, 'buckets.ALL.available': 50 } });

    const shown = await api().get(`/api/v1/catalog/products/${product.id}`);
    expect(shown.body.data.product.warranty).toEqual(warranty);
    const none = await api().get(`/api/v1/catalog/products/${plain.id}`);
    expect(none.body.data.product.warranty).toBeNull();

    const customer = await registerAndLogin();
    const cart = await authed(customer.token).post('/api/v1/customer/cart/items').send({ productId: product.id, quantity: 1 });
    expect([200, 201]).toContain(cart.status);
    const line = cart.body.data.cart.lines[0];
    expect(line.product.warranty).toEqual(warranty);

    const addr = await authed(customer.token).post('/api/v1/customer/addresses').send(addressInput());
    const addressId = addr.body.data.address.id;
    const placed = await authed(customer.token).post('/api/v1/customer/orders').send({ shippingAddressId: addressId });
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    expect(placed.body.data.order.items[0].warranty).toEqual(warranty);

    // Editing the product afterwards does not rewrite what was sold.
    product.warranty = { months: 36, provider: 'SELLER' };
    await product.save();
    const again = await authed(customer.token).get(`/api/v1/customer/orders/${placed.body.data.order.id}`);
    expect(again.body.data.order.items[0].warranty).toEqual(warranty);
  });
});
