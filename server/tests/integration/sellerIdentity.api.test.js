import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeUser, makeSeller } from '../helpers/factories.js';
import User from '../../src/models/User.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import { ROLES, SELF_ASSIGNABLE_ROLES } from '../../src/constants/roles.js';
import { SELLER_STATUS } from '../../src/constants/status.js';

/**
 * ==========================================================================
 *  A ROLE IS NOT A SELLER
 * ==========================================================================
 *
 * Seller identity is a SellerProfile. The VENDOR role is what a seller's token
 * carries once they have one — useful for authorising a request, and no
 * evidence at all that the account is registered to sell.
 *
 * Those two came apart because VENDOR was self-assignable at signup. Choosing
 * "Vendor" on the registration form granted every seller permission without
 * creating the profile that gives them meaning, and the result was an account
 * the portal welcomed into a seller workspace and the API refused on every
 * page: "This account is not registered as a seller". Both halves were behaving
 * correctly and they disagreed, which is the worst kind of bug to be handed as
 * a user.
 *
 * These specs pin the seam shut from both sides — the role cannot be claimed,
 * and an account that somehow holds it without a profile is still not a seller.
 */

const VENDOR_SURFACES = [
  '/api/v1/vendor/notifications?page=1&limit=5',
  '/api/v1/vendor/notifications/unread-count',
  '/api/v1/vendor/settlements/balance',
  '/api/v1/vendor/settlements?page=1&limit=5',
  '/api/v1/vendor/payouts?page=1&limit=5',
  '/api/v1/vendor/products?limit=5',
];

const register = (body) => api().post('/api/v1/auth/register').send(body);

const account = (overrides = {}) => ({
  firstName: 'Role',
  lastName: 'Probe',
  email: `role.probe.${Date.now()}.${Math.floor(Math.random() * 1e6)}@example.com`,
  password: 'Str0ngPassword1',
  ...overrides,
});

describe('the VENDOR role cannot be claimed at signup', () => {
  it('is not offered as a self-assignable role', () => {
    expect(SELF_ASSIGNABLE_ROLES).not.toContain(ROLES.VENDOR);
    // The reason it is absent, restated so a future edit has to argue with it:
    // selling is a profile plus an administrator's decision.
    expect(SELF_ASSIGNABLE_ROLES).not.toContain(ROLES.ADMIN);
  });

  /**
   * THE HARDENING, STATED AS A TEST.
   *
   * Before this, the same request answered 201 and handed back a token holding
   * every seller permission.
   */
  it('refuses a registration that asks for it', async () => {
    const body = account({ role: ROLES.VENDOR });

    const res = await register(body);

    expect(res.status).toBe(422);
    expect(await User.findOne({ email: body.email }), 'the account was created anyway').toBeNull();
  });

  it('still allows the roles a visitor may legitimately choose', async () => {
    for (const role of SELF_ASSIGNABLE_ROLES) {
      const body = account({ role });
      const res = await register(body);

      expect(res.status, `${role} should be self-assignable`).toBe(201);
      expect(res.body.data.user.roles).toContain(role);
    }
  });

  it('creates a plain CUSTOMER with no seller profile by default', async () => {
    const body = account();

    const res = await register(body);

    expect(res.status).toBe(201);
    expect(res.body.data.user.roles).toEqual([ROLES.CUSTOMER]);

    const user = await User.findOne({ email: body.email });
    expect(await SellerProfile.countDocuments({ user: user._id })).toBe(0);
  });
});

describe('holding the VENDOR role without a profile is not being a seller', () => {
  /**
   * The state the defect produced. It cannot be reached through the API any
   * more, so the fixture builds it directly — the point is what the server does
   * when it exists, not how it got there. Accounts in exactly this shape are
   * still in the wild.
   */
  async function roleWithoutProfile() {
    const user = await makeUser({ roles: [ROLES.VENDOR] });
    const signIn = await api()
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: 'TestPassword123' });

    expect(signIn.status).toBe(200);
    expect(signIn.body.data.user.roles).toContain(ROLES.VENDOR);
    expect(await SellerProfile.countDocuments({ user: user._id })).toBe(0);

    return signIn.body.data.accessToken;
  }

  it('answers isSeller:false from the canonical endpoint', async () => {
    const token = await roleWithoutProfile();

    const me = await authed(token).get('/api/v1/vendor/me');

    // 200, not 403: "you are not a seller yet" is an answer, not a refusal —
    // it is what the Become-a-seller page needs in order to offer the form.
    expect(me.status).toBe(200);
    expect(me.body.data.isSeller).toBe(false);
    expect(me.body.data.seller).toBeNull();
  });

  it('is refused by every vendor surface, despite the permissions', async () => {
    const token = await roleWithoutProfile();

    for (const path of VENDOR_SURFACES) {
      const res = await authed(token).get(path);
      expect(res.status, path).toBe(403);
      expect(res.body.message).toMatch(/not registered as a seller/i);
    }
  });

  it('can still register as a seller, and then it IS one', async () => {
    const user = await makeUser({ roles: [ROLES.VENDOR] });
    const signIn = await api()
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: 'TestPassword123' });
    const token = signIn.body.data.accessToken;

    const created = await authed(token).post('/api/v1/vendor/register').send({
      businessName: `Late Registration Traders ${Date.now()}`,
      sellerType: 'WHOLESALER',
    });
    expect(created.status).toBe(201);

    const me = await authed(token).get('/api/v1/vendor/me');
    expect(me.body.data.isSeller).toBe(true);
    expect(me.body.data.seller.status).toBe(SELLER_STATUS.PENDING);

    // ONE IDENTITY. Registering did not mint a second user or a second profile,
    // and the profile that appeared belongs to the account that asked for it.
    expect(await User.countDocuments({ email: user.email })).toBe(1);
    expect(await SellerProfile.countDocuments({ user: user._id })).toBe(1);
  });
});

/**
 * The test helper is part of the contract now.
 *
 * `registerAndLogin({ role: VENDOR })` used to claim the role at signup — the
 * same shortcut that produced accounts with a seller's permissions and no
 * seller's profile. Twenty-four call sites depended on it. Rather than teach
 * each of them a new incantation, the helper was taught the real road:
 * register, become a seller, sign in again.
 *
 * That makes it worth testing. A helper that silently minted a token, or
 * quietly created a second profile, would leave every suite that uses it
 * asserting against a shape the product cannot produce.
 */
describe('the seller test helper walks the real registration path', () => {
  it('returns an authenticated VENDOR with exactly one profile', async () => {
    const account = await registerAndLogin({ role: ROLES.VENDOR });

    // The token is real and carries the role the grant added.
    const me = await authed(account.token).get('/api/v1/users/me');
    expect(me.status).toBe(200);
    expect(me.body.data.user.roles).toContain(ROLES.VENDOR);

    // The profile came from `/vendor/register`, so it is PENDING.
    const seller = await authed(account.token).get('/api/v1/vendor/me');
    expect(seller.status).toBe(200);
    expect(seller.body.data.isSeller).toBe(true);
    expect(seller.body.data.seller.status).toBe(SELLER_STATUS.PENDING);

    // ONE IDENTITY.
    const user = await User.findOne({ email: account.email });
    expect(await User.countDocuments({ email: account.email })).toBe(1);
    expect(await SellerProfile.countDocuments({ user: user._id })).toBe(1);
    expect(user.roles).toContain(ROLES.VENDOR);
  });

  it('did NOT claim the role through public registration', async () => {
    // The account exists and holds VENDOR, but the signup that created it could
    // not have asked for it — the endpoint refuses.
    const refused = await register(account({ role: ROLES.VENDOR }));
    expect(refused.status).toBe(422);
  });

  it('adjusting the status does not add a second profile', async () => {
    const seller = await registerAndLogin({ role: ROLES.VENDOR });
    const user = await User.findOne({ email: seller.email });

    await makeSeller({ user, status: SELLER_STATUS.APPROVED });

    expect(await SellerProfile.countDocuments({ user: user._id })).toBe(1);
    const profile = await SellerProfile.findOne({ user: user._id });
    expect(profile.status).toBe(SELLER_STATUS.APPROVED);

    // And the approved seller can now reach what an approved seller reaches.
    const signIn = await api()
      .post('/api/v1/auth/login')
      .send({ email: seller.email, password: seller.password });
    expect((await authed(signIn.body.data.accessToken).get('/api/v1/vendor/settlements/balance')).status).toBe(200);
  });
});

describe('a registered seller is a seller in every state', () => {
  it.each([
    ['PENDING', SELLER_STATUS.PENDING],
    ['APPROVED', SELLER_STATUS.APPROVED],
    ['SUSPENDED', SELLER_STATUS.SUSPENDED],
    ['REJECTED', SELLER_STATUS.REJECTED],
  ])('%s reports isSeller:true', async (_label, status) => {
    const user = await makeUser({ roles: [ROLES.CUSTOMER, ROLES.VENDOR] });
    await makeSeller({ user, status });

    const signIn = await api()
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: 'TestPassword123' });

    const me = await authed(signIn.body.data.accessToken).get('/api/v1/vendor/me');

    expect(me.status).toBe(200);
    expect(me.body.data.isSeller).toBe(true);
    expect(me.body.data.seller.status).toBe(status);
  });

  it('a plain customer reports isSeller:false and is refused the workspace', async () => {
    const customer = await registerAndLogin();

    const me = await authed(customer.token).get('/api/v1/vendor/me');
    expect(me.status).toBe(200);
    expect(me.body.data.isSeller).toBe(false);

    for (const path of VENDOR_SURFACES) {
      expect((await authed(customer.token).get(path)).status, path).toBe(403);
    }
  });
});
