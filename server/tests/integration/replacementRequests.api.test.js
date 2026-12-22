import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * ==========================================================================
 *  RETAIL REPLACEMENT REQUESTS — the 7-day replacement window
 * ==========================================================================
 *
 * Contract: docs/REPLACEMENTS_API.md.
 *
 * Storage: the PROVIDER is replaced and nothing else. `isCloudinaryConfigured`
 * is a switch the specs flip (production has storage off, so the 503 path is
 * the one most customers will meet first), and the two calls that would reach
 * Cloudinary — upload and sign — are fakes. Authentication, permissions,
 * multer, the content check, validation, the controller, the service and the
 * database all run for real.
 */
const storage = vi.hoisted(() => ({ configured: false }));

vi.mock('../../src/config/cloudinary.js', async () => {
  const { v2 } = await import('cloudinary');
  return { default: v2, isCloudinaryConfigured: () => storage.configured };
});

vi.mock('../../src/config/storage.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, uploadAsset: vi.fn(), signPrivateUrl: vi.fn() };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { makeSeller, makeProduct, b2cConfig, addressInput } =
  await import('../helpers/factories.js');
const { uploadAsset, signPrivateUrl, isAssetInFolder } =
  await import('../../src/config/storage.js');
const { default: env } = await import('../../src/config/env.js');
const { CHANNELS, ORDER_STATUS, PRODUCT_STATUS, LEDGER_STATE, PAYMENT_TXN_STATUS } =
  await import('../../src/constants/status.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Order } = await import('../../src/models/Order.js');
const { default: Payment } = await import('../../src/models/Payment.js');
const { default: Inventory } = await import('../../src/models/Inventory.js');
const { default: Notification } = await import('../../src/models/Notification.js');
const { default: AuditLog, AUDIT_ACTIONS } = await import('../../src/models/AuditLog.js');
const { default: PlatformSetting } = await import('../../src/models/PlatformSetting.js');
const { default: SettlementLedgerEntry } =
  await import('../../src/models/SettlementLedgerEntry.js');
const { default: ReplacementRequest } = await import('../../src/models/ReplacementRequest.js');
const { default: inventoryService } = await import('../../src/services/inventory.service.js');
const { default: settlementService } = await import('../../src/services/settlement.service.js');
const { default: platformSettingsService } =
  await import('../../src/services/platformSettings.service.js');
const { default: replacementService, evidenceFolderFor } =
  await import('../../src/services/replacement.service.js');
const { replacementWindowEndsAt } = await import('../../src/domain/replacementWindow.js');
const { signWebhookBody } = await import('../../src/services/payment/providers/mock.provider.js');

const ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const WEBHOOK = '/api/v1/payments/webhook/mock';
const CUSTOMER_REPLACEMENTS = '/api/v1/customer/replacements';
const VENDOR_REPLACEMENTS = '/api/v1/vendor/replacements';
const ADMIN_REPLACEMENTS = '/api/v1/admin/replacements';

const orderReplacements = (orderId) => `${ORDERS}/${orderId}/replacements`;

const DAY = 24 * 60 * 60 * 1000;
const IST_OFFSET = (5 * 60 + 30) * 60 * 1000;
/** Midnight (IST) at the start of the IST calendar day containing `date`. */
const istDayStart = (date = new Date()) =>
  new Date(Math.floor((date.getTime() + IST_OFFSET) / DAY) * DAY - IST_OFFSET);

/** A tiny buffer that passes the PNG signature check. */
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 1),
]);

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function sellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function stockedProduct(seller) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig() });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { trackInventory: true, 'buckets.ALL.onHand': 100, 'buckets.ALL.available': 100 } },
  );
  return product;
}

/** A customer's PAYMENT_PENDING retail order: one line, quantity 2. */
async function placedOrder(product, { customer } = {}) {
  const session = customer ?? (await registerAndLogin());
  const address = await authed(session.token).post(ADDRESSES).send(addressInput());
  await authed(session.token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });
  const placed = await authed(session.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  const order = await Order.findById(placed.body.data.order.id);
  return { ...session, orderId: order.id, itemId: order.items[0]._id.toString(), order };
}

/**
 * A retail order delivered at `deliveredAt`. Status and delivery time are set
 * directly (the delivery flow itself is tested in the fulfilment suites).
 */
async function deliveredOrder(product, { deliveredAt = new Date(), customer, status } = {}) {
  const placed = await placedOrder(product, { customer });
  await Order.updateOne(
    { _id: placed.orderId },
    {
      $set: {
        status: status ?? ORDER_STATUS.DELIVERED,
        'fulfillment.deliveredAt': deliveredAt,
      },
    },
  );
  return placed;
}

const validBody = (itemId, overrides = {}) => ({
  itemId,
  quantity: 1,
  reason: 'DAMAGED',
  description: 'The glass jar arrived cracked and leaking.',
  ...overrides,
});

async function requestReplacement(placed, overrides = {}) {
  const response = await authed(placed.token)
    .post(orderReplacements(placed.orderId))
    .send(validBody(placed.itemId, overrides));
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.data.replacement;
}

const notificationsOf = (userId, type) =>
  Notification.find({ recipient: userId, ...(type && { type }) })
    .sort({ _id: 1 })
    .lean();

let seller;
let product;

beforeEach(async () => {
  storage.configured = false;
  uploadAsset.mockReset();
  signPrivateUrl.mockReset();
  uploadAsset.mockImplementation(async (_buffer, { folder, resourceType } = {}) => ({
    publicId: `${env.CLOUDINARY_FOLDER}/${folder}/photo_${Math.random().toString(36).slice(2, 10)}`,
    visibility: 'PRIVATE',
    url: null,
    resourceType: resourceType ?? 'image',
    format: 'png',
    bytes: 40,
    width: 1,
    height: 1,
    originalFilename: 'photo.png',
  }));
  signPrivateUrl.mockImplementation((publicId) => `https://signed.test/${publicId}?expires_at=1`);

  platformSettingsService.invalidate();
  seller = await sellerAccount();
  product = await stockedProduct(seller.seller);
});

/* ========================================================================== *
 * Creating a request — eligibility and the window
 * ========================================================================== */

describe('creating a replacement request', () => {
  it('is accepted on the delivery date, with server-computed dates, and tells the seller and admins', async () => {
    const admin = await adminAccount();
    const deliveredAt = new Date();
    const placed = await deliveredOrder(product, { deliveredAt });

    const replacement = await requestReplacement(placed);

    expect(replacement).toMatchObject({
      orderId: placed.orderId,
      orderNumber: placed.order.orderNumber,
      itemId: placed.itemId,
      product: { id: product.id, name: placed.order.items[0].name },
      quantity: 1,
      reason: 'DAMAGED',
      status: 'REQUESTED',
      rejectionReason: null,
      isActive: true,
      allowedTransitions: [],
      evidence: [],
    });
    expect(replacement.requestNumber).toMatch(/^RPL-\d{6}-[0-9A-F]{8}$/);
    expect(new Date(replacement.deliveredAt).getTime()).toBe(deliveredAt.getTime());
    expect(replacement.windowEndsAt).toBe(replacementWindowEndsAt(deliveredAt).toISOString());
    expect(replacement.history).toEqual([
      expect.objectContaining({
        status: 'REQUESTED',
        byType: 'CUSTOMER',
        note: null,
        reason: null,
      }),
    ]);

    // Seller (VENDOR inbox) and every admin are told; links point at the desks.
    const [toSeller] = await notificationsOf(seller.user.id, 'SELLER_REPLACEMENT_REQUESTED');
    expect(toSeller).toMatchObject({
      recipientType: 'VENDOR',
      link: `/vendor/replacements/${replacement.id}`,
    });
    expect(toSeller.body).not.toContain('cracked'); // never the description
    const [toAdmin] = await notificationsOf(admin.user.id, 'ADMIN_REPLACEMENT_REQUESTED');
    expect(toAdmin.link).toBe(`/admin/replacements/${replacement.id}`);

    const audit = await AuditLog.findOne({
      action: AUDIT_ACTIONS.REPLACEMENT_REQUESTED,
      resourceId: replacement.id,
    }).lean();
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit)).not.toContain('cracked');
  });

  it('is accepted on the 7th calendar day after delivery (IST)', async () => {
    const deliveredAt = new Date(istDayStart().getTime() - 7 * DAY + 60 * 60 * 1000);
    const placed = await deliveredOrder(product, { deliveredAt });
    const replacement = await requestReplacement(placed);
    expect(replacement.status).toBe('REQUESTED');
  });

  it('is refused on the 8th calendar day after delivery (IST)', async () => {
    const deliveredAt = new Date(istDayStart().getTime() - 8 * DAY + 60 * 60 * 1000);
    const placed = await deliveredOrder(product, { deliveredAt });

    const response = await authed(placed.token)
      .post(orderReplacements(placed.orderId))
      .send(validBody(placed.itemId));

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('REPLACEMENT_NOT_ALLOWED');
    expect(response.body.errors).toEqual([
      { field: 'notAllowedReason', message: 'WINDOW_EXPIRED' },
    ]);
    expect(await ReplacementRequest.countDocuments()).toBe(0);
  });

  it('honours the exact boundary: the last millisecond of day 7 is in, day 8 00:00 IST is out', async () => {
    const deliveredAt = new Date(istDayStart().getTime() - 3 * DAY + 5 * 60 * 1000);
    const first = await deliveredOrder(product, { deliveredAt });
    const second = await deliveredOrder(product, { deliveredAt, customer: first });
    const windowEndsAt = replacementWindowEndsAt(deliveredAt);

    const lastMinute = await replacementService.create(
      first.orderId,
      first.user.id,
      validBody(first.itemId),
      { now: new Date(windowEndsAt.getTime() - 59 * 1000) },
    );
    expect(lastMinute.status).toBe('REQUESTED');

    await expect(
      replacementService.create(second.orderId, second.user.id, validBody(second.itemId), {
        now: new Date(windowEndsAt.getTime() + 1),
      }),
    ).rejects.toMatchObject({ statusCode: 409, errors: [{ message: 'WINDOW_EXPIRED' }] });
    await expect(
      replacementService.create(second.orderId, second.user.id, validBody(second.itemId), {
        now: new Date(windowEndsAt.getTime() + 60 * 1000),
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('is refused for an order that has not been delivered', async () => {
    const placed = await placedOrder(product);
    const response = await authed(placed.token)
      .post(orderReplacements(placed.orderId))
      .send(validBody(placed.itemId));
    expect(response.status).toBe(409);
    expect(response.body.errors[0].message).toBe('NOT_DELIVERED');

    // DELIVERED with no delivery time on record is not eligible either.
    await Order.updateOne({ _id: placed.orderId }, { $set: { status: ORDER_STATUS.DELIVERED } });
    const again = await authed(placed.token)
      .post(orderReplacements(placed.orderId))
      .send(validBody(placed.itemId));
    expect(again.status).toBe(409);
    expect(again.body.errors[0].message).toBe('NOT_DELIVERED');
  });

  it('is refused for a cancelled, refunded or returned order', async () => {
    const cancelled = await deliveredOrder(product, { status: ORDER_STATUS.CANCELLED });
    const response = await authed(cancelled.token)
      .post(orderReplacements(cancelled.orderId))
      .send(validBody(cancelled.itemId));
    expect(response.status).toBe(409);
    expect(response.body.errors[0].message).toBe('NOT_DELIVERED');

    for (const status of [
      ORDER_STATUS.REFUNDED,
      ORDER_STATUS.RETURNED,
      ORDER_STATUS.REFUND_REQUESTED,
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const placed = await deliveredOrder(product, { status, customer: cancelled });
      // eslint-disable-next-line no-await-in-loop
      const refused = await authed(placed.token)
        .post(orderReplacements(placed.orderId))
        .send(validBody(placed.itemId));
      expect(refused.status).toBe(409);
      expect(refused.body.errors[0].message).toBe('ORDER_NOT_ELIGIBLE');
    }
  });

  it('is accepted after the buyer confirmed or the order completed', async () => {
    for (const status of [ORDER_STATUS.BUYER_CONFIRMED, ORDER_STATUS.COMPLETED]) {
      // eslint-disable-next-line no-await-in-loop
      const placed = await deliveredOrder(product, { status });
      // eslint-disable-next-line no-await-in-loop
      const replacement = await requestReplacement(placed);
      expect(replacement.status).toBe('REQUESTED');
    }
  });

  it("is 404 on another customer's order", async () => {
    const placed = await deliveredOrder(product);
    const stranger = await registerAndLogin();

    const response = await authed(stranger.token)
      .post(orderReplacements(placed.orderId))
      .send(validBody(placed.itemId));
    expect(response.status).toBe(404);

    const list = await authed(stranger.token).get(orderReplacements(placed.orderId));
    expect(list.status).toBe(404);
  });

  it('refuses an item that is not on the order', async () => {
    const placed = await deliveredOrder(product);
    const other = await deliveredOrder(product, { customer: placed });

    const foreign = await authed(placed.token)
      .post(orderReplacements(placed.orderId))
      .send(validBody(other.itemId));
    expect(foreign.status).toBe(422);
    expect(foreign.body.errors[0].field).toBe('body.itemId');

    const malformed = await authed(placed.token)
      .post(orderReplacements(placed.orderId))
      .send(validBody('not-an-id'));
    expect(malformed.status).toBe(422);
    expect(malformed.body.errors[0].field).toBe('body.itemId');
  });

  it('refuses a quantity above what was ordered, or below one', async () => {
    const placed = await deliveredOrder(product); // line quantity 2

    const tooMany = await authed(placed.token)
      .post(orderReplacements(placed.orderId))
      .send(validBody(placed.itemId, { quantity: 3 }));
    expect(tooMany.status).toBe(422);
    expect(tooMany.body.errors[0].field).toBe('body.quantity');

    for (const quantity of [0, 1.5, 'two']) {
      // eslint-disable-next-line no-await-in-loop
      const bad = await authed(placed.token)
        .post(orderReplacements(placed.orderId))
        .send(validBody(placed.itemId, { quantity }));
      expect(bad.status).toBe(422);
      expect(bad.body.errors[0].field).toBe('body.quantity');
    }

    const all = await requestReplacement(placed, { quantity: 2 });
    expect(all.quantity).toBe(2);
  });

  it('requires a description of at least 10 characters, and a known reason', async () => {
    const placed = await deliveredOrder(product);

    for (const description of [undefined, '', '   ', 'broken']) {
      // eslint-disable-next-line no-await-in-loop
      const response = await authed(placed.token)
        .post(orderReplacements(placed.orderId))
        .send(validBody(placed.itemId, { description }));
      expect(response.status).toBe(422);
      expect(response.body.errors.map((error) => error.field)).toContain('body.description');
    }

    const longText = await authed(placed.token)
      .post(orderReplacements(placed.orderId))
      .send(validBody(placed.itemId, { description: 'x'.repeat(2001) }));
    expect(longText.status).toBe(422);

    const reason = await authed(placed.token)
      .post(orderReplacements(placed.orderId))
      .send(validBody(placed.itemId, { reason: 'CHANGED_MY_MIND' }));
    expect(reason.status).toBe(422);
    expect(reason.body.errors[0].field).toBe('body.reason');

    expect(await ReplacementRequest.countDocuments()).toBe(0);
  });

  it('allows only one request per order item, including after a decision', async () => {
    const placed = await deliveredOrder(product);
    const replacement = await requestReplacement(placed);

    const duplicate = await authed(placed.token)
      .post(orderReplacements(placed.orderId))
      .send(validBody(placed.itemId, { reason: 'DEFECTIVE' }));
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('REPLACEMENT_ALREADY_REQUESTED');

    const rejected = await authed(seller.token)
      .post(`${VENDOR_REPLACEMENTS}/${replacement.id}/status`)
      .send({ status: 'REJECTED', reason: 'Photos show the seal intact.' });
    expect(rejected.status).toBe(200);

    const afterDecision = await authed(placed.token)
      .post(orderReplacements(placed.orderId))
      .send(validBody(placed.itemId));
    expect(afterDecision.status).toBe(409);
    expect(afterDecision.body.code).toBe('REPLACEMENT_ALREADY_REQUESTED');

    // Two at the same moment: exactly one is created.
    const racer = await deliveredOrder(product, { customer: placed });
    const results = await Promise.all(
      [1, 2].map(() =>
        authed(racer.token).post(orderReplacements(racer.orderId)).send(validBody(racer.itemId)),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await ReplacementRequest.countDocuments({ order: racer.orderId })).toBe(1);
  });

  it('is refused for a wholesale (B2B) order', async () => {
    const placed = await deliveredOrder(product);
    await Order.updateOne({ _id: placed.orderId }, { $set: { channel: CHANNELS.B2B } });

    const response = await authed(placed.token)
      .post(orderReplacements(placed.orderId))
      .send(validBody(placed.itemId));
    expect(response.status).toBe(409);
    expect(response.body.errors[0].message).toBe('NOT_RETAIL');

    const detail = await authed(placed.token).get(`${ORDERS}/${placed.orderId}`);
    expect(detail.body.data.replacement).toBeNull();
  });

  it('ignores client-sent dates and status', async () => {
    const deliveredAt = new Date();
    const placed = await deliveredOrder(product, { deliveredAt });

    const replacement = await requestReplacement(placed, {
      deliveredAt: '2020-01-01T00:00:00.000Z',
      windowEndsAt: '2099-01-01T00:00:00.000Z',
      status: 'APPROVED',
      seller: '0123456789abcdef01234567',
      buyer: '0123456789abcdef01234567',
    });

    expect(replacement.status).toBe('REQUESTED');
    expect(new Date(replacement.deliveredAt).getTime()).toBe(deliveredAt.getTime());
    expect(replacement.windowEndsAt).toBe(replacementWindowEndsAt(deliveredAt).toISOString());
    const stored = await ReplacementRequest.findById(replacement.id).lean();
    expect(String(stored.seller)).toBe(String(seller.seller._id));
    expect(String(stored.buyer)).toBe(placed.user.id);

    // An expired order stays expired whatever the body claims.
    const old = await deliveredOrder(product, {
      deliveredAt: new Date(Date.now() - 30 * DAY),
      customer: placed,
    });
    const refused = await authed(old.token)
      .post(orderReplacements(old.orderId))
      .send(validBody(old.itemId, { deliveredAt: new Date().toISOString() }));
    expect(refused.status).toBe(409);
    expect(refused.body.errors[0].message).toBe('WINDOW_EXPIRED');
  });
});

/* ========================================================================== *
 * Photos
 * ========================================================================== */

describe('photos', () => {
  it('upload answers 503 MEDIA_STORAGE_UNAVAILABLE when storage is not configured', async () => {
    const customer = await registerAndLogin();
    const response = await authed(customer.token)
      .post(`${CUSTOMER_REPLACEMENTS}/evidence`)
      .attach('photos', PNG, { filename: 'damage.png', contentType: 'image/png' });

    expect(response.status).toBe(503);
    expect(response.body.code).toBe('MEDIA_STORAGE_UNAVAILABLE');
    expect(response.body.message).toMatch(/Photo upload is not available yet/);
    expect(uploadAsset).not.toHaveBeenCalled();

    // …and a request can still be made without photos.
    const placed = await deliveredOrder(product, { customer });
    const replacement = await requestReplacement(placed);
    expect(replacement.evidence).toEqual([]);

    const detail = await authed(customer.token).get(`${ORDERS}/${placed.orderId}`);
    expect(detail.body.data.replacement.photoUpload).toEqual({ available: false, maxPhotos: 5 });
  });

  it("uploads into the customer's own private folder, and a request can cite those photos", async () => {
    storage.configured = true;
    const placed = await deliveredOrder(product);

    const upload = await authed(placed.token)
      .post(`${CUSTOMER_REPLACEMENTS}/evidence`)
      .attach('photos', PNG, { filename: 'a.png', contentType: 'image/png' })
      .attach('photos', PNG, { filename: 'b.png', contentType: 'image/png' });

    expect(upload.status, JSON.stringify(upload.body)).toBe(201);
    expect(upload.body.data.evidence).toHaveLength(2);
    for (const call of uploadAsset.mock.calls) {
      expect(call[1]).toMatchObject({
        folder: evidenceFolderFor(placed.user.id),
        visibility: 'PRIVATE',
        resourceType: 'image',
      });
    }
    const publicIds = upload.body.data.evidence.map((item) => item.publicId);
    for (const publicId of publicIds) {
      expect(isAssetInFolder(publicId, evidenceFolderFor(placed.user.id))).toBe(true);
    }

    const replacement = await requestReplacement(placed, { evidence: publicIds });
    expect(replacement.evidence).toEqual(publicIds.map((publicId) => ({ publicId, url: null })));

    // The detail read signs short-lived URLs; the list never does.
    const detail = await authed(placed.token).get(`${CUSTOMER_REPLACEMENTS}/${replacement.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.replacement.evidence[0].url).toMatch(/^https:\/\/signed\.test\//);

    const sellerView = await authed(seller.token).get(`${VENDOR_REPLACEMENTS}/${replacement.id}`);
    expect(sellerView.body.data.replacement.evidence[1].url).toMatch(/expires_at=/);
  });

  it('refuses more than five photos', async () => {
    storage.configured = true;
    const customer = await registerAndLogin();
    let request = authed(customer.token).post(`${CUSTOMER_REPLACEMENTS}/evidence`);
    for (let i = 0; i < 6; i += 1) {
      request = request.attach('photos', PNG, { filename: `p${i}.png`, contentType: 'image/png' });
    }
    const response = await request;
    expect(response.status).toBe(400);
    expect(uploadAsset).not.toHaveBeenCalled();
  });

  it("refuses a photo handle from another customer's folder, or from anywhere else", async () => {
    const placed = await deliveredOrder(product);
    const other = await registerAndLogin();

    for (const publicId of [
      `${env.CLOUDINARY_FOLDER}/${evidenceFolderFor(other.user.id)}/photo_abc`,
      `${env.CLOUDINARY_FOLDER}/sellers/documents/gst_certificate`,
      `${env.CLOUDINARY_FOLDER}/${evidenceFolderFor(placed.user.id)}/../x`,
      'https://res.cloudinary.com/x/image/authenticated/photo',
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const response = await authed(placed.token)
        .post(orderReplacements(placed.orderId))
        .send(validBody(placed.itemId, { evidence: [publicId] }));
      expect(response.status).toBe(422);
      expect(response.body.errors[0].field).toBe('body.evidence.0');
    }

    const tooMany = await authed(placed.token)
      .post(orderReplacements(placed.orderId))
      .send(
        validBody(placed.itemId, {
          evidence: Array.from(
            { length: 6 },
            (_, i) => `${env.CLOUDINARY_FOLDER}/${evidenceFolderFor(placed.user.id)}/p${i}`,
          ),
        }),
      );
    expect(tooMany.status).toBe(422);
    expect(tooMany.body.errors[0].field).toBe('body.evidence');

    expect(await ReplacementRequest.countDocuments()).toBe(0);
  });
});

/* ========================================================================== *
 * The customer's order detail
 * ========================================================================== */

describe('order detail replacement block', () => {
  it('says per item whether a replacement can be requested, and links an existing one', async () => {
    const deliveredAt = new Date();
    const placed = await deliveredOrder(product, { deliveredAt });

    const before = await authed(placed.token).get(`${ORDERS}/${placed.orderId}`);
    expect(before.status).toBe(200);
    expect(before.body.data.replacement).toEqual({
      windowEndsAt: replacementWindowEndsAt(deliveredAt).toISOString(),
      expired: false,
      eligibleNow: true,
      notAllowedReason: null,
      photoUpload: { available: false, maxPhotos: 5 },
      items: [
        {
          itemId: placed.itemId,
          canRequest: true,
          requestId: null,
          status: null,
          notAllowedReason: null,
        },
      ],
    });

    const replacement = await requestReplacement(placed);
    const after = await authed(placed.token).get(`${ORDERS}/${placed.orderId}`);
    expect(after.body.data.replacement.items).toEqual([
      {
        itemId: placed.itemId,
        canRequest: false,
        requestId: replacement.id,
        status: 'REQUESTED',
        notAllowedReason: 'ALREADY_REQUESTED',
      },
    ]);

    const list = await authed(placed.token).get(orderReplacements(placed.orderId));
    expect(list.status).toBe(200);
    expect(list.body.data.replacements.map((r) => r.id)).toEqual([replacement.id]);

    const mine = await authed(placed.token).get(CUSTOMER_REPLACEMENTS);
    expect(mine.status).toBe(200);
    expect(mine.body.data.map((r) => r.id)).toEqual([replacement.id]);
    expect(mine.body.meta.pagination).toMatchObject({ page: 1, total: 1 });
  });

  it('reports an expired window and an undelivered order', async () => {
    const expired = await deliveredOrder(product, { deliveredAt: new Date(Date.now() - 9 * DAY) });
    const detail = await authed(expired.token).get(`${ORDERS}/${expired.orderId}`);
    expect(detail.body.data.replacement).toMatchObject({
      expired: true,
      eligibleNow: false,
      notAllowedReason: 'WINDOW_EXPIRED',
      items: [expect.objectContaining({ canRequest: false, notAllowedReason: 'WINDOW_EXPIRED' })],
    });

    const pending = await placedOrder(product, { customer: expired });
    const pendingDetail = await authed(pending.token).get(`${ORDERS}/${pending.orderId}`);
    expect(pendingDetail.body.data.replacement).toMatchObject({
      windowEndsAt: null,
      expired: false,
      eligibleNow: false,
      notAllowedReason: 'NOT_DELIVERED',
    });
  });
});

/* ========================================================================== *
 * The seller desk
 * ========================================================================== */

describe('seller desk', () => {
  it("only shows and changes the seller's own requests (others are 404)", async () => {
    const placed = await deliveredOrder(product);
    const replacement = await requestReplacement(placed);
    const otherSeller = await sellerAccount();

    const mine = await authed(seller.token).get(VENDOR_REPLACEMENTS);
    expect(mine.status).toBe(200);
    expect(mine.body.data.map((r) => r.id)).toEqual([replacement.id]);
    expect(mine.body.data[0].allowedTransitions).toEqual(['UNDER_REVIEW', 'APPROVED', 'REJECTED']);
    expect(mine.body.data[0]).not.toHaveProperty('buyerId');

    const theirs = await authed(otherSeller.token).get(VENDOR_REPLACEMENTS);
    expect(theirs.body.data).toEqual([]);
    const read = await authed(otherSeller.token).get(`${VENDOR_REPLACEMENTS}/${replacement.id}`);
    expect(read.status).toBe(404);
    const change = await authed(otherSeller.token)
      .post(`${VENDOR_REPLACEMENTS}/${replacement.id}/status`)
      .send({ status: 'APPROVED' });
    expect(change.status).toBe(404);
    expect((await ReplacementRequest.findById(replacement.id)).status).toBe('REQUESTED');

    // A customer is not a seller.
    const customerTry = await authed(placed.token).get(VENDOR_REPLACEMENTS);
    expect(customerTry.status).toBe(403);
  });

  it('walks the whole flow, and the customer is notified of every change', async () => {
    const placed = await deliveredOrder(product);
    const replacement = await requestReplacement(placed);
    const url = `${VENDOR_REPLACEMENTS}/${replacement.id}/status`;

    const steps = [
      { status: 'UNDER_REVIEW' },
      {
        status: 'APPROVED',
        note: 'Please keep the original packaging; our courier will collect it.',
      },
      { status: 'PICKUP_SCHEDULED', note: 'Pickup on Friday between 10 and 1.' },
      { status: 'REPLACEMENT_DISPATCHED' },
      { status: 'COMPLETED' },
    ];
    for (const step of steps) {
      // eslint-disable-next-line no-await-in-loop
      const response = await authed(seller.token).post(url).send(step);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body.data.replacement.status).toBe(step.status);
    }

    const final = await authed(placed.token).get(`${CUSTOMER_REPLACEMENTS}/${replacement.id}`);
    expect(final.body.data.replacement).toMatchObject({
      status: 'COMPLETED',
      isActive: false,
      allowedTransitions: [],
    });
    expect(final.body.data.replacement.history.map((h) => [h.status, h.byType])).toEqual([
      ['REQUESTED', 'CUSTOMER'],
      ['UNDER_REVIEW', 'SELLER'],
      ['APPROVED', 'SELLER'],
      ['PICKUP_SCHEDULED', 'SELLER'],
      ['REPLACEMENT_DISPATCHED', 'SELLER'],
      ['COMPLETED', 'SELLER'],
    ]);
    expect(final.body.data.replacement.history[2].note).toMatch(/original packaging/);
    expect(final.body.data.replacement.closedAt).toBeTruthy();

    const told = await notificationsOf(placed.user.id, 'REPLACEMENT_STATUS_CHANGED');
    expect(told).toHaveLength(5);
    expect(told.every((n) => n.link === `/orders/${placed.orderId}`)).toBe(true);
    expect(told.map((n) => n.data.status).sort()).toEqual(
      [
        'Approved',
        'Completed',
        'Pickup scheduled',
        'Replacement dispatched',
        'Under review',
      ].sort(),
    );

    const audits = await AuditLog.countDocuments({
      action: AUDIT_ACTIONS.REPLACEMENT_STATUS_CHANGED,
      resourceId: replacement.id,
    });
    expect(audits).toBe(5);

    // COMPLETED is final for the seller.
    const after = await authed(seller.token).post(url).send({ status: 'APPROVED' });
    expect(after.status).toBe(409);
  });

  it('refuses transitions the table does not allow', async () => {
    const placed = await deliveredOrder(product);
    const replacement = await requestReplacement(placed);
    const url = `${VENDOR_REPLACEMENTS}/${replacement.id}/status`;

    for (const status of ['COMPLETED', 'REPLACEMENT_DISPATCHED', 'PICKUP_SCHEDULED', 'REQUESTED']) {
      // eslint-disable-next-line no-await-in-loop
      const response = await authed(seller.token).post(url).send({ status });
      expect(response.status).toBe(409);
      expect(response.body.code).toBe('REPLACEMENT_TRANSITION_NOT_ALLOWED');
    }

    const unknown = await authed(seller.token).post(url).send({ status: 'REFUNDED' });
    expect(unknown.status).toBe(422);

    await authed(seller.token).post(url).send({ status: 'APPROVED' });
    // A seller cannot reject after approving — only an administrator can.
    const reject = await authed(seller.token)
      .post(url)
      .send({ status: 'REJECTED', reason: 'Changed my mind about it.' });
    expect(reject.status).toBe(409);
  });

  it('requires a reason to reject, and a seller cannot reopen a rejection', async () => {
    const placed = await deliveredOrder(product);
    const replacement = await requestReplacement(placed);
    const url = `${VENDOR_REPLACEMENTS}/${replacement.id}/status`;

    for (const body of [{ status: 'REJECTED' }, { status: 'REJECTED', reason: 'no' }]) {
      // eslint-disable-next-line no-await-in-loop
      const response = await authed(seller.token).post(url).send(body);
      expect(response.status).toBe(422);
      expect(response.body.errors[0].field).toBe('body.reason');
    }

    const rejected = await authed(seller.token)
      .post(url)
      .send({ status: 'REJECTED', reason: 'The seal on the product is unbroken.' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.replacement).toMatchObject({
      status: 'REJECTED',
      rejectionReason: 'The seal on the product is unbroken.',
      isActive: false,
    });

    const reopen = await authed(seller.token).post(url).send({ status: 'UNDER_REVIEW' });
    expect(reopen.status).toBe(409);

    const [notice] = await notificationsOf(placed.user.id, 'REPLACEMENT_STATUS_CHANGED');
    expect(notice.data.status).toBe('Rejected');
  });

  it('lets exactly one of two simultaneous changes apply', async () => {
    const placed = await deliveredOrder(product);
    const replacement = await requestReplacement(placed);
    const url = `${VENDOR_REPLACEMENTS}/${replacement.id}/status`;

    const results = await Promise.all([
      authed(seller.token).post(url).send({ status: 'APPROVED' }),
      authed(seller.token).post(url).send({ status: 'REJECTED', reason: 'Out of warranty use.' }),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);

    const stored = await ReplacementRequest.findById(replacement.id);
    expect(stored.statusHistory).toHaveLength(2);
  });

  it('has no customer route to change a status', async () => {
    const placed = await deliveredOrder(product);
    const replacement = await requestReplacement(placed);
    const response = await authed(placed.token)
      .post(`${CUSTOMER_REPLACEMENTS}/${replacement.id}/status`)
      .send({ status: 'COMPLETED' });
    expect(response.status).toBe(404);
    expect((await ReplacementRequest.findById(replacement.id)).status).toBe('REQUESTED');
  });
});

/* ========================================================================== *
 * Administrators
 * ========================================================================== */

describe('admin', () => {
  it('reads every request, and needs a note for every change', async () => {
    const admin = await adminAccount();
    const placed = await deliveredOrder(product);
    const replacement = await requestReplacement(placed);
    const url = `${ADMIN_REPLACEMENTS}/${replacement.id}/status`;

    const list = await authed(admin.token).get(`${ADMIN_REPLACEMENTS}?status=REQUESTED`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({
      buyerId: placed.user.id,
      sellerId: String(seller.seller._id),
    });

    const detail = await authed(admin.token).get(`${ADMIN_REPLACEMENTS}/${replacement.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.replacement.allowedTransitions).toEqual([
      'UNDER_REVIEW',
      'APPROVED',
      'REJECTED',
    ]);

    const noNote = await authed(admin.token).post(url).send({ status: 'UNDER_REVIEW' });
    expect(noNote.status).toBe(422);
    expect(noNote.body.errors[0].field).toBe('body.note');

    const reviewed = await authed(admin.token)
      .post(url)
      .send({ status: 'UNDER_REVIEW', note: 'Checking the photos with the seller.' });
    expect(reviewed.status).toBe(200);
    expect(reviewed.body.data.replacement.history.at(-1)).toMatchObject({
      status: 'UNDER_REVIEW',
      byType: 'ADMIN',
      note: 'Checking the photos with the seller.',
      by: admin.user.id,
    });

    // Customers and sellers cannot use the admin desk.
    expect((await authed(placed.token).get(ADMIN_REPLACEMENTS)).status).toBe(403);
    expect(
      (await authed(seller.token).post(url).send({ status: 'APPROVED', note: 'Approving now.' }))
        .status,
    ).toBe(403);
  });

  it('can override a rejection and reject an approval (with a reason), telling both sides', async () => {
    const admin = await adminAccount();
    const placed = await deliveredOrder(product);
    const replacement = await requestReplacement(placed);
    const sellerUrl = `${VENDOR_REPLACEMENTS}/${replacement.id}/status`;
    const adminUrl = `${ADMIN_REPLACEMENTS}/${replacement.id}/status`;

    await authed(seller.token)
      .post(sellerUrl)
      .send({ status: 'REJECTED', reason: 'Looks like customer damage.' });

    const reopened = await authed(admin.token)
      .post(adminUrl)
      .send({ status: 'APPROVED', note: 'Courier report confirms damage in transit.' });
    expect(reopened.status).toBe(200);
    expect(reopened.body.data.replacement).toMatchObject({
      status: 'APPROVED',
      rejectionReason: null,
      isActive: true,
      closedAt: null,
    });

    const sellerTold = await notificationsOf(seller.user.id, 'SELLER_REPLACEMENT_UPDATED');
    expect(sellerTold).toHaveLength(1);
    expect(sellerTold[0].link).toBe(`/vendor/replacements/${replacement.id}`);

    const noReason = await authed(admin.token)
      .post(adminUrl)
      .send({ status: 'REJECTED', note: 'Withdrawing the approval.' });
    expect(noReason.status).toBe(422);
    expect(noReason.body.errors[0].field).toBe('body.reason');

    const rejectedAgain = await authed(admin.token)
      .post(adminUrl)
      .send({ status: 'REJECTED', reason: 'Item was used for months.', note: 'Final decision.' });
    expect(rejectedAgain.status).toBe(200);
    expect(rejectedAgain.body.data.replacement.rejectionReason).toBe('Item was used for months.');

    // Customer told of all three changes, each once — REJECTED twice included.
    const customerTold = await notificationsOf(placed.user.id, 'REPLACEMENT_STATUS_CHANGED');
    expect(customerTold.map((n) => n.data.status)).toEqual(['Rejected', 'Approved', 'Rejected']);

    // Still a single request for the line.
    const again = await authed(placed.token)
      .post(orderReplacements(placed.orderId))
      .send(validBody(placed.itemId));
    expect(again.status).toBe(409);
  });
});

/* ========================================================================== *
 * Settlement — an active request holds the seller's earnings
 * ========================================================================== */

describe('settlement hold', () => {
  async function setHoldDays(days) {
    const settings = await PlatformSetting.current();
    settings.settlement.sellerHoldDays = days;
    await settings.save();
    platformSettingsService.invalidate();
  }

  /** A retail order paid online through the real signed-webhook path, then delivered. */
  async function paidDeliveredOrder() {
    const placed = await placedOrder(product);
    const opened = await authed(placed.token)
      .post(PAYMENTS)
      .send({ orderId: placed.orderId, method: 'CARD', idempotencyKey: `rpl-${placed.orderId}` });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);

    const payment = await Payment.findById(opened.body.data.payment.paymentId);
    const raw = JSON.stringify({
      id: `evt_rpl_${placed.orderId}`,
      type: 'payment.captured',
      paymentId: payment.providerPaymentId,
      status: 'PAID',
      reference: 'ref_rpl',
      amount: payment.amount,
      currency: payment.currency,
    });
    const hook = await api()
      .post(WEBHOOK)
      .set('Content-Type', 'application/json')
      .set('X-Mock-Signature', signWebhookBody(raw))
      .send(raw);
    expect(hook.status).toBe(200);
    expect((await Payment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PAID);

    await Order.updateOne(
      { _id: placed.orderId },
      { $set: { status: ORDER_STATUS.DELIVERED, 'fulfillment.deliveredAt': new Date() } },
    );
    const earned = await settlementService.recordEarningsForOrder(placed.orderId);
    expect(earned.created).toBe(true);
    return placed;
  }

  const entriesOf = (orderId) => SettlementLedgerEntry.find({ order: orderId }).lean();

  it('keeps held earnings held while a request is active, and releases them after it ends', async () => {
    await setHoldDays(7);
    const held = await paidDeliveredOrder();
    const untouched = await paidDeliveredOrder();
    const replacement = await requestReplacement(held);

    const entries = await entriesOf(held.orderId);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((entry) => entry.state === LEDGER_STATE.HELD)).toBe(true);

    // The hold has passed for both orders. Nine days, not eight: retail earnings
    // release from 00:15 IST on delivery date + 8, which now + 8 days misses when
    // this runs between 00:00 and 00:15 IST.
    const later = new Date(Date.now() + 9 * DAY);
    const first = await settlementService.releaseDueEntries({ now: later });
    expect((await entriesOf(held.orderId)).every((e) => e.state === LEDGER_STATE.HELD)).toBe(true);
    expect(
      (await entriesOf(untouched.orderId)).every((e) => e.state === LEDGER_STATE.PAYABLE),
    ).toBe(true);
    expect(first.released).toBe((await entriesOf(untouched.orderId)).length);

    // Still held while the request moves through active states.
    await authed(seller.token)
      .post(`${VENDOR_REPLACEMENTS}/${replacement.id}/status`)
      .send({ status: 'APPROVED' });
    await settlementService.releaseDueEntries({ now: later, sellerId: seller.seller._id });
    expect((await entriesOf(held.orderId)).every((e) => e.state === LEDGER_STATE.HELD)).toBe(true);

    // The request ends: the next sweep releases normally.
    for (const status of ['REPLACEMENT_DISPATCHED', 'COMPLETED']) {
      // eslint-disable-next-line no-await-in-loop
      await authed(seller.token)
        .post(`${VENDOR_REPLACEMENTS}/${replacement.id}/status`)
        .send({ status });
    }
    const second = await settlementService.releaseDueEntries({ now: later });
    expect(second.released).toBe(entries.length);
    expect((await entriesOf(held.orderId)).every((e) => e.state === LEDGER_STATE.PAYABLE)).toBe(
      true,
    );
  });

  it('does not release before the normal hold has passed, even once the request is rejected', async () => {
    await setHoldDays(7);
    const placed = await paidDeliveredOrder();
    const replacement = await requestReplacement(placed);
    await authed(seller.token)
      .post(`${VENDOR_REPLACEMENTS}/${replacement.id}/status`)
      .send({ status: 'REJECTED', reason: 'Not a manufacturing defect.' });

    const now = await settlementService.releaseDueEntries({});
    expect(now.released).toBe(0);
    expect((await entriesOf(placed.orderId)).every((e) => e.state === LEDGER_STATE.HELD)).toBe(
      true,
    );

    const later = await settlementService.releaseDueEntries({
      // Past the replacement window + margin whatever the time of day (see above).
      now: new Date(Date.now() + 9 * DAY),
    });
    expect(later.released).toBeGreaterThan(0);
  });
});
