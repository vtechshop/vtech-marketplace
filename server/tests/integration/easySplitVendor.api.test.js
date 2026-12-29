import { describe, it, expect, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import User from '../../src/models/User.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import EasySplitVendor, { cashfreeVendorIdFor } from '../../src/models/EasySplitVendor.js';
import AuditLog, { AUDIT_ACTIONS } from '../../src/models/AuditLog.js';
import { ROLES } from '../../src/constants/roles.js';
import { replaceEasySplitClientForTests, VENDOR_OUTCOME } from '../../src/services/easySplit/index.js';
import easySplitVendorService from '../../src/services/easySplitVendor.service.js';

/**
 * CASHFREE EASY SPLIT — vendor onboarding, end to end against the database.
 *
 * Cashfree itself is replaced by a recording stand-in (`fakeCashfree`), so these
 * prove OUR rules: who may submit, what is sent, what is kept, the states, and
 * that a vendor is never registered twice. The real HTTP client has its own
 * unit tests; the sandbox is still the final word.
 */

const VENDOR = '/api/v1/vendor/payouts/easy-split';
const ADMIN = '/api/v1/admin/payouts/easy-split/vendors';
const ACCOUNT = '123456789012';

afterEach(() => replaceEasySplitClientForTests(null));

/** A Cashfree stand-in that records every call and answers as told. */
function fakeCashfree({ exists = false, status = 'IN_BENE_CREATION', create, read } = {}) {
  const calls = [];
  const vendors = new Map();
  const client = {
    name: 'fake',
    calls,
    vendors,
    async getVendor(vendorId) {
      calls.push({ op: 'get', vendorId });
      if (read) return read(vendorId, vendors);
      if (vendors.has(vendorId)) return { outcome: VENDOR_OUTCOME.FOUND, ...vendors.get(vendorId) };
      if (exists) return { outcome: VENDOR_OUTCOME.FOUND, status: 'ACTION_REQUIRED', remarks: 'Invalid bank account' };
      return { outcome: VENDOR_OUTCOME.NOT_FOUND };
    },
    async createVendor(body) {
      calls.push({ op: 'create', body });
      if (create) return create(body, vendors);
      vendors.set(body.vendor_id, { status, remarks: null });
      return { outcome: VENDOR_OUTCOME.ACCEPTED, status, remarks: null };
    },
    async updateVendor(vendorId, body) {
      calls.push({ op: 'update', vendorId, body });
      vendors.set(vendorId, { status, remarks: null });
      return { outcome: VENDOR_OUTCOME.ACCEPTED, status, remarks: null };
    },
  };
  replaceEasySplitClientForTests(client);
  return client;
}

async function approvedSeller(overrides = {}) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({
    user: { _id: account.user.id },
    panNumber: 'ABCDE1234F',
    gstNumber: '29ABCDE1234F1Z5',
    businessEmail: `biz-${crypto.randomUUID()}@example.test`,
    businessPhone: '+91 98765 43210',
    ...overrides,
  });
  return { ...account, seller };
}

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

const bankForm = (overrides = {}) => ({
  accountHolderName: 'Asha Rao',
  accountNumber: ACCOUNT,
  confirmAccountNumber: ACCOUNT,
  ifsc: 'hdfc0001234',
  ...overrides,
});

describe('reading the registration', () => {
  it('starts NOT_SUBMITTED, not eligible, and says whether Easy Split is enabled', async () => {
    fakeCashfree();
    const vendor = await approvedSeller();
    const res = await authed(vendor.token).get(VENDOR);
    expect(res.status).toBe(200);
    expect(res.body.data.enabled).toBe(true);
    expect(res.body.data.easySplit).toMatchObject({ status: 'NOT_SUBMITTED', eligible: false, canSubmit: true, bank: null });
  });

  it('is for approved sellers only', async () => {
    fakeCashfree();
    const pending = await registerAndLogin({ role: ROLES.VENDOR }); // PENDING after /vendor/register
    expect((await authed(pending.token).get(VENDOR)).status).toBe(403);
    expect((await authed(pending.token).post(VENDOR).send(bankForm())).status).toBe(403);
  });
});

describe('submitting to Cashfree', () => {
  it('sends KYC from the registration plus the bank details, and stores only masked data', async () => {
    const cashfree = fakeCashfree();
    const vendor = await approvedSeller();

    const res = await authed(vendor.token).post(VENDOR).send(bankForm());

    expect(res.status).toBe(200);
    expect(res.body.data.easySplit).toMatchObject({
      status: 'PENDING',
      eligible: false,
      canSubmit: false,
      bank: { last4: '9012', ifsc: 'HDFC0001234', accountHolderName: 'Asha Rao' },
      kyc: { panMasked: 'XXXXXX234F', gstin: '29ABCDE1234F1Z5' },
    });
    // The response never echoes the account number.
    expect(JSON.stringify(res.body)).not.toContain(ACCOUNT);

    // Read first, then create, with a deterministic vendor id.
    const vendorId = cashfreeVendorIdFor(vendor.seller._id);
    expect(cashfree.calls.map((call) => call.op)).toEqual(['get', 'create']);
    const sent = cashfree.calls[1].body;
    expect(sent).toMatchObject({
      vendor_id: vendorId,
      status: 'ACTIVE',
      phone: '9876543210',
      verify_account: true,
      bank: { account_number: ACCOUNT, account_holder: 'Asha Rao', ifsc: 'HDFC0001234' },
      kyc_details: { account_type: 'BUSINESS', pan: 'ABCDE1234F', gst: '29ABCDE1234F1Z5' },
    });

    // The database has no full account number and no full PAN anywhere.
    const raw = await EasySplitVendor.collection.findOne({ seller: vendor.seller._id });
    const stored = JSON.stringify(raw);
    expect(stored).not.toContain(ACCOUNT);
    expect(stored).not.toContain('ABCDE1234F"');
    expect(raw.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(raw.cashfreeVendorId).toBe(vendorId);

    // Audited, masked.
    const audit = await AuditLog.findOne({ action: AUDIT_ACTIONS.EASY_SPLIT_VENDOR_SUBMITTED }).lean();
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit)).not.toContain(ACCOUNT);
  });

  it('becomes eligible only once Cashfree reports ACTIVE', async () => {
    const cashfree = fakeCashfree();
    const vendor = await approvedSeller();
    await authed(vendor.token).post(VENDOR).send(bankForm());
    expect(await easySplitVendorService.activeVendorIdFor(vendor.seller._id)).toBeNull();

    cashfree.vendors.set(cashfreeVendorIdFor(vendor.seller._id), { status: 'ACTIVE', remarks: null });
    const res = await authed(vendor.token).post(`${VENDOR}/refresh`).send({});

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ checked: true, easySplit: { status: 'ACTIVE', eligible: true, reason: null } });
    expect(await easySplitVendorService.activeVendorIdFor(vendor.seller._id)).toBe(cashfreeVendorIdFor(vendor.seller._id));
    const record = await EasySplitVendor.findOne({ seller: vendor.seller._id });
    expect(record.activatedAt).toBeInstanceOf(Date);
    expect(await AuditLog.exists({ action: AUDIT_ACTIONS.EASY_SPLIT_VENDOR_STATUS_CHANGED })).toBeTruthy();
  });

  it('refuses a second submission while one is PENDING or ACTIVE, without calling Cashfree', async () => {
    const cashfree = fakeCashfree();
    const vendor = await approvedSeller();
    await authed(vendor.token).post(VENDOR).send(bankForm());
    const callsAfterFirst = cashfree.calls.length;

    const again = await authed(vendor.token).post(VENDOR).send(bankForm());
    expect(again.status).toBe(409);
    expect(cashfree.calls.length).toBe(callsAfterFirst);

    cashfree.vendors.set(cashfreeVendorIdFor(vendor.seller._id), { status: 'ACTIVE' });
    await authed(vendor.token).post(`${VENDOR}/refresh`).send({});
    expect((await authed(vendor.token).post(VENDOR).send(bankForm())).status).toBe(409);
  });

  it('lets only one of two simultaneous submissions through', async () => {
    const cashfree = fakeCashfree();
    const vendor = await approvedSeller();
    const [a, b] = await Promise.all([
      authed(vendor.token).post(VENDOR).send(bankForm()),
      authed(vendor.token).post(VENDOR).send(bankForm()),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(cashfree.calls.filter((call) => call.op === 'create')).toHaveLength(1);
  });

  it('records a Cashfree refusal as FAILED with its reason, and allows a corrected resubmission', async () => {
    let refuse = true;
    const cashfree = fakeCashfree({
      create: (body, vendors) => {
        if (refuse) return { outcome: VENDOR_OUTCOME.REJECTED, message: 'Invalid IFSC for this bank' };
        vendors.set(body.vendor_id, { status: 'IN_BENE_CREATION' });
        return { outcome: VENDOR_OUTCOME.ACCEPTED, status: 'IN_BENE_CREATION' };
      },
    });
    const vendor = await approvedSeller();

    const failed = await authed(vendor.token).post(VENDOR).send(bankForm());
    expect(failed.status).toBe(200);
    expect(failed.body.data.easySplit).toMatchObject({ status: 'FAILED', canSubmit: true, reason: 'Invalid IFSC for this bank', bank: null });

    refuse = false;
    const retried = await authed(vendor.token).post(VENDOR).send(bankForm());
    expect(retried.body.data.easySplit.status).toBe('PENDING');
    expect(cashfree.calls.filter((call) => call.op === 'create')).toHaveLength(2);
    expect((await EasySplitVendor.findOne({ seller: vendor.seller._id })).submissionCount).toBe(2);
  });

  it('turns a Cashfree ACTION_REQUIRED into REJECTED, and resubmits by UPDATING the same vendor', async () => {
    const cashfree = fakeCashfree();
    const vendor = await approvedSeller();
    const vendorId = cashfreeVendorIdFor(vendor.seller._id);
    await authed(vendor.token).post(VENDOR).send(bankForm());

    cashfree.vendors.set(vendorId, { status: 'ACTION_REQUIRED', remarks: 'Invalid bank account' });
    const checked = await authed(vendor.token).post(`${VENDOR}/refresh`).send({});
    expect(checked.body.data.easySplit).toMatchObject({ status: 'REJECTED', canSubmit: true, reason: 'Invalid bank account' });

    const resubmitted = await authed(vendor.token).post(VENDOR).send(bankForm({ accountNumber: '998877665544', confirmAccountNumber: '998877665544' }));
    expect(resubmitted.body.data.easySplit).toMatchObject({ status: 'PENDING', bank: { last4: '5544' } });
    // Never a second create: the existing vendor is updated.
    expect(cashfree.calls.filter((call) => call.op === 'create')).toHaveLength(1);
    expect(cashfree.calls.filter((call) => call.op === 'update')).toHaveLength(1);
    expect(cashfree.calls.at(-1).vendorId).toBe(vendorId);
  });

  it('keeps a lost answer PENDING, then settles it by reading the vendor back', async () => {
    let lost = true;
    const cashfree = fakeCashfree({
      create: (body, vendors) => {
        vendors.set(body.vendor_id, { status: 'IN_BENE_CREATION' }); // it DID reach Cashfree
        return lost ? { outcome: VENDOR_OUTCOME.UNKNOWN } : { outcome: VENDOR_OUTCOME.ACCEPTED, status: 'IN_BENE_CREATION' };
      },
    });
    const vendor = await approvedSeller();

    const res = await authed(vendor.token).post(VENDOR).send(bankForm());
    expect(res.body.data.easySplit).toMatchObject({ status: 'PENDING', canSubmit: false });
    expect((await EasySplitVendor.findOne({ seller: vendor.seller._id })).gatewayStatus).toBe('UNCONFIRMED');

    lost = false;
    cashfree.vendors.set(cashfreeVendorIdFor(vendor.seller._id), { status: 'ACTIVE' });
    const settled = await authed(vendor.token).post(`${VENDOR}/refresh`).send({});
    expect(settled.body.data.easySplit.status).toBe('ACTIVE');
    expect(cashfree.calls.filter((call) => call.op === 'create')).toHaveLength(1);
  });

  it('marks a lost submission that never reached Cashfree as FAILED, so it can be retried', async () => {
    fakeCashfree({ create: () => ({ outcome: VENDOR_OUTCOME.UNKNOWN }) });
    const vendor = await approvedSeller();
    await authed(vendor.token).post(VENDOR).send(bankForm());
    const res = await authed(vendor.token).post(`${VENDOR}/refresh`).send({});
    expect(res.body.data.easySplit).toMatchObject({ status: 'FAILED', canSubmit: true });
  });

  it('changes nothing when Cashfree cannot be read before submitting', async () => {
    const cashfree = fakeCashfree({ read: () => ({ outcome: VENDOR_OUTCOME.UNKNOWN }) });
    const vendor = await approvedSeller();
    const res = await authed(vendor.token).post(VENDOR).send(bankForm());
    expect(res.status).toBe(503);
    expect(cashfree.calls.some((call) => call.op === 'create')).toBe(false);
    const record = await EasySplitVendor.findOne({ seller: vendor.seller._id });
    expect(record).toMatchObject({ status: 'NOT_SUBMITTED', lockedAt: null });
  });

  it('asks for missing KYC before contacting Cashfree', async () => {
    const cashfree = fakeCashfree();
    const vendor = await approvedSeller({ panNumber: null });
    const res = await authed(vendor.token).post(VENDOR).send(bankForm());
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/PAN/);
    expect(cashfree.calls).toHaveLength(0);
  });

  it('validates the bank form', async () => {
    fakeCashfree();
    const vendor = await approvedSeller();
    expect((await authed(vendor.token).post(VENDOR).send(bankForm({ confirmAccountNumber: '1' }))).status).toBe(422);
    expect((await authed(vendor.token).post(VENDOR).send(bankForm({ ifsc: 'BAD' }))).status).toBe(422);
  });

  it('refuses a bank account already registered to another seller', async () => {
    fakeCashfree();
    const first = await approvedSeller();
    await authed(first.token).post(VENDOR).send(bankForm());
    const second = await approvedSeller();
    const res = await authed(second.token).post(VENDOR).send(bankForm());
    expect(res.status).toBe(409);
  });
});

describe('when Easy Split is not enabled (Razorpay deployments)', () => {
  it('reads as disabled and refuses submission without touching anything', async () => {
    replaceEasySplitClientForTests(false);
    const vendor = await approvedSeller();

    const read = await authed(vendor.token).get(VENDOR);
    expect(read.status).toBe(200);
    expect(read.body.data.enabled).toBe(false);

    const submit = await authed(vendor.token).post(VENDOR).send(bankForm());
    expect(submit.status).toBe(503);
    expect(submit.body.message).toMatch(/not enabled/);
    expect((await EasySplitVendor.findOne({ seller: vendor.seller._id })).status).toBe('NOT_SUBMITTED');

    // The existing payout destination (RazorpayX) is a separate path and still works.
    expect((await authed(vendor.token).get('/api/v1/vendor/payouts/destination')).status).toBe(200);
  });
});

describe('Cashfree vendor status webhook', () => {
  const sign = (ts, raw) => crypto.createHmac('sha256', 'cashfree-test-client-secret').update(`${ts}${raw}`).digest('base64');

  it('re-reads the vendor named by a signed callback, ignoring the payload status', async () => {
    const cashfree = fakeCashfree();
    const vendor = await approvedSeller();
    await authed(vendor.token).post(VENDOR).send(bankForm());
    const vendorId = cashfreeVendorIdFor(vendor.seller._id);
    cashfree.vendors.set(vendorId, { status: 'ACTIVE' });

    // The payload claims BLOCKED; Cashfree's own record says ACTIVE, and wins.
    const raw = JSON.stringify({
      type: 'VENDOR_STATUS_UPDATE',
      data: { merchant_vendor_id: vendorId, updated_status: 'BLOCKED', account_number: ACCOUNT },
    });
    const ts = String(Date.now());
    const res = await api()
      .post('/api/v1/payments/webhook/cashfree')
      .set('Content-Type', 'application/json')
      .set('x-webhook-timestamp', ts)
      .set('x-webhook-signature', sign(ts, raw))
      .send(raw);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ processed: true, status: 'ACTIVE' });
    const record = await EasySplitVendor.collection.findOne({ seller: vendor.seller._id });
    expect(JSON.stringify(record)).not.toContain(ACCOUNT);
  });

  it('refuses an unsigned callback', async () => {
    fakeCashfree();
    const raw = JSON.stringify({ type: 'VENDOR_STATUS_UPDATE', data: { merchant_vendor_id: 'vtv_x' } });
    const res = await api()
      .post('/api/v1/payments/webhook/cashfree')
      .set('Content-Type', 'application/json')
      .set('x-webhook-timestamp', '1')
      .set('x-webhook-signature', 'forged')
      .send(raw);
    expect(res.status).toBe(401);
  });
});

describe('admin', () => {
  it('lists registrations with the Cashfree id and history, and can re-check one', async () => {
    const cashfree = fakeCashfree();
    const vendor = await approvedSeller();
    await authed(vendor.token).post(VENDOR).send(bankForm());
    const admin = await adminAccount();

    const list = await authed(admin.token).get(`${ADMIN}?status=PENDING`);
    expect(list.status).toBe(200);
    const row = list.body.data.find((item) => item.sellerId === String(vendor.seller._id));
    expect(row).toMatchObject({ status: 'PENDING', cashfreeVendorId: cashfreeVendorIdFor(vendor.seller._id) });
    expect(row.history.length).toBeGreaterThan(0);
    expect(JSON.stringify(list.body)).not.toContain(ACCOUNT);

    cashfree.vendors.set(cashfreeVendorIdFor(vendor.seller._id), { status: 'ACTIVE' });
    const refreshed = await authed(admin.token).post(`${ADMIN}/${vendor.seller._id}/refresh`).send({});
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.easySplit.status).toBe('ACTIVE');
  });

  it('is closed to sellers', async () => {
    fakeCashfree();
    const vendor = await approvedSeller();
    expect((await authed(vendor.token).get(ADMIN)).status).toBe(403);
  });

  it('answers 404 for an unknown seller', async () => {
    fakeCashfree();
    const admin = await adminAccount();
    const res = await authed(admin.token).post(`${ADMIN}/65f0c0ffee0c0ffee0c0ffe9/refresh`).send({});
    expect(res.status).toBe(404);
  });
});

describe('the seller profile is not changed', () => {
  it('leaves SellerProfile untouched by onboarding', async () => {
    fakeCashfree();
    const vendor = await approvedSeller();
    const before = await SellerProfile.findById(vendor.seller._id).lean();
    await authed(vendor.token).post(VENDOR).send(bankForm());
    const after = await SellerProfile.findById(vendor.seller._id).lean();
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });
});
