import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import mongoose from 'mongoose';

/**
 * ==========================================================================
 *  REFUNDING A PLACEMENT PAYMENT NEEDS BOTH PERMISSIONS, NOT EITHER
 * ==========================================================================
 *
 * `POST /admin/ad-payments/:paymentId/refund` is guarded by
 * `authorize(SPONSORSHIP_MODERATE, PAYMENT_REFUND)`, behind the admin router's
 * own `ADMIN_PANEL_ACCESS`. `authorize` means ALL of them. This proves it does,
 * for every combination — because the day somebody "simplifies" it to ANY, an
 * operator who only moderates creative can send money out.
 *
 * HOW A SINGLE-PERMISSION OPERATOR IS MADE
 * ----------------------------------------
 * No role in the product holds one of these without the other: only ADMIN has
 * either, and ADMIN has everything. So the role table is given one extra row
 * FOR THIS FILE ONLY — an account with the AFFILIATE role is granted exactly
 * the permissions a case names, on top of its own. Nothing else is touched:
 * the request goes through the real `authenticate`, the real `authorize`, the
 * real admin router and the real controller. Production code has no hook for
 * this and gains none.
 */

const grant = vi.hoisted(() => ({ extra: [] }));

vi.mock('../../src/constants/permissions.js', async () => {
  const actual = await vi.importActual('../../src/constants/permissions.js');
  return {
    ...actual,
    resolvePermissions: (roles = []) => {
      const own = actual.resolvePermissions(roles);
      return roles.includes('AFFILIATE') ? [...new Set([...own, ...grant.extra])] : own;
    },
  };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { PERMISSIONS, resolvePermissions } = await import('../../src/constants/permissions.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { PAYMENT_TXN_STATUS } = await import('../../src/constants/status.js');
const { default: User } = await import('../../src/models/User.js');
const { default: SpacePayment } = await import('../../src/models/SpacePayment.js');
const { default: mockProvider } = await import('../../src/services/payment/providers/mock.provider.js');

const ADMIN_PAYMENTS = '/api/v1/admin/ad-payments';
const AMOUNT = 250_000;

const { ADMIN_PANEL_ACCESS, SPONSORSHIP_MODERATE, PAYMENT_REFUND, PAYMENT_READ_ANY } = PERMISSIONS;

beforeEach(() => {
  grant.extra = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  grant.extra = [];
});

/** An account whose only role is AFFILIATE — the row this file extends. */
async function operator() {
  const account = await registerAndLogin();
  await User.updateOne({ email: account.email }, { $set: { roles: [ROLES.AFFILIATE] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

/** A captured placement payment, as the gateway left it. */
async function paidPayment() {
  await SpacePayment.init();
  return SpacePayment.create({
    booking: new mongoose.Types.ObjectId(),
    seller: new mongoose.Types.ObjectId(),
    requestedBy: new mongoose.Types.ObjectId(),
    amount: AMOUNT,
    currency: 'INR',
    provider: 'mock',
    providerPaymentId: `mock_pay_matrix_${new mongoose.Types.ObjectId()}`,
    method: 'UPI',
    status: PAYMENT_TXN_STATUS.PAID,
    paidAt: new Date(),
    idempotencyKey: `spacepay-matrix-${new mongoose.Types.ObjectId()}`,
  });
}

const refund = (token, paymentId) => authed(token).post(`${ADMIN_PAYMENTS}/${paymentId}/refund`).send({});

describe('the fixture itself', () => {
  it('grants an AFFILIATE nothing administrative unless a case says so, and never touches other roles', () => {
    for (const permission of [ADMIN_PANEL_ACCESS, SPONSORSHIP_MODERATE, PAYMENT_REFUND, PAYMENT_READ_ANY]) {
      expect(resolvePermissions([ROLES.AFFILIATE])).not.toContain(permission);
    }

    grant.extra = [ADMIN_PANEL_ACCESS, PAYMENT_REFUND];
    expect(resolvePermissions([ROLES.AFFILIATE])).toEqual(expect.arrayContaining([ADMIN_PANEL_ACCESS, PAYMENT_REFUND]));
    expect(resolvePermissions([ROLES.AFFILIATE])).not.toContain(SPONSORSHIP_MODERATE);
    // A customer or a vendor is not given them.
    expect(resolvePermissions([ROLES.CUSTOMER])).not.toContain(PAYMENT_REFUND);
    expect(resolvePermissions([ROLES.VENDOR])).not.toContain(ADMIN_PANEL_ACCESS);
  });
});

describe('POST /admin/ad-payments/:paymentId/refund', () => {
  it('is allowed with BOTH permissions', async () => {
    const account = await operator();
    const payment = await paidPayment();
    const provider = vi.spyOn(mockProvider, 'refund');
    grant.extra = [ADMIN_PANEL_ACCESS, SPONSORSHIP_MODERATE, PAYMENT_REFUND];

    const res = await refund(account.token, payment._id);

    expect(res.status).toBe(200);
    expect(res.body.data.refunded).toBe(true);
    expect(provider).toHaveBeenCalledTimes(1);
    expect((await SpacePayment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
  });

  const DENIED = [
    ['SPONSORSHIP_MODERATE only', [ADMIN_PANEL_ACCESS, SPONSORSHIP_MODERATE]],
    ['PAYMENT_REFUND only', [ADMIN_PANEL_ACCESS, PAYMENT_REFUND]],
    ['neither (console access alone)', [ADMIN_PANEL_ACCESS]],
    ['both, but no console access', [SPONSORSHIP_MODERATE, PAYMENT_REFUND]],
    ['a read permission in place of the refund one', [ADMIN_PANEL_ACCESS, SPONSORSHIP_MODERATE, PAYMENT_READ_ANY]],
    ['nothing at all', []],
  ];

  for (const [label, permissions] of DENIED) {
    it(`is denied with ${label}`, async () => {
      const account = await operator();
      const payment = await paidPayment();
      const provider = vi.spyOn(mockProvider, 'refund');
      grant.extra = permissions;

      const res = await refund(account.token, payment._id);

      expect(res.status).toBe(403);
      expect(res.body.data?.refunded).toBeUndefined();
      // Refused before anything was claimed or asked of the gateway.
      expect(provider).not.toHaveBeenCalled();
      const after = await SpacePayment.findById(payment._id);
      expect(after.status).toBe(PAYMENT_TXN_STATUS.PAID);
      expect(after.refundRequestedAt).toBeNull();
      expect(after.refundedAmount).toBe(0);
    });
  }

  it('is denied without a session, and with a session that is not valid', async () => {
    const payment = await paidPayment();
    const provider = vi.spyOn(mockProvider, 'refund');
    // Even if the role table would allow it.
    grant.extra = [ADMIN_PANEL_ACCESS, SPONSORSHIP_MODERATE, PAYMENT_REFUND];

    expect((await api().post(`${ADMIN_PAYMENTS}/${payment._id}/refund`).send({})).status).toBe(401);
    expect((await refund('not-a-token', payment._id)).status).toBe(401);

    expect(provider).not.toHaveBeenCalled();
    expect((await SpacePayment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PAID);
  });

  it('an account that is not the extended role gains nothing from the grants', async () => {
    const customer = await registerAndLogin();
    const payment = await paidPayment();
    grant.extra = [ADMIN_PANEL_ACCESS, SPONSORSHIP_MODERATE, PAYMENT_REFUND];

    expect((await refund(customer.token, payment._id)).status).toBe(403);
    expect((await SpacePayment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PAID);
  });
});

describe('GET /admin/ad-payments', () => {
  const list = (token) => authed(token).get(ADMIN_PAYMENTS);

  it('is allowed with SPONSORSHIP_MODERATE and PAYMENT_READ_ANY', async () => {
    const account = await operator();
    await paidPayment();
    grant.extra = [ADMIN_PANEL_ACCESS, SPONSORSHIP_MODERATE, PAYMENT_READ_ANY];

    const res = await list(account.token);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThan(0);
  });

  for (const [label, permissions] of [
    ['SPONSORSHIP_MODERATE only', [ADMIN_PANEL_ACCESS, SPONSORSHIP_MODERATE]],
    ['PAYMENT_READ_ANY only', [ADMIN_PANEL_ACCESS, PAYMENT_READ_ANY]],
    ['the refund permission in place of the read one', [ADMIN_PANEL_ACCESS, SPONSORSHIP_MODERATE, PAYMENT_REFUND]],
    ['neither', [ADMIN_PANEL_ACCESS]],
  ]) {
    it(`is denied with ${label}`, async () => {
      const account = await operator();
      grant.extra = permissions;

      expect((await list(account.token)).status).toBe(403);
    });
  }

  it('is denied without a session', async () => {
    expect((await api().get(ADMIN_PAYMENTS)).status).toBe(401);
  });
});
