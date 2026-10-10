import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import { ROLES } from '../../src/constants/roles.js';
import User from '../../src/models/User.js';
import PlatformSetting from '../../src/models/PlatformSetting.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';

/**
 * ==========================================================================
 *  THE DESTINATION COOLING-OFF PERIOD IS AN ADMINISTRATOR'S SETTING
 * ==========================================================================
 *
 * After a payout destination changes, nothing is paid to it for
 * `destinationChangeCoolingHours` — 24 by default. It is the account-takeover
 * defence: repoint the bank details, collect the next payout.
 *
 * The settings service has always applied the field and the settings response
 * has always shown it. The validation schema did not declare it, so
 * `PATCH /admin/settings` dropped it and answered 200 with nothing changed: the
 * period could only be altered by writing to the database.
 *
 * What these pin down:
 *
 *   an administrator can set it, and the payout service obeys the new value
 *   nobody else can
 *   it takes whole hours between 0 and 720, and nothing else
 *   left alone, it is still 24 — and changing other terms does not move it
 */

const SETTINGS = '/api/v1/admin/settings';
const VENDOR = '/api/v1/vendor';

const BANK = {
  accountHolderName: 'Test Traders Pvt Ltd',
  accountNumber: '123456789012',
  confirmAccountNumber: '123456789012',
  ifsc: 'HDFC0001234',
  bankName: 'HDFC Bank',
};

beforeEach(async () => {
  await PlatformSetting.deleteMany({});
  platformSettingsService.invalidate();
});

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

const coolingHours = async () => {
  platformSettingsService.invalidate();
  return (await platformSettingsService.settlementConfig({ fresh: true })).destinationChangeCoolingHours;
};

describe('the default', () => {
  it('is 24 hours, with nothing configured', async () => {
    const admin = await adminAccount();

    const response = await authed(admin.token).get(SETTINGS);

    expect(response.status).toBe(200);
    expect(response.body.data.settings.settlement.destinationChangeCoolingHours).toBe(24);
    expect(await coolingHours()).toBe(24);
  });

  it('is not moved by changing other settlement terms', async () => {
    const admin = await adminAccount();

    const response = await authed(admin.token)
      .patch(SETTINGS)
      .send({ settlement: { sellerHoldDays: 3, minimumPayoutAmount: 5000 } });

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.data.settings.settlement).toMatchObject({
      sellerHoldDays: 3,
      minimumPayoutAmount: 5000,
      destinationChangeCoolingHours: 24,
    });
  });
});

describe('an administrator sets it', () => {
  it('and the value is saved and read back', async () => {
    const admin = await adminAccount();

    const response = await authed(admin.token)
      .patch(SETTINGS)
      .send({ settlement: { destinationChangeCoolingHours: 48 } });

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.data.settings.settlement.destinationChangeCoolingHours).toBe(48);

    const read = await authed(admin.token).get(SETTINGS);
    expect(read.body.data.settings.settlement.destinationChangeCoolingHours).toBe(48);
    expect(await coolingHours()).toBe(48);
  });

  it('and leaves every other settlement term where it was', async () => {
    const admin = await adminAccount();
    const before = (await authed(admin.token).get(SETTINGS)).body.data.settings.settlement;

    const response = await authed(admin.token)
      .patch(SETTINGS)
      .send({ settlement: { destinationChangeCoolingHours: 0 } });

    expect(response.body.data.settings.settlement).toEqual({ ...before, destinationChangeCoolingHours: 0 });
  });

  /**
   * Applied, not merely stored. A seller with a destination saved a moment ago
   * asks to be paid: the cooling-off check is what answers while the period is
   * running, and it is no longer what answers once the period is zero. (They
   * have earned nothing, so the request is still refused — for that reason.)
   */
  it('and the payout service obeys it', async () => {
    const admin = await adminAccount();
    const seller = await approvedSellerAccount();
    const saved = await authed(seller.token).put(`${VENDOR}/payouts/destination`).send(BANK);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    const cooling = await authed(seller.token).post(`${VENDOR}/payouts`).send({ idempotencyKey: 'cooling-setting-01' });
    expect(cooling.status).toBe(409);
    expect(cooling.body.message).toMatch(/changed recently/i);

    const set = await authed(admin.token).patch(SETTINGS).send({ settlement: { destinationChangeCoolingHours: 0 } });
    expect(set.status).toBe(200);

    const after = await authed(seller.token).post(`${VENDOR}/payouts`).send({ idempotencyKey: 'cooling-setting-02' });
    expect(after.status).toBe(400);
    expect(after.body.message).toMatch(/nothing payable/i);
    expect(after.body.message).not.toMatch(/changed recently/i);

    // And back on again, it bites again.
    await authed(admin.token).patch(SETTINGS).send({ settlement: { destinationChangeCoolingHours: 24 } });
    const again = await authed(seller.token).post(`${VENDOR}/payouts`).send({ idempotencyKey: 'cooling-setting-03' });
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/changed recently/i);
  });
});

describe('nobody else can', () => {
  it.each([
    ['a customer', () => registerAndLogin({ role: ROLES.CUSTOMER })],
    ['a business buyer', () => registerAndLogin({ role: ROLES.B2B_BUYER })],
    ['an approved seller', () => approvedSellerAccount()],
  ])('%s is refused, and the period does not move', async (_who, account) => {
    const { token } = await account();

    const response = await authed(token).patch(SETTINGS).send({ settlement: { destinationChangeCoolingHours: 0 } });

    expect(response.status).toBe(403);
    expect(await coolingHours()).toBe(24);
  });

  it('a caller who is not signed in is refused', async () => {
    const response = await api().patch(SETTINGS).send({ settlement: { destinationChangeCoolingHours: 0 } });

    expect(response.status).toBe(401);
    expect(await coolingHours()).toBe(24);
  });
});

describe('only whole hours from 0 to 720', () => {
  it.each([
    ['a negative number', -1],
    ['more than thirty days', 721],
    ['a fraction', 1.5],
    ['a string', '0'],
    ['null', null],
  ])('%s is rejected, and the period does not move', async (_what, value) => {
    const admin = await adminAccount();

    const response = await authed(admin.token)
      .patch(SETTINGS)
      .send({ settlement: { destinationChangeCoolingHours: value } });

    expect(response.status).toBe(422);
    expect(await coolingHours()).toBe(24);
  });

  it.each([0, 720])('%i is accepted', async (value) => {
    const admin = await adminAccount();

    const response = await authed(admin.token)
      .patch(SETTINGS)
      .send({ settlement: { destinationChangeCoolingHours: value } });

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(await coolingHours()).toBe(value);
  });
});
