import { describe, it, expect, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import User from '../../src/models/User.js';
import Product from '../../src/models/Product.js';
import AuditLog from '../../src/models/AuditLog.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import categoryService from '../../src/services/category.service.js';
import { ROLES } from '../../src/constants/roles.js';
import { SELLER_STATUS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';

/**
 * /api/v1/vendor/products and /api/v1/admin/products
 *
 * The claims under test:
 *   1. A vendor cannot touch another vendor's product.
 *   2. A vendor cannot approve or publish their own product.
 *   3. There is no DRAFT -> PUBLISHED shortcut.
 *   4. Writing one channel never disturbs the other (§68.9-10).
 *   5. B2B configuration never reaches the public storefront.
 *   6. Every price is an integer number of paise.
 */

const VP = '/api/v1/vendor/products';
const ADMIN = '/api/v1/admin';
const CATALOG = '/api/v1/catalog';

let category;

beforeEach(async () => {
  category = await categoryService.createCategory({ name: 'Test Category' });
});

/** A signed-in, APPROVED seller with both channels enabled. */
async function approvedSeller({ channels = ['B2C', 'B2B'] } = {}) {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.VENDOR } });

  const seller = await SellerProfile.create({
    user: session.user.id,
    businessName: `Seller ${Date.now().toString(36)}${Math.round(performance.now())}`,
    sellerType: 'WHOLESALER',
    status: SELLER_STATUS.APPROVED,
    sellingChannels: channels,
  });

  return { ...session, seller };
}

async function adminSession() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.ADMIN } });
  return session;
}

const b2c = (overrides = {}) => ({
  mrp: toMinor('500.00'),
  retailPrice: toMinor('400.00'),
  offerPrice: toMinor('350.00'),
  taxRateBasisPoints: 1800,
  ...overrides,
});

const b2b = (overrides = {}) => ({
  wholesalePrice: toMinor('210.00'),
  moq: 50,
  tierPrices: [
    { minQuantity: 50, maxQuantity: 99, unitPrice: toMinor('210.00') },
    { minQuantity: 100, maxQuantity: null, unitPrice: toMinor('180.00') },
  ],
  leadTimeDays: 15,
  paymentTerms: 'NET-30-WHOLESALE',
  rfqEnabled: true,
  chatEnabled: true,
  negotiationEnabled: true,
  ...overrides,
});

const productInput = (overrides = {}) => ({
  name: 'Stainless Steel Kettle',
  sku: `KET-${Math.round(performance.now() * 1000)}`,
  brand: 'Prestige',
  category: category.id,
  description: 'A durable kettle for daily use.',
  channels: ['B2C'],
  b2c: b2c(),
  ...overrides,
});

async function createProduct(token, overrides = {}) {
  const res = await authed(token).post(VP).send(productInput(overrides));
  if (res.status !== 201) throw new Error(`create failed: ${JSON.stringify(res.body)}`);
  return res.body.data.product;
}

describe('product creation', () => {
  it('creates a DRAFT and never anything else', async () => {
    const { token } = await approvedSeller();
    const product = await createProduct(token);

    expect(product.status).toBe(PRODUCT_STATUS.DRAFT);
    expect(product.publishedAt).toBeNull();
  });

  it('stores every price as an integer number of paise', async () => {
    const { token } = await approvedSeller();
    const product = await createProduct(token);

    const raw = await Product.collection.findOne({ _id: new mongoose.Types.ObjectId(product.id) });
    expect(Number.isInteger(raw.b2c.retailPrice)).toBe(true);
    expect(raw.b2c.retailPrice).toBe(40000);
    expect(raw.b2c.offerPrice).toBe(35000);
  });

  it('rejects a decimal price at the boundary', async () => {
    const { token } = await approvedSeller();
    const res = await authed(token)
      .post(VP)
      .send(productInput({ b2c: b2c({ retailPrice: 400.5 }) }));

    expect(res.status).toBe(422);
  });

  it('rejects a retail price above MRP', async () => {
    const { token } = await approvedSeller();
    const res = await authed(token)
      .post(VP)
      .send(productInput({ b2c: b2c({ mrp: toMinor('100.00'), retailPrice: toMinor('200.00') }) }));

    expect(res.status).toBe(422);
  });

  it('rejects a channel the seller is not enabled for', async () => {
    const { token } = await approvedSeller({ channels: ['B2C'] });

    const res = await authed(token)
      .post(VP)
      .send(productInput({ channels: ['B2B'], b2c: undefined, b2b: b2b() }));

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/not enabled for wholesale/i);
  });

  it('rejects a declared channel with no configuration', async () => {
    const { token } = await approvedSeller();
    const res = await authed(token)
      .post(VP)
      .send(productInput({ channels: ['B2C', 'B2B'], b2b: undefined }));

    expect(res.status).toBe(422);
  });

  it('refuses a duplicate SKU for the same seller but allows it across sellers', async () => {
    const a = await approvedSeller();
    const b = await approvedSeller();
    await Product.syncIndexes();

    await createProduct(a.token, { sku: 'SHARED-SKU' });

    const sameSeller = await authed(a.token).post(VP).send(productInput({ sku: 'SHARED-SKU' }));
    expect(sameSeller.status).toBe(409);

    const otherSeller = await authed(b.token).post(VP).send(productInput({ sku: 'SHARED-SKU' }));
    expect(otherSeller.status).toBe(201);
  });

  it('refuses a seller who is not APPROVED', async () => {
    const session = await registerAndLogin();
    await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.VENDOR } });
    await SellerProfile.create({
      user: session.user.id,
      businessName: 'Pending Traders',
      sellerType: 'RETAILER',
      status: SELLER_STATUS.PENDING,
      sellingChannels: ['B2C'],
    });

    const res = await authed(session.token).post(VP).send(productInput());
    expect(res.status).toBe(403);
  });

  it('writes an audit entry', async () => {
    const { token } = await approvedSeller();
    const product = await createProduct(token);

    const entries = await AuditLog.find({ resourceType: 'Product', action: 'PRODUCT_CREATED' });
    expect(entries).toHaveLength(1);
    expect(entries[0].after.sku).toBe(product.sku);
  });
});

describe('vendor ownership (§33, rule 8)', () => {
  it("404s reading another vendor's product", async () => {
    const a = await approvedSeller();
    const b = await approvedSeller();
    const productOfB = await createProduct(b.token);

    const res = await authed(a.token).get(`${VP}/${productOfB.id}`);
    expect(res.status).toBe(404);
  });

  it("404s updating another vendor's product, and writes nothing", async () => {
    const a = await approvedSeller();
    const b = await approvedSeller();
    const productOfB = await createProduct(b.token);

    const res = await authed(a.token)
      .patch(`${VP}/${productOfB.id}`)
      .send({ name: 'Hijacked' });

    expect(res.status).toBe(404);
    expect((await Product.findById(productOfB.id)).name).toBe('Stainless Steel Kettle');
  });

  it("404s configuring another vendor's channel", async () => {
    const a = await approvedSeller();
    const b = await approvedSeller();
    const productOfB = await createProduct(b.token);

    // A VALID body, so validation passes and the ownership check is what
    // actually decides the outcome.
    const res = await authed(a.token)
      .put(`${VP}/${productOfB.id}/channels/B2C`)
      .send(b2c({ mrp: toMinor('50.00'), retailPrice: toMinor('40.00'), offerPrice: toMinor('30.00') }));

    expect(res.status).toBe(404);
    // And nothing was written to the victim product.
    expect((await Product.findById(productOfB.id)).b2c.retailPrice).toBe(toMinor('400.00'));
  });

  it('lists only the vendor own products', async () => {
    const a = await approvedSeller();
    const b = await approvedSeller();
    await createProduct(a.token, { name: 'Mine' });
    await createProduct(b.token, { name: 'Theirs' });

    const res = await authed(a.token).get(VP);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].name).toBe('Mine');
  });

  it('requires an approved seller context on every route', async () => {
    const { token } = await approvedSeller();
    const product = await createProduct(token);
    const customer = await registerAndLogin();

    for (const [method, url] of [
      ['get', VP],
      ['post', VP],
      ['get', `${VP}/${product.id}`],
      ['patch', `${VP}/${product.id}`],
      ['post', `${VP}/${product.id}/submit`],
    ]) {
      expect((await api()[method](url).send({})).status, `anon ${url}`).toBe(401);
      expect((await authed(customer.token)[method](url).send({})).status, `customer ${url}`).toBe(403);
    }
  });
});

describe('channel configuration never disturbs the other channel (§68.9-10)', () => {
  it('a retail repricing leaves the wholesale terms byte-identical', async () => {
    const { token } = await approvedSeller();
    const product = await createProduct(token, {
      channels: ['B2C', 'B2B'],
      b2b: b2b(),
    });

    const before = await Product.findById(product.id);
    const wholesaleBefore = JSON.stringify(before.b2b.toObject());

    const res = await authed(token)
      .put(`${VP}/${product.id}/channels/B2C`)
      .send(b2c({ retailPrice: toMinor('199.00'), offerPrice: toMinor('149.00') }));

    expect(res.status).toBe(200);
    expect(res.body.data.product.b2c.retailPrice).toBe(toMinor('199.00'));

    const after = await Product.findById(product.id);
    expect(JSON.stringify(after.b2b.toObject())).toBe(wholesaleBefore);
  });

  it('adds a wholesale channel to a retail-only product without duplicating it', async () => {
    const { token } = await approvedSeller();
    const product = await createProduct(token);

    const res = await authed(token).put(`${VP}/${product.id}/channels/B2B`).send(b2b());

    expect(res.status).toBe(200);
    expect(res.body.data.product.channels).toEqual(['B2C', 'B2B']);
    // Still ONE product document (§68.6) - no B2BProduct was created.
    expect(await Product.countDocuments({})).toBe(1);
  });

  it('removes a channel but refuses to remove the last one', async () => {
    const { token } = await approvedSeller();
    const product = await createProduct(token, { channels: ['B2C', 'B2B'], b2b: b2b() });

    const removed = await authed(token).delete(`${VP}/${product.id}/channels/B2B`);
    expect(removed.status).toBe(200);
    expect(removed.body.data.product.b2b).toBeNull();

    const last = await authed(token).delete(`${VP}/${product.id}/channels/B2C`);
    expect(last.status).toBe(400);
    expect(last.body.message).toMatch(/at least one selling channel/i);
  });
});

describe('MOQ and tier pricing validation', () => {
  it('rejects overlapping tier bands and names the offending band', async () => {
    const { token } = await approvedSeller();
    const res = await authed(token).post(VP).send(
      productInput({
        channels: ['B2B'],
        b2c: undefined,
        b2b: b2b({
          tierPrices: [
            { minQuantity: 50, maxQuantity: 150, unitPrice: toMinor('210.00') },
            { minQuantity: 100, maxQuantity: 499, unitPrice: toMinor('195.00') },
          ],
        }),
      }),
    );

    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body.errors)).toMatch(/Overlaps the band/);
  });

  it('rejects a band starting below the MOQ', async () => {
    const { token } = await approvedSeller();
    const res = await authed(token).post(VP).send(
      productInput({
        channels: ['B2B'],
        b2c: undefined,
        b2b: b2b({
          moq: 50,
          tierPrices: [{ minQuantity: 10, maxQuantity: null, unitPrice: toMinor('210.00') }],
        }),
      }),
    );

    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body.errors)).toMatch(/below the MOQ/);
  });

  it('allows only the highest band to be open-ended', async () => {
    const { token } = await approvedSeller();
    const res = await authed(token).post(VP).send(
      productInput({
        channels: ['B2B'],
        b2c: undefined,
        b2b: b2b({
          tierPrices: [
            { minQuantity: 50, maxQuantity: null, unitPrice: toMinor('210.00') },
            { minQuantity: 500, maxQuantity: null, unitPrice: toMinor('180.00') },
          ],
        }),
      }),
    );

    expect(res.status).toBe(422);
  });

  it('rejects a max order quantity below the MOQ', async () => {
    const { token } = await approvedSeller();
    const res = await authed(token).post(VP).send(
      productInput({
        channels: ['B2B'],
        b2c: undefined,
        b2b: b2b({ moq: 50, maxOrderQuantity: 10 }),
      }),
    );

    expect(res.status).toBe(422);
  });

  it('accepts a valid MOQ and tier table', async () => {
    const { token } = await approvedSeller();
    const product = await createProduct(token, {
      channels: ['B2B'],
      b2c: undefined,
      b2b: b2b(),
    });

    expect(product.b2b.moq).toBe(50);
    expect(product.b2b.tierPrices).toHaveLength(2);
    expect(product.b2b.rfqEnabled).toBe(true);
    expect(product.b2b.chatEnabled).toBe(true);
  });
});

describe('lifecycle: a vendor can never publish their own product', () => {
  it('has no DRAFT -> PUBLISHED shortcut', async () => {
    const { token } = await approvedSeller();
    const product = await createProduct(token);

    const res = await authed(token)
      .patch(`${VP}/${product.id}/status`)
      .send({ status: 'PUBLISHED' });

    // The schema does not even admit PUBLISHED as a seller-settable status.
    expect(res.status).toBe(422);
    expect((await Product.findById(product.id)).status).toBe(PRODUCT_STATUS.DRAFT);
  });

  it('refuses a seller who reaches the service with an admin-only status', async () => {
    const { token, seller } = await approvedSeller();
    const product = await createProduct(token);

    const productService = (await import('../../src/services/product.service.js')).default;

    await expect(
      productService.transitionStatus(product.id, PRODUCT_STATUS.APPROVED, {
        sellerId: seller._id.toString(),
      }),
    ).rejects.toThrow(/Only the platform team/i);
  });

  it('refuses to submit an incomplete product and says what is missing', async () => {
    const { token } = await approvedSeller();
    const product = await createProduct(token, { description: undefined });

    const res = await authed(token).post(`${VP}/${product.id}/submit`).send({});

    expect(res.status).toBe(422);
    const fields = res.body.errors.map((entry) => entry.field);
    expect(fields).toContain('media');
    expect(fields).toContain('description');
  });

  it('submits a complete product to PENDING_REVIEW', async () => {
    const { token } = await approvedSeller();
    const product = await createProduct(token);

    // Media is a submission requirement; add one directly rather than through
    // Cloudinary, which is not configured in tests.
    await Product.updateOne(
      { _id: product.id },
      { $push: { media: { url: 'https://cdn.test/x.jpg', publicId: 'x', kind: 'IMAGE' } } },
    );

    const res = await authed(token).post(`${VP}/${product.id}/submit`).send({});

    expect(res.status).toBe(200);
    expect(res.body.data.product.status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('refuses to edit a product that is under review', async () => {
    const { token } = await approvedSeller();
    const product = await createProduct(token);
    await Product.updateOne(
      { _id: product.id },
      { $set: { status: PRODUCT_STATUS.PENDING_REVIEW } },
    );

    const res = await authed(token).patch(`${VP}/${product.id}`).send({ name: 'Sneaky edit' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/under review/i);
  });
});

describe('admin product review', () => {
  async function submitted() {
    const vendor = await approvedSeller();
    const product = await createProduct(vendor.token);
    await Product.updateOne(
      { _id: product.id },
      { $push: { media: { url: 'https://cdn.test/x.jpg', publicId: 'x', kind: 'IMAGE' } } },
    );
    await authed(vendor.token).post(`${VP}/${product.id}/submit`).send({});
    const admin = await adminSession();
    return { vendor, admin, productId: product.id };
  }

  it('lists the pending queue', async () => {
    const { admin } = await submitted();
    const res = await authed(admin.token).get(`${ADMIN}/products/pending`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].seller.businessName).toBeTruthy();
  });

  it('approves and publishes in one decision', async () => {
    const { admin, productId } = await submitted();

    const res = await authed(admin.token)
      .post(`${ADMIN}/products/${productId}/review`)
      .send({ decision: 'APPROVED', reviewNote: 'Looks good' });

    expect(res.status).toBe(200);
    expect(res.body.data.product.status).toBe(PRODUCT_STATUS.PUBLISHED);

    const stored = await Product.findById(productId);
    expect(stored.publishedAt).toBeInstanceOf(Date);
  });

  it('rejects with a note', async () => {
    const { admin, productId } = await submitted();

    const res = await authed(admin.token)
      .post(`${ADMIN}/products/${productId}/review`)
      .send({ decision: 'REJECTED', reviewNote: 'Images are too low quality' });

    expect(res.body.data.product.status).toBe(PRODUCT_STATUS.REJECTED);

    const audit = await AuditLog.findOne({ action: 'PRODUCT_REJECTED' });
    expect(audit.message).toBe('Images are too low quality');
  });

  it('requests changes, returning the product to the seller', async () => {
    const { vendor, admin, productId } = await submitted();

    await authed(admin.token)
      .post(`${ADMIN}/products/${productId}/review`)
      .send({ decision: 'CHANGES_REQUIRED', reviewNote: 'Add dimensions' });

    const stored = await Product.findById(productId);
    expect(stored.status).toBe(PRODUCT_STATUS.DRAFT);

    // Back in the seller's hands and editable again.
    const edit = await authed(vendor.token).patch(`${VP}/${productId}`).send({ name: 'Fixed' });
    expect(edit.status).toBe(200);
  });

  it('refuses to review a product that is not pending', async () => {
    const { admin, productId } = await submitted();
    await authed(admin.token).post(`${ADMIN}/products/${productId}/review`).send({ decision: 'APPROVED' });

    const again = await authed(admin.token)
      .post(`${ADMIN}/products/${productId}/review`)
      .send({ decision: 'REJECTED' });

    expect(again.status).toBe(400);
  });

  it('refuses a vendor on every admin product route', async () => {
    const { vendor, productId } = await submitted();

    for (const [method, url] of [
      ['get', `${ADMIN}/products/pending`],
      ['get', `${ADMIN}/products/${productId}`],
      ['post', `${ADMIN}/products/${productId}/review`],
    ]) {
      const res = await authed(vendor.token)[method](url).send({ decision: 'APPROVED' });
      expect(res.status, url).toBe(403);
    }

    expect((await Product.findById(productId)).status).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });
});

describe('approval time, for administrators only', () => {
  async function submitted() {
    const vendor = await approvedSeller();
    const product = await createProduct(vendor.token);
    await Product.updateOne(
      { _id: product.id },
      { $push: { media: { url: 'https://cdn.test/x.jpg', publicId: 'x', kind: 'IMAGE' } } },
    );
    await authed(vendor.token).post(`${VP}/${product.id}/submit`).send({});
    const admin = await adminSession();
    return { vendor, admin, productId: product.id };
  }
  const adminView = async (admin, productId) => (await authed(admin.token).get(`${ADMIN}/products/${productId}`)).body.data;
  const approvalRows = (productId) =>
    AuditLog.find({ resourceType: 'Product', resourceId: productId, action: 'PRODUCT_APPROVED' }).sort({ createdAt: 1 }).lean();

  it('an approved product: the time of its PRODUCT_APPROVED audit row, and nothing about who approved it', async () => {
    const { admin, productId } = await submitted();
    expect((await adminView(admin, productId)).approvedAt).toBeNull();

    await authed(admin.token).post(`${ADMIN}/products/${productId}/review`).send({ decision: 'APPROVED' });
    const rows = await approvalRows(productId);
    expect(rows).toHaveLength(1);

    const view = await adminView(admin, productId);
    expect(view.product.status).toBe(PRODUCT_STATUS.PUBLISHED);
    expect(view.approvedAt).toBe(rows[0].createdAt.toISOString());
    // Only the time: no actor, role or "how" anywhere in the response's new field.
    expect(Object.keys(view)).not.toContain('approvedBy');
    expect(typeof view.approvedAt).toBe('string');
  });

  it('reading it writes nothing and changes nothing', async () => {
    const { admin, productId } = await submitted();
    await authed(admin.token).post(`${ADMIN}/products/${productId}/review`).send({ decision: 'APPROVED' });
    const auditsBefore = await AuditLog.countDocuments();
    const productBefore = await Product.findById(productId).lean();

    await adminView(admin, productId);
    await adminView(admin, productId);

    expect(await AuditLog.countDocuments()).toBe(auditsBefore);
    expect(await Product.findById(productId).lean()).toEqual(productBefore);
  });

  it('pending, rejected and changes-requested products have no approval time', async () => {
    const pending = await submitted();
    expect((await adminView(pending.admin, pending.productId)).approvedAt).toBeNull();

    const rejected = await submitted();
    await authed(rejected.admin.token).post(`${ADMIN}/products/${rejected.productId}/review`).send({ decision: 'REJECTED', reviewNote: 'No.' });
    expect((await adminView(rejected.admin, rejected.productId)).approvedAt).toBeNull();

    const changes = await submitted();
    await authed(changes.admin.token)
      .post(`${ADMIN}/products/${changes.productId}/review`)
      .send({ decision: 'CHANGES_REQUIRED', reviewNote: 'Add dimensions' });
    expect((await adminView(changes.admin, changes.productId)).approvedAt).toBeNull();
  });

  it('a product approved before and no longer approved has none; approved again, it is the latest approval', async () => {
    const { vendor, admin, productId } = await submitted();
    await authed(admin.token).post(`${ADMIN}/products/${productId}/review`).send({ decision: 'APPROVED' });

    // The seller edits the published listing: back to a draft, not approved now.
    const edit = await authed(vendor.token).patch(`${VP}/${productId}`).send({ name: 'Edited after approval' });
    expect(edit.status).toBe(200);
    expect((await Product.findById(productId)).status).toBe(PRODUCT_STATUS.DRAFT);
    expect((await adminView(admin, productId)).approvedAt).toBeNull();

    await authed(vendor.token).post(`${VP}/${productId}/submit`).send({});
    expect((await adminView(admin, productId)).approvedAt).toBeNull();

    await authed(admin.token).post(`${ADMIN}/products/${productId}/review`).send({ decision: 'APPROVED' });
    const rows = await approvalRows(productId);
    expect(rows).toHaveLength(2);
    expect((await adminView(admin, productId)).approvedAt).toBe(rows[1].createdAt.toISOString());
  });

  it('is never in what a seller, a shopper or a vendor on the admin route receives', async () => {
    const { vendor, admin, productId } = await submitted();
    await authed(admin.token).post(`${ADMIN}/products/${productId}/review`).send({ decision: 'APPROVED' });

    for (const [who, res] of [
      ['seller: one product', await authed(vendor.token).get(`${VP}/${productId}`)],
      ['seller: their list', await authed(vendor.token).get(VP)],
      ['storefront: product', await api().get(`/api/v1/catalog/products/${productId}`)],
      ['storefront: list', await api().get('/api/v1/catalog/products')],
    ]) {
      expect(res.status, who).toBe(200);
      expect(JSON.stringify(res.body), who).not.toContain('approvedAt');
    }
    // The admin route itself stays closed to a vendor.
    const refused = await authed(vendor.token).get(`${ADMIN}/products/${productId}`);
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).not.toContain('approvedAt');
  });
});

describe('a published product reaches the storefront without leaking B2B', () => {
  it('appears in the public catalog after approval, with b2b withheld', async () => {
    const vendor = await approvedSeller();
    const product = await createProduct(vendor.token, {
      channels: ['B2C', 'B2B'],
      b2b: b2b({ paymentTerms: 'SECRET-WHOLESALE-TERMS' }),
    });
    await Product.updateOne(
      { _id: product.id },
      { $push: { media: { url: 'https://cdn.test/x.jpg', publicId: 'x', kind: 'IMAGE' } } },
    );
    await authed(vendor.token).post(`${VP}/${product.id}/submit`).send({});

    const admin = await adminSession();
    await authed(admin.token).post(`${ADMIN}/products/${product.id}/review`).send({ decision: 'APPROVED' });

    const storefront = await api().get(`${CATALOG}/products`);

    expect(storefront.body.data).toHaveLength(1);
    expect(storefront.body.data[0].b2b).toBeNull();

    const raw = JSON.stringify(storefront.body);
    expect(raw).not.toContain('SECRET-WHOLESALE-TERMS');
    expect(raw).not.toContain('wholesalePrice');
    expect(raw).not.toContain('tierPrices');
  });

  it('an unapproved product never appears publicly', async () => {
    const vendor = await approvedSeller();
    await createProduct(vendor.token);

    const storefront = await api().get(`${CATALOG}/products`);
    expect(storefront.body.data).toHaveLength(0);
  });

  it('the seller sees BOTH configurations of their own product', async () => {
    const vendor = await approvedSeller();
    const product = await createProduct(vendor.token, { channels: ['B2C', 'B2B'], b2b: b2b() });

    const res = await authed(vendor.token).get(`${VP}/${product.id}`);
    expect(res.body.data.product.b2c).not.toBeNull();
    expect(res.body.data.product.b2b).not.toBeNull();
  });

  it('returns a frozen DTO with no Mongoose surface', async () => {
    const vendor = await approvedSeller();
    const product = await createProduct(vendor.token);

    expect(typeof product.id).toBe('string');
    expect(product._id).toBeUndefined();
    expect(product.__v).toBeUndefined();
    expect(typeof product.save).not.toBe('function');
  });
});

describe('categories', () => {
  it('rejects a product in a category that does not exist', async () => {
    const { token } = await approvedSeller();
    const res = await authed(token)
      .post(VP)
      .send(productInput({ category: new mongoose.Types.ObjectId().toString() }));

    expect(res.status).toBe(404);
  });

  it('rejects a product in an inactive category', async () => {
    const { token } = await approvedSeller();
    const retired = await categoryService.createCategory({ name: 'Retired' });
    await categoryService.updateCategory(retired.id, { isActive: false });

    const res = await authed(token).post(VP).send(productInput({ category: retired.id }));
    expect(res.status).toBe(400);
  });

  it('keeps slugs unique per parent but allows the same slug in different branches', async () => {
    const electronics = await categoryService.createCategory({ name: 'Electronics' });
    const fashion = await categoryService.createCategory({ name: 'Fashion' });

    await categoryService.createCategory({ name: 'Accessories', parentId: electronics.id });
    const other = await categoryService.createCategory({ name: 'Accessories', parentId: fashion.id });

    expect(other.path).toBe('/fashion/accessories/');

    await expect(
      categoryService.createCategory({ name: 'Accessories', parentId: electronics.id }),
    ).rejects.toThrow(/already exists/i);
  });

  it('rewrites descendant paths when a parent is renamed', async () => {
    const parent = await categoryService.createCategory({ name: 'Electronics' });
    const child = await categoryService.createCategory({ name: 'Audio', parentId: parent.id });

    await categoryService.updateCategory(parent.id, { name: 'Consumer Electronics' });

    const moved = await categoryService.getCategory(child.id);
    expect(moved.path).toBe('/consumer-electronics/audio/');
  });

  it('refuses to move a category inside itself', async () => {
    const parent = await categoryService.createCategory({ name: 'Electronics' });
    const child = await categoryService.createCategory({ name: 'Audio', parentId: parent.id });

    await expect(
      categoryService.updateCategory(parent.id, { parentId: child.id }),
    ).rejects.toThrow(/inside itself/i);
  });
});
