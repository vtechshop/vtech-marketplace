import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import { asLegacySharedOrder } from '../helpers/legacySharedOrder.js';
import {
  CHANNELS,
  LEDGER_DIRECTION,
  LEDGER_ENTRY_TYPE,
  ORDER_STATUS,
  PAYMENT_TXN_STATUS,
  PRODUCT_STATUS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import SellerBalance from '../../src/models/SellerBalance.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import Commission from '../../src/models/Commission.js';
import mongoose from 'mongoose';
import inventoryService from '../../src/services/inventory.service.js';
import settlementService, { computeSellerShares } from '../../src/services/settlement.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { DOMAIN_EVENTS, emit } from '../../src/domain/events.js';
import { signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';

/**
 * ==========================================================================
 *  CASH ON DELIVERY — WHO HOLDS THE CASH DECIDES HOW IT SETTLES
 * ==========================================================================
 *
 * The settlement ledger normally allocates money the PLATFORM captured: it
 * credits the seller their share (SELLER_EARNING) and debits the platform's
 * commission (PLATFORM_FEE), and pays the seller the difference.
 *
 * A seller who collects a COD order's cash already has the sale proceeds.
 * Crediting them SELLER_EARNING again would pay them twice. So for
 * seller-held cash only the commission is recorded — a debit the seller owes
 * the platform, which nets against their next payout. Cash an administrator
 * records (the platform holds it) settles exactly like a card payment.
 *
 * Every figure below is computed from the order by the SAME pure function the
 * service uses (`computeSellerShares`) and compared against the rows the
 * service actually wrote — never against a number typed into the test.
 */

const ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const WEBHOOK = '/api/v1/payments/webhook/mock';
const vendorCollect = (orderId) => `/api/v1/vendor/b2b/orders/${orderId}/cod/collect`;
const adminCollect = (orderId) => `/api/v1/admin/orders/${orderId}/cod/collect`;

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

async function stockedProduct(seller, { retailPrice } = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig(retailPrice ? { retailPrice } : {}),
  });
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

/** A customer's PAYMENT_PENDING order for the given products. */
async function placedOrder(products, { customer } = {}) {
  const session = customer ?? (await registerAndLogin());
  const address = await authed(session.token).post(ADDRESSES).send(addressInput());
  for (const product of products) {
    // eslint-disable-next-line no-await-in-loop
    await authed(session.token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });
  }
  const placed = await authed(session.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  return { ...session, orderId: placed.body.data.order.id };
}

/**
 * A COD order, confirmed, then delivered (fixture: the collection rules are what is under test).
 *
 * `sharedWith`: other sellers' products, for an order carrying several sellers.
 * Checkout and COD both refuse such an order now (one seller per order), so it
 * is one confirmed before that rule — placed and confirmed for its first seller
 * through the real routes, then rewritten as the old checkout wrote the combined
 * basket (tests/helpers/legacySharedOrder.js).
 */
async function deliveredCodOrder(products, { sharedWith = [] } = {}) {
  const placed = await placedOrder(products);
  const confirmed = await authed(placed.token).post(`${ORDERS}/${placed.orderId}/cod`);
  expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
  if (sharedWith.length > 0) {
    await asLegacySharedOrder(placed.orderId, sharedWith.map((product) => ({ product, quantity: 2 })));
  }
  await Order.updateOne({ _id: placed.orderId }, { $set: { status: ORDER_STATUS.DELIVERED } });
  return placed;
}

/** An online order paid through the real signed-webhook path, then delivered. */
async function deliveredOnlineOrder(products, method) {
  const placed = await placedOrder(products);
  const opened = await authed(placed.token)
    .post(PAYMENTS)
    .send({ orderId: placed.orderId, method, idempotencyKey: `online-${method}-${placed.orderId}` });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);

  const payment = await Payment.findById(opened.body.data.payment.paymentId);
  const raw = JSON.stringify({
    id: `evt_${method}_${placed.orderId}`,
    type: 'payment.captured',
    paymentId: payment.providerPaymentId,
    status: 'PAID',
    reference: `ref_${method}`,
    amount: payment.amount,
    currency: payment.currency,
  });
  const delivered = await api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Mock-Signature', signWebhookBody(raw))
    .send(raw);
  expect(delivered.status).toBe(200);
  expect((await Payment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PAID);

  await Order.updateOne({ _id: placed.orderId }, { $set: { status: ORDER_STATUS.DELIVERED } });
  return placed;
}

const entriesFor = (orderId, sellerId) =>
  SettlementLedgerEntry.find({ order: orderId, ...(sellerId && { seller: sellerId }) }).lean();

/** The signed sum of a seller's rows — the ledger's own definition of balance. */
async function ledgerBalance(sellerId) {
  const rows = await SettlementLedgerEntry.find({ seller: sellerId }).lean();
  return rows.reduce((sum, row) => sum + (row.direction === LEDGER_DIRECTION.CREDIT ? row.amount : -row.amount), 0);
}

/** The cached balance the payout screens read: held + payable. */
async function cachedBalance(sellerId) {
  const balance = await SellerBalance.findOne({ seller: sellerId }).lean();
  return (balance?.held ?? 0) + (balance?.payable ?? 0);
}

/** The figures the service must have used, from the same pure function. */
async function expectedShare(orderId, sellerId) {
  const order = await Order.findById(orderId);
  const config = await platformSettingsService.settlementConfig({ fresh: true });
  const bps = platformSettingsService.feeBasisPointsForChannel(config, order.channel);
  return computeSellerShares(order, bps).find((share) => share.sellerId === String(sellerId));
}

/**
 * An affiliate commission on the order, as `commission.ensureForOrder` writes
 * one when the order is paid. With no product commission, the affiliate's
 * commission (funded by the seller) is the only thing a COD sale can leave the
 * seller owing.
 */
async function withCommission(orderId, rateBasisPoints = 500) {
  const order = await Order.findById(orderId);
  const amount = Math.round((order.totals.subtotal * rateBasisPoints) / 10_000);
  await Commission.create({
    affiliate: new mongoose.Types.ObjectId(),
    referral: new mongoose.Types.ObjectId(),
    order: order._id,
    orderNumber: order.orderNumber,
    channel: order.channel,
    basisAmount: order.totals.subtotal,
    rateBasisPoints,
    amount,
    currency: order.currency,
    status: 'PENDING',
  });
  return amount;
}

let admin;
let seller;
let product;

beforeEach(async () => {
  platformSettingsService.invalidate();
  admin = await adminAccount();
  seller = await sellerAccount();
  product = await stockedProduct(seller.seller);
  const res = await authed(admin.token).patch('/api/v1/admin/settings').send({ cod: { enabled: true, maxOrderAmount: null } });
  expect(res.status).toBe(200);
});

/* ========================================================================== *
 * Before the cash
 * ========================================================================== */

describe('before the cash is collected', () => {
  it('settles nothing — a delivered COD order with the money still due credits nobody', async () => {
    const { orderId } = await deliveredCodOrder([product]);

    const result = await settlementService.recordEarningsForOrder(orderId);
    expect(result).toMatchObject({ created: false, reason: 'NO_SETTLED_PAYMENT' });
    expect(await entriesFor(orderId)).toHaveLength(0);
    expect(await cachedBalance(seller.seller._id)).toBe(0);
  });
});

/* ========================================================================== *
 * Seller-held cash: commission owed, no second credit
 * ========================================================================== */

describe('the seller collects the cash', () => {
  it('records the seller as holding the cash, and the payment as PAID', async () => {
    const { orderId } = await deliveredCodOrder([product]);
    expect((await authed(seller.token).post(vendorCollect(orderId))).status).toBe(200);

    const order = await Order.findById(orderId);
    expect(order.payment.cashHeldBy).toBe('SELLER');
    expect((await Payment.findOne({ order: orderId })).status).toBe(PAYMENT_TXN_STATUS.PAID);
  });

  it('records nothing when there is no affiliate: no commission, nothing owed', async () => {
    const { orderId } = await deliveredCodOrder([product]);
    const share = await expectedShare(orderId, seller.seller._id);
    expect(share.platformFee).toBe(0);

    await authed(seller.token).post(vendorCollect(orderId));

    expect(await entriesFor(orderId)).toHaveLength(0);
    expect(await cachedBalance(seller.seller._id)).toBe(0);
    const replay = await settlementService.recordEarningsForOrder(orderId);
    expect(replay).toMatchObject({ created: false, reason: 'NOTHING_OWED' });
  });

  it('records only the affiliate deduction — as a debit the seller owes', async () => {
    const { orderId } = await deliveredCodOrder([product]);
    const commission = await withCommission(orderId);
    expect(commission).toBeGreaterThan(0);

    await authed(seller.token).post(vendorCollect(orderId));

    const rows = await entriesFor(orderId, seller.seller._id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION,
      direction: LEDGER_DIRECTION.DEBIT,
      amount: commission,
    });
    expect(rows[0].metadata).toMatchObject({ cashHeldBy: 'SELLER', commissionAmount: commission });
    expect(rows[0].metadata.collectedBySellerAmount).toBe((await Order.findById(orderId)).totals.grandTotal);
  });

  it('never credits the seller the sale proceeds they already hold', async () => {
    const { orderId } = await deliveredCodOrder([product]);
    const commission = await withCommission(orderId);

    await authed(seller.token).post(vendorCollect(orderId));

    const earnings = await SettlementLedgerEntry.countDocuments({
      order: orderId,
      type: LEDGER_ENTRY_TYPE.SELLER_EARNING,
    });
    expect(earnings, 'the seller was credited cash they already collected').toBe(0);

    // Their position with the platform: they owe exactly the affiliate's commission.
    expect(await ledgerBalance(seller.seller._id)).toBe(-commission);
    expect(await cachedBalance(seller.seller._id)).toBe(-commission);
    const balance = await SellerBalance.findOne({ seller: seller.seller._id });
    expect(balance.lifetimeFees).toBe(0);
    expect(balance.lifetimeGross).toBe(0);
  });

  it('books no platform revenue on a COD sale', async () => {
    const { orderId } = await deliveredCodOrder([product]);
    await withCommission(orderId);
    await authed(seller.token).post(vendorCollect(orderId));

    // Platform revenue is "a query by entry TYPE" (constants/status.js).
    const revenue = await SettlementLedgerEntry.countDocuments({
      order: orderId,
      type: LEDGER_ENTRY_TYPE.PLATFORM_FEE,
    });
    expect(revenue).toBe(0);
  });

  it('refuses a second collection and writes nothing more', async () => {
    const { orderId } = await deliveredCodOrder([product]);
    await authed(seller.token).post(vendorCollect(orderId));
    const before = await entriesFor(orderId);

    expect((await authed(seller.token).post(vendorCollect(orderId))).status).toBe(409);
    expect((await authed(admin.token).post(adminCollect(orderId))).status).toBe(409);

    expect(await entriesFor(orderId)).toHaveLength(before.length);
    expect((await Order.findById(orderId)).payment.cashHeldBy).toBe('SELLER');
  });

  it('settles once however many times settlement runs', async () => {
    const { orderId } = await deliveredCodOrder([product]);
    const commission = await withCommission(orderId);
    await authed(seller.token).post(vendorCollect(orderId));

    // A direct replay, and the delivery event arriving again.
    const replay = await settlementService.recordEarningsForOrder(orderId);
    expect(replay.created).toBe(false);
    await emit(DOMAIN_EVENTS.DELIVERED, { orderId });

    expect(await entriesFor(orderId)).toHaveLength(1);
    expect(await cachedBalance(seller.seller._id)).toBe(-commission);

    // And the cached balance agrees with the rows — no drift.
    const recomputed = await settlementService.recomputeBalance(seller.seller._id);
    expect(recomputed.held + recomputed.payable).toBe(-commission);
  });

  it('nets the affiliate deduction owed against the seller\'s next online sale', async () => {
    const cod = await deliveredCodOrder([product]);
    const owed = await withCommission(cod.orderId);
    await authed(seller.token).post(vendorCollect(cod.orderId));

    const online = await deliveredOnlineOrder([product], 'CARD');
    await settlementService.recordEarningsForOrder(online.orderId);
    const onlineShare = await expectedShare(online.orderId, seller.seller._id);

    expect(await cachedBalance(seller.seller._id)).toBe(onlineShare.net - owed);
    expect(await ledgerBalance(seller.seller._id)).toBe(onlineShare.net - owed);
  });
});

/* ========================================================================== *
 * Platform-held cash: settles like a card payment
 * ========================================================================== */

describe('an administrator records the cash — the platform holds it', () => {
  it('credits the seller their whole share, with no commission, as for card', async () => {
    const { orderId } = await deliveredCodOrder([product]);
    const share = await expectedShare(orderId, seller.seller._id);

    expect((await authed(admin.token).post(adminCollect(orderId))).status).toBe(200);
    expect((await Order.findById(orderId)).payment.cashHeldBy).toBe('PLATFORM');

    const rows = await entriesFor(orderId, seller.seller._id);
    const earning = rows.find((row) => row.type === LEDGER_ENTRY_TYPE.SELLER_EARNING);
    expect(rows).toHaveLength(1);
    expect(earning).toMatchObject({ direction: LEDGER_DIRECTION.CREDIT, amount: share.feeBase });
    expect(await cachedBalance(seller.seller._id)).toBe(share.feeBase);
  });
});

/* ========================================================================== *
 * Online settlement is unchanged
 * ========================================================================== */

describe('card and UPI settle exactly as before', () => {
  for (const method of ['CARD', 'UPI']) {
    it(`${method}: credits the seller their whole share, with no commission`, async () => {
      const { orderId } = await deliveredOnlineOrder([product], method);
      const share = await expectedShare(orderId, seller.seller._id);

      const result = await settlementService.recordEarningsForOrder(orderId);
      expect(result.created).toBe(true);

      const rows = await entriesFor(orderId, seller.seller._id);
      expect(rows.map((row) => [row.type, row.direction, row.amount])).toEqual([
        [LEDGER_ENTRY_TYPE.SELLER_EARNING, LEDGER_DIRECTION.CREDIT, share.feeBase],
      ]);
      expect(rows.every((row) => !row.metadata?.cashHeldBy)).toBe(true);
      expect(await cachedBalance(seller.seller._id)).toBe(share.net);
    });
  }
});

/* ========================================================================== *
 * Ownership and authorisation
 * ========================================================================== */

describe('who may record the cash', () => {
  it("refuses another seller, and the customer, without touching the ledger", async () => {
    const { orderId, token } = await deliveredCodOrder([product]);
    const other = await sellerAccount();

    expect((await authed(other.token).post(vendorCollect(orderId))).status).toBe(404);
    expect((await authed(token).post(vendorCollect(orderId))).status).toBe(403);
    expect((await authed(token).post(adminCollect(orderId))).status).toBe(403);

    expect(await entriesFor(orderId)).toHaveLength(0);
    expect((await Order.findById(orderId)).payment.cashHeldBy).toBeNull();
  });

  it('refuses a seller on a multi-seller order — the platform records that cash', async () => {
    const second = await sellerAccount();
    const otherProduct = await stockedProduct(second.seller);
    const { orderId } = await deliveredCodOrder([product], { sharedWith: [otherProduct] });
    expect((await Order.findById(orderId)).sellers).toHaveLength(2);

    const bySeller = await authed(seller.token).post(vendorCollect(orderId));
    expect(bySeller.status).toBe(409);
    expect(bySeller.body.message).toMatch(/more than one seller/i);
    expect(await entriesFor(orderId)).toHaveLength(0);

    // The platform can, and then both sellers settle normally.
    expect((await authed(admin.token).post(adminCollect(orderId))).status).toBe(200);
    for (const account of [seller, second]) {
      // eslint-disable-next-line no-await-in-loop
      const share = await expectedShare(orderId, account.seller._id);
      // eslint-disable-next-line no-await-in-loop
      expect(await cachedBalance(account.seller._id)).toBe(share.net);
    }
  });
});
