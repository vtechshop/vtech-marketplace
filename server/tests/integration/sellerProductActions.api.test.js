import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig, addressInput } from '../helpers/factories.js';
import { CHANNELS, ORDER_STATUS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import User from '../../src/models/User.js';
import Product from '../../src/models/Product.js';
import Order from '../../src/models/Order.js';
import Inventory from '../../src/models/Inventory.js';
import AuditLog, { AUDIT_ACTIONS } from '../../src/models/AuditLog.js';
import inventoryService from '../../src/services/inventory.service.js';
import sellerVisibilityService from '../../src/services/sellerVisibility.service.js';

/**
 * ==========================================================================
 *  "UNPUBLISH" AND "DELETE" ON THE SELLER'S PRODUCT LIST
 * ==========================================================================
 *
 * The two buttons beside Edit add no endpoint and no rule. Each is the existing
 * seller transition, `PATCH /vendor/products/:id/status`:
 *
 *   Unpublish  { status: 'DRAFT' }     PUBLISHED -> DRAFT
 *   Delete     { status: 'ARCHIVED' }  -> ARCHIVED (terminal; the row is kept)
 *
 * These specs pin down what the screens promise the seller about them: what
 * leaves the storefronts and carts, what is kept, how a product comes back,
 * and what the seller still cannot do — publish it themselves, slip out of a
 * suspension, or erase a product orders point at.
 */

const CATALOG = '/api/v1/catalog';
const B2B = '/api/v1/customer/b2b';
const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const ADDRESSES = '/api/v1/customer/addresses';
const VP = '/api/v1/vendor/products';
const ADMIN_PRODUCTS = '/api/v1/admin/products';

async function vendorAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

/** Live as review leaves it: complete, with an image, published, stocked. */
async function liveProduct(seller, { channels = [CHANNELS.B2C], status = PRODUCT_STATUS.PUBLISHED, ...overrides } = {}) {
  const product = await makeProduct({
    seller,
    channels,
    b2c: channels.includes(CHANNELS.B2C) ? b2cConfig() : undefined,
    b2b: channels.includes(CHANNELS.B2B) ? b2bConfig() : undefined,
    media: [{ url: 'https://example.test/image.jpg', kind: 'IMAGE', alt: 'image' }],
    ...overrides,
  });
  product.status = status;
  if (status === PRODUCT_STATUS.PUBLISHED) product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne({ _id: inventory._id }, { $set: { 'buckets.ALL.onHand': 50, 'buckets.ALL.available': 50 } });
  return product;
}

const unpublish = (token, id) => authed(token).patch(`${VP}/${id}/status`).send({ status: 'DRAFT' });
const remove = (token, id) => authed(token).patch(`${VP}/${id}/status`).send({ status: 'ARCHIVED' });
const statusOf = async (product) => (await Product.findById(product._id).lean())?.status;
const auditFor = (product, action) => AuditLog.find({ resourceType: 'Product', resourceId: product._id, action }).lean();
const stockOf = async (product) => (await Inventory.findOne({ product: product._id }).lean()).buckets.ALL;

let vendor;

beforeEach(async () => {
  sellerVisibilityService.invalidate?.();
  vendor = await vendorAccount();
});

/* ========================================================================== */

describe('Unpublish: a published product, off sale until it is reviewed again', () => {
  it('moves it to DRAFT, audited with who did it and from what', async () => {
    const product = await liveProduct(vendor.seller);

    const res = await unpublish(vendor.token, product._id);

    expect(res.status).toBe(200);
    expect(res.body.data.product).toMatchObject({ id: String(product._id), status: 'DRAFT' });
    const stored = await Product.findById(product._id).lean();
    expect(stored.status).toBe(PRODUCT_STATUS.DRAFT);
    expect(stored.publishedAt).toBeNull();
    const audits = await AuditLog.find({ resourceType: 'Product', resourceId: product._id }).lean();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ before: { status: 'PUBLISHED' }, after: { status: 'DRAFT' } });
    expect(String(audits[0].actor)).toBe(vendor.user.id);
  });

  it('leaves the retail catalogue, its search and its product page', async () => {
    const product = await liveProduct(vendor.seller, { name: 'Brushless Angle Grinder' });
    const listed = async () => (await api().get(`${CATALOG}/products`).query({ limit: 60 })).body.data.map((item) => item.id);
    expect(await listed()).toContain(String(product._id));

    await unpublish(vendor.token, product._id);

    expect(await listed()).not.toContain(String(product._id));
    expect((await api().get(`${CATALOG}/products/${product._id}`)).status).toBe(404);
  });

  it('leaves the wholesale catalogue and product page', async () => {
    const product = await liveProduct(vendor.seller, { channels: [CHANNELS.B2B] });
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
    const wholesale = async () => (await authed(buyer.token).get(`${B2B}/products`).query({ limit: 60 })).body.data.map((item) => item.id);
    expect(await wholesale()).toContain(String(product._id));

    await unpublish(vendor.token, product._id);

    expect(await wholesale()).not.toContain(String(product._id));
    expect((await authed(buyer.token).get(`${B2B}/products/${product._id}`)).status).toBe(404);
  });

  it('a cart holding it from before shows it unavailable and cannot buy it', async () => {
    const product = await liveProduct(vendor.seller);
    const customer = await registerAndLogin();
    const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
    expect((await authed(customer.token).post(`${CART}/items`).send({ productId: String(product._id), quantity: 1 })).status).toBeLessThan(300);

    await unpublish(vendor.token, product._id);

    const cart = await authed(customer.token).get(CART);
    expect(cart.body.data.cart.lines[0].status).toBe('UNAVAILABLE');
    expect(cart.body.data.cart.summary.unavailableCount).toBe(1);
    const summary = await authed(customer.token).get(`${ORDERS}/checkout-summary`);
    expect(summary.status).toBe(400);
    expect(summary.body.message).toMatch(/no longer available/i);
    const placed = await authed(customer.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
    expect(placed.status).toBe(400);
    expect(await Order.countDocuments({ user: customer.user.id })).toBe(0);
  });

  it('keeps orders already placed, and the stock as it stood', async () => {
    const product = await liveProduct(vendor.seller);
    const customer = await registerAndLogin();
    const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
    await authed(customer.token).post(`${CART}/items`).send({ productId: String(product._id), quantity: 2 });
    const placed = await authed(customer.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
    expect(placed.status).toBe(201);
    const stockBefore = await stockOf(product);

    await unpublish(vendor.token, product._id);

    const order = await Order.findById(placed.body.data.order.id).lean();
    expect(order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(order.items).toHaveLength(1);
    expect(await stockOf(product)).toEqual(stockBefore);
  });

  it('comes back only through submission and review: never straight to PUBLISHED', async () => {
    const product = await liveProduct(vendor.seller);
    await unpublish(vendor.token, product._id);

    // The seller cannot ask for PUBLISHED (or APPROVED) at all.
    expect((await authed(vendor.token).patch(`${VP}/${product._id}/status`).send({ status: 'PUBLISHED' })).status).toBe(422);
    expect((await authed(vendor.token).patch(`${VP}/${product._id}/status`).send({ status: 'APPROVED' })).status).toBe(422);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.DRAFT);

    const submitted = await authed(vendor.token).post(`${VP}/${product._id}/submit`);
    expect(submitted.status).toBe(200);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    // Under review is still off sale.
    expect((await api().get(`${CATALOG}/products/${product._id}`)).status).toBe(404);
  });

  it('is refused for a product that is not on sale, and changes nothing', async () => {
    const pending = await liveProduct(vendor.seller, { status: PRODUCT_STATUS.APPROVED });
    const archived = await liveProduct(vendor.seller, { status: PRODUCT_STATUS.ARCHIVED });

    // APPROVED -> DRAFT is not an edge; ARCHIVED is terminal. The state machine refuses both (400).
    expect((await unpublish(vendor.token, pending._id)).status).toBe(400);
    expect((await unpublish(vendor.token, archived._id)).status).toBe(400);
    expect(await statusOf(pending)).toBe(PRODUCT_STATUS.APPROVED);
    expect(await statusOf(archived)).toBe(PRODUCT_STATUS.ARCHIVED);
  });

  it('cannot be used to walk out of an admin suspension', async () => {
    const product = await liveProduct(vendor.seller, { status: PRODUCT_STATUS.SUSPENDED });

    const res = await unpublish(vendor.token, product._id);

    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ message: 'CORRECT_BY_EDITING' })]));
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.SUSPENDED);
  });

  it("is refused on another seller's product, which reads as not found", async () => {
    const other = await vendorAccount();
    const product = await liveProduct(other.seller);

    expect((await unpublish(vendor.token, product._id)).status).toBe(404);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.PUBLISHED);
  });
});

/* ========================================================================== */

describe('Delete: archived, never erased', () => {
  it('archives the product and keeps the row, with when and by whom', async () => {
    const product = await liveProduct(vendor.seller);

    const res = await remove(vendor.token, product._id);

    expect(res.status).toBe(200);
    expect(res.body.data.product).toMatchObject({ id: String(product._id), status: 'ARCHIVED' });
    const stored = await Product.findById(product._id).lean();
    expect(stored).not.toBeNull();
    expect(stored.status).toBe(PRODUCT_STATUS.ARCHIVED);
    expect(stored.archivedAt).toBeInstanceOf(Date);
    const [audit] = await auditFor(product, AUDIT_ACTIONS.PRODUCT_ARCHIVED);
    expect(audit).toMatchObject({ before: { status: 'PUBLISHED' }, after: { status: 'ARCHIVED' } });
    expect(String(audit.actor)).toBe(vendor.user.id);
  });

  it('there is no route that erases a product', async () => {
    const product = await liveProduct(vendor.seller);

    const res = await authed(vendor.token).delete(`${VP}/${product._id}`);

    expect(res.status).toBe(404);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.PUBLISHED);
  });

  it('takes it off both storefronts and out of reach of an old cart', async () => {
    const product = await liveProduct(vendor.seller, { channels: [CHANNELS.B2C, CHANNELS.B2B] });
    const customer = await registerAndLogin();
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
    await authed(customer.token).post(ADDRESSES).send(addressInput());
    await authed(customer.token).post(`${CART}/items`).send({ productId: String(product._id), quantity: 1 });

    await remove(vendor.token, product._id);

    expect((await api().get(`${CATALOG}/products/${product._id}`)).status).toBe(404);
    expect((await authed(buyer.token).get(`${B2B}/products/${product._id}`)).status).toBe(404);
    expect((await authed(customer.token).get(CART)).body.data.cart.lines[0].status).toBe('UNAVAILABLE');
    expect((await authed(customer.token).get(`${ORDERS}/checkout-summary`)).status).toBe(400);
  });

  it('keeps the orders, the stock record and the history that point at it', async () => {
    const product = await liveProduct(vendor.seller);
    const customer = await registerAndLogin();
    const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
    await authed(customer.token).post(`${CART}/items`).send({ productId: String(product._id), quantity: 1 });
    const placed = await authed(customer.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
    expect(placed.status).toBe(201);
    await unpublish(vendor.token, product._id);
    const stockBefore = await stockOf(product);

    await remove(vendor.token, product._id);

    const order = await Order.findById(placed.body.data.order.id).lean();
    expect(order.items).toHaveLength(1);
    expect(String(order.items[0].product)).toBe(String(product._id));
    expect(await stockOf(product)).toEqual(stockBefore);
    // Both steps are on the record, in order, and neither was rewritten.
    const history = await AuditLog.find({ resourceType: 'Product', resourceId: product._id }).sort({ createdAt: 1 }).lean();
    expect(history.map((row) => row.after.status)).toEqual(['DRAFT', 'ARCHIVED']);
  });

  it('is final: no edit, no submission, no way back to draft', async () => {
    const product = await liveProduct(vendor.seller, { status: PRODUCT_STATUS.DRAFT });
    await remove(vendor.token, product._id);

    expect((await authed(vendor.token).patch(`${VP}/${product._id}`).send({ name: 'Brought back' })).status).toBe(400);
    expect((await authed(vendor.token).post(`${VP}/${product._id}/submit`)).status).toBeGreaterThanOrEqual(400);
    expect((await unpublish(vendor.token, product._id)).status).toBe(400);
    expect((await remove(vendor.token, product._id)).status).toBe(400);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.ARCHIVED);
  });

  it('works from every status the product list offers it for', async () => {
    for (const status of [PRODUCT_STATUS.DRAFT, PRODUCT_STATUS.APPROVED, PRODUCT_STATUS.REJECTED]) {
      // eslint-disable-next-line no-await-in-loop
      const product = await liveProduct(vendor.seller, { status });
      // eslint-disable-next-line no-await-in-loop
      expect((await remove(vendor.token, product._id)).status).toBe(200);
      // eslint-disable-next-line no-await-in-loop
      expect(await statusOf(product)).toBe(PRODUCT_STATUS.ARCHIVED);
    }
  });

  it('is refused while the product is with the review team: withdraw it first', async () => {
    const product = await liveProduct(vendor.seller, { status: PRODUCT_STATUS.PENDING_REVIEW });

    expect((await remove(vendor.token, product._id)).status).toBe(400);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('on a suspended product, retires it for good and keeps the suspension on record', async () => {
    const admin = await adminAccount();
    const product = await liveProduct(vendor.seller);
    expect((await authed(admin.token).post(`${ADMIN_PRODUCTS}/${product._id}/suspend`).send({ reason: 'Counterfeit branding reported.' })).status).toBe(200);

    expect((await remove(vendor.token, product._id)).status).toBe(200);

    expect(await statusOf(product)).toBe(PRODUCT_STATUS.ARCHIVED);
    expect(await auditFor(product, AUDIT_ACTIONS.PRODUCT_SUSPENDED)).toHaveLength(1);
    // Archived is terminal: not even the platform team can put it back on sale.
    expect((await authed(admin.token).post(`${ADMIN_PRODUCTS}/${product._id}/reinstate`).send({})).status).toBeGreaterThanOrEqual(400);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.ARCHIVED);
  });

  it("is refused on another seller's product, which reads as not found", async () => {
    const other = await vendorAccount();
    const product = await liveProduct(other.seller);

    expect((await remove(vendor.token, product._id)).status).toBe(404);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.PUBLISHED);
  });

  it('is refused to anyone who is not a seller', async () => {
    const product = await liveProduct(vendor.seller);
    const customer = await registerAndLogin();

    expect((await api().patch(`${VP}/${product._id}/status`).send({ status: 'ARCHIVED' })).status).toBe(401);
    expect((await remove(customer.token, product._id)).status).toBe(403);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.PUBLISHED);
  });
});
