import { describe, it, expect, beforeEach, vi } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig, addressInput } from '../helpers/factories.js';
import { CHANNELS, ORDER_STATUS, PRODUCT_STATUS, SELLER_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import User from '../../src/models/User.js';
import Product from '../../src/models/Product.js';
import Order from '../../src/models/Order.js';
import Inventory from '../../src/models/Inventory.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import Notification from '../../src/models/Notification.js';
import AuditLog, { AUDIT_ACTIONS } from '../../src/models/AuditLog.js';
import inventoryService from '../../src/services/inventory.service.js';
import sellerVisibilityService from '../../src/services/sellerVisibility.service.js';

/**
 * ==========================================================================
 *  TAKING ONE LISTING DOWN — AND PUTTING IT BACK
 * ==========================================================================
 *
 * The product lifecycle always allowed PUBLISHED -> SUSPENDED -> PUBLISHED, and
 * a PRODUCT_SUSPEND permission and a "product suspended" notification existed —
 * but no route reached any of it, so an unsafe listing could only be removed by
 * suspending its whole seller. These specs drive the routes that now do:
 *
 *   GET  /admin/products                       every listing, across sellers
 *   POST /admin/products/:id/suspend { reason }
 *   POST /admin/products/:id/reinstate { note? }
 *
 * Assertions read the database: the product, the seller, the audit log, the
 * notifications, the catalogue as a buyer sees it, and what checkout does.
 */

const ADMIN_PRODUCTS = '/api/v1/admin/products';
const CATALOG = '/api/v1/catalog';
const B2B = '/api/v1/customer/b2b';
const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const ADDRESSES = '/api/v1/customer/addresses';
const VENDOR_PRODUCTS = '/api/v1/vendor/products';

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function vendorAccount(overrides = {}) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id }, ...overrides });
  return { ...account, seller };
}

/** A listing as review leaves it live: complete, with an image, published, stocked. */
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

const suspend = (token, productId, body = { reason: 'Counterfeit branding reported by the brand owner.' }) =>
  authed(token).post(`${ADMIN_PRODUCTS}/${productId}/suspend`).send(body);
const reinstate = (token, productId, body = {}) => authed(token).post(`${ADMIN_PRODUCTS}/${productId}/reinstate`).send(body);
const statusOf = async (product) => (await Product.findById(product._id)).status;
const auditFor = (product, action) => AuditLog.find({ resourceType: 'Product', resourceId: product._id, action }).lean();
const notificationsFor = (type) => Notification.find({ type }).lean();

let admin;
let vendor;

beforeEach(async () => {
  sellerVisibilityService.invalidate?.();
  admin = await adminAccount();
  vendor = await vendorAccount();
});

/* ========================================================================== */

describe('every listing, for the platform team', () => {
  it('searches across sellers by name, SKU, brand or seller name, filters, and pages', async () => {
    const other = await vendorAccount({ businessName: 'Zephyr Hardware Co' });
    const drill = await liveProduct(vendor.seller, { name: 'Cordless Impact Drill', brand: 'Voltix' });
    const helmet = await liveProduct(other.seller, { name: 'Safety Helmet', channels: [CHANNELS.B2B] });
    const draft = await liveProduct(vendor.seller, { name: 'Draft Gloves', status: PRODUCT_STATUS.DRAFT });

    const byName = await authed(admin.token).get(ADMIN_PRODUCTS).query({ q: 'impact' });
    expect(byName.status).toBe(200);
    expect(byName.body.data.map((item) => item.id)).toEqual([String(drill._id)]);
    // Enough to tell the product and its seller apart.
    expect(byName.body.data[0]).toMatchObject({ name: 'Cordless Impact Drill', sku: drill.sku, status: 'PUBLISHED' });
    expect(byName.body.data[0].seller).toMatchObject({ id: String(vendor.seller._id), businessName: vendor.seller.businessName });

    expect((await authed(admin.token).get(ADMIN_PRODUCTS).query({ q: drill.sku })).body.data.map((i) => i.id)).toEqual([String(drill._id)]);
    expect((await authed(admin.token).get(ADMIN_PRODUCTS).query({ q: 'voltix' })).body.data.map((i) => i.id)).toEqual([String(drill._id)]);
    expect((await authed(admin.token).get(ADMIN_PRODUCTS).query({ q: 'zephyr' })).body.data.map((i) => i.id)).toEqual([String(helmet._id)]);
    // A search term is text, never a pattern.
    expect((await authed(admin.token).get(ADMIN_PRODUCTS).query({ q: '.*' })).body.data).toEqual([]);

    const drafts = await authed(admin.token).get(ADMIN_PRODUCTS).query({ status: 'DRAFT' });
    expect(drafts.body.data.map((item) => item.id)).toEqual([String(draft._id)]);
    const wholesale = await authed(admin.token).get(ADMIN_PRODUCTS).query({ channel: 'B2B' });
    expect(wholesale.body.data.map((item) => item.id)).toEqual([String(helmet._id)]);
    const ofSeller = await authed(admin.token).get(ADMIN_PRODUCTS).query({ sellerId: String(vendor.seller._id) });
    expect(ofSeller.body.data.map((item) => item.id).sort()).toEqual([String(drill._id), String(draft._id)].sort());

    const pageOne = await authed(admin.token).get(ADMIN_PRODUCTS).query({ limit: 2, page: 1 });
    const pageTwo = await authed(admin.token).get(ADMIN_PRODUCTS).query({ limit: 2, page: 2 });
    expect(pageOne.body.data).toHaveLength(2);
    expect(pageTwo.body.data).toHaveLength(1);
    expect(pageOne.body.meta.pagination).toMatchObject({ total: 3, page: 1 });

    // Validation errors are 422 in this API.
    expect((await authed(admin.token).get(ADMIN_PRODUCTS).query({ status: 'LIVE' })).status).toBe(422);
  });

  it('refuses anyone outside the platform team, signed in or not', async () => {
    const product = await liveProduct(vendor.seller);
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    expect((await api().get(ADMIN_PRODUCTS)).status).toBe(401);
    for (const outsider of [customer, vendor]) {
      // eslint-disable-next-line no-await-in-loop
      expect((await authed(outsider.token).get(ADMIN_PRODUCTS)).status).toBe(403);
      // eslint-disable-next-line no-await-in-loop
      expect((await suspend(outsider.token, product._id)).status).toBe(403);
      // eslint-disable-next-line no-await-in-loop
      expect((await reinstate(outsider.token, product._id)).status).toBe(403);
    }
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.PUBLISHED);
  });
});

describe('suspending one listing', () => {
  it('takes it down, records who, when and why, tells the seller — and leaves the seller\'s account alone', async () => {
    const product = await liveProduct(vendor.seller);
    const before = await SellerProfile.findById(vendor.seller._id).lean();

    const res = await suspend(admin.token, product._id, { reason: 'Counterfeit branding reported by the brand owner.' });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ changed: true, product: { status: 'SUSPENDED' } });
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.SUSPENDED);

    const [audit] = await auditFor(product, AUDIT_ACTIONS.PRODUCT_SUSPENDED);
    expect(audit).toMatchObject({ message: 'Counterfeit branding reported by the brand owner.', before: { status: 'PUBLISHED' }, after: { status: 'SUSPENDED' } });
    expect(String(audit.actor)).toBe(admin.user.id);
    expect(audit.createdAt).toBeTruthy();

    const [notice] = await notificationsFor('PRODUCT_SUSPENDED');
    expect(String(notice.recipient)).toBe(vendor.user.id);

    const after = await SellerProfile.findById(vendor.seller._id).lean();
    expect(after.status).toBe(before.status);
    expect(after.sellingChannels).toEqual(before.sellingChannels);
    expect(after.status).toBe(SELLER_STATUS.APPROVED);
  });

  it('the list says why it is down and whether it can go back', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id, { reason: 'Unsafe battery pack — recall notice.' });

    const listed = (await authed(admin.token).get(ADMIN_PRODUCTS).query({ status: 'SUSPENDED' })).body.data;
    expect(listed).toHaveLength(1);
    expect(listed[0].suspension).toMatchObject({ reason: 'Unsafe battery pack — recall notice.', by: admin.user.id });
    expect(listed[0].reinstatement).toEqual({ eligible: true, problems: [] });

    const detail = await authed(admin.token).get(`${ADMIN_PRODUCTS}/${product._id}`);
    expect(detail.body.data.suspension.reason).toBe('Unsafe battery pack — recall notice.');
    expect(detail.body.data.reinstatement.eligible).toBe(true);
  });

  it('requires a real reason', async () => {
    const product = await liveProduct(vendor.seller);
    for (const body of [{}, { reason: '' }, { reason: '   short  ' }, { reason: 'x'.repeat(1001) }]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await suspend(admin.token, product._id, body);
      expect(res.status, JSON.stringify(body)).toBe(422);
    }
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(await auditFor(product, AUDIT_ACTIONS.PRODUCT_SUSPENDED)).toHaveLength(0);
  });

  it('a suspension whose audit record cannot be written does not happen — the status and its record commit together', async () => {
    const product = await liveProduct(vendor.seller);
    const failing = vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('audit store unavailable'));
    let res;
    try {
      res = await suspend(admin.token, product._id);
    } finally {
      failing.mockRestore();
    }
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(await auditFor(product, AUDIT_ACTIONS.PRODUCT_SUSPENDED)).toHaveLength(0);
    expect(await notificationsFor('PRODUCT_SUSPENDED')).toHaveLength(0);

    // And once the store is back, it suspends normally.
    expect((await suspend(admin.token, product._id)).status).toBe(200);
    expect(await auditFor(product, AUDIT_ACTIONS.PRODUCT_SUSPENDED)).toHaveLength(1);
  });

  it('a repeated request changes nothing and tells nobody twice', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id);
    const again = await suspend(admin.token, product._id);

    expect(again.status).toBe(200);
    expect(again.body.data.changed).toBe(false);
    expect(await auditFor(product, AUDIT_ACTIONS.PRODUCT_SUSPENDED)).toHaveLength(1);
    expect(await notificationsFor('PRODUCT_SUSPENDED')).toHaveLength(1);
  });

  it('only a live listing can be suspended', async () => {
    for (const status of [PRODUCT_STATUS.DRAFT, PRODUCT_STATUS.PENDING_REVIEW, PRODUCT_STATUS.APPROVED, PRODUCT_STATUS.REJECTED, PRODUCT_STATUS.ARCHIVED]) {
      // eslint-disable-next-line no-await-in-loop
      const product = await liveProduct(vendor.seller, { status });
      // eslint-disable-next-line no-await-in-loop
      const res = await suspend(admin.token, product._id);
      expect(res.status, status).toBe(409);
      expect(res.body.errors).toEqual([{ field: 'status', message: 'NOT_PUBLISHED' }]);
      // eslint-disable-next-line no-await-in-loop
      expect(await statusOf(product)).toBe(status);
    }
    expect((await suspend(admin.token, '000000000000000000000000')).status).toBe(404);
  });

  it('a notification that cannot be written does not undo or block the suspension', async () => {
    const product = await liveProduct(vendor.seller);
    const failing = vi.spyOn(Notification, 'create').mockRejectedValue(new Error('notification store unavailable'));
    try {
      const res = await suspend(admin.token, product._id);
      expect(res.status).toBe(200);
    } finally {
      failing.mockRestore();
    }
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.SUSPENDED);
    expect(await auditFor(product, AUDIT_ACTIONS.PRODUCT_SUSPENDED)).toHaveLength(1);
    expect(await notificationsFor('PRODUCT_SUSPENDED')).toHaveLength(0);
  });
});

/* ========================================================================== *
 * The seller corrects it: SUSPENDED -> DRAFT, then the full review again
 * ========================================================================== */

const STATUS_ROUTE = (id) => `${VENDOR_PRODUCTS}/${id}/status`;
const listedRetail = async () => (await api().get(`${CATALOG}/products`).query({ limit: 60 })).body.data.map((item) => item.id);
const searchedRetail = async (q) => {
  const body = (await api().get(`${CATALOG}/search`).query({ q })).body.data;
  return (body?.items ?? body).map((item) => item.id);
};

describe('the seller corrects a suspended listing', () => {
  it('an edit lands in DRAFT in the same write — the content never sits on the suspended listing', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id);

    const edit = await authed(vendor.token).patch(`${VENDOR_PRODUCTS}/${product._id}`).send({ name: 'Genuine Branded Gloves' });

    expect(edit.status).toBe(200);
    expect(edit.body.data.product).toMatchObject({ name: 'Genuine Branded Gloves', status: 'DRAFT' });
    const after = await Product.findById(product._id);
    expect(after.name).toBe('Genuine Branded Gloves');
    expect(after.status).toBe(PRODUCT_STATUS.DRAFT);
    expect(after.publishedAt).toBeNull();
  });

  it('pricing and channel changes go the same way', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id);

    const priced = await authed(vendor.token).put(`${VENDOR_PRODUCTS}/${product._id}/channels/B2C`).send(b2cConfig({ offerPrice: 19900 }));

    expect(priced.status).toBe(200);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.DRAFT);
    expect((await Product.findById(product._id)).b2c.offerPrice).toBe(19900);
  });

  it('only its own seller can correct it', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id);
    const other = await vendorAccount();
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    // Another seller learns nothing of it.
    expect((await authed(other.token).patch(`${VENDOR_PRODUCTS}/${product._id}`).send({ name: 'Hijacked' })).status).toBe(404);
    expect((await authed(other.token).put(`${VENDOR_PRODUCTS}/${product._id}/channels/B2C`).send(b2cConfig())).status).toBe(404);
    // Not a seller at all.
    expect((await authed(customer.token).patch(`${VENDOR_PRODUCTS}/${product._id}`).send({ name: 'Hijacked' })).status).toBe(403);
    expect((await api().patch(`${VENDOR_PRODUCTS}/${product._id}`).send({ name: 'Hijacked' })).status).toBe(401);

    // Its own seller, once their account is suspended, cannot either.
    await SellerProfile.updateOne({ _id: vendor.seller._id }, { $set: { status: SELLER_STATUS.SUSPENDED } });
    sellerVisibilityService.invalidate?.();
    expect((await authed(vendor.token).patch(`${VENDOR_PRODUCTS}/${product._id}`).send({ name: 'Hijacked' })).status).toBe(403);

    const after = await Product.findById(product._id);
    expect(after.name).toBe(product.name);
    expect(after.status).toBe(PRODUCT_STATUS.SUSPENDED);
  });

  it('the seller cannot skip the correction: no status change to DRAFT or PUBLISHED by request', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id);

    const toDraft = await authed(vendor.token).patch(STATUS_ROUTE(product._id)).send({ status: 'DRAFT' });
    expect(toDraft.status).toBe(400);
    expect(toDraft.body.errors).toEqual([{ field: 'status', message: 'CORRECT_BY_EDITING' }]);
    // PUBLISHED is not a status a seller may ask for at all.
    expect((await authed(vendor.token).patch(STATUS_ROUTE(product._id)).send({ status: 'PUBLISHED' })).status).toBe(422);
    // Nor may they submit the suspended listing as it stands.
    expect((await authed(vendor.token).post(`${VENDOR_PRODUCTS}/${product._id}/submit`)).status).toBeGreaterThanOrEqual(400);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.SUSPENDED);

    // Archiving stays open.
    expect((await authed(vendor.token).patch(STATUS_ROUTE(product._id)).send({ status: 'ARCHIVED' })).status).toBe(200);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.ARCHIVED);
  });

  it('stays off the retail and wholesale storefronts, search and product pages — corrected, submitted, until approved', async () => {
    const product = await liveProduct(vendor.seller, { name: 'Insulated Lineman Gloves', channels: [CHANNELS.B2C, CHANNELS.B2B] });
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
    const wholesale = async () => (await authed(buyer.token).get(`${B2B}/products`).query({ limit: 60 })).body.data.map((item) => item.id);
    const id = String(product._id);
    const absentEverywhere = async () => {
      expect(await listedRetail()).not.toContain(id);
      expect(await searchedRetail('Lineman')).not.toContain(id);
      expect((await api().get(`${CATALOG}/products/${id}`)).status).toBe(404);
      expect(await wholesale()).not.toContain(id);
      expect((await authed(buyer.token).get(`${B2B}/products/${id}`)).status).toBe(404);
    };

    await suspend(admin.token, product._id);
    await absentEverywhere();

    expect((await authed(vendor.token).patch(`${VENDOR_PRODUCTS}/${id}`).send({ shortDescription: 'Corrected labels' })).status).toBe(200);
    await absentEverywhere();

    expect((await authed(vendor.token).post(`${VENDOR_PRODUCTS}/${id}/submit`)).status).toBe(200);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
    await absentEverywhere();

    // The ordinary review puts it back — in both channels.
    const approved = await authed(admin.token).post(`${ADMIN_PRODUCTS}/${id}/review`).send({ decision: 'APPROVED' });
    expect(approved.status).toBe(200);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(await listedRetail()).toContain(id);
    expect(await wholesale()).toContain(id);
  });

  it('a corrected draft is not "reinstated": the admin shortcut refuses it, and review is the only way back', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id);
    await authed(vendor.token).patch(`${VENDOR_PRODUCTS}/${product._id}`).send({ name: 'Corrected name' });

    const res = await reinstate(admin.token, product._id);
    expect(res.status).toBe(409);
    expect(res.body.errors).toEqual([{ field: 'status', message: 'NOT_SUSPENDED' }]);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.DRAFT);
    expect(await auditFor(product, AUDIT_ACTIONS.PRODUCT_REINSTATED)).toHaveLength(0);
    expect(await notificationsFor('PRODUCT_REINSTATED')).toHaveLength(0);
    expect(await notificationsFor('PRODUCT_APPROVED')).toHaveLength(0);
  });

  it('the submission passes every check a first one does — an incomplete correction cannot be submitted', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id);
    await Product.updateOne({ _id: product._id }, { $set: { media: [] } });
    await authed(vendor.token).patch(`${VENDOR_PRODUCTS}/${product._id}`).send({ shortDescription: 'Corrected' });

    const submitted = await authed(vendor.token).post(`${VENDOR_PRODUCTS}/${product._id}/submit`);
    expect(submitted.status).toBe(422);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.DRAFT);
  });

  it('the suspension evidence survives: who, when and why are untouched, and the correction is its own audit row', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id, { reason: 'Counterfeit branding reported by the brand owner.' });
    const [suspension] = await auditFor(product, AUDIT_ACTIONS.PRODUCT_SUSPENDED);

    await authed(vendor.token).patch(`${VENDOR_PRODUCTS}/${product._id}`).send({ name: 'Genuine Branded Gloves' });
    await authed(vendor.token).post(`${VENDOR_PRODUCTS}/${product._id}/submit`);
    await authed(admin.token).post(`${ADMIN_PRODUCTS}/${product._id}/review`).send({ decision: 'APPROVED' });

    const rows = await auditFor(product, AUDIT_ACTIONS.PRODUCT_SUSPENDED);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(suspension);
    expect(String(rows[0].actor)).toBe(admin.user.id);

    const updates = await auditFor(product, AUDIT_ACTIONS.PRODUCT_UPDATED);
    const correction = updates.find((row) => row.before?.status === 'SUSPENDED');
    expect(correction).toMatchObject({ after: { status: 'DRAFT' } });
    expect(String(correction.actor)).toBe(vendor.user.id);
    expect(correction.message).toMatch(/returned to draft/i);
  });

  it('the seller is shown why it was taken down — but not who did it', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id, { reason: 'Unsafe battery pack — recall notice.' });

    const mine = await authed(vendor.token).get(`${VENDOR_PRODUCTS}/${product._id}`);
    expect(mine.status).toBe(200);
    expect(mine.body.data.suspension).toEqual({ reason: 'Unsafe battery pack — recall notice.', at: expect.any(String) });

    const [notice] = await notificationsFor('PRODUCT_SUSPENDED');
    expect(notice.body).toMatch(/returns it to draft/);

    await authed(vendor.token).patch(`${VENDOR_PRODUCTS}/${product._id}`).send({ shortDescription: 'Corrected' });
    expect((await authed(vendor.token).get(`${VENDOR_PRODUCTS}/${product._id}`)).body.data.suspension).toBeNull();
  });

  it('an administrator acting on it meanwhile is never overwritten by the edit', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id);
    const save = Product.prototype.save;
    // Between the seller's read and their write, the platform team reinstates it.
    const spy = vi.spyOn(Product.prototype, 'save').mockImplementationOnce(async function racedSave(...args) {
      expect((await reinstate(admin.token, product._id)).status).toBe(200);
      return save.apply(this, args);
    });
    try {
      const edit = await authed(vendor.token).patch(`${VENDOR_PRODUCTS}/${product._id}`).send({ name: 'Raced edit' });
      expect(edit.status).toBe(409);
    } finally {
      spy.mockRestore();
    }
    const after = await Product.findById(product._id);
    expect(after.status).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(after.name).toBe(product.name);
  });

  it('stock is not content: a stock change leaves it suspended, and off sale', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id);

    const adjusted = await authed(vendor.token).post(`/api/v1/vendor/inventory/${product._id}/adjust`).send({ setTo: 80, reason: 'Recount' });
    expect(adjusted.status).toBe(200);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.SUSPENDED);
    expect((await Inventory.findOne({ product: product._id }).lean()).buckets.ALL.onHand).toBe(80);
    expect((await api().get(`${CATALOG}/products/${product._id}`)).status).toBe(404);
    // And it can still be reinstated as it was reviewed.
    expect((await reinstate(admin.token, product._id)).status).toBe(200);
  });
});

describe('a suspended listing is gone from the storefront — retail and wholesale', () => {
  it('leaves the retail catalogue, search and product page, and comes back when reinstated', async () => {
    const product = await liveProduct(vendor.seller, { name: 'Brushless Angle Grinder' });
    const listed = async () => (await api().get(`${CATALOG}/products`).query({ limit: 60 })).body.data.map((item) => item.id);
    const searched = async () => (await api().get(`${CATALOG}/search`).query({ q: 'Brushless' })).body.data?.items?.map((item) => item.id)
      ?? (await api().get(`${CATALOG}/search`).query({ q: 'Brushless' })).body.data.map((item) => item.id);

    expect(await listed()).toContain(String(product._id));
    expect(await searched()).toContain(String(product._id));

    await suspend(admin.token, product._id);
    expect(await listed()).not.toContain(String(product._id));
    expect(await searched()).not.toContain(String(product._id));
    expect((await api().get(`${CATALOG}/products/${product._id}`)).status).toBe(404);

    expect((await reinstate(admin.token, product._id)).status).toBe(200);
    expect(await listed()).toContain(String(product._id));
    expect((await api().get(`${CATALOG}/products/${product._id}`)).status).toBe(200);
  });

  it('leaves the wholesale catalogue and product page', async () => {
    const product = await liveProduct(vendor.seller, { channels: [CHANNELS.B2B] });
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
    const wholesale = async () => (await authed(buyer.token).get(`${B2B}/products`).query({ limit: 60 })).body.data.map((item) => item.id);

    expect(await wholesale()).toContain(String(product._id));
    await suspend(admin.token, product._id);
    expect(await wholesale()).not.toContain(String(product._id));
    expect((await authed(buyer.token).get(`${B2B}/products/${product._id}`)).status).toBe(404);
  });

  it('a cart holding it from before cannot buy it: no checkout, no order', async () => {
    const product = await liveProduct(vendor.seller);
    const customer = await registerAndLogin();
    const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
    expect((await authed(customer.token).post(`${CART}/items`).send({ productId: String(product._id), quantity: 1 })).status).toBeLessThan(300);

    await suspend(admin.token, product._id);

    const summary = await authed(customer.token).get(`${ORDERS}/checkout-summary`);
    expect(summary.status).toBe(400);
    expect(summary.body.message).toMatch(/no longer available/i);
    const placed = await authed(customer.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
    expect(placed.status).toBe(400);
    expect(await Order.countDocuments({ user: customer.user.id })).toBe(0);
    // Nothing held for it either.
    expect((await Inventory.findOne({ product: product._id }).lean()).buckets.ALL).toMatchObject({ available: 50, reserved: 0 });
  });

  it('an order placed before the suspension is left alone', async () => {
    const product = await liveProduct(vendor.seller);
    const customer = await registerAndLogin();
    const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
    await authed(customer.token).post(`${CART}/items`).send({ productId: String(product._id), quantity: 1 });
    const placed = await authed(customer.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
    expect(placed.status).toBe(201);

    await suspend(admin.token, product._id);

    const order = await Order.findById(placed.body.data.order.id);
    expect(order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(order.items).toHaveLength(1);
  });
});

describe('reinstating', () => {
  it('puts it back on sale, audited and told to the seller as a reinstatement', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id);

    const res = await reinstate(admin.token, product._id, { note: 'Brand owner withdrew the complaint.' });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ changed: true, product: { status: 'PUBLISHED' } });
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.PUBLISHED);
    const [audit] = await auditFor(product, AUDIT_ACTIONS.PRODUCT_REINSTATED);
    expect(audit).toMatchObject({ message: 'Brand owner withdrew the complaint.', before: { status: 'SUSPENDED' }, after: { status: 'PUBLISHED' } });
    expect(String(audit.actor)).toBe(admin.user.id);
    expect(await notificationsFor('PRODUCT_REINSTATED')).toHaveLength(1);
    // Not mislabelled as a fresh approval.
    expect(await auditFor(product, AUDIT_ACTIONS.PRODUCT_APPROVED)).toHaveLength(0);
    expect(await notificationsFor('PRODUCT_APPROVED')).toHaveLength(0);

    const again = await reinstate(admin.token, product._id);
    expect(again.status).toBe(200);
    expect(again.body.data.changed).toBe(false);
    expect(await auditFor(product, AUDIT_ACTIONS.PRODUCT_REINSTATED)).toHaveLength(1);
  });

  it('never publishes a listing that was not taken down — draft, under review, rejected, archived', async () => {
    for (const status of [PRODUCT_STATUS.DRAFT, PRODUCT_STATUS.PENDING_REVIEW, PRODUCT_STATUS.APPROVED, PRODUCT_STATUS.REJECTED, PRODUCT_STATUS.ARCHIVED]) {
      // eslint-disable-next-line no-await-in-loop
      const product = await liveProduct(vendor.seller, { status });
      // eslint-disable-next-line no-await-in-loop
      const res = await reinstate(admin.token, product._id);
      expect(res.status, status).toBe(409);
      expect(res.body.errors).toEqual([{ field: 'status', message: 'NOT_SUSPENDED' }]);
      // eslint-disable-next-line no-await-in-loop
      expect(await statusOf(product)).toBe(status);
    }
  });

  it('refuses while the seller is suspended, and says so — the listing stays down', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id);
    await SellerProfile.updateOne({ _id: vendor.seller._id }, { $set: { status: SELLER_STATUS.SUSPENDED } });

    const res = await reinstate(admin.token, product._id);

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/seller's account is SUSPENDED/);
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.SUSPENDED);
    const listed = (await authed(admin.token).get(ADMIN_PRODUCTS).query({ status: 'SUSPENDED' })).body.data[0];
    expect(listed.reinstatement.eligible).toBe(false);
  });

  it('refuses when the seller is no longer enabled for the listing\'s channel', async () => {
    const product = await liveProduct(vendor.seller, { channels: [CHANNELS.B2B] });
    await suspend(admin.token, product._id);
    await SellerProfile.updateOne({ _id: vendor.seller._id }, { $set: { sellingChannels: [CHANNELS.B2C] } });

    const res = await reinstate(admin.token, product._id);
    expect(res.status).toBe(409);
    expect(res.body.errors.map((error) => error.field)).toContain('channels');
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.SUSPENDED);
  });

  it('refuses a listing no longer complete enough to be submitted', async () => {
    const product = await liveProduct(vendor.seller);
    await suspend(admin.token, product._id);
    await Product.updateOne({ _id: product._id }, { $set: { media: [] } });

    const res = await reinstate(admin.token, product._id);
    expect(res.status).toBe(409);
    expect(res.body.errors.map((error) => error.field)).toContain('media');
    expect(await statusOf(product)).toBe(PRODUCT_STATUS.SUSPENDED);
  });

  it('both channels: suspended from both, back in both', async () => {
    const product = await liveProduct(vendor.seller, { channels: [CHANNELS.B2C, CHANNELS.B2B] });
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
    await suspend(admin.token, product._id);
    expect((await api().get(`${CATALOG}/products/${product._id}`)).status).toBe(404);
    expect((await authed(buyer.token).get(`${B2B}/products/${product._id}`)).status).toBe(404);

    await reinstate(admin.token, product._id);
    expect((await api().get(`${CATALOG}/products/${product._id}`)).status).toBe(200);
    expect((await authed(buyer.token).get(`${B2B}/products/${product._id}`)).status).toBe(200);
  });
});
