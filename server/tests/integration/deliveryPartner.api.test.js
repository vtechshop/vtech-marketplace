import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, ORDER_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import Order from '../../src/models/Order.js';
import Shipment from '../../src/models/Shipment.js';
import Inventory from '../../src/models/Inventory.js';
import DeliveryPartnerConfig from '../../src/models/DeliveryPartnerConfig.js';
import inventoryService from '../../src/services/inventory.service.js';

/**
 * THE SELLER'S DELIVERY PARTNER
 *
 * One configuration per seller, used for every retail and wholesale order they
 * ship. These specs hold:
 *   - the seller is taken from the session, never the request;
 *   - no response ever carries a secret, and the stored form is encrypted;
 *   - "Ship Order" uses the seller's partner, on either channel;
 *   - with no partner, or a partner that refuses, nothing is shipped.
 *
 * The courier is the test-only MOCK adapter (services/shipping/providers.js):
 * no real courier integration exists, and the real partners report so.
 *
 * Orders are placed through the real retail and wholesale routes, then set to
 * READY_TO_SHIP directly: the path to that state is covered by the fulfilment
 * specs, and what is under test here is what happens from it.
 */

const VENDOR = '/api/v1/vendor/b2b';
const PARTNER = `${VENDOR}/delivery-partner`;
const RETAIL_ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const BUYER_B2B = '/api/v1/customer/b2b';

const GOOD = { provider: 'MOCK', credentials: { apiKey: 'valid-key' } };

/* -------------------------------------------------------------------------- */

async function sellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function stocked(product, units = 5000) {
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': units, 'buckets.ALL.available': units } },
  );
}

async function publish(product) {
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  await stocked(product);
  return product;
}

async function readyToShip(orderId) {
  await Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.READY_TO_SHIP } });
}

async function retailOrder(seller) {
  const product = await publish(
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
    .post(RETAIL_ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  const orderId = placed.body.data.order.id;
  await readyToShip(orderId);
  return orderId;
}

async function wholesaleOrder(supplier) {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  const product = await publish(
    await makeProduct({
      seller: supplier.seller,
      channels: [CHANNELS.B2B],
      b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, tierPrices: [] }),
    }),
  );

  const rfq = await authed(account.token)
    .post(`${BUYER_B2B}/rfqs`)
    .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 50 }] });
  const quotation = await authed(supplier.token)
    .post(`${VENDOR}/rfqs/${rfq.body.data.rfq.id}/quotations`)
    .send({
      lines: [{ productId: product.id, quantity: 50, unitPrice: toMinor('92.00') }],
      terms: { deliveryDays: 14, paymentTerms: '30 days net' },
      submit: true,
    });
  const accepted = await authed(account.token)
    .post(`${BUYER_B2B}/quotations/${quotation.body.data.quotation.id}/accept`)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);

  const orderId = accepted.body.data.orderId;
  await readyToShip(orderId);
  return orderId;
}

async function connectedSeller(credentials = GOOD.credentials) {
  const seller = await sellerAccount();
  const saved = await authed(seller.token).put(PARTNER).send({ provider: 'MOCK', credentials });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const tested = await authed(seller.token).post(`${PARTNER}/test`).send({});
  expect(tested.body.data.connected).toBe(true);
  return seller;
}

const book = (token, orderId, key = 'book-key-0001') =>
  authed(token).post(`${VENDOR}/orders/${orderId}/shipments/book`).send({ idempotencyKey: key });

/* ========================================================================== *
 * Configuration
 * ========================================================================== */

describe('the seller configures one delivery partner', () => {
  it('lists the partners and shows nothing configured at first', async () => {
    const seller = await sellerAccount();

    const res = await authed(seller.token).get(PARTNER);

    expect(res.status).toBe(200);
    expect(res.body.data.config).toBeNull();
    const codes = res.body.data.providers.map((provider) => provider.code);
    expect(codes).toEqual(expect.arrayContaining(['SHIPROCKET', 'DELHIVERY', 'BLUEDART', 'DHL', 'OTHER']));
    // Shiprocket is the one live integration; the others say plainly they are not built.
    for (const provider of res.body.data.providers.filter((p) => !['MOCK', 'SHIPROCKET'].includes(p.code))) {
      expect(provider.available, provider.code).toBe(false);
    }
    expect(res.body.data.providers.find((p) => p.code === 'SHIPROCKET').available).toBe(true);
  });

  it('saves a partner: NOT_CONNECTED until tested, with the secret encrypted and never returned', async () => {
    const seller = await sellerAccount();

    const res = await authed(seller.token)
      .put(PARTNER)
      .send({ provider: 'DELHIVERY', credentials: { apiToken: 'S3cret-Pass!', pickupLocation: 'Main Store' } });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.config).toMatchObject({
      provider: 'DELHIVERY',
      providerLabel: 'Delhivery',
      settings: { pickupLocation: 'Main Store' },
      secretsSet: ['apiToken'],
      status: 'NOT_CONNECTED',
    });
    expect(JSON.stringify(res.body)).not.toContain('S3cret-Pass!');

    const read = await authed(seller.token).get(PARTNER);
    expect(JSON.stringify(read.body)).not.toContain('S3cret-Pass!');
    expect(read.body.data.config.provider).toBe('DELHIVERY');

    const stored = await DeliveryPartnerConfig.findOne({ seller: seller.seller._id }).select('+sealed').lean();
    expect(stored.sealed.data).toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain('S3cret-Pass!');
  });

  it('refuses missing credentials and an unknown partner, saving nothing', async () => {
    const seller = await sellerAccount();

    const missing = await authed(seller.token)
      .put(PARTNER)
      .send({ provider: 'DELHIVERY', credentials: { pickupLocation: 'Main Store' } });
    expect(missing.status).toBe(422);
    expect(missing.body.errors.map((error) => error.field)).toContain('body.credentials.apiToken');

    const unknown = await authed(seller.token).put(PARTNER).send({ provider: 'NOPE', credentials: {} });
    expect(unknown.status).toBe(422);

    expect(await DeliveryPartnerConfig.countDocuments({ seller: seller.seller._id })).toBe(0);
  });

  it('can be changed later, keeping a blank secret for the same partner', async () => {
    const seller = await sellerAccount();
    await authed(seller.token)
      .put(PARTNER)
      .send({ provider: 'DELHIVERY', credentials: { apiToken: 'tok-1234567890', pickupLocation: 'Main' } });

    const edited = await authed(seller.token)
      .put(PARTNER)
      .send({ provider: 'DELHIVERY', credentials: { apiToken: '', pickupLocation: 'Warehouse 2' } });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.data.config.settings.pickupLocation).toBe('Warehouse 2');
    expect(edited.body.data.config.secretsSet).toEqual(['apiToken']);

    // Switching partner does not carry another courier's secret across.
    const switched = await authed(seller.token)
      .put(PARTNER)
      .send({ provider: 'SHIPROCKET', credentials: { email: 'a@b.co', password: '' } });
    expect(switched.status).toBe(422);

    const moved = await authed(seller.token).put(PARTNER).send(GOOD);
    expect(moved.body.data.config.provider).toBe('MOCK');
    expect(await DeliveryPartnerConfig.countDocuments({ seller: seller.seller._id })).toBe(1);
  });

  it('is the signed-in seller’s own: another seller sees and changes only theirs', async () => {
    const first = await sellerAccount();
    const second = await sellerAccount();
    await authed(first.token)
      .put(PARTNER)
      .send({ provider: 'DELHIVERY', credentials: { apiToken: 'first-token-123', pickupLocation: 'first@example.com' } });

    const othersView = await authed(second.token).get(PARTNER);
    expect(othersView.body.data.config).toBeNull();
    expect(JSON.stringify(othersView.body)).not.toContain('first@example.com');

    // A seller id in the body is ignored: the seller comes from the session.
    await authed(second.token)
      .put(PARTNER)
      .send({ ...GOOD, seller: String(first.seller._id), sellerId: String(first.seller._id) });

    const firstConfig = await DeliveryPartnerConfig.findOne({ seller: first.seller._id });
    expect(firstConfig.provider).toBe('DELHIVERY');
    expect((await DeliveryPartnerConfig.findOne({ seller: second.seller._id })).provider).toBe('MOCK');
  });

  it('is closed to a signed-out visitor and to a customer', async () => {
    expect((await api().get(PARTNER)).status).toBe(401);
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });
    expect([401, 403]).toContain((await authed(customer.token).get(PARTNER)).status);
  });
});

describe('testing the connection', () => {
  it('connects with working credentials', async () => {
    const seller = await sellerAccount();
    await authed(seller.token).put(PARTNER).send(GOOD);

    const res = await authed(seller.token).post(`${PARTNER}/test`).send({});

    expect(res.status).toBe(200);
    expect(res.body.data.connected).toBe(true);
    expect(res.body.data.config.status).toBe('CONNECTED');
    expect(res.body.data.config.lastTestedAt).toBeTruthy();
  });

  it('fails with rejected credentials, and says so', async () => {
    const seller = await sellerAccount();
    await authed(seller.token).put(PARTNER).send({ provider: 'MOCK', credentials: { apiKey: 'wrong' } });

    const res = await authed(seller.token).post(`${PARTNER}/test`).send({});

    expect(res.body.data.connected).toBe(false);
    expect(res.body.data.config.status).toBe('FAILED');
    expect(res.body.data.config.lastTestMessage).toMatch(/rejected/i);
    expect(JSON.stringify(res.body)).not.toContain('wrong');
  });

  it('a real partner without a built integration reports that plainly, never "connected"', async () => {
    const seller = await sellerAccount();
    await authed(seller.token)
      .put(PARTNER)
      .send({ provider: 'BLUEDART', credentials: { loginId: 'ops', licenseKey: 'pass-123', customerCode: 'C1' } });

    const res = await authed(seller.token).post(`${PARTNER}/test`).send({});

    expect(res.body.data.connected).toBe(false);
    expect(res.body.data.config.status).toBe('FAILED');
    expect(res.body.data.config.lastTestMessage).toMatch(/not available yet/i);
  });

  it('with no partner saved, asks for one', async () => {
    const seller = await sellerAccount();
    const res = await authed(seller.token).post(`${PARTNER}/test`).send({});
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Please add a delivery partner before creating a shipment.');
  });
});

/* ========================================================================== *
 * Shipping through the partner
 * ========================================================================== */

describe('Ship Order uses the seller’s delivery partner', () => {
  it('a READY_TO_SHIP retail order is booked, gets the AWB, and moves to SHIPPED', async () => {
    const seller = await connectedSeller();
    const orderId = await retailOrder(seller.seller);

    const res = await book(seller.token, orderId);

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const shipment = await Shipment.findOne({ order: orderId });
    expect(shipment.deliveryPartner.provider).toBe('MOCK');
    expect(shipment.deliveryPartner.providerShipmentId).toMatch(/^MOCK-/);
    expect(shipment.trackingReference).toMatch(/^AWB/);
    expect(shipment.carrier).toBe('Test courier');
    expect(shipment.dispatchedAt).toBeTruthy();
    expect(res.body.data.shipment.deliveryPartner.provider).toBe('MOCK');

    const order = await Order.findById(orderId);
    expect(order.channel).toBe(CHANNELS.B2C);
    expect(order.status).toBe(ORDER_STATUS.SHIPPED);
    expect(order.fulfillment.shippedAt).toBeTruthy();
    expect(order.fulfillment.shipmentCount).toBe(1);
  });

  it('the same partner ships a wholesale order', async () => {
    const seller = await connectedSeller();
    const orderId = await wholesaleOrder(seller);

    const res = await book(seller.token, orderId);

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const order = await Order.findById(orderId);
    expect(order.channel).toBe(CHANNELS.B2B);
    expect(order.status).toBe(ORDER_STATUS.SHIPPED);
    const shipment = await Shipment.findOne({ order: orderId });
    expect(shipment.deliveryPartner.provider).toBe('MOCK');
    expect(shipment.lines[0].quantity).toBe(50);
  });

  it('a repeated request with the same key books once', async () => {
    const seller = await connectedSeller();
    const orderId = await retailOrder(seller.seller);

    const first = await book(seller.token, orderId);
    const again = await book(seller.token, orderId);

    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body.data.shipment.id).toBe(first.body.data.shipment.id);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(1);
  });

  it('with no partner configured, refuses with the message, and ships nothing', async () => {
    const seller = await sellerAccount();
    const orderId = await retailOrder(seller.seller);

    const res = await book(seller.token, orderId);

    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Please add a delivery partner before creating a shipment.');
    expect(await Shipment.countDocuments({ order: orderId })).toBe(0);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.READY_TO_SHIP);
  });

  it('refuses a saved partner that was never tested, or failed its test', async () => {
    const seller = await sellerAccount();
    await authed(seller.token).put(PARTNER).send(GOOD);
    const orderId = await retailOrder(seller.seller);

    const res = await book(seller.token, orderId);

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/test the connection/i);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(0);
  });

  it('refuses a partner whose integration is not built, without pretending', async () => {
    const seller = await sellerAccount();
    await authed(seller.token)
      .put(PARTNER)
      .send({ provider: 'DELHIVERY', credentials: { apiToken: 'tok-1234567890', pickupLocation: 'Main' } });
    const orderId = await retailOrder(seller.seller);

    const res = await book(seller.token, orderId);

    expect(res.status).toBe(503);
    expect(res.body.message).toMatch(/Delhivery integration is not available yet/);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(0);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.READY_TO_SHIP);
  });

  it('when the partner refuses the booking, the order is NOT shipped and nothing is recorded', async () => {
    const seller = await connectedSeller({ apiKey: 'fail-booking' });
    const orderId = await retailOrder(seller.seller);
    const before = await Order.findById(orderId).lean();

    const res = await book(seller.token, orderId);

    expect(res.status).toBe(502);
    expect(res.body.message).toMatch(/could not book/i);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(0);
    const after = await Order.findById(orderId).lean();
    expect(after.status).toBe(ORDER_STATUS.READY_TO_SHIP);
    expect(after.fulfillment?.shipmentCount ?? 0).toBe(before.fulfillment?.shipmentCount ?? 0);
    expect(after.statusHistory.length).toBe(before.statusHistory.length);
  });

  it('only from READY_TO_SHIP', async () => {
    const seller = await connectedSeller();
    const orderId = await retailOrder(seller.seller);
    await Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.PROCESSING } });

    const res = await book(seller.token, orderId);

    expect(res.status).toBe(409);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(0);
  });

  it('another seller cannot book someone else’s order with their own partner', async () => {
    const owner = await sellerAccount();
    const intruder = await connectedSeller();
    const orderId = await retailOrder(owner.seller);

    const res = await book(intruder.token, orderId);

    expect(res.status).toBe(404);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(0);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.READY_TO_SHIP);
  });
});
