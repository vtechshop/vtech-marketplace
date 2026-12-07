import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig, addressInput } from '../helpers/factories.js';
import { asLegacySharedOrder } from '../helpers/legacySharedOrder.js';
import logger from '../../src/config/logger.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import Payout from '../../src/models/Payout.js';
import PayoutProfile from '../../src/models/PayoutProfile.js';
import SponsoredCampaign from '../../src/models/SponsoredCampaign.js';
import inventoryService from '../../src/services/inventory.service.js';
import fulfillmentService from '../../src/services/fulfillment.service.js';
import payoutService from '../../src/services/payout.service.js';
import payoutProfileService from '../../src/services/payoutProfile.service.js';
import sponsorshipService from '../../src/services/sponsorship.service.js';
import disputeService from '../../src/services/dispute.service.js';
import { redact, isSecretKey } from '../../src/observability/redact.js';
import { safeUrl } from '../../src/observability/safeUrl.js';
import { CHANNELS, ORDER_STATUS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import { signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';

/**
 * ==========================================================================
 *  SECURITY FIX 4 — PRIVATE-DATA EXPOSURE AND OWNERSHIP HARDENING
 * ==========================================================================
 *
 * Two sellers, two buyers, through the real endpoints where there is one:
 *
 *   1. a seller on a shared order sees their own lines and their own figures —
 *      nothing from which the other seller's sales can be worked out;
 *   2. an invoice link's token never reaches a log line, on success or failure;
 *   3. asking for a competitor's inventory writes nothing and says nothing;
 *   4. an owner-scoped service called without an owner refuses;
 *   5. email and phone values never reach a log line.
 */

const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const VENDOR_ORDERS = '/api/v1/vendor/b2b/orders';
const INVENTORY = '/api/v1/vendor/inventory';

/* -------------------------------------------------------------------------- */

async function sellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function retailProduct(seller, name, { stock = true, price = '800.00' } = {}) {
  const product = await makeProduct({
    seller,
    name,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({ mrp: toMinor('1000.00'), retailPrice: toMinor(price) }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  if (stock) {
    const inventory = await inventoryService.ensureFor(product._id);
    await Inventory.updateOne(
      { _id: inventory._id },
      { $set: { 'buckets.ALL.onHand': 100, 'buckets.ALL.available': 100 } },
    );
  }
  return product;
}

async function payFor(token, orderId) {
  const initiated = await authed(token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  const paymentId = initiated.body.data.payment.paymentId;
  const payment = await Payment.findById(paymentId);
  await authed(token)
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
}

async function placeOrder(buyer, product, { quantity = 2, pay = false } = {}) {
  const address = await authed(buyer.token).post(ADDRESSES).send(addressInput({ city: 'Pune', pincode: '411001' }));
  await authed(buyer.token).post(`${CART}/items`).send({ productId: String(product._id), quantity });
  const placed = await authed(buyer.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  const orderId = placed.body.data.order.id;
  if (pay) await payFor(buyer.token, orderId);
  return orderId;
}

/** Capture every logger call, raw — before any redaction the logger would do. */
function captureLogs() {
  const lines = [];
  for (const level of ['error', 'warn', 'info', 'debug']) {
    vi.spyOn(logger, level).mockImplementation((...args) => {
      lines.push(JSON.stringify(args, (_key, value) => (value instanceof Error ? { message: value.message, stack: value.stack } : value)));
    });
  }
  return lines;
}

/** Let the access log (written when the response finishes) land. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 25));

afterEach(() => {
  vi.restoreAllMocks();
});

/* ========================================================================== *
 * 1. A shared order, as each seller sees it
 * ========================================================================== */

describe('a seller on a shared (legacy multi-seller) order', () => {
  let alice;
  let bob;
  let aliceProduct;
  let bobProduct;
  let buyerOne;
  let buyerTwo;

  beforeEach(async () => {
    alice = await sellerAccount();
    bob = await sellerAccount();
    aliceProduct = await retailProduct(alice.seller, 'Alice Bench Grinder', { price: '800.00' });
    bobProduct = await retailProduct(bob.seller, 'Bob Torque Wrench', { price: '650.00' });
    buyerOne = await registerAndLogin();
    buyerTwo = await registerAndLogin();
  });

  async function sharedOrder() {
    const orderId = await placeOrder(buyerOne, aliceProduct, { quantity: 2 });
    await asLegacySharedOrder(orderId, [{ product: bobProduct, quantity: 3 }]);
    await Order.updateOne(
      { _id: orderId },
      {
        $set: {
          status: ORDER_STATUS.PROCESSING,
          refundReason: 'Bob’s wrench arrived bent',
          refundRequestedAt: new Date(),
          refundedAmount: 12345,
        },
        $push: { statusHistory: { status: ORDER_STATUS.PROCESSING, at: new Date(), note: 'Bob: carrier note about the wrench' } },
      },
    );
    return Order.findById(orderId);
  }

  it('cannot work out the other seller’s sales — no order-wide totals, no other lines, no notes, refunds or dispute', async () => {
    const order = await sharedOrder();
    const bobLine = order.items.find((item) => String(item.seller) === String(bob.seller._id));
    const aliceLines = order.items.filter((item) => String(item.seller) === String(alice.seller._id));
    const aliceTotal = aliceLines.reduce((sum, item) => sum + item.lineTotal, 0);

    const seen = await authed(alice.token).get(`${VENDOR_ORDERS}/${order._id}`);
    expect(seen.status, JSON.stringify(seen.body)).toBe(200);
    const view = seen.body.data.order;

    expect(view.sharedWithOtherSellers).toBe(true);
    expect(view.items.map((item) => item.name)).toEqual(['Alice Bench Grinder']);
    expect(view.totals).toEqual({
      scope: 'SELLER',
      subtotal: view.sellerTotals.subtotal,
      taxTotal: view.sellerTotals.taxTotal,
      deliveryTotal: null,
      discountTotal: null,
      grandTotal: aliceTotal,
    });

    // Nothing from which Bob's figures can be read or subtracted out.
    const wire = JSON.stringify(seen.body);
    for (const leak of [
      'Bob Torque Wrench',
      bobLine.sku,
      String(order.totals.grandTotal),
      String(order.totals.subtotal),
      'Bob’s wrench arrived bent',
      'carrier note about the wrench',
    ]) {
      expect(wire, `leaked ${leak}`).not.toContain(leak);
    }
    expect(view.timeline.every((event) => event.note === null)).toBe(true);
    expect(view.refundReason).toBeNull();
    expect(view.refundedAmount).toBeNull();
    expect(view.disputeId).toBeNull();
  });

  it('still has everything needed to fulfil their own lines', async () => {
    const order = await sharedOrder();
    const seen = await authed(alice.token).get(`${VENDOR_ORDERS}/${order._id}`);
    const view = seen.body.data.order;

    expect(view.orderNumber).toBe(order.orderNumber);
    expect(view.status).toBe(ORDER_STATUS.PROCESSING);
    expect(view.shippingAddress.city).toBe('Pune');
    expect(view.shippingAddress.recipientName).toBeTruthy();
    expect(view.shippingAddress.recipientPhone).toBeTruthy();
    expect(view.payment.method).toBeDefined();
    expect(view.items[0]).toMatchObject({ name: 'Alice Bench Grinder', quantity: 2 });
    expect(view.timeline.length).toBeGreaterThan(0);

    // And the seller's own shipment workflow is untouched: Alice ships her line.
    const shipped = await authed(alice.token)
      .post(`${VENDOR_ORDERS}/${order._id}/shipments`)
      .send({ idempotencyKey: `sf4-${order._id}`, carrier: 'Blue Dart', trackingReference: 'BD-SF4' });
    expect(shipped.status, JSON.stringify(shipped.body)).toBe(201);
  });

  it('the other seller gets the mirror image', async () => {
    const order = await sharedOrder();
    const seen = await authed(bob.token).get(`${VENDOR_ORDERS}/${order._id}`);
    const view = seen.body.data.order;
    expect(view.items.map((item) => item.name)).toEqual(['Bob Torque Wrench']);
    expect(JSON.stringify(seen.body)).not.toContain('Alice Bench Grinder');
    expect(view.totals.scope).toBe('SELLER');
  });

  it('the seller’s order list carries the same seller-only figures', async () => {
    const order = await sharedOrder();
    const list = await authed(alice.token).get(`${VENDOR_ORDERS}?channel=B2C&limit=50`);
    const row = list.body.data.find((entry) => entry.id === String(order._id));
    expect(row).toBeTruthy();
    expect(row.totals.scope).toBe('SELLER');
    expect(JSON.stringify(list.body)).not.toContain('Bob Torque Wrench');
    expect(JSON.stringify(list.body)).not.toContain(String(order.totals.grandTotal));
  });

  it('a single-seller order is unchanged: order totals, notes and all', async () => {
    const orderId = await placeOrder(buyerTwo, aliceProduct);
    const order = await Order.findById(orderId);
    const seen = await authed(alice.token).get(`${VENDOR_ORDERS}/${orderId}`);
    const view = seen.body.data.order;
    expect(view.sharedWithOtherSellers).toBe(false);
    expect(view.totals).toEqual({
      scope: 'ORDER',
      subtotal: order.totals.subtotal,
      taxTotal: order.totals.taxTotal,
      deliveryTotal: order.totals.deliveryTotal,
      discountTotal: order.totals.discountTotal,
      grandTotal: order.totals.grandTotal,
    });
    expect(view.timeline[0].note).toBe(order.statusHistory[0].note ?? null);
  });

  it('a seller not on an order, and a buyer who did not place it, get nothing', async () => {
    const order = await sharedOrder();
    const carol = await sellerAccount();
    const asCarol = await authed(carol.token).get(`${VENDOR_ORDERS}/${order._id}`);
    expect(asCarol.status).toBe(404);
    const asOtherBuyer = await authed(buyerTwo.token).get(`${ORDERS}/${order._id}`);
    expect(asOtherBuyer.status).toBe(404);
    for (const res of [asCarol, asOtherBuyer]) {
      expect(JSON.stringify(res.body)).not.toContain('Bench Grinder');
    }
  });

  it('the buyer still sees their whole order', async () => {
    const order = await sharedOrder();
    const mine = await authed(buyerOne.token).get(`${ORDERS}/${order._id}`);
    expect(mine.status).toBe(200);
    expect(mine.body.data.order.items).toHaveLength(2);
    expect(mine.body.data.order.totals.grandTotal).toBe(order.totals.grandTotal);
  });
});

/* ========================================================================== *
 * 2. Invoice tokens and logs
 * ========================================================================== */

describe('an invoice link’s token never reaches a log line', () => {
  async function invoiceLink() {
    const vendor = await sellerAccount();
    const product = await retailProduct(vendor.seller, 'Logged Lathe');
    const buyer = await registerAndLogin();
    const orderId = await placeOrder(buyer, product, { pay: true });
    await Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.SHIPPED, 'fulfillment.shippedAt': new Date() } });
    const invoices = await authed(buyer.token).get(`${ORDERS}/${orderId}/invoices`);
    const invoice = invoices.body.data.invoices[0];
    expect(invoice, JSON.stringify(invoices.body)).toBeTruthy();
    const link = await authed(buyer.token).get(`${ORDERS}/${orderId}/invoices/${invoice.id}/link`);
    expect(link.status).toBe(200);
    const token = decodeURIComponent(link.body.data.path.split('token=')[1]);
    return { path: link.body.data.path, downloadPath: link.body.data.downloadPath, token };
  }

  it('on a successful download, a refused tampered token, an unknown route and a validation failure', async () => {
    const { path, downloadPath, token } = await invoiceLink();
    const logs = captureLogs();

    const ok = await api().get(`/api/v1${path}`);
    expect(ok.status).toBe(200);
    const download = await api().get(`/api/v1${downloadPath}`);
    expect(download.status).toBe(200);
    const tampered = await api().get('/api/v1/invoices/file').query({ token: `${token.slice(0, -2)}xx` });
    expect(tampered.status).toBe(401);
    const unknown = await api().get('/api/v1/invoices/nowhere').query({ token });
    expect(unknown.status).toBe(404);
    const invalid = await api().get('/api/v1/invoices/file').query({ token: `${token}${'x'.repeat(2100)}` });
    expect(invalid.status).toBe(422);
    await flush();

    expect(logs.length, 'the access log ran').toBeGreaterThan(0);
    const everything = logs.join('\n');
    expect(everything).not.toContain(token);
    expect(everything).not.toContain(encodeURIComponent(token));
    expect(everything).not.toContain(token.slice(0, -2));
    // The requests are still recognisable in the log.
    expect(everything).toContain('/api/v1/invoices/file?token=[redacted]');

    // And the route-not-found answer the client sees does not echo it either.
    expect(JSON.stringify(unknown.body)).not.toContain(token);
  });

  it('the cleaner keeps paths and harmless parameters, and hides secret and personal ones', () => {
    expect(safeUrl('/api/v1/invoices/file?token=abc.def&download=1')).toBe('/api/v1/invoices/file?token=[redacted]&download=1');
    expect(safeUrl('/x?page=2&email=a%40b.example&phone=98&signature=s')).toBe(
      '/x?page=2&email=[redacted]&phone=[redacted]&signature=[redacted]',
    );
    expect(safeUrl('/plain/path')).toBe('/plain/path');
  });
});

/* ========================================================================== *
 * 3. Inventory
 * ========================================================================== */

describe('a competitor’s inventory', () => {
  it('is the same 404 as a product that does not exist, and writes nothing', async () => {
    const alice = await sellerAccount();
    const bob = await sellerAccount();
    // Bob's product has never been stocked: there is no inventory row yet.
    const bobProduct = await retailProduct(bob.seller, 'Bob Unstocked Vice', { stock: false });
    expect(await Inventory.countDocuments({ product: bobProduct._id })).toBe(0);

    const foreign = await authed(alice.token).get(`${INVENTORY}/${bobProduct._id}`);
    const missing = await authed(alice.token).get(`${INVENTORY}/${'a'.repeat(24)}`);

    expect(foreign.status).toBe(404);
    expect(missing.status).toBe(404);
    // Indistinguishable: same code, same message.
    expect(foreign.body.message).toBe(missing.body.message);
    expect(foreign.body.code).toBe(missing.body.code);
    expect(await Inventory.countDocuments({ product: bobProduct._id })).toBe(0);

    // The writes are refused the same way, and still create nothing.
    const adjust = await authed(alice.token).post(`${INVENTORY}/${bobProduct._id}/adjust`).send({ delta: 5, reason: 'Probe' });
    const settings = await authed(alice.token).patch(`${INVENTORY}/${bobProduct._id}/settings`).send({ lowStockThreshold: 3 });
    expect(adjust.status).toBeGreaterThanOrEqual(400);
    expect(settings.status).toBeGreaterThanOrEqual(400);
    expect([404, 422]).toContain(adjust.status);
    expect(await Inventory.countDocuments({ product: bobProduct._id })).toBe(0);
  });

  it('an existing competitor row is neither returned nor changed', async () => {
    const alice = await sellerAccount();
    const bob = await sellerAccount();
    const bobProduct = await retailProduct(bob.seller, 'Bob Stocked Vice');
    const before = (await Inventory.findOne({ product: bobProduct._id })).toObject();

    const foreign = await authed(alice.token).get(`${INVENTORY}/${bobProduct._id}`);
    expect(foreign.status).toBe(404);
    expect(JSON.stringify(foreign.body)).not.toContain('Bob Stocked Vice');
    const after = (await Inventory.findOne({ product: bobProduct._id })).toObject();
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  it('the owner still gets a record created on first access', async () => {
    const alice = await sellerAccount();
    const own = await retailProduct(alice.seller, 'Alice Unstocked Drill', { stock: false });
    const res = await authed(alice.token).get(`${INVENTORY}/${own._id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await Inventory.countDocuments({ product: own._id })).toBe(1);
  });
});

/* ========================================================================== *
 * 4. Owner-less service calls fail closed
 * ========================================================================== */

describe('an owner-scoped service called without its owner refuses', () => {
  it('payouts and payout destinations', async () => {
    const alice = await sellerAccount();
    const bob = await sellerAccount();
    const payout = await Payout.create({
      payoutNumber: `PO-SF4-${Date.now()}`,
      payeeType: 'SELLER',
      seller: bob.seller._id,
      amount: 50000,
      status: 'PAID',
      idempotencyKey: `sf4-${Date.now()}`,
      provider: 'mock',
    });
    await PayoutProfile.create({
      payeeType: 'SELLER',
      seller: bob.seller._id,
      accountHolderName: 'Bob Private Holder',
      last4: '4321',
      ifsc: 'HDFC0001234',
    });

    await expect(payoutService.getForPayee(payout._id, {})).rejects.toMatchObject({ statusCode: 404 });
    await expect(payoutService.getForPayee(payout._id, { seller: alice.seller._id })).rejects.toMatchObject({ statusCode: 404 });
    await expect(payoutService.listForPayee({})).rejects.toMatchObject({ statusCode: 403 });
    await expect(payoutService.listForPayee({ seller: null, affiliate: null })).rejects.toMatchObject({ statusCode: 403 });
    await expect(payoutProfileService.getFor({})).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      payoutProfileService.upsert({ payeeType: 'SELLER', accountHolderName: 'X', accountNumber: '123456789', ifsc: 'HDFC0001234' }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(await PayoutProfile.countDocuments({ seller: bob.seller._id })).toBe(1);

    // The owner, scoped, still works.
    expect(String((await payoutService.getForPayee(payout._id, { seller: bob.seller._id }))._id)).toBe(String(payout._id));
    expect((await payoutService.listForPayee({ seller: bob.seller._id })).total).toBe(1);
    expect((await payoutService.listForPayee({ seller: alice.seller._id })).total).toBe(0);
    expect((await payoutProfileService.getFor({ seller: bob.seller._id })).accountHolderName).toBe('Bob Private Holder');

    // Through the API too: Alice cannot read Bob's payout.
    expect((await authed(alice.token).get(`/api/v1/vendor/payouts/${payout._id}`)).status).toBe(404);
  });

  it('shipment lists', async () => {
    const alice = await sellerAccount();
    const product = await retailProduct(alice.seller, 'Shipment Saw');
    const buyer = await registerAndLogin();
    const orderId = await placeOrder(buyer, product);

    await expect(fulfillmentService.listShipments(orderId, {})).rejects.toMatchObject({ statusCode: 403 });
    await expect(fulfillmentService.listShipments(orderId)).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      fulfillmentService.listShipments(orderId, { sellerId: alice.seller._id, buyerId: buyer.user.id }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(fulfillmentService.listShipments(orderId, { sellerId: alice.seller._id })).resolves.toBeInstanceOf(Array);
  });

  it('campaign pause, resume and end', async () => {
    const alice = await sellerAccount();
    const bob = await sellerAccount();
    const product = await makeProduct({
      seller: bob.seller,
      channels: [CHANNELS.B2C, CHANNELS.B2B],
      b2c: b2cConfig({ mrp: toMinor('599.00'), retailPrice: toMinor('499.00'), offerPrice: undefined }),
      b2b: b2bConfig({ wholesalePrice: toMinor('180.00'), moq: 50, tierPrices: [] }),
    });
    product.status = PRODUCT_STATUS.PUBLISHED;
    product.publishedAt = new Date();
    await product.save();
    const created = await authed(bob.token)
      .post('/api/v1/vendor/ads/campaigns')
      .send({
        name: 'Owner-less probe',
        targetType: 'PRODUCT',
        productId: product.id,
        budget: toMinor('1000.00'),
        bidAmount: toMinor('10.00'),
        startAt: new Date(Date.now() - 86_400_000),
        endAt: new Date(Date.now() + 7 * 86_400_000),
      });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const campaignId = created.body.data.campaign.id;
    await SponsoredCampaign.updateOne({ _id: campaignId }, { $set: { status: 'ACTIVE' } });

    for (const call of [
      () => sponsorshipService.pauseCampaign(campaignId, {}),
      () => sponsorshipService.pauseCampaign(campaignId, { byType: 'SELLER' }),
      () => sponsorshipService.endCampaign(campaignId, { byType: 'SELLER' }),
      () => sponsorshipService.pauseCampaign(campaignId, { sellerId: alice.seller._id }),
      () => sponsorshipService.endCampaign(campaignId, { sellerId: alice.seller._id }),
    ]) {
      await expect(call()).rejects.toMatchObject({ statusCode: 404 });
    }
    await SponsoredCampaign.updateOne({ _id: campaignId }, { $set: { status: 'PAUSED' } });
    await expect(sponsorshipService.resumeCampaign(campaignId, {})).rejects.toMatchObject({ statusCode: 404 });
    await SponsoredCampaign.updateOne({ _id: campaignId }, { $set: { status: 'ACTIVE' } });
    expect((await SponsoredCampaign.findById(campaignId)).status).toBe('ACTIVE');

    // The owner, and the platform, still can.
    const paused = await sponsorshipService.pauseCampaign(campaignId, { sellerId: bob.seller._id, actorId: bob.user.id });
    expect(paused.status).toBe('PAUSED');
    const ended = await sponsorshipService.endCampaign(campaignId, { byType: 'SYSTEM', reason: 'SCHEDULE_ELAPSED' });
    expect(ended.status).toBe('ENDED');
  });

  it('dispute reads and evidence links', async () => {
    const id = 'a'.repeat(24);
    await expect(disputeService.signEvidence(id, { evidenceId: 'x' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(disputeService.signEvidence(id, { buyerId: id, sellerId: id, evidenceId: 'x' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(disputeService.getForSeller(id, undefined)).rejects.toMatchObject({ statusCode: 404 });
    await expect(disputeService.getForBuyer(id, null)).rejects.toMatchObject({ statusCode: 404 });
  });
});

/* ========================================================================== *
 * 5. Email and phone in logs
 * ========================================================================== */

describe('email addresses and phone numbers never reach a log line', () => {
  it('redacts them by key — nested, in arrays — and email addresses inside error messages', () => {
    const out = redact({
      email: 'priya@example.test',
      buyer: { buyerEmail: 'b@example.test', recipientPhone: '+91 98765 43210', mobile: '9876543210' },
      lines: [{ invoiceEmail: 'inv@example.test', phoneNumber: '98765' }],
      error: new Error('E11000 duplicate key: { email: "dup@example.test" }'),
      orderNumber: 'ORD-1',
    });
    const text = JSON.stringify(out);
    for (const value of ['priya@', 'b@example', '98765 43210', '9876543210', 'inv@example', '"98765"', 'dup@example']) {
      expect(text, value).not.toContain(value);
    }
    expect(out.orderNumber).toBe('ORD-1');
    expect(out.buyer.buyerEmail).toBe('[redacted]');
  });

  it('the audit trail’s secret rule is unchanged — an email change is still auditable', () => {
    expect(isSecretKey('email')).toBe(false);
    expect(isSecretKey('phone')).toBe(false);
    expect(isSecretKey('refreshToken')).toBe(true);
  });

  it('a real log line, as written to the stream, carries neither', () => {
    const written = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    logger.error('Delivery failed', {
      to: { email: 'person@example.test', phone: '+91 90000 11111' },
      attempts: [{ recipientPhone: '90000 22222' }],
    });
    const text = written.join('');
    expect(text).toContain('Delivery failed');
    expect(text).not.toContain('person@example.test');
    expect(text).not.toContain('90000 11111');
    expect(text).not.toContain('90000 22222');
  });
});
