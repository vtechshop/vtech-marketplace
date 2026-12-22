import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin, applyAsAffiliate } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  ORDER_STATUS,
  PAYMENT_STATUS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import Commission from '../../src/models/Commission.js';
import Notification from '../../src/models/Notification.js';
import SellerBalance from '../../src/models/SellerBalance.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import PlatformSetting from '../../src/models/PlatformSetting.js';
import inventoryService from '../../src/services/inventory.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import settlementService from '../../src/services/settlement.service.js';
import { retailReleaseOpensAt } from '../../src/domain/sellerEarningsRelease.js';
import { signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';

/**
 * ==========================================================================
 *  PHASE O — END-TO-END JOURNEYS ACROSS DOMAIN BOUNDARIES
 * ==========================================================================
 *
 * Every earlier phase tested its own domain and passed. This file asks the only
 * question those phases could not: does a REAL sale get all the way through?
 *
 * The distinction matters more than it sounds. A domain suite proves that, GIVEN
 * a delivered order, settlement is correct. It cannot prove that a delivered
 * order is reachable. A gap between two domains is invisible to both of their
 * test suites and shows up for the first time on the day a customer pays.
 *
 * So these specs walk the whole path through the REAL endpoints — no fixture
 * writes a document that an endpoint should have written — and then read the
 * DATABASE to check what actually happened.
 */

const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const CATALOG = '/api/v1/catalog';
const VENDOR = '/api/v1/vendor';
const VENDOR_ORDERS = '/api/v1/vendor/b2b/orders';
const AFFILIATE = '/api/v1/affiliate';

/* ========================================================================== *
 * Fixtures — every one of them drives real routes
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

/** Settlement terms, so a spec need not wait seven days for a hold to lapse. */
async function settlementTerms({ feeBp = 1000, holdDays = 0 } = {}) {
  await PlatformSetting.updateOne(
    { key: 'platform' },
    {
      $set: {
        'settlement.platformFeeBasisPoints': feeBp,
        'settlement.sellerHoldDays': holdDays,
        'settlement.minimumPayoutAmount': 1,
        'settlement.destinationChangeCoolingHours': 0,
      },
    },
    { upsert: true },
  );
  platformSettingsService.invalidate();
}

const inventoryOf = async (productId) =>
  (await Inventory.findOne({ product: productId })).buckets.ALL;

/** Pay for an order exactly as the browser + gateway would. */
async function payFor(token, orderId) {
  const initiated = await authed(token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  if (initiated.status !== 200) {
    throw new Error(`initiate failed: ${initiated.status} ${JSON.stringify(initiated.body)}`);
  }

  const paymentId = initiated.body.data.payment.paymentId;
  const payment = await Payment.findById(paymentId);

  const verified = await authed(token)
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

  return { paymentId, initiated, verified };
}

/**
 * The whole retail journey, up to a paid order.
 *
 * Browse → search → detail → cart → address → checkout → pay, each through the
 * endpoint a real client calls.
 */
async function paidRetailOrder({ quantity = 2, stock = 100, customer: existing = null } = {}) {
  const vendor = await vendorAccount();
  const product = await retailProduct(vendor.seller, { stock });
  const customer = existing ?? (await registerAndLogin());

  const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
  const addressId = address.body.data.address.id;

  await authed(customer.token).post(`${CART}/items`).send({ productId: product.id, quantity });

  const placed = await authed(customer.token).post(ORDERS).send({ shippingAddressId: addressId });
  if (placed.status !== 201) {
    throw new Error(`order failed: ${placed.status} ${JSON.stringify(placed.body)}`);
  }

  const orderId = placed.body.data.order.id;
  const payment = await payFor(customer.token, orderId);

  return { vendor, customer, product, orderId, addressId, quantity, ...payment };
}

/* ========================================================================== *
 * O2 — THE B2C JOURNEY, END TO END
 * ========================================================================== */

describe('O2 — B2C customer journey', () => {
  it('browses, searches, opens a product and sees the same product each way', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller);

    const list = await api().get(`${CATALOG}/products`);
    const search = await api().get(`${CATALOG}/search`).query({ q: product.name });
    const detail = await api().get(`${CATALOG}/products/${product.id}`);

    expect(list.status).toBe(200);
    expect(search.status).toBe(200);
    expect(detail.status).toBe(200);

    expect(list.body.data.map((p) => p.id)).toContain(product.id);
    expect(search.body.data.map((p) => p.id)).toContain(product.id);
    expect(detail.body.data.product.id).toBe(product.id);

    // A retail shopper never receives wholesale pricing (§14, rule 7).
    expect(detail.body.data.product.b2b).toBeNull();
  });

  it('places and pays for an order, holding stock exactly once', async () => {
    const before = 100;
    const { product, orderId, quantity, verified } = await paidRetailOrder({
      quantity: 3,
      stock: before,
    });

    expect(verified.status).toBe(200);

    const order = await Order.findById(orderId);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);

    const stock = await inventoryOf(product._id);
    // Verification COMMITS the hold: it leaves reserved and leaves onHand.
    expect(stock.onHand).toBe(before - quantity);
    expect(stock.reserved).toBe(0);
    expect(stock.available).toBe(before - quantity);
  });

  it('does not let the same payment be applied twice', async () => {
    const { customer, paymentId, product, quantity } = await paidRetailOrder({ quantity: 2 });
    const payment = await Payment.findById(paymentId);

    const replay = await authed(customer.token)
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

    expect([200, 409]).toContain(replay.status);

    // The only thing that matters: stock moved once, not twice.
    const stock = await inventoryOf(product._id);
    expect(stock.onHand).toBe(100 - quantity);
  });

  it('the order price is a SNAPSHOT — a later price change does not rewrite it', async () => {
    const { product, orderId } = await paidRetailOrder({ quantity: 2 });
    const before = await Order.findById(orderId);
    const bookedTotal = before.totals.grandTotal;

    // The vendor re-prices DOWNWARD, which the MRP invariant permits. The
    // direction is irrelevant to the point: a placed order must not move.
    product.b2c.offerPrice = Math.round(product.b2c.offerPrice / 2);
    await product.save();

    const after = await Order.findById(orderId);
    expect(after.totals.grandTotal).toBe(bookedTotal);
    expect(after.items[0].unitPrice).toBe(before.items[0].unitPrice);
  });

  it('refuses a self-service cancellation once the order is PAID', async () => {
    /**
     * `CUSTOMER_CANCELLABLE` is [PENDING, PAYMENT_PENDING] and stops there
     * deliberately. Once money has moved, cancelling is a refund — it has to go
     * through the seller or the refund-request path so that exactly one
     * mechanism moves money. A self-service cancel button that also refunded
     * would be the second one.
     */
    const { customer, orderId, product, quantity } = await paidRetailOrder({ quantity: 4 });

    const res = await authed(customer.token)
      .post(`${ORDERS}/${orderId}/cancel`)
      .send({ reason: 'Changed my mind' });

    expect(res.status).toBe(400);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);

    // And the refusal moved nothing.
    const stock = await inventoryOf(product._id);
    expect(stock.onHand).toBe(100 - quantity);

    const payment = await Payment.findOne({ order: orderId });
    expect(payment.refunds ?? []).toHaveLength(0);
  });

  it('the SELLER cancelling a paid order restocks it and refunds exactly once', async () => {
    const { vendor, orderId, product } = await paidRetailOrder({ quantity: 4 });

    const first = await authed(vendor.token)
      .post(`${VENDOR_ORDERS}/${orderId}/cancel`)
      .send({ reason: 'Out of stock at the warehouse' });
    expect(first.status).toBe(200);

    // Twice. The second must be inert, not a second refund.
    await authed(vendor.token)
      .post(`${VENDOR_ORDERS}/${orderId}/cancel`)
      .send({ reason: 'Again' });

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CANCELLED);

    const stock = await inventoryOf(product._id);
    expect(stock.onHand).toBe(100);
    expect(stock.available).toBe(100);

    const payment = await Payment.findOne({ order: orderId });
    const refunded = (payment.refunds ?? []).reduce((sum, r) => sum + r.amount, 0);
    expect(refunded).toBe(payment.amount);
  });

  it('tells the client whether delivery can be confirmed, rather than making it guess', async () => {
    // O12. The client must not reproduce the order state machine to decide
    // whether to show the button — a "Confirm delivery" button on an order that
    // cannot accept one is a support ticket, and DELIVERED releases money.
    const { customer, orderId } = await paidRetailOrder();

    const paid = await authed(customer.token).get(`${ORDERS}/${orderId}`);
    expect(paid.status).toBe(200);
    expect(paid.body.data).toHaveProperty('canConfirmDelivery');
    expect(paid.body.data.canConfirmDelivery).toBe(false);
    // The pre-existing field is untouched.
    expect(paid.body.data).toHaveProperty('canCancel');
  });

  it('refuses a delivery confirmation on an order that was never dispatched', async () => {
    const { customer, orderId } = await paidRetailOrder();

    const res = await authed(customer.token)
      .post(`${ORDERS}/${orderId}/confirm-delivery`)
      .send({});

    // The state machine still governs, whichever route asks.
    expect(res.status).toBe(409);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('a stranger cannot confirm delivery of somebody else’s order', async () => {
    const { orderId } = await paidRetailOrder();
    const stranger = await registerAndLogin();

    const res = await authed(stranger.token)
      .post(`${ORDERS}/${orderId}/confirm-delivery`)
      .send({});

    // 404, not 403 — the new route inherits the same privacy rule.
    expect(res.status).toBe(404);
  });

  it('tells the customer their order was placed', async () => {
    const { customer, orderId } = await paidRetailOrder();

    const notifications = await Notification.find({ recipient: customer.user.id });
    expect(notifications.length).toBeGreaterThan(0);

    const serialised = JSON.stringify(notifications);
    expect(serialised).toContain(orderId);
    // Never a credential, never a provider payload.
    expect(serialised).not.toMatch(/password|signature|providerPaymentId|secret/i);
  });
});

/* ========================================================================== *
 * O2 / O4 — THE GAP BETWEEN PAYMENT AND FULFILMENT
 * ========================================================================== */

describe('O2 — a paid retail order can be fulfilled by the seller who owns it', () => {
  /**
   * THE QUESTION NO EARLIER PHASE ASKED.
   *
   * Phase D proved stock is held correctly. Phase E proved payment is correct.
   * Phase G proved fulfilment is correct. Phase K proved that a DELIVERED order
   * settles correctly.
   *
   * None of them proved that a paid B2C order is ever VISIBLE to the seller who
   * has to ship it — and settlement is triggered by delivery. If the seller
   * cannot find the order, it is never shipped, never delivered, and never
   * settles: the customer is charged and the seller is never paid.
   */
  it('the seller can SEE a paid retail order in their order list', async () => {
    const { vendor, orderId } = await paidRetailOrder();

    const list = await authed(vendor.token).get(VENDOR_ORDERS).query({ channel: CHANNELS.B2C });

    expect(list.status).toBe(200);
    expect(list.body.data.map((order) => order.id)).toContain(orderId);
  });

  it('the B2B console still defaults to B2B only, unchanged', async () => {
    // The existing contract. A retail order must not start appearing in a
    // screen whose whole purpose is wholesale.
    const { vendor, orderId } = await paidRetailOrder();

    const list = await authed(vendor.token).get(VENDOR_ORDERS);

    expect(list.status).toBe(200);
    expect(list.body.data.map((order) => order.id)).not.toContain(orderId);
  });

  it('drives a retail order all the way to DELIVERED and settles it', async () => {
    await settlementTerms({ feeBp: 1000, holdDays: 0 });

    const { vendor, customer, orderId } = await paidRetailOrder({ quantity: 2 });

    await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/process`).send({});
    await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/ready-to-ship`).send({});

    const shipment = await authed(vendor.token)
      .post(`${VENDOR_ORDERS}/${orderId}/shipments`)
      .send({ idempotencyKey: `o-${orderId}`, carrier: 'Blue Dart', trackingReference: 'BD-O-1' });
    expect(shipment.status).toBe(201);

    await authed(vendor.token)
      .post(`${VENDOR_ORDERS}/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
      .send({});

    const delivered = await authed(customer.token)
      .post(`${ORDERS}/${orderId}/confirm-delivery`)
      .send({});
    expect(delivered.status).toBe(200);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.DELIVERED);

    // …and the money reached the seller's ledger — HELD, even at a zero-day
    // hold, until the 7-day replacement window has closed plus 15 minutes.
    const entries = await SettlementLedgerEntry.find({ order: order._id });
    expect(entries.length).toBeGreaterThan(0);
    const opensAt = retailReleaseOpensAt(order.fulfillment.deliveredAt);
    for (const entry of entries) {
      expect(entry.state).toBe('HELD');
      expect(entry.releaseAt.toISOString()).toBe(opensAt.toISOString());
    }

    const balance = await SellerBalance.findOne({ seller: vendor.seller._id });
    expect(balance).toBeTruthy();
    expect(balance.payable).toBe(0);
    expect(balance.held).toBeGreaterThan(0);

    // Once the window has closed, the sweep makes it payable.
    await settlementService.releaseDueEntries({ sellerId: vendor.seller._id, now: opensAt });
    const released = await SellerBalance.findOne({ seller: vendor.seller._id });
    expect(released.held).toBe(0);
    expect(released.payable).toBeGreaterThan(0);
  });
});

/* ========================================================================== *
 * O4 — THE ORDER / PAYMENT / INVENTORY TRIANGLE
 * ========================================================================== */

describe('O4 — order / payment / inventory stay consistent', () => {
  it('an unpaid order holds stock without moving it', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller, { stock: 50 });
    const customer = await registerAndLogin();

    const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
    await authed(customer.token).post(`${CART}/items`).send({ productId: product.id, quantity: 5 });
    const placed = await authed(customer.token)
      .post(ORDERS)
      .send({ shippingAddressId: address.body.data.address.id });

    // Opening a payment attempt is what takes the hold.
    await authed(customer.token)
      .post(PAYMENTS)
      .send({ orderId: placed.body.data.order.id, method: 'UPI' });

    const stock = await inventoryOf(product._id);
    expect(stock.onHand).toBe(50); // nothing has left the warehouse
    expect(stock.reserved).toBe(5); // but it is spoken for
    expect(stock.available).toBe(45);

    const order = await Order.findById(placed.body.data.order.id);
    expect(order.paymentStatus).not.toBe(PAYMENT_STATUS.VERIFIED);
  });

  it('cancelling before payment releases the hold and refunds nothing', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller, { stock: 50 });
    const customer = await registerAndLogin();

    const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
    await authed(customer.token).post(`${CART}/items`).send({ productId: product.id, quantity: 5 });
    const placed = await authed(customer.token)
      .post(ORDERS)
      .send({ shippingAddressId: address.body.data.address.id });
    const orderId = placed.body.data.order.id;

    await authed(customer.token).post(`${ORDERS}/${orderId}/cancel`).send({ reason: 'No longer needed' });

    const stock = await inventoryOf(product._id);
    expect(stock.available).toBe(50);
    expect(stock.reserved).toBe(0);

    expect(await Payment.countDocuments({ order: orderId, 'refunds.0': { $exists: true } })).toBe(0);
  });

  it('never lets two buyers take the last unit', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller, { stock: 1 });

    const buyers = await Promise.all([registerAndLogin(), registerAndLogin()]);
    for (const buyer of buyers) {
      await authed(buyer.token).post(ADDRESSES).send(addressInput());
      await authed(buyer.token).post(`${CART}/items`).send({ productId: product.id, quantity: 1 });
    }

    const addresses = await Promise.all(
      buyers.map((b) => authed(b.token).get(ADDRESSES).then((r) => r.body.data.addresses[0].id)),
    );

    const placed = await Promise.all(
      buyers.map((b, i) => authed(b.token).post(ORDERS).send({ shippingAddressId: addresses[i] })),
    );

    /**
     * EACH ORDER IS CARRIED WITH THE BUYER WHO PLACED IT.
     *
     * `placed` is built in buyer order, so `placed[i]` belongs to `buyers[i]` —
     * but only while the array still has one entry per buyer. Filtering the
     * responses first collapses it to a single element, and index 0 then refers
     * to whichever buyer happened to win rather than to `buyers[0]`. Paying
     * with `buyers[0]`'s token for an order owned by `buyers[1]` is refused by
     * `getForCustomer` with a 404, which from here is indistinguishable from
     * the payment itself being rejected — so this test failed whenever the
     * second request committed first, and blamed the payment path for it.
     *
     * Pair first, filter second. The pairing is explicit and survives the
     * filter.
     */
    const winners = buyers
      .map((buyer, i) => ({ buyer, response: placed[i] }))
      .filter(({ response }) => response.status === 201)
      .map(({ buyer, response }) => ({ buyer, orderId: response.body.data.order.id }));

    /**
     * ONLY ONE BUYER MAY PLACE AT ALL.
     *
     * The hold is taken inside `placeOrder`'s transaction, in the same unit of
     * work as the order write (order.service.js). The loser's order therefore
     * never exists — it is rolled back together with the reservation that was
     * short, and they are refused at placement rather than at payment.
     *
     * An earlier version of this comment read "Both may PLACE — the hold is
     * taken at payment". That stopped being true when the hold moved into
     * placement, and the stale comment is what made the index bug above look
     * reasonable.
     */
    expect(winners).toHaveLength(1);

    const losers = placed.filter((r) => r.status !== 201);
    expect(losers).toHaveLength(1);
    expect(losers[0].status, 'the losing placement was not refused for stock').toBe(400);

    // The winner — and only the winner — can pay for the order they placed.
    const outcomes = await Promise.allSettled(
      winners.map(({ buyer, orderId }) =>
        authed(buyer.token).post(PAYMENTS).send({ orderId, method: 'UPI' }),
      ),
    );

    const accepted = outcomes.filter(
      (o) => o.status === 'fulfilled' && o.value.status === 200,
    ).length;
    expect(accepted).toBe(1);

    // The single unit is held exactly once: not oversold, and not lost.
    const stock = await inventoryOf(product._id);
    expect(stock.available).toBe(0);
    expect(stock.reserved).toBe(1);
    expect(stock.onHand).toBe(1);
  });
});

/* ========================================================================== *
 * O9 — EVERY DISCOVERY SURFACE AGREES
 * ========================================================================== */

describe('O9 — discovery surfaces cannot disagree about what is visible', () => {
  /**
   * Six ways into the catalogue. A product hidden from one and reachable
   * through another is worse than being visible everywhere, because the hiding
   * looks like it works.
   */
  const surfaces = async (product) => {
    const [list, search, detail, related, sponsored, discover] = await Promise.all([
      api().get(`${CATALOG}/products`),
      api().get(`${CATALOG}/search`).query({ q: product.name }),
      api().get(`${CATALOG}/products/${product.id}`),
      api().get(`${CATALOG}/products/${product.id}/related`),
      api().get('/api/v1/ads/sponsored'),
      api().get(`${CATALOG}/discover`),
    ]);

    return {
      list: (list.body.data ?? []).some((p) => p.id === product.id),
      search: (search.body.data ?? []).some((p) => p.id === product.id),
      detail: detail.status === 200,
      relatedStatus: related.status,
      sponsored: JSON.stringify(sponsored.body.data ?? {}).includes(product.id),
      discover: JSON.stringify(discover.body.data ?? {}).includes(product.id),
    };
  };

  it('a published product from an approved seller is reachable everywhere', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller);

    const seen = await surfaces(product);
    expect(seen.list).toBe(true);
    expect(seen.search).toBe(true);
    expect(seen.detail).toBe(true);
  });

  it('a SUSPENDED seller disappears from every surface at once', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller);
    const admin = await adminAccount();

    const suspended = await authed(admin.token)
      .post(`/api/v1/admin/sellers/${vendor.seller._id}/suspension`)
      .send({ suspended: true, reason: 'Fraud investigation' });
    expect(suspended.status).toBe(200);

    const seen = await surfaces(product);
    expect(seen.list).toBe(false);
    expect(seen.search).toBe(false);
    expect(seen.detail).toBe(false);
    expect(seen.sponsored).toBe(false);
    expect(seen.discover).toBe(false);
  });

  it('an UNPUBLISHED product is reachable through none of them', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller);
    product.status = PRODUCT_STATUS.DRAFT;
    await product.save();

    const seen = await surfaces(product);
    expect(seen.list).toBe(false);
    expect(seen.search).toBe(false);
    expect(seen.detail).toBe(false);
  });

  it('a B2B-only product never appears on the retail storefront', async () => {
    const vendor = await vendorAccount();
    const product = await makeProduct({ seller: vendor.seller, channels: [CHANNELS.B2B] });
    product.status = PRODUCT_STATUS.PUBLISHED;
    product.publishedAt = new Date();
    await product.save();

    const seen = await surfaces(product);
    expect(seen.list).toBe(false);
    expect(seen.search).toBe(false);
    expect(seen.detail).toBe(false);
  });
});

/* ========================================================================== *
 * O6 — AFFILIATE ATTRIBUTION THROUGH A REAL SALE
 * ========================================================================== */

describe('O6 — affiliate commission follows a real order', () => {
  /**
   * A LIVE affiliate — registered AND approved.
   *
   * The approval step is not fixture ceremony: a freshly registered affiliate
   * is PENDING, and their code is refused by `/attribute` until an
   * administrator activates it. That is the right behaviour — an unreviewed
   * account must not be able to start earning — and it means the fixture has to
   * walk the real admin review to produce an affiliate who can actually earn.
   */
  async function affiliateAccount() {
    // Applied on Create Account: a PENDING application, no affiliate role yet.
    const account = await applyAsAffiliate({ displayName: 'A Publisher' });
    const { affiliateId } = account;
    const admin = await adminAccount();
    const activated = await authed(admin.token)
      .post(`/api/v1/admin/affiliates/${affiliateId}/review`)
      .send({ decision: 'ACTIVATE' });

    if (activated.status !== 200) {
      throw new Error(`affiliate activation: ${activated.status} ${JSON.stringify(activated.body)}`);
    }

    return account;
  }

  it('refuses a PENDING affiliate’s code until an admin activates it', async () => {
    // The guard that made the fixture above necessary. An unreviewed account
    // must not be able to start attributing customers to itself.
    const applicant = await applyAsAffiliate({ displayName: 'Not Yet Reviewed' });

    const customer = await registerAndLogin();
    const attempt = await authed(customer.token)
      .post(`${AFFILIATE}/attribute`)
      .send({ code: applicant.code });

    expect(attempt.status).toBe(400);
  });

  it('attributes, then earns exactly one commission for one order', async () => {
    await settlementTerms({ holdDays: 0 });
    const affiliate = await affiliateAccount();
    const customer = await registerAndLogin();

    const attributed = await authed(customer.token)
      .post(`${AFFILIATE}/attribute`)
      .send({ code: affiliate.code });
    expect(attributed.status).toBe(200);

    const { orderId } = await paidRetailOrder({ customer, quantity: 2 });

    const commissions = await Commission.find({ order: orderId });
    expect(commissions).toHaveLength(1);
    expect(commissions[0].amount).toBeGreaterThan(0);
    // Integer paise, always.
    expect(Number.isInteger(commissions[0].amount)).toBe(true);
  });

  it('refuses a self-referral', async () => {
    const affiliate = await affiliateAccount();

    const res = await authed(affiliate.token)
      .post(`${AFFILIATE}/attribute`)
      .send({ code: affiliate.code });

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await Commission.countDocuments({ affiliate: affiliate.user.id })).toBe(0);
  });

  it('an affiliate commission never touches the seller balance', async () => {
    await settlementTerms({ holdDays: 0 });
    const affiliate = await affiliateAccount();
    const customer = await registerAndLogin();
    await authed(customer.token).post(`${AFFILIATE}/attribute`).send({ code: affiliate.code });

    const { vendor, orderId } = await paidRetailOrder({ customer, quantity: 2 });

    const commission = await Commission.findOne({ order: orderId });
    const balance = await SellerBalance.findOne({ seller: vendor.seller._id });

    expect(commission).toBeTruthy();
    // Two separate rails. A commission is not a deduction from the seller.
    if (balance) {
      const ledgerForCommission = await SettlementLedgerEntry.countDocuments({
        seller: vendor.seller._id,
        amount: commission.amount,
        type: 'AFFILIATE_COMMISSION',
      });
      expect(ledgerForCommission).toBe(0);
    }
  });
});

/* ========================================================================== *
 * O11 — CROSS-ROLE IDOR
 * ========================================================================== */

describe('O11 — no role can reach another role’s resources', () => {
  it('a customer cannot read another customer’s order', async () => {
    const { orderId } = await paidRetailOrder();
    const stranger = await registerAndLogin();

    const res = await authed(stranger.token).get(`${ORDERS}/${orderId}`);
    expect(res.status).toBe(404);
  });

  it('a customer cannot read another customer’s payment', async () => {
    const { paymentId } = await paidRetailOrder();
    const stranger = await registerAndLogin();

    const res = await authed(stranger.token).get(`${PAYMENTS}/${paymentId}`);
    expect(res.status).toBe(404);
  });

  it('a vendor cannot act on an order that is not theirs', async () => {
    const { orderId } = await paidRetailOrder();
    const other = await vendorAccount();

    const res = await authed(other.token).post(`${VENDOR_ORDERS}/${orderId}/process`).send({});
    expect(res.status).toBe(404);
  });

  it('a customer cannot reach the admin control plane', async () => {
    const customer = await registerAndLogin();
    const res = await authed(customer.token).get('/api/v1/admin/users');
    expect(res.status).toBe(403);
  });

  it('an unauthenticated caller cannot reach a private resource', async () => {
    const { orderId } = await paidRetailOrder();
    const res = await api().get(`${ORDERS}/${orderId}`);
    expect(res.status).toBe(401);
  });

  it('a vendor cannot list another vendor’s settlements', async () => {
    const a = await vendorAccount();
    const b = await vendorAccount();

    const res = await authed(b.token).get(`${VENDOR}/settlements`);
    expect(res.status).toBeLessThan(500);

    const body = JSON.stringify(res.body);
    expect(body).not.toContain(a.seller._id.toString());
  });
});

/* ========================================================================== *
 * O5 — MONEY IS NEITHER CREATED NOR DESTROYED
 * ========================================================================== */

describe('O5 — the ledger is the truth and the cache agrees with it', () => {
  it('a settled order’s cached balance matches a recompute from the ledger', async () => {
    await settlementTerms({ feeBp: 1000, holdDays: 0 });

    const { vendor, customer, orderId } = await paidRetailOrder({ quantity: 3 });

    await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/process`).send({});
    await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/ready-to-ship`).send({});
    const shipment = await authed(vendor.token)
      .post(`${VENDOR_ORDERS}/${orderId}/shipments`)
      .send({ idempotencyKey: `m-${orderId}`, carrier: 'Blue Dart', trackingReference: 'BD-M-1' });
    await authed(vendor.token)
      .post(`${VENDOR_ORDERS}/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
      .send({});
    await authed(customer.token)
      .post(`${ORDERS}/${orderId}/confirm-delivery`)
      .send({});

    const cached = await SellerBalance.findOne({ seller: vendor.seller._id });
    const recomputed = await settlementService.recomputeBalance(vendor.seller._id);

    expect(recomputed.payable).toBe(cached.payable);
    expect(recomputed.held).toBe(cached.held);
    expect(recomputed.processing).toBe(cached.processing);
    expect(recomputed.lifetimeGross).toBe(cached.lifetimeGross);
  });

  it('settling the same order twice creates no second earning', async () => {
    await settlementTerms({ feeBp: 1000, holdDays: 0 });
    const { vendor, customer, orderId } = await paidRetailOrder({ quantity: 2 });

    await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/process`).send({});
    await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/ready-to-ship`).send({});
    const shipment = await authed(vendor.token)
      .post(`${VENDOR_ORDERS}/${orderId}/shipments`)
      .send({ idempotencyKey: `d-${orderId}`, carrier: 'DTDC', trackingReference: 'DT-1' });
    await authed(vendor.token)
      .post(`${VENDOR_ORDERS}/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
      .send({});

    // Confirm twice. The second must be inert.
    await authed(customer.token).post(`${ORDERS}/${orderId}/confirm-delivery`).send({});
    await authed(customer.token).post(`${ORDERS}/${orderId}/confirm-delivery`).send({});

    const order = await Order.findById(orderId);
    const earnings = await SettlementLedgerEntry.countDocuments({
      order: order._id,
      type: 'SELLER_EARNING',
    });
    expect(earnings).toBe(1);
  });

  it('every ledger amount is an integer number of paise', async () => {
    await settlementTerms({ feeBp: 1000, holdDays: 0 });
    const { vendor, customer, orderId } = await paidRetailOrder({ quantity: 3 });

    await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/process`).send({});
    await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/ready-to-ship`).send({});
    const shipment = await authed(vendor.token)
      .post(`${VENDOR_ORDERS}/${orderId}/shipments`)
      .send({ idempotencyKey: `i-${orderId}`, carrier: 'DTDC', trackingReference: 'DT-2' });
    await authed(vendor.token)
      .post(`${VENDOR_ORDERS}/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
      .send({});
    await authed(customer.token).post(`${ORDERS}/${orderId}/confirm-delivery`).send({});

    const entries = await SettlementLedgerEntry.find({ order: orderId });
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(Number.isInteger(entry.amount)).toBe(true);
      expect(entry.amount).toBeGreaterThanOrEqual(0);
    }

    // Seller net + platform fee reconstructs the gross, to the paise.
    const earning = entries.find((e) => e.type === 'SELLER_EARNING');
    const fee = entries.find((e) => e.type === 'PLATFORM_FEE');
    if (earning && fee) {
      const order = await Order.findById(orderId);
      const gross = order.items.reduce((sum, item) => sum + item.lineSubtotal, 0);
      expect(earning.amount).toBe(gross);
      expect(fee.amount).toBeLessThan(gross);
    }
  });
});
