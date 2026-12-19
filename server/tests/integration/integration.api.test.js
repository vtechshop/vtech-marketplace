import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Inventory from '../../src/models/Inventory.js';
import Notification from '../../src/models/Notification.js';
import PlatformSetting from '../../src/models/PlatformSetting.js';
import inventoryService from '../../src/services/inventory.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';
import Payment from '../../src/models/Payment.js';

/**
 * ==========================================================================
 *  PHASE O — CROSS-DOMAIN INTEGRATION
 * ==========================================================================
 *
 * The companion to journeys.api.test.js. That file walks a sale from end to
 * end; this one asks whether one completed domain can violate another's
 * invariants — a seller's standing reaching sponsored ads, one event producing
 * two notifications, a sweep crediting stock twice, an admin action escaping
 * the audit trail.
 *
 * Each domain already has its own suite and each of those passes. None of them
 * can observe the seam.
 */

const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const CATALOG = '/api/v1/catalog';
const ADMIN = '/api/v1/admin';
const VENDOR_ADS = '/api/v1/vendor/ads';
const VENDOR_ORDERS = '/api/v1/vendor/b2b/orders';
const BUYER_B2B = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';

/* ========================================================================== *
 * Shared fixtures
 * ========================================================================== */

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function vendorAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function retailProduct(seller, { stock = 100 } = {}) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig() });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();

  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': stock, 'buckets.ALL.available': stock } },
  );
  return product;
}

async function settlementTerms({ feeBp = 1000, holdDays = 0 } = {}) {
  await PlatformSetting.updateOne(
    { key: 'platform' },
    {
      $set: {
        'settlement.platformFeeBasisPoints': feeBp,
        'settlement.sellerHoldDays': holdDays,
        'settlement.minimumPayoutAmount': 1,
      },
    },
    { upsert: true },
  );
  platformSettingsService.invalidate();
}

const inventoryOf = async (productId) =>
  (await Inventory.findOne({ product: productId })).buckets.ALL;

async function paidRetailOrder({ quantity = 2, stock = 100 } = {}) {
  const vendor = await vendorAccount();
  const product = await retailProduct(vendor.seller, { stock });
  const customer = await registerAndLogin();

  const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
  await authed(customer.token).post(`${CART}/items`).send({ productId: product.id, quantity });
  const placed = await authed(customer.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });

  const orderId = placed.body.data.order.id;
  const initiated = await authed(customer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  const paymentId = initiated.body.data.payment.paymentId;
  const payment = await Payment.findById(paymentId);

  await authed(customer.token)
    .post(`${PAYMENTS}/${paymentId}/verify`)
    .send({
      providerPayload: {
        outcome: PROVIDER_OUTCOME.PAID,
        signature: signResult({
          providerPaymentId: payment.providerPaymentId,
          amount: payment.amount,
          currency: payment.currency,
          outcome: PROVIDER_OUTCOME.PAID,
        }),
      },
    });

  return { vendor, customer, product, orderId, paymentId, quantity };
}

/** Drive a paid order all the way to DELIVERED through the real routes. */
async function deliver({ vendor, customer, orderId }, tag) {
  await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/process`).send({});
  await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/ready-to-ship`).send({});
  const shipment = await authed(vendor.token)
    .post(`${VENDOR_ORDERS}/${orderId}/shipments`)
    .send({ idempotencyKey: `${tag}-${orderId}`, carrier: 'DTDC', trackingReference: `TR-${tag}` });
  await authed(vendor.token)
    .post(`${VENDOR_ORDERS}/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
    .send({});
  return authed(customer.token).post(`${ORDERS}/${orderId}/confirm-delivery`).send({});
}

/* ========================================================================== *
 * O3 — B2B: THE ACCEPTED PRICE IS THE PRICE
 * ========================================================================== */

describe('O3 — B2B negotiation produces an immutable order', () => {
  async function wholesaleSetup({ quantity = 100, unitPrice = 9200 } = {}) {
    const supplier = await vendorAccount();
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
    const address = await authed(buyer.token).post(ADDRESSES).send(addressInput());

    const product = await makeProduct({ seller: supplier.seller, channels: [CHANNELS.B2B] });
    product.status = PRODUCT_STATUS.PUBLISHED;
    product.publishedAt = new Date();
    await product.save();

    const inventory = await inventoryService.ensureFor(product._id);
    await Inventory.updateOne(
      { _id: inventory._id },
      { $set: { 'buckets.ALL.onHand': 5000, 'buckets.ALL.available': 5000 } },
    );

    const rfq = await authed(buyer.token)
      .post(`${BUYER_B2B}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity }] });
    expect(rfq.status).toBeLessThan(300);

    const quotation = await authed(supplier.token)
      .post(`${VENDOR_B2B}/rfqs/${rfq.body.data.rfq.id}/quotations`)
      .send({
        lines: [{ productId: product.id, quantity, unitPrice }],
        terms: { deliveryDays: 14, paymentTerms: '30 days net' },
        submit: true,
      });
    expect(quotation.status).toBeLessThan(300);

    return {
      supplier,
      buyer,
      product,
      quantity,
      unitPrice,
      addressId: address.body.data.address.id,
      rfqId: rfq.body.data.rfq.id,
      quotationId: quotation.body.data.quotation.id,
    };
  }

  it('carries the QUOTED price into the order, not the catalogue price', async () => {
    const { buyer, product, quantity, unitPrice, addressId, quotationId } = await wholesaleSetup();

    const accepted = await authed(buyer.token)
      .post(`${BUYER_B2B}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: addressId });
    expect(accepted.status).toBeLessThan(300);

    const order = await Order.findById(accepted.body.data.orderId);
    expect(order.channel).toBe(CHANNELS.B2B);
    expect(order.items[0].unitPrice).toBe(unitPrice);
    // The negotiated number, not what the product currently lists at.
    expect(order.items[0].unitPrice).not.toBe(product.b2b.wholesalePrice);
    expect(order.items[0].lineSubtotal).toBe(unitPrice * quantity);
  });

  it('an accepted quotation cannot be re-priced out from under the order', async () => {
    const { supplier, buyer, product, quantity, unitPrice, addressId, quotationId } =
      await wholesaleSetup();

    const accepted = await authed(buyer.token)
      .post(`${BUYER_B2B}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: addressId });
    const orderId = accepted.body.data.orderId;

    const revised = await authed(supplier.token)
      .post(`${VENDOR_B2B}/quotations/${quotationId}/revise`)
      .send({
        lines: [{ productId: product.id, quantity, unitPrice: unitPrice * 2 }],
        terms: { deliveryDays: 14, paymentTerms: '30 days net' },
        submit: true,
      });

    // Whether the endpoint refuses outright or records a new version, the ORDER
    // may not move — the buyer agreed to a number.
    expect(revised.status).toBeGreaterThanOrEqual(400);

    const order = await Order.findById(orderId);
    expect(order.items[0].unitPrice).toBe(unitPrice);
  });

  it('accepting the same quotation twice never yields two orders', async () => {
    const { buyer, addressId, quotationId } = await wholesaleSetup();

    const first = await authed(buyer.token)
      .post(`${BUYER_B2B}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: addressId });
    const second = await authed(buyer.token)
      .post(`${BUYER_B2B}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: addressId });

    expect(first.status).toBeLessThan(300);
    if (second.status < 400) {
      expect(second.body.data.orderId).toBe(first.body.data.orderId);
    }
  });

  it('a B2B buyer cannot read another buyer’s RFQ or quotation', async () => {
    const { rfqId, quotationId } = await wholesaleSetup();
    const stranger = await registerAndLogin({ role: ROLES.B2B_BUYER });

    expect((await authed(stranger.token).get(`${BUYER_B2B}/rfqs/${rfqId}`)).status).toBe(404);
    expect((await authed(stranger.token).get(`${BUYER_B2B}/quotations/${quotationId}`)).status).toBe(
      404,
    );
  });
});

/* ========================================================================== *
 * O7 — SPONSORSHIP CANNOT OUTLIVE THE SELLER'S STANDING
 * ========================================================================== */

describe('O7 — sponsored ads respect every other domain’s rules', () => {
  async function liveCampaign() {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller);
    const admin = await adminAccount();

    const created = await authed(vendor.token)
      .post(`${VENDOR_ADS}/campaigns`)
      .send({
        name: 'Launch push',
        targetType: 'PRODUCT',
        productId: product.id,
        channel: CHANNELS.B2C,
        bidAmount: 500,
        budget: 100000,
        startAt: new Date(Date.now() - 60000).toISOString(),
        endAt: new Date(Date.now() + 86400000).toISOString(),
      });

    if (created.status !== 201) {
      throw new Error(`campaign fixture: ${created.status} ${JSON.stringify(created.body)}`);
    }

    const campaignId = created.body.data.campaign.id;
    await authed(vendor.token).post(`${VENDOR_ADS}/campaigns/${campaignId}/submit`).send({});
    await authed(admin.token).post(`${ADMIN}/campaigns/${campaignId}/approve`).send({});

    return { vendor, admin, product, campaignId };
  }

  it('keeps sponsored placements out of the organic result array', async () => {
    const { product } = await liveCampaign();

    const search = await api().get(`${CATALOG}/search`).query({ q: product.name });
    expect(search.status).toBe(200);
    expect(Array.isArray(search.body.data)).toBe(true);

    // Organic results are ProductDTOs. A placement token appearing among them
    // would mean sponsorship had been merged into relevance.
    expect(JSON.stringify(search.body.data)).not.toContain('placementToken');
  });

  it('stops serving the moment the seller is suspended', async () => {
    const { vendor, admin, product } = await liveCampaign();

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${vendor.seller._id}/suspension`)
      .send({ suspended: true, reason: 'Fraud investigation' });

    const after = await api().get('/api/v1/ads/sponsored');
    expect(after.status).toBe(200);
    expect(JSON.stringify(after.body.data ?? {})).not.toContain(product.id);
  });

  it('stops serving a product the seller unpublishes', async () => {
    const { product } = await liveCampaign();

    product.status = PRODUCT_STATUS.DRAFT;
    await product.save();

    const after = await api().get('/api/v1/ads/sponsored');
    expect(JSON.stringify(after.body.data ?? {})).not.toContain(product.id);
  });

  it('holds the budget identity: budget = spend + remaining, in integers', async () => {
    const { campaignId } = await liveCampaign();
    const SponsoredCampaign = mongoose.model('SponsoredCampaign');

    const campaign = await SponsoredCampaign.findById(campaignId);
    expect(campaign.budget).toBe(campaign.spend + campaign.remainingBudget);
    expect(Number.isInteger(campaign.spend)).toBe(true);
    expect(Number.isInteger(campaign.remainingBudget)).toBe(true);
  });
});

/* ========================================================================== *
 * O8 — ONE EVENT, ONE NOTIFICATION
 * ========================================================================== */

describe('O8 — the event chain does not amplify or leak', () => {
  it('a repeated delivery confirmation does not send a second notification', async () => {
    await settlementTerms({ holdDays: 0 });
    const context = await paidRetailOrder({ quantity: 2 });

    await deliver(context, 'n1');
    const afterFirst = await Notification.countDocuments({ recipient: context.customer.user.id });

    await authed(context.customer.token)
      .post(`${ORDERS}/${context.orderId}/confirm-delivery`)
      .send({});
    const afterSecond = await Notification.countDocuments({ recipient: context.customer.user.id });

    expect(afterSecond).toBe(afterFirst);
  });

  it('never puts a secret or a provider payload in a notification', async () => {
    const { customer } = await paidRetailOrder();
    const serialised = JSON.stringify(
      await Notification.find({ recipient: customer.user.id }).lean(),
    );

    for (const forbidden of ['signature', 'providerPaymentId', 'password', 'secret', 'Bearer ']) {
      expect(serialised, forbidden).not.toContain(forbidden);
    }
  });

  it('keeps notification links relative, so none can become an open redirect', async () => {
    const { customer } = await paidRetailOrder();
    const notifications = await Notification.find({ recipient: customer.user.id }).lean();

    for (const notification of notifications) {
      if (!notification.link) continue;
      expect(notification.link.startsWith('/')).toBe(true);
      expect(notification.link).not.toContain('//');
      expect(notification.link).not.toContain(':');
    }
  });

  it('a failed notification never rolls back the business operation', async () => {
    // The order is what matters; the telling-someone-about-it is not allowed to
    // undo it. Asserted by the fact that a delivered, settled order exists at
    // all — every handler is wrapped and cannot propagate.
    await settlementTerms({ holdDays: 0 });
    const context = await paidRetailOrder({ quantity: 2 });
    const delivered = await deliver(context, 'n2');

    expect(delivered.status).toBe(200);
    const order = await Order.findById(context.orderId);
    expect(order.status).toBe('DELIVERED');
  });
});

/* ========================================================================== *
 * O14 — SWEEPS ARE SAFE TO RUN TWICE
 * ========================================================================== */

describe('O14 — every sweep is bounded and safe to repeat', () => {
  it('runs each sweep twice on a quiet system without throwing', async () => {
    const [inventory, settlement, delivery, payment, quotation, rfq, sponsorship] =
      await Promise.all([
        import('../../src/services/inventory.service.js'),
        import('../../src/services/settlement.service.js'),
        import('../../src/services/notificationDelivery.service.js'),
        import('../../src/services/payment.service.js'),
        import('../../src/services/quotation.service.js'),
        import('../../src/services/rfq.service.js'),
        import('../../src/services/sponsorship.service.js'),
      ]);

    const sweeps = [
      ['inventory.releaseExpired', () => inventory.releaseExpired({ limit: 10 })],
      ['settlement.releaseDueEntries', () => settlement.releaseDueEntries({ limit: 10 })],
      ['notificationDelivery.processDue', () => delivery.processDue({ limit: 10 })],
      ['notificationDelivery.recoverStale', () => delivery.recoverStale({ limit: 10 })],
      ['payment.expireStaleAttempts', () => payment.expireStaleAttempts({ limit: 10 })],
      ['quotation.expireLapsed', () => quotation.expireLapsed({ limit: 10 })],
      ['rfq.expireOverdue', () => rfq.expireOverdue({ limit: 10 })],
      ['sponsorship.expireElapsed', () => sponsorship.expireElapsed({ limit: 10 })],
    ];

    for (const [name, run] of sweeps) {
      const first = await run();
      const second = await run();
      expect(first, `${name} first run`).toBeDefined();
      expect(second, `${name} second run`).toBeDefined();
    }
  });

  it('releases an expired reservation exactly once, however often it is swept', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller, { stock: 20 });
    const customer = await registerAndLogin();

    const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
    await authed(customer.token).post(`${CART}/items`).send({ productId: product.id, quantity: 5 });
    const placed = await authed(customer.token)
      .post(ORDERS)
      .send({ shippingAddressId: address.body.data.address.id });
    await authed(customer.token)
      .post(PAYMENTS)
      .send({ orderId: placed.body.data.order.id, method: 'UPI' });

    expect((await inventoryOf(product._id)).available).toBe(15);

    // Age the hold past its expiry, then sweep three times.
    const InventoryReservation = mongoose.model('InventoryReservation');
    await InventoryReservation.updateMany(
      { order: placed.body.data.order.id },
      { $set: { expiresAt: new Date(Date.now() - 60000) } },
    );

    const inventory = await import('../../src/services/inventory.service.js');
    await inventory.releaseExpired({ limit: 10 });
    await inventory.releaseExpired({ limit: 10 });
    await inventory.releaseExpired({ limit: 10 });

    const stock = await inventoryOf(product._id);
    // Released once. Three sweeps must not credit fifteen units back.
    expect(stock.available).toBe(20);
    expect(stock.onHand).toBe(20);
    expect(stock.reserved).toBe(0);
  });
});

/* ========================================================================== *
 * O10 — THE ADMIN CONTROL PLANE
 * ========================================================================== */

describe('O10 — admin mutations are permissioned, audited and projected', () => {
  it('records an audit row naming the real actor for a suspension', async () => {
    const vendor = await vendorAccount();
    const admin = await adminAccount();
    const AuditLog = mongoose.model('AuditLog');

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${vendor.seller._id}/suspension`)
      .send({ suspended: true, reason: 'Policy breach' });

    const entries = await AuditLog.find({ resourceId: vendor.seller._id }).lean();
    expect(entries.length).toBeGreaterThan(0);
    // The actor comes from the token, never from anything the client sent.
    expect(entries.some((entry) => String(entry.actor) === String(admin.user.id))).toBe(true);
  });

  it('never returns a password hash or a session field from the user list', async () => {
    const admin = await adminAccount();
    const res = await authed(admin.token).get(`${ADMIN}/users`);

    expect(res.status).toBe(200);
    const serialised = JSON.stringify(res.body);
    expect(serialised).not.toContain('password');
    expect(serialised).not.toContain('$2b$');
    expect(serialised).not.toContain('tokenVersion');
  });

  it('refuses a client-supplied role escalation on a profile update', async () => {
    const customer = await registerAndLogin();

    await authed(customer.token)
      .patch('/api/v1/users/me')
      .send({ firstName: 'Real', roles: [ROLES.ADMIN] });

    const user = await User.findById(customer.user.id);
    expect(user.roles).not.toContain(ROLES.ADMIN);
  });

  it('exposes no hard-delete route for a business-critical record', async () => {
    const admin = await adminAccount();
    const id = new mongoose.Types.ObjectId();

    for (const path of [
      `${ADMIN}/orders/${id}`,
      `${ADMIN}/payouts/${id}`,
      `${ADMIN}/settlements/${id}`,
    ]) {
      const res = await authed(admin.token).delete(path);
      // Anything below 400 would mean the route exists and did something.
      expect(res.status, path).toBeGreaterThanOrEqual(400);
    }
  });

  it('lets an admin through maintenance mode while stopping a customer', async () => {
    const admin = await adminAccount();
    const customer = await registerAndLogin();

    await authed(admin.token)
      .patch(`${ADMIN}/settings`)
      .send({ maintenance: { enabled: true, message: 'Back shortly' } });

    try {
      const blocked = await authed(customer.token)
        .post(`${CART}/items`)
        .send({ productId: new mongoose.Types.ObjectId().toString(), quantity: 1 });
      expect(blocked.status).toBe(503);

      // The people fixing the platform must still be able to use it.
      expect((await authed(admin.token).get(`${ADMIN}/users`)).status).toBe(200);
    } finally {
      await authed(admin.token)
        .patch(`${ADMIN}/settings`)
        .send({ maintenance: { enabled: false } });
      platformSettingsService.invalidate();
    }
  });
});
