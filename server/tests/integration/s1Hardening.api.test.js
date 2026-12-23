import { describe, it, expect, afterEach } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import User from '../../src/models/User.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import PlatformSetting, { SETTINGS_KEY } from '../../src/models/PlatformSetting.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { SELLER_REGISTRATION_CLOSED } from '../../src/services/seller.service.js';
import { ROLES } from '../../src/constants/roles.js';

/**
 * SaaS slice S1 — safety groundwork.
 *
 *   - Admin → Settings → "Seller registration" is enforced (it was stored and
 *     shown, but never read).
 *   - The admin seller LIST masks PAN; the seller's own profile does not.
 *
 * The VENDOR + AFFILIATE workspace guard is in accountTypes.api.test.js, next
 * to the legacy-account fixtures; the ad link rule is in
 * spaceContent.api.test.js; the migration gate is a unit test.
 */

const ADMIN = '/api/v1/admin';

async function adminAccount() {
  const admin = await registerAndLogin();
  await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
  return admin;
}

const sellerBody = () => ({
  businessName: `Switch Traders ${new mongoose.Types.ObjectId().toString().slice(-6)}`,
  sellerType: 'RETAILER',
});

afterEach(async () => {
  // Leave the switch as every other suite expects it: open.
  await PlatformSetting.current();
  await PlatformSetting.updateOne(
    { key: SETTINGS_KEY },
    { $set: { 'limits.sellerRegistrationOpen': true } },
  );
  platformSettingsService.invalidate();
});

describe('seller registration switch', () => {
  it('is open by default, and says so to the onboarding page', async () => {
    const options = await api().get('/api/v1/auth/registration-options');
    expect(options.status).toBe(200);
    expect(options.body.data.sellerRegistrationOpen).toBe(true);

    const customer = await registerAndLogin();
    const res = await authed(customer.token).post('/api/v1/vendor/register').send(sellerBody());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it('closed through Admin → Settings: new registrations are refused and nothing is written', async () => {
    const admin = await adminAccount();
    const closed = await authed(admin.token)
      .patch(`${ADMIN}/settings`)
      .send({ limits: { sellerRegistrationOpen: false } });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);

    const options = await api().get('/api/v1/auth/registration-options');
    expect(options.body.data.sellerRegistrationOpen).toBe(false);

    const customer = await registerAndLogin();
    const res = await authed(customer.token).post('/api/v1/vendor/register').send(sellerBody());
    expect(res.status).toBe(403);
    expect(res.body.message).toBe(SELLER_REGISTRATION_CLOSED);
    expect(res.body.errors).toEqual([
      { field: 'sellerRegistration', message: 'SELLER_REGISTRATION_CLOSED' },
    ]);

    const user = await User.findById(customer.user.id);
    expect(user.roles).not.toContain(ROLES.VENDOR);
    expect(await SellerProfile.countDocuments({ user: user._id })).toBe(0);

    // Reopened, the same account can register.
    await authed(admin.token)
      .patch(`${ADMIN}/settings`)
      .send({ limits: { sellerRegistrationOpen: true } });
    const again = await authed(customer.token).post('/api/v1/vendor/register').send(sellerBody());
    expect(again.status, JSON.stringify(again.body)).toBe(201);
  });

  it('closed: a seller who already registered carries on as before', async () => {
    const admin = await adminAccount();
    const pending = await registerAndLogin();
    expect(
      (await authed(pending.token).post('/api/v1/vendor/register').send(sellerBody())).status,
    ).toBe(201);

    await authed(admin.token)
      .patch(`${ADMIN}/settings`)
      .send({ limits: { sellerRegistrationOpen: false } });

    const me = await authed(pending.token).get('/api/v1/vendor/me');
    expect(me.status, JSON.stringify(me.body)).toBe(200);
    expect(me.body.data.isSeller).toBe(true);

    const profile = await authed(pending.token)
      .patch('/api/v1/vendor/profile')
      .send({ contactPerson: 'Asha Kumar' });
    expect(profile.status, JSON.stringify(profile.body)).toBe(200);
  });
});

describe('admin seller list', () => {
  it('masks PAN in the list; the seller still sees their own in full', async () => {
    const admin = await adminAccount();
    const owner = await registerAndLogin();
    await authed(owner.token).post('/api/v1/vendor/register').send(sellerBody());
    const { seller } = await makeSeller({
      user: { _id: owner.user.id },
      panNumber: 'ABCDE1234F',
    });

    const list = await authed(admin.token).get(`${ADMIN}/sellers`).query({ limit: 100 });
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const row = list.body.data.find((item) => item.id === String(seller._id));
    expect(row, 'the seller is listed').toBeTruthy();
    expect(row.panNumber).toBe('ABCDE****F');

    const own = await authed(owner.token).get('/api/v1/vendor/me');
    expect(own.body.data.seller.panNumber).toBe('ABCDE1234F');
  });
});
