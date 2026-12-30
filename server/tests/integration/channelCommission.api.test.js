import { describe, it, expect, beforeEach } from 'vitest';
import { api, registerAndLogin, authed } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig } from '../helpers/factories.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import PlatformSetting from '../../src/models/PlatformSetting.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import platformSettingsService, {
  feeBasisPointsForChannel,
} from '../../src/services/platformSettings.service.js';
import settlementService, { computeSellerShares } from '../../src/services/settlement.service.js';
import { ROLES } from '../../src/constants/roles.js';
import { CHANNELS } from '../../src/constants/status.js';

/**
 * ==========================================================================
 *  PER-CHANNEL COMMISSION
 * ==========================================================================
 *
 * A wholesale sale and a retail sale are not the same trade. B2B moves larger
 * volumes on thinner margins, and charging a retail percentage on a pallet
 * either prices the platform out of wholesale or overcharges sellers on it.
 *
 * `Order.channel` has always recorded which one a sale was. Until now nothing
 * read it when computing the fee, so both settled at one rate.
 *
 * THE RULE THESE SPECS PIN DOWN
 * -----------------------------
 * The rate comes from `Order.channel` — a value the SERVER wrote when the
 * order was created, from the buyer's own capability. It can never come from a
 * request field, and no payload a client can send may change it.
 *
 * SUPERSEDED BY THE ZERO-COMMISSION RULE. The platform now takes no
 * commission on any product sale, on either channel and by any payment method
 * (platformSettings.feeBasisPointsForChannel). The per-channel settings can
 * still be stored, but they no longer decide anything; these specs now pin
 * that down: whatever is configured, and whatever a client sends, the rate is 0.
 */

beforeEach(async () => {
  await PlatformSetting.deleteMany({});
  platformSettingsService.invalidate();
});

/** Set the platform's settlement terms directly, then drop the cache. */
async function configure(settlement) {
  await PlatformSetting.updateOne({}, { $set: { settlement } }, { upsert: true });
  platformSettingsService.invalidate();
  return platformSettingsService.settlementConfig({ fresh: true });
}

/* ========================================================================== *
 * The resolver
 * ========================================================================== */

describe('the rate is 0 on every channel', () => {
  it('ignores every configured rate, on both channels and an unknown one', async () => {
    const configs = [
      { platformFeeBasisPoints: 1000, b2cFeeBasisPoints: 1200, b2bFeeBasisPoints: 400 },
      { platformFeeBasisPoints: 1000 },
      { platformFeeBasisPoints: 1000, b2bFeeBasisPoints: 0 },
      { platformFeeBasisPoints: 10_000 },
    ];
    for (const settlement of configs) {
      // eslint-disable-next-line no-await-in-loop
      const config = await configure(settlement);
      expect(feeBasisPointsForChannel(config, CHANNELS.B2C)).toBe(0);
      expect(feeBasisPointsForChannel(config, CHANNELS.B2B)).toBe(0);
      expect(feeBasisPointsForChannel(config, 'MARKETPLACE')).toBe(0);
    }
  });
});

/* ========================================================================== *
 * The arithmetic is unchanged
 * ========================================================================== */

describe('everything else about a settlement is untouched', () => {
  /**
   * `computeSellerShares` keeps its signature and its behaviour: it takes a
   * rate and applies it, and knows nothing about channels. The resolution
   * happens in `recordEarningsForOrder`, which is the only place that has the
   * order in hand.
   */
  it('still takes a rate and applies it, with tax excluded from the fee base', () => {
    const order = {
      channel: CHANNELS.B2B,
      items: [
        {
          seller: '65f0c0ffee0c0ffee0c0ffe1',
          quantity: 2,
          unitPrice: 50_000,
          lineSubtotal: 100_000,
          taxAmount: 18_000,
        },
      ],
      totals: { discountTotal: 0 },
    };

    const [share] = computeSellerShares(order, 400);

    expect(share.gross).toBe(100_000);
    expect(share.feeBase).toBe(100_000);
    expect(share.platformFee).toBe(4_000); // 4% of 100,000
    expect(share.net).toBe(96_000);
    // Tax is the government's, never part of the fee base or the seller's net.
    expect(share.tax).toBe(18_000);
    expect(share.feeBasisPoints).toBe(400);
  });

  it('still allocates a discount before the fee, proportionally', () => {
    const order = {
      channel: CHANNELS.B2C,
      items: [
        { seller: 'a'.repeat(24), quantity: 1, lineSubtotal: 60_000, taxAmount: 0 },
        { seller: 'b'.repeat(24), quantity: 1, lineSubtotal: 40_000, taxAmount: 0 },
      ],
      totals: { discountTotal: 10_000 },
    };

    const shares = computeSellerShares(order, 1000);

    // 60/40 split of the discount, then 10% of what is left.
    expect(shares[0].discountShare + shares[1].discountShare).toBe(10_000);
    expect(shares[0].feeBase + shares[1].feeBase).toBe(90_000);
    expect(shares[0].platformFee + shares[1].platformFee).toBe(9_000);
  });
});

/* ========================================================================== *
 * End to end, through the real settlement service
 * ========================================================================== */

describe('a settled order is charged its own channel rate', () => {
  /**
   * A delivered, paid order — written directly.
   *
   * `settlement.api.test.js` builds one through the whole RFQ → quotation →
   * payment → deliver flow, which is the right shape for testing THAT flow.
   * What is under test here is which RATE `recordEarningsForOrder` picks, and
   * driving eight endpoints to reach it would make a rate assertion depend on
   * the health of the entire B2B pipeline. The order and its payment are
   * therefore written as fixtures; the settlement itself is the real service.
   */
  async function paidDeliveredOrder(channel) {
    const seller = await makeSeller({ status: 'APPROVED' });
    const product = await makeProduct({
      seller: seller.seller,
      channels: [CHANNELS.B2C, CHANNELS.B2B],
      b2c: b2cConfig(),
      b2b: b2bConfig(),
    });
    const buyer = await registerAndLogin();

    const address = {
      recipientName: 'A Buyer',
      recipientPhone: '9876543210',
      line1: '1 Trade Street',
      city: 'Chennai',
      state: 'Tamil Nadu',
      pincode: '600001',
    };

    const order = await Order.create({
      user: buyer.user.id,
      orderNumber: `CH-${channel}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      channel,
      status: 'DELIVERED',
      paymentStatus: 'VERIFIED',
      shippingAddress: address,
      billingAddress: address,
      items: [
        {
          product: product._id,
          seller: seller.seller._id,
          name: product.name,
          sku: product.sku,
          quantity: 2,
          unitPrice: 50_000,
          lineSubtotal: 100_000,
          taxRateBasisPoints: 0,
          taxAmount: 0,
          lineTotal: 100_000,
        },
      ],
      totals: {
        subtotal: 100_000,
        taxTotal: 0,
        deliveryTotal: 0,
        discountTotal: 0,
        grandTotal: 100_000,
      },
    });

    // `recordEarningsForOrder` refuses to pay a seller for an order with no
    // settled payment behind it, so one has to exist.
    await Payment.create({
      order: order._id,
      customer: buyer.user.id,
      // Unique per attempt: the model enforces one attempt per key on an order.
      idempotencyKey: `ch-${order._id}`,
      amount: 100_000,
      currency: 'INR',
      provider: 'mock',
      method: 'UPI',
      status: 'PAID',
    });

    return { order, seller };
  }

  /**
   * Settle for real, and read back the two rows it wrote for this seller.
   *
   * A settlement writes a CREDIT for the earning and a DEBIT for the fee, both
   * on the SELLER's ledger — a seller's balance is the signed sum of their own
   * rows with no exceptions, which is why the fee is not on a separate ledger.
   */
  async function settledFee(orderId) {
    const result = await settlementService.recordEarningsForOrder(orderId);
    expect(result.created, JSON.stringify(result)).not.toBe(false);

    const entries = await SettlementLedgerEntry.find({ order: orderId });
    expect(entries.length, 'settlement wrote no ledger rows').toBeGreaterThan(0);

    const earning = entries.find((e) => e.type === 'SELLER_EARNING');
    const fee = entries.find((e) => e.type === 'PLATFORM_FEE');

    expect(earning, 'no SELLER_EARNING row').toBeTruthy();
    // No commission on a product sale, so no fee row at all.
    expect(fee, 'a PLATFORM_FEE row was written').toBeUndefined();

    return {
      feeBasisPoints: earning.feeBasisPoints,
      gross: earning.grossAmount,
      feeBase: earning.amount,
      feeAmount: 0,
      net: earning.amount,
    };
  }

  it('charges nothing on a retail order, whatever is configured', async () => {
    await configure({ platformFeeBasisPoints: 1000, b2cFeeBasisPoints: 1200, b2bFeeBasisPoints: 400 });

    const { order } = await paidDeliveredOrder(CHANNELS.B2C);
    const entry = await settledFee(order._id);

    expect(entry.feeBasisPoints).toBe(0);
    expect(entry.net).toBe(entry.feeBase);
  });

  it('charges nothing on a wholesale order, whatever is configured', async () => {
    await configure({ platformFeeBasisPoints: 1000, b2cFeeBasisPoints: 1200, b2bFeeBasisPoints: 400 });

    const { order } = await paidDeliveredOrder(CHANNELS.B2B);
    const entry = await settledFee(order._id);

    expect(entry.feeBasisPoints).toBe(0);
  });

  /**
   * The seller's money is still computed the same way: gross, ex-tax, with the
   * whole of it credited.
   */
  it('leaves the seller earning arithmetic unchanged', async () => {
    await configure({ platformFeeBasisPoints: 1000, b2bFeeBasisPoints: 400 });

    const { order } = await paidDeliveredOrder(CHANNELS.B2B);
    const entry = await settledFee(order._id);

    expect(entry.gross).toBe(100_000);
    expect(entry.feeBase).toBe(100_000);
    expect(entry.feeAmount).toBe(0);
    expect(entry.net).toBe(100_000);
  });
});

/* ========================================================================== *
 * The client cannot influence any of it
 * ========================================================================== */

describe('no client payload can change the commission', () => {
  /**
   * The rate is read from configuration and the channel from the stored order.
   * Neither is a request field, and there is no endpoint that accepts either —
   * this asserts the property directly rather than trusting the absence of a
   * route.
   */
  it('ignores a channel or a rate supplied on the order document', async () => {
    const config = await configure({
      platformFeeBasisPoints: 1000,
      b2cFeeBasisPoints: 1200,
      b2bFeeBasisPoints: 400,
    });

    const order = {
      channel: CHANNELS.B2C,
      // Everything a hostile client might hope is read.
      feeBasisPoints: 0,
      platformFeeBasisPoints: 0,
      commissionRate: 0,
      items: [
        { seller: 'a'.repeat(24), quantity: 1, lineSubtotal: 100_000, taxAmount: 0 },
      ],
      totals: { discountTotal: 0 },
    };

    const shares = computeSellerShares(order, feeBasisPointsForChannel(config, order.channel));

    expect(shares[0].feeBasisPoints).toBe(0);
    expect(shares[0].platformFee).toBe(0);
  });

  /**
   * The settings endpoint is the one place a rate can be set, and it is behind
   * an admin permission. A seller must not be able to lower their own fee.
   */
  it('refuses a non-admin trying to set the rate', async () => {
    const vendor = await registerAndLogin({ role: ROLES.VENDOR });

    const response = await authed(vendor.token)
      .patch('/api/v1/admin/settings')
      .send({ settlement: { b2bFeeBasisPoints: 0 } });

    expect(response.status).toBeGreaterThanOrEqual(401);
    expect(response.status).toBeLessThan(404);
  });

  it('lets an administrator set both rates, and rejects a percentage', async () => {
    const session = await registerAndLogin();
    await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.ADMIN } });
    const login = await api()
      .post('/api/v1/auth/login')
      .send({ email: session.email, password: session.password });
    const token = login.body.data.accessToken;

    const ok = await authed(token)
      .patch('/api/v1/admin/settings')
      .send({ settlement: { b2cFeeBasisPoints: 1200, b2bFeeBasisPoints: 400 } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);

    platformSettingsService.invalidate();
    const config = await platformSettingsService.settlementConfig({ fresh: true });
    // Stored, but not charged: product sales carry no commission.
    expect(config.b2bFeeBasisPoints).toBe(400);
    expect(feeBasisPointsForChannel(config, CHANNELS.B2B)).toBe(0);

    // 12.5 is a percentage, not basis points. Integers only.
    const bad = await authed(token)
      .patch('/api/v1/admin/settings')
      .send({ settlement: { b2bFeeBasisPoints: 12.5 } });
    expect(bad.status).toBe(422);

    // And a rate above 100%.
    const tooHigh = await authed(token)
      .patch('/api/v1/admin/settings')
      .send({ settlement: { b2bFeeBasisPoints: 10_001 } });
    expect(tooHigh.status).toBe(422);
  });

  it('lets an administrator clear an override with null', async () => {
    await configure({ platformFeeBasisPoints: 1000, b2bFeeBasisPoints: 400 });

    const session = await registerAndLogin();
    await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.ADMIN } });
    const login = await api()
      .post('/api/v1/auth/login')
      .send({ email: session.email, password: session.password });

    const cleared = await authed(login.body.data.accessToken)
      .patch('/api/v1/admin/settings')
      .send({ settlement: { b2bFeeBasisPoints: null } });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);

    platformSettingsService.invalidate();
    const config = await platformSettingsService.settlementConfig({ fresh: true });
    expect(config.b2bFeeBasisPoints).toBeNull();
    expect(feeBasisPointsForChannel(config, CHANNELS.B2B)).toBe(0);
  });
});
