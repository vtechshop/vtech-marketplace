import { describe, it, expect } from 'vitest';
import { authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  ORDER_STATUS,
  PAYMENT_STATUS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import Order from '../../src/models/Order.js';
import Shipment from '../../src/models/Shipment.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
import { asLegacySharedOrder } from '../helpers/legacySharedOrder.js';
import { signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';

/**
 * A1 — A SHARED ORDER IS NOT ONE SELLER'S TO DRIVE.
 *
 * `Order.sellers` is an array, and a retail basket spanning two vendors makes
 * ONE order carrying both. The seller scoping query matches on MEMBERSHIP, so
 * on such an order it matched the whole document for either vendor: each could
 * read the other's unit prices, overwrite the shared fulfilment note, ship the
 * other's goods, cancel-and-fully-refund the other's sale, and mark the order
 * DELIVERED — which is what starts the other seller's settlement clock.
 *
 * Every existing isolation test uses DISJOINT orders, so all of them passed
 * throughout. The shared fixture below therefore asserts the premise itself:
 * that the order really does carry two sellers.
 *
 * Checkout no longer creates such an order — a cart spanning two sellers is
 * refused (singleSellerCheckout.api.test.js). The fixture therefore recreates
 * one placed before that rule, which is what these protections still guard.
 *
 * Assertions read the DATABASE after the fact, because a handler that answers
 * 409 while still writing is exactly the failure being tested for.
 */

const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const VENDOR_ORDERS = '/api/v1/vendor/b2b/orders';

/* ========================================================================== *
 * Fixtures — every one of them drives the real routes
 * ========================================================================== */

async function vendorAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function retailProduct(seller, { stock = 100, ...overrides } = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig(overrides),
  });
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

  return paymentId;
}

async function checkout(customer, products) {
  const address = await authed(customer.token).post(ADDRESSES).send(addressInput());

  for (const product of products) {
    await authed(customer.token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });
  }

  const placed = await authed(customer.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });

  if (placed.status !== 201) {
    throw new Error(`checkout failed: ${placed.status} ${JSON.stringify(placed.body)}`);
  }

  const orderId = placed.body.data.order.id;
  const paymentId = await payFor(customer.token, orderId);
  return { orderId, paymentId };
}

/** One vendor, one order. The ordinary case, which must keep working. */
async function soleSellerOrder() {
  const vendor = await vendorAccount();
  const product = await retailProduct(vendor.seller);
  const customer = await registerAndLogin();
  const { orderId } = await checkout(customer, [product]);

  const order = await Order.findById(orderId);
  expect(order.sellers).toHaveLength(1);

  return { vendor, customer, product, orderId };
}

/** Two vendors, ONE basket, ONE order carrying both. */
async function sharedOrder() {
  const alice = await vendorAccount();
  const bob = await vendorAccount();
  const aliceProduct = await retailProduct(alice.seller);
  const bobProduct = await retailProduct(bob.seller);
  const customer = await registerAndLogin();

  /**
   * A SHARED ORDER IS NOW ONE PLACED BEFORE THE ONE-SELLER RULE.
   *
   * Checkout refuses a cart spanning two sellers (domain/singleSellerOrder.js,
   * proven in singleSellerCheckout.api.test.js), and a shared order cannot be
   * paid for either. But orders written before that rule may still exist, and
   * every protection below is for them. So the fixture builds one the way the
   * old checkout did: Alice's order placed and paid through the real routes,
   * then rewritten as the combined basket (tests/helpers/legacySharedOrder.js).
   */
  const { orderId, paymentId } = await checkout(customer, [aliceProduct]);
  await asLegacySharedOrder(orderId, [{ product: bobProduct, quantity: 2 }]);

  const order = await Order.findById(orderId);
  /**
   * The premise of this whole file. If checkout is ever changed to split a
   * basket into one order per seller, say so here rather than passing
   * vacuously — every assertion below would otherwise still be green while
   * testing a situation that can no longer arise.
   */
  expect(
    order.sellers.length,
    'expected ONE order carrying TWO sellers; if checkout now splits per seller, A1 is moot and this file needs revisiting',
  ).toBe(2);

  return { alice, bob, aliceProduct, bobProduct, customer, orderId, paymentId };
}

/* ========================================================================== *
 * 1. The ordinary case is untouched
 * ========================================================================== */

describe('a sole-seller order is unaffected', () => {
  it('the seller can still read it, and it still appears in their list', async () => {
    const { vendor, orderId } = await soleSellerOrder();

    const detail = await authed(vendor.token).get(`${VENDOR_ORDERS}/${orderId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.order.id).toBe(orderId);

    const list = await authed(vendor.token).get(VENDOR_ORDERS).query({ channel: CHANNELS.B2C });
    expect(list.status).toBe(200);
    expect(list.body.data.map((order) => order.id)).toContain(orderId);
  });

  it('the seller can still drive it through process, ready-to-ship and a shipment', async () => {
    const { vendor, orderId } = await soleSellerOrder();

    expect(
      (await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/process`).send({})).status,
    ).toBe(200);
    expect(
      (await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/ready-to-ship`).send({})).status,
    ).toBe(200);

    const shipment = await authed(vendor.token)
      .post(`${VENDOR_ORDERS}/${orderId}/shipments`)
      .send({ idempotencyKey: `sole-${orderId}`, carrier: 'Blue Dart', trackingReference: 'BD-1' });

    expect(shipment.status).toBe(201);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(1);
  });
});

/* ========================================================================== *
 * 2. A shared order is refused on every seller fulfilment route
 * ========================================================================== */

/**
 * WHAT CHANGED, AND WHAT DID NOT.
 *
 * These routes were once refused wholesale, because a per-seller view of a
 * shared order did not exist. It does now - `Order.toSellerJSON(sellerId)`
 * projects only the caller's lines and `createShipment` filters to them - so
 * reading and shipping are no longer refused, they are SCOPED, and the
 * assertions below check the scoping instead of the refusal.
 *
 * The ORDER-LEVEL transitions are unchanged and still refuse: each moves the
 * whole order, so on a shared order one seller would be moving another's sale.
 * That containment is the part that has no per-seller answer, and it keeps the
 * blanket 409.
 */
describe('a shared multi-seller order is refused by the seller fulfilment routes', () => {
  it('refuses every ORDER-LEVEL route with 409, naming the reason', async () => {
    const { alice, orderId } = await sharedOrder();

    const attempts = {
      process: await authed(alice.token).post(`${VENDOR_ORDERS}/${orderId}/process`).send({}),
      readyToShip: await authed(alice.token)
        .post(`${VENDOR_ORDERS}/${orderId}/ready-to-ship`)
        .send({}),
      cancel: await authed(alice.token)
        .post(`${VENDOR_ORDERS}/${orderId}/cancel`)
        .send({ reason: 'changed my mind' }),
      confirmDelivery: await authed(alice.token)
        .post(`${VENDOR_ORDERS}/${orderId}/confirm-delivery`)
        .send({}),
    };

    for (const [name, response] of Object.entries(attempts)) {
      expect(response.status, `${name} should be refused`).toBe(409);
      expect(response.body.errors?.[0]?.message, `${name} reason`).toBe('MULTI_SELLER_ORDER');
    }
  });

  it('lists the shared order, carrying only the seller own line', async () => {
    const { alice, aliceProduct, bobProduct, orderId } = await sharedOrder();

    const list = await authed(alice.token).get(VENDOR_ORDERS).query({ channel: CHANNELS.B2C });

    expect(list.status).toBe(200);

    /**
     * It APPEARS now, where it used to be hidden. Hiding it was the old
     * containment against `toCustomerJSON` leaking a competitor's prices
     * through the list; the list is rendered per seller now, so hiding the
     * order only cost Alice a sale she still has to fulfil.
     */
    const listed = list.body.data.find((order) => order.id === orderId);
    expect(listed, 'the shared order should be visible to a seller on it').toBeTruthy();
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0].name).toBe(aliceProduct.name);

    // The containment that matters, unchanged.
    const body = JSON.stringify(list.body);
    expect(body).not.toContain(bobProduct.sku);
    expect(body).not.toContain(bobProduct.name);
  });
});

/* ========================================================================== *
 * 3. No line belonging to another vendor is readable through the shared order
 * ========================================================================== */

describe('a vendor cannot read another vendor SKU or price through a shared order', () => {
  it('discloses no item, price or total through the detail response', async () => {
    const { alice, aliceProduct, bobProduct, orderId } = await sharedOrder();

    const detail = await authed(alice.token).get(`${VENDOR_ORDERS}/${orderId}`);

    /**
     * 200 where this once demanded 409. The refusal was never the promise -
     * the promise is that a competitor's goods are not in the response, and
     * that is now kept by projection rather than by refusing the read.
     */
    expect(detail.status).toBe(200);
    expect(detail.body.data.order.items).toHaveLength(1);
    expect(detail.body.data.order.items[0].name).toBe(aliceProduct.name);

    // The WHOLE response, not just one field: a competitor's SKU and name must
    // not appear anywhere in it.
    const body = JSON.stringify(detail.body);
    expect(body).not.toContain(bobProduct.sku);
    expect(body).not.toContain(bobProduct.name);
  });

  it('discloses nothing through the order list either', async () => {
    const { alice, bobProduct } = await sharedOrder();

    const list = await authed(alice.token).get(VENDOR_ORDERS).query({ channel: CHANNELS.B2C });

    const body = JSON.stringify(list.body);
    expect(body).not.toContain(bobProduct.sku);
    expect(body).not.toContain(bobProduct.name);
  });
});

/* ========================================================================== *
 * 4. Nothing is written — the refusal is real, not cosmetic
 * ========================================================================== */

describe('a vendor cannot ship, cancel or refund another vendor line', () => {
  it('creates no shipment over the other vendor goods', async () => {
    const { alice, bobProduct, orderId } = await sharedOrder();

    /**
     * Put the order into a state a shipment COULD be created from.
     *
     * Without this the order is still CONFIRMED, so `createShipment` is refused
     * by the order state machine and the test passes whether the containment
     * exists or not — proving nothing. Moving it to PROCESSING directly (the
     * seller route that would normally do it is itself now refused) makes the
     * refusal below attributable to the containment and to nothing else.
     */
    await Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.PROCESSING } });

    const attempt = await authed(alice.token)
      .post(`${VENDOR_ORDERS}/${orderId}/shipments`)
      .send({ idempotencyKey: `intruder-${orderId}`, carrier: 'X', trackingReference: 'Y' });

    /**
     * Alice may now ship - but only what is hers. The old assertion was "no
     * shipment at all", which protected Bob by stopping Alice working; the
     * protection that survives is that the consignment cannot REACH Bob's
     * line, which is what this asserts.
     */
    expect(attempt.status).toBe(201);

    const shipments = await Shipment.find({ order: orderId });
    expect(shipments).toHaveLength(1);
    expect(shipments[0].lines).toHaveLength(1);

    const order = await Order.findById(orderId);
    const aliceLine = order.items.find(
      (item) => String(item.seller) === String(alice.seller._id),
    );
    expect(String(shipments[0].lines[0].orderItem)).toBe(String(aliceLine._id));

    const body = JSON.stringify(attempt.body);
    expect(body).not.toContain(bobProduct.sku);
    expect(body).not.toContain(bobProduct.name);
  });

  it('leaves the order status and the shared fulfilment note untouched', async () => {
    const { alice, orderId } = await sharedOrder();
    const before = await Order.findById(orderId);

    await authed(alice.token).post(`${VENDOR_ORDERS}/${orderId}/process`).send({ note: 'mine now' });
    await authed(alice.token).post(`${VENDOR_ORDERS}/${orderId}/confirm-delivery`).send({});

    const after = await Order.findById(orderId);
    expect(after.status).toBe(before.status);
    expect(after.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(after.fulfillment?.sellerNote ?? null).toBe(before.fulfillment?.sellerNote ?? null);
    expect(after.fulfillment?.deliveredAt ?? null).toBeNull();
  });

  it('refunds nothing — the payment is left verified', async () => {
    const { alice, orderId, paymentId } = await sharedOrder();

    await authed(alice.token)
      .post(`${VENDOR_ORDERS}/${orderId}/cancel`)
      .send({ reason: 'not mine to cancel' });

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);

    const payment = await Payment.findById(paymentId);
    expect(payment.refundedAmount ?? 0).toBe(0);
  });
});

/* ========================================================================== *
 * 5. The buyer is unaffected — this containment is seller-side only
 * ========================================================================== */

describe('the buyer view of a shared order is unchanged', () => {
  it('the customer can still read their own multi-seller order in full', async () => {
    const { customer, orderId, aliceProduct, bobProduct } = await sharedOrder();

    const detail = await authed(customer.token).get(`${ORDERS}/${orderId}`);

    expect(detail.status).toBe(200);
    const skus = detail.body.data.order.items.map((item) => item.sku);
    // It is the customer's own basket. They bought both, so they see both.
    expect(skus).toContain(aliceProduct.sku);
    expect(skus).toContain(bobProduct.sku);
  });
});
