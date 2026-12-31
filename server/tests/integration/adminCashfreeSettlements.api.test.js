import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { authed, api, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import { ROLES } from '../../src/constants/roles.js';
import User from '../../src/models/User.js';
import GatewaySettlement from '../../src/models/GatewaySettlement.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';

/**
 * The admin console's Cashfree Easy Split view: every vendor's directly settled
 * sales with totals, and the platform's own revenue by source. Both read-only.
 */

const ADMIN = '/api/v1/admin/settlements';

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

const id = () => new mongoose.Types.ObjectId();

/**
 * Inserted as the sync writes them (an upsert, so no document validation): a
 * gateway fee Cashfree has not reported yet is stored as null.
 */
const insert = (rows) =>
  GatewaySettlement.collection.insertMany(rows.map((row) => ({ ...row, createdAt: new Date(), updatedAt: new Date() })));

function record(seller, overrides = {}) {
  const goods = overrides.goods ?? 100_000;
  const discount = overrides.discount ?? 0;
  const tax = overrides.tax ?? 18_000;
  const delivery = overrides.delivery ?? 4_000;
  const affiliateDeduction = overrides.affiliateDeduction ?? 0;
  const grossSettled = goods - discount + tax + delivery - affiliateDeduction;
  const refundedAmount = overrides.refundedAmount ?? 0;
  const gatewayFee = overrides.gatewayFee === undefined ? null : overrides.gatewayFee;
  return {
    seller: seller._id,
    order: id(),
    orderNumber: overrides.orderNumber ?? `CF-${Math.floor(Math.random() * 1e6)}`,
    payment: id(),
    provider: 'cashfree',
    settledBy: 'CASHFREE_EASY_SPLIT',
    cashfreeVendorId: `vtv_${seller._id}`,
    providerOrderId: 'vt_secret_order',
    goods,
    discount,
    tax,
    delivery,
    affiliateDeduction,
    productCommission: 0,
    grossSettled,
    gatewayFee,
    refundedAmount,
    pendingRefundAmount: overrides.pendingRefundAmount ?? 0,
    netSettled: grossSettled - refundedAmount - (gatewayFee ?? 0),
    status: overrides.status ?? 'CAPTURED',
    capturedAt: overrides.capturedAt ?? new Date(),
  };
}

describe('GET /admin/settlements/gateway', () => {
  it('lists every vendor’s Cashfree settlements with totals, filters, and no ledger writes', async () => {
    const admin = await adminAccount();
    const { seller: a } = await makeSeller();
    const { seller: b } = await makeSeller();
    await insert([
      record(a, { orderNumber: 'CF-A1', affiliateDeduction: 3_000, gatewayFee: 2_000, capturedAt: new Date('2026-12-01') }),
      record(a, { orderNumber: 'CF-A2', refundedAmount: 10_000, status: 'PARTIALLY_REFUNDED', capturedAt: new Date('2026-12-02') }),
      record(b, { orderNumber: 'CF-B1', discount: 5_000, pendingRefundAmount: 1_000, capturedAt: new Date('2026-12-03') }),
    ]);

    const all = await authed(admin.token).get(`${ADMIN}/gateway`);
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.body.data.map((row) => row.orderNumber)).toEqual(['CF-B1', 'CF-A2', 'CF-A1']);
    expect(all.body.data[0].seller).toMatchObject({ id: String(b._id), businessName: b.businessName });
    expect(all.body.data[2]).toMatchObject({ productCommission: 0, gatewayFee: 2_000, affiliateDeduction: 3_000 });
    expect(all.body.data[1].gatewayFee).toBeNull();

    const totals = all.body.meta.totals;
    expect(totals).toMatchObject({
      records: 3,
      sellers: 2,
      collected: 3 * 122_000 - 5_000,
      affiliateDeduction: 3_000,
      grossSettled: 3 * 122_000 - 5_000 - 3_000,
      refundedAmount: 10_000,
      pendingRefundAmount: 1_000,
      gatewayFee: 2_000,
      feesUnreported: 2,
    });
    expect(totals.netSettled).toBe(totals.grossSettled - 10_000 - 2_000);
    // Gateway internals stay out of the console.
    expect(JSON.stringify(all.body)).not.toMatch(/cashfreeVendorId|vtv_|providerOrderId|vt_secret_order/);

    const onlyA = await authed(admin.token).get(`${ADMIN}/gateway`).query({ sellerId: String(a._id) });
    expect(onlyA.body.data).toHaveLength(2);
    expect(onlyA.body.meta.totals.records).toBe(2);

    const refunded = await authed(admin.token).get(`${ADMIN}/gateway`).query({ status: 'PARTIALLY_REFUNDED' });
    expect(refunded.body.data.map((row) => row.orderNumber)).toEqual(['CF-A2']);

    expect(await SettlementLedgerEntry.countDocuments({})).toBe(0);
  });

  it('refuses a vendor and validates its filters', async () => {
    const vendor = await registerAndLogin({ role: ROLES.VENDOR });
    expect((await authed(vendor.token).get(`${ADMIN}/gateway`)).status).toBe(403);
    const admin = await adminAccount();
    expect((await authed(admin.token).get(`${ADMIN}/gateway`).query({ status: 'PAID' })).status).toBe(422);
  });
});

describe('GET /admin/settlements/revenue', () => {
  it('reports 0% product commission, fees and ads, and keeps affiliate commission out of revenue', async () => {
    const admin = await adminAccount();
    const { seller } = await makeSeller();
    await insert([record(seller, { affiliateDeduction: 7_000 })]);

    const response = await authed(admin.token).get(`${ADMIN}/revenue`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const data = response.body.data;
    expect(data.productCommission).toEqual({ rateBasisPoints: 0, legacyEarned: 0 });
    expect(data.platformFees).toMatchObject({ collected: 0, refunded: 0, net: 0 });
    expect(data.advertising.sponsoredPlacements).toEqual({ collected: 0, refunded: 0, net: 0, bookings: 0 });
    expect(data.affiliateCommission).toEqual({ deductedFromVendorShares: 7_000, countsAsRevenue: false });
  });

  it('refuses a vendor', async () => {
    const vendor = await registerAndLogin({ role: ROLES.VENDOR });
    expect((await authed(vendor.token).get(`${ADMIN}/revenue`)).status).toBe(403);
  });
});
