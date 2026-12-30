import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import { createFakeShiprocket } from '../helpers/fakeShiprocket.js';
import { CHANNELS, PRODUCT_STATUS, ORDER_STATUS, PAYMENT_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import Order from '../../src/models/Order.js';
import Shipment from '../../src/models/Shipment.js';
import User from '../../src/models/User.js';
import Inventory from '../../src/models/Inventory.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import DeliveryPartnerConfig from '../../src/models/DeliveryPartnerConfig.js';
import inventoryService from '../../src/services/inventory.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { getPartner } from '../../src/services/shipping/providers.js';

/**
 * SHIPROCKET, END TO END THROUGH THE API
 *
 * The real adapter and the real booking flow, with Shiprocket itself replaced
 * by a fake that answers in the documented shapes (tests/helpers/fakeShiprocket.js).
 * No live Shiprocket account is used: that needs a seller's real API user.
 *
 * Orders come through the real retail and wholesale routes and are then set
 * to READY_TO_SHIP directly; the path to that state is covered elsewhere.
 */

const VENDOR = '/api/v1/vendor/b2b';
const PARTNER = `${VENDOR}/delivery-partner`;
const ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const BUYER_B2B = '/api/v1/customer/b2b';

let fake;
let output;
const realFetch = globalThis.fetch;

beforeEach(() => {
  fake = createFakeShiprocket({ passthrough: realFetch });
  vi.spyOn(globalThis, 'fetch').mockImplementation(fake.fetchImpl);
  getPartner('SHIPROCKET').clearTokens();

  // Everything written to the console or the process streams, to prove no secret is logged.
  output = [];
  const capture = (stream) => {
    const original = stream.write.bind(stream);
    vi.spyOn(stream, 'write').mockImplementation((chunk, ...rest) => {
      output.push(String(chunk));
      return original(chunk, ...rest);
    });
  };
  capture(process.stdout);
  capture(process.stderr);
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    const original = console[level].bind(console);
    vi.spyOn(console, level).mockImplementation((...args) => {
      output.push(args.map(String).join(' '));
      return original(...args);
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const SHIPROCKET = () => ({
  provider: 'SHIPROCKET',
  credentials: {
    email: fake.credentials.email,
    password: fake.credentials.password,
    pickupLocation: 'Warehouse A',
    lengthCm: '20',
    breadthCm: '15',
    heightCm: '10',
    weightKg: '1.5',
  },
});

/* -------------------------------------------------------------------------- */

async function sellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function stocked(product) {
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': 5000, 'buckets.ALL.available': 5000 } },
  );
  return product;
}

async function retailOrder(seller, { cod = false } = {}) {
  const product = await stocked(
    await makeProduct({
      seller,
      channels: [CHANNELS.B2C],
      b2c: b2cConfig({ mrp: toMinor('1000.00'), retailPrice: toMinor('800.00') }),
    }),
  );
  const shopper = await registerAndLogin({ role: ROLES.CUSTOMER });
  const address = await authed(shopper.token).post(ADDRESSES).send(addressInput());
  await authed(shopper.token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });
  const placed = await authed(shopper.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  const orderId = placed.body.data.order.id;
  if (cod) {
    const chosen = await authed(shopper.token).post(`${ORDERS}/${orderId}/cod`);
    expect(chosen.status, JSON.stringify(chosen.body)).toBe(200);
  }
  await Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.READY_TO_SHIP } });
  return { orderId, shopper };
}

async function wholesaleOrder(supplier) {
  const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(buyer.token).post(ADDRESSES).send(addressInput());
  const product = await stocked(
    await makeProduct({
      seller: supplier.seller,
      channels: [CHANNELS.B2B],
      b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, tierPrices: [] }),
    }),
  );
  const rfq = await authed(buyer.token)
    .post(`${BUYER_B2B}/rfqs`)
    .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 40 }] });
  const quotation = await authed(supplier.token)
    .post(`${VENDOR}/rfqs/${rfq.body.data.rfq.id}/quotations`)
    .send({
      lines: [{ productId: product.id, quantity: 40, unitPrice: toMinor('92.00') }],
      terms: { deliveryDays: 14, paymentTerms: '30 days net' },
      submit: true,
    });
  const accepted = await authed(buyer.token)
    .post(`${BUYER_B2B}/quotations/${quotation.body.data.quotation.id}/accept`)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  const orderId = accepted.body.data.orderId;
  await Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.READY_TO_SHIP } });
  return { orderId };
}

async function connectedShiprocketSeller() {
  const seller = await sellerAccount();
  const saved = await authed(seller.token).put(PARTNER).send(SHIPROCKET());
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const tested = await authed(seller.token).post(`${PARTNER}/test`).send({});
  expect(tested.body.data.connected, JSON.stringify(tested.body)).toBe(true);
  return seller;
}

const book = (token, orderId, key = 'book-key-0001', extra = {}) =>
  authed(token).post(`${VENDOR}/orders/${orderId}/shipments/book`).send({ idempotencyKey: key, ...extra });

const callsTo = (path) => fake.state.calls.filter((call) => call.path.split('?')[0] === path);

function expectNoSecretIn(text) {
  expect(text).not.toContain(fake.credentials.password);
  expect(text).not.toMatch(/jwt-token-\d+/);
  expect(text).not.toMatch(/Bearer\s+jwt/);
}

/* ========================================================================== *
 * Configuration
 * ========================================================================== */

describe('configuring Shiprocket', () => {
  it('saves the API user, pickup location and package defaults; the password is encrypted and never returned', async () => {
    const seller = await sellerAccount();

    const res = await authed(seller.token).put(PARTNER).send(SHIPROCKET());

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.config).toMatchObject({
      provider: 'SHIPROCKET',
      providerLabel: 'Shiprocket',
      status: 'NOT_CONNECTED',
      secretsSet: ['password'],
      settings: {
        email: fake.credentials.email,
        pickupLocation: 'Warehouse A',
        lengthCm: '20',
        breadthCm: '15',
        heightCm: '10',
        weightKg: '1.5',
      },
    });
    expectNoSecretIn(JSON.stringify(res.body));
    expectNoSecretIn(JSON.stringify((await authed(seller.token).get(PARTNER)).body));

    const stored = await DeliveryPartnerConfig.findOne({ seller: seller.seller._id }).select('+sealed').lean();
    expect(stored.sealed.data).toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain(fake.credentials.password);
    // Saving does not call Shiprocket.
    expect(fake.state.calls).toHaveLength(0);
  });

  it('refuses sizes below Shiprocket’s documented minimums and a malformed email', async () => {
    const seller = await sellerAccount();
    const body = SHIPROCKET();
    body.credentials.lengthCm = '0.2';
    body.credentials.email = 'not-an-email';

    const res = await authed(seller.token).put(PARTNER).send(body);

    expect(res.status).toBe(422);
    const fields = res.body.errors.map((error) => error.field);
    expect(fields).toEqual(expect.arrayContaining(['body.credentials.lengthCm', 'body.credentials.email']));
  });

  it('is the seller’s own: another seller cannot read it or connect with it', async () => {
    const owner = await sellerAccount();
    const other = await sellerAccount();
    await authed(owner.token).put(PARTNER).send(SHIPROCKET());

    const otherView = await authed(other.token).get(PARTNER);
    expect(otherView.body.data.config).toBeNull();
    expect(JSON.stringify(otherView.body)).not.toContain(fake.credentials.email);

    const otherTest = await authed(other.token).post(`${PARTNER}/test`).send({});
    expect(otherTest.status).toBe(409);
    expect(callsTo('auth/login')).toHaveLength(0);
  });
});

describe('Test connection performs a real Shiprocket login', () => {
  it('connects, and records the account’s pickup locations', async () => {
    const seller = await sellerAccount();
    await authed(seller.token).put(PARTNER).send(SHIPROCKET());

    const res = await authed(seller.token).post(`${PARTNER}/test`).send({});

    expect(res.body.data.connected).toBe(true);
    expect(res.body.data.config.status).toBe('CONNECTED');
    expect(res.body.data.config.availablePickupLocations).toEqual(['Warehouse A']);
    expect(callsTo('auth/login')[0].body).toEqual({
      email: fake.credentials.email,
      password: fake.credentials.password,
    });
    expectNoSecretIn(JSON.stringify(res.body));
  });

  it('fails safely on a wrong password', async () => {
    const seller = await sellerAccount();
    const body = SHIPROCKET();
    body.credentials.password = 'Not-The-Password-7';
    await authed(seller.token).put(PARTNER).send(body);

    const res = await authed(seller.token).post(`${PARTNER}/test`).send({});

    expect(res.body.data.connected).toBe(false);
    expect(res.body.data.config.status).toBe('FAILED');
    expect(res.body.data.config.lastTestMessage).toMatch(/Invalid email and password/);
    expect(JSON.stringify(res.body)).not.toContain('Not-The-Password-7');
    expect(output.join('\n')).not.toContain('Not-The-Password-7');
  });

  it('fails when the pickup location is not in the Shiprocket account', async () => {
    const seller = await sellerAccount();
    const body = SHIPROCKET();
    body.credentials.pickupLocation = 'Godown 9';
    await authed(seller.token).put(PARTNER).send(body);

    const res = await authed(seller.token).post(`${PARTNER}/test`).send({});

    expect(res.body.data.config.status).toBe('FAILED');
    expect(res.body.data.config.lastTestMessage).toMatch(/"Godown 9" is not in your account.*Warehouse A/);
  });
});

/* ========================================================================== *
 * Booking
 * ========================================================================== */

describe('Ship Order via Shiprocket', () => {
  it('a retail order: sends the order, customer, address, items and parcel; stores the ids and AWB; moves to SHIPPED', async () => {
    const seller = await connectedShiprocketSeller();
    const { orderId } = await retailOrder(seller.seller);
    const order = await Order.findById(orderId);

    const res = await book(seller.token, orderId);

    expect(res.status, JSON.stringify(res.body)).toBe(201);

    const [created] = callsTo('orders/create/adhoc');
    const address = order.shippingAddress;
    const line = order.items[0];
    expect(created.body).toMatchObject({
      order_id: `${order.orderNumber}-1`,
      pickup_location: 'Warehouse A',
      billing_address: address.line1,
      billing_city: address.city,
      billing_pincode: address.pincode,
      billing_state: address.state,
      billing_phone: expect.stringMatching(/^[6-9]\d{9}$/),
      shipping_is_billing: true,
      payment_method: 'Prepaid',
      length: 20,
      breadth: 15,
      height: 10,
      weight: 1.5,
    });
    expect(created.body.order_items).toEqual([
      {
        name: line.name,
        sku: line.sku,
        units: 2,
        selling_price: line.lineTotal / 2 / 100,
        tax: line.taxRateBasisPoints / 100,
      },
    ]);
    expect(created.body.sub_total).toBe(line.lineTotal / 100);
    // The buyer's email is not sent to the seller's Shiprocket account.
    const buyer = await User.findById(order.user);
    expect(created.body.billing_email).not.toBe(buyer.email);

    const shipment = await Shipment.findOne({ order: orderId });
    expect(shipment.deliveryPartner).toMatchObject({
      provider: 'SHIPROCKET',
      providerShipmentId: '800001',
      providerOrderId: '900001',
      courierName: 'Xpressbees 1kg',
    });
    expect(shipment.trackingReference).toBe('SRAWB800001');
    expect(shipment.carrier).toBe('Xpressbees 1kg (via Shiprocket)');
    expect(shipment.weightGrams).toBe(1500);

    const after = await Order.findById(orderId);
    expect(after.status).toBe(ORDER_STATUS.SHIPPED);
    expect(after.fulfillment.shippedAt).toBeTruthy();

    // What the browser gets: ids and AWB, nothing secret.
    expect(res.body.data.shipment.trackingReference).toBe('SRAWB800001');
    expect(res.body.data.shipment.deliveryPartner.providerShipmentId).toBe('800001');
    expectNoSecretIn(JSON.stringify(res.body));
    expectNoSecretIn(output.join('\n'));
  });

  it('a wholesale order books through the same Shiprocket account', async () => {
    const seller = await connectedShiprocketSeller();
    const { orderId } = await wholesaleOrder(seller);

    const res = await book(seller.token, orderId);

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(callsTo('orders/create/adhoc')[0].body.order_items[0].units).toBe(40);
    const after = await Order.findById(orderId);
    expect(after.channel).toBe(CHANNELS.B2B);
    expect(after.status).toBe(ORDER_STATUS.SHIPPED);
    expect((await Shipment.findOne({ order: orderId })).trackingReference).toMatch(/^SRAWB/);
  });

  it('per-shipment package sizes override the saved defaults', async () => {
    const seller = await connectedShiprocketSeller();
    const { orderId } = await retailOrder(seller.seller);

    await book(seller.token, orderId, 'book-key-0001', {
      package: { lengthCm: 40, breadthCm: 30, heightCm: 25, weightKg: 4 },
    });

    expect(callsTo('orders/create/adhoc')[0].body).toMatchObject({ length: 40, breadth: 30, height: 25, weight: 4 });
  });

  it('when Shiprocket refuses the AWB, the order stays READY_TO_SHIP, nothing is recorded, and a retry books once', async () => {
    const seller = await connectedShiprocketSeller();
    const { orderId } = await retailOrder(seller.seller);
    fake.state.fail.awb = {
      once: true,
      status: 400,
      body: { message: 'Insufficient balance in your wallet', status_code: 400 },
    };

    const failed = await book(seller.token, orderId, 'book-key-0001');

    expect(failed.status).toBe(502);
    expect(failed.body.message).toMatch(/Insufficient balance in your wallet/);
    expect(failed.body.message).toMatch(/has not been shipped/);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(0);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.READY_TO_SHIP);

    // Retry (the page keeps the same key until it succeeds).
    const retried = await book(seller.token, orderId, 'book-key-0001');

    expect(retried.status, JSON.stringify(retried.body)).toBe(201);
    expect(callsTo('orders/create/adhoc')).toHaveLength(1);
    expect(fake.state.orders.size).toBe(1);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(1);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.SHIPPED);
  });

  it('when Shiprocket rejects the order itself, nothing is shipped and its reason is shown', async () => {
    const seller = await connectedShiprocketSeller();
    const { orderId } = await retailOrder(seller.seller);
    fake.state.fail.create = {
      status: 422,
      body: { message: 'Oops! Invalid Data.', errors: { billing_pincode: ['Pincode is not serviceable.'] } },
    };

    const res = await book(seller.token, orderId);

    expect(res.status).toBe(502);
    expect(res.body.message).toMatch(/billing_pincode: Pincode is not serviceable/);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(0);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.READY_TO_SHIP);
  });

  it('Shiprocket unreachable: the order is not shipped', async () => {
    const seller = await connectedShiprocketSeller();
    const { orderId } = await retailOrder(seller.seller);
    fake.state.fail.network = true;

    const res = await book(seller.token, orderId);

    expect(res.status).toBe(502);
    expect(res.body.message).toMatch(/could not be reached/);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.READY_TO_SHIP);
  });

  it('the same request twice creates one Shiprocket order and one shipment', async () => {
    const seller = await connectedShiprocketSeller();
    const { orderId } = await retailOrder(seller.seller);

    const first = await book(seller.token, orderId, 'book-key-0001');
    const again = await book(seller.token, orderId, 'book-key-0001');

    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body.data.shipment.id).toBe(first.body.data.shipment.id);
    expect(callsTo('orders/create/adhoc')).toHaveLength(1);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(1);
  });

  it('without a connected Shiprocket, refuses and calls nothing', async () => {
    const seller = await sellerAccount();
    await authed(seller.token).put(PARTNER).send(SHIPROCKET()); // saved, never tested
    const { orderId } = await retailOrder(seller.seller);

    const res = await book(seller.token, orderId);

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Test the connection to Shiprocket/);
    expect(callsTo('orders/create/adhoc')).toHaveLength(0);
  });
});

describe('the rest of the order flow is unchanged', () => {
  it('a COD order is booked as COD, then delivered, collected and settled exactly as before', async () => {
    platformSettingsService.invalidate();
    const admin = await registerAndLogin({ role: ROLES.CUSTOMER });
    await User.updateOne({ _id: admin.user.id }, { $set: { roles: [ROLES.ADMIN] } });
    const adminLogin = await api().post('/api/v1/auth/login').send({ email: admin.email, password: admin.password });
    const adminToken = adminLogin.body.data.accessToken;
    const enabled = await authed(adminToken)
      .patch('/api/v1/admin/settings')
      .send({ cod: { enabled: true, maxOrderAmount: null } });
    expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);

    const seller = await connectedShiprocketSeller();
    const { orderId } = await retailOrder(seller.seller, { cod: true });
    expect((await Order.findById(orderId)).payment.method).toBe('COD');

    const booked = await book(seller.token, orderId);
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);
    expect(callsTo('orders/create/adhoc')[0].body.payment_method).toBe('COD');

    const shipped = await Order.findById(orderId);
    expect(shipped.status).toBe(ORDER_STATUS.SHIPPED);
    // Booking does not touch payment: the cash is still to be collected.
    expect(shipped.paymentStatus).not.toBe(PAYMENT_STATUS.VERIFIED);

    const delivered = await authed(seller.token).post(`${VENDOR}/orders/${orderId}/confirm-delivery`).send({});
    expect(delivered.status, JSON.stringify(delivered.body)).toBe(200);
    const collected = await authed(seller.token).post(`${VENDOR}/orders/${orderId}/cod/collect`).send({});
    expect(collected.status, JSON.stringify(collected.body)).toBe(200);

    const after = await Order.findById(orderId);
    expect(after.status).toBe(ORDER_STATUS.DELIVERED);
    expect(after.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    // The existing settlement ran: the seller kept the cash and, with no
    // product commission and no affiliate, owes nothing — so it wrote nothing.
    const ledger = await SettlementLedgerEntry.find({ order: orderId }).lean();
    expect(ledger.map((entry) => entry.type)).not.toContain('PLATFORM_FEE');
    expect(ledger).toHaveLength(0);
  });
});
