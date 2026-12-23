import { describe, it, expect } from 'vitest';
import {
  api,
  authed,
  registerAndLogin,
  applyAsAffiliate,
  setAffiliateProgrammeOpen,
} from '../helpers/api.js';
import { ROLES } from '../../src/constants/roles.js';
import { AFFILIATE_STATUS } from '../../src/constants/status.js';
import User from '../../src/models/User.js';
import AffiliateProfile from '../../src/models/AffiliateProfile.js';
import AuditLog from '../../src/models/AuditLog.js';
import Notification from '../../src/models/Notification.js';
import { up as migrate030 } from '../../migrations/030-affiliate-role-follows-status.js';

/**
 * Affiliate registration and standing (Phase 2).
 *
 *   1. The Create Account page is the ONLY way to apply.
 *   2. While the programme is closed, applying is refused (and nothing is made);
 *      a Super Admin opening it makes it available.
 *   3. Only an APPROVED affiliate holds the AFFILIATE role.
 *   4. A SUSPENDED affiliate keeps read-only access to past earnings and
 *      payouts, and can change nothing.
 *   5. Rejection, suspension and closure are separate, and nothing is deleted.
 *
 * Every assertion that matters reads the database afterwards.
 */

const AUTH = '/api/v1/auth';
const AFFILIATE = '/api/v1/affiliate';
const ADMIN = '/api/v1/admin';

let seq = 0;
const email = () => {
  seq += 1;
  return `affreg.${Date.now().toString(36)}.${seq}@example.test`;
};

const signup = (extra = {}) => ({
  firstName: 'Asha',
  lastName: 'Kumar',
  email: email(),
  password: 'TestPass123',
  ...extra,
});

async function adminAccount() {
  const admin = await registerAndLogin();
  await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
  return admin;
}

const review = (token, affiliateId, body) =>
  authed(token).post(`${ADMIN}/affiliates/${affiliateId}/review`).send(body);

async function approved(admin) {
  const account = await applyAsAffiliate({ displayName: 'Approved Promotions' });
  const res = await review(admin.token, account.affiliateId, { decision: 'ACTIVATE' });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return account;
}

const rolesOf = async (userId) => (await User.findById(userId)).roles;

/* ========================================================================== *
 * The programme switch
 * ========================================================================== */

describe('the affiliate programme switch', () => {
  it('is CLOSED until a Super Admin opens it, and the page can ask (signed out)', async () => {
    const res = await api().get(`${AUTH}/registration-options`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      affiliateRegistrationOpen: false,
      b2bVerificationRequired: false,
      // SaaS S1: the seller onboarding page reads this switch too. Open by default.
      sellerRegistrationOpen: true,
    });
  });

  it('while closed, an application is refused and NO account is created', async () => {
    const body = signup({ affiliateApplication: { displayName: 'Too Early' } });

    const res = await api().post(`${AUTH}/register`).send(body);

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/affiliate registration is currently unavailable/i);
    expect(await User.findOne({ email: body.email }), 'no half-made account').toBeNull();
    expect(await AffiliateProfile.countDocuments({})).toBe(0);
  });

  it('while closed, an ordinary account is still created as usual', async () => {
    const res = await api().post(`${AUTH}/register`).send(signup());
    expect(res.status).toBe(201);
  });

  it('an administrator opening it makes registration available', async () => {
    const admin = await adminAccount();

    const opened = await authed(admin.token)
      .patch(`${ADMIN}/settings`)
      .send({ limits: { affiliateRegistrationOpen: true } });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body.data.settings.limits.affiliateRegistrationOpen).toBe(true);

    expect((await api().get(`${AUTH}/registration-options`)).body.data.affiliateRegistrationOpen)
      .toBe(true);

    const res = await api()
      .post(`${AUTH}/register`)
      .send(signup({ affiliateApplication: { displayName: 'Now Open' } }));
    expect(res.status, JSON.stringify(res.body)).toBe(201);

    // And closing it again closes registration again.
    await authed(admin.token)
      .patch(`${ADMIN}/settings`)
      .send({ limits: { affiliateRegistrationOpen: false } });
    const refused = await api()
      .post(`${AUTH}/register`)
      .send(signup({ affiliateApplication: { displayName: 'Closed Again' } }));
    expect(refused.status).toBe(403);
  });

  it('only an administrator can open it', async () => {
    const customer = await registerAndLogin();

    const res = await authed(customer.token)
      .patch(`${ADMIN}/settings`)
      .send({ limits: { affiliateRegistrationOpen: true } });

    expect(res.status).toBe(403);
    expect((await api().get(`${AUTH}/registration-options`)).body.data.affiliateRegistrationOpen)
      .toBe(false);
  });
});

/* ========================================================================== *
 * Create Account is the only door
 * ========================================================================== */

describe('applying is possible only on Create Account', () => {
  it('creates a customer account and a PENDING application together, without the role', async () => {
    await setAffiliateProgrammeOpen(true);
    const body = signup({
      affiliateApplication: {
        displayName: 'Asha Deals',
        website: 'https://asha.example.test',
        promotionMethod: 'Instagram',
      },
    });

    const res = await api().post(`${AUTH}/register`).send(body);

    expect(res.status).toBe(201);
    expect(res.body.message).toMatch(/pending review/i);
    expect(res.body.data.affiliate.status).toBe(AFFILIATE_STATUS.PENDING);
    expect(res.body.data.affiliate.referralUrl, 'no link before approval').toBeNull();

    const user = await User.findOne({ email: body.email });
    expect(user.roles).toEqual([ROLES.CUSTOMER]);

    const profile = await AffiliateProfile.findOne({ user: user._id });
    expect(profile.status).toBe(AFFILIATE_STATUS.PENDING);
    expect(profile.website).toBe('https://asha.example.test');
  });

  it('an applicant can read their application, and nothing an affiliate can', async () => {
    const applicant = await applyAsAffiliate();

    const me = await authed(applicant.token).get(`${AFFILIATE}/me`);
    expect(me.status).toBe(200);
    expect(me.body.data.affiliate.status).toBe(AFFILIATE_STATUS.PENDING);

    for (const path of ['/dashboard', '/commissions', '/referrals', '/payouts', '/payouts/balance']) {
      const res = await authed(applicant.token).get(`${AFFILIATE}${path}`);
      expect(res.status, `${path} must be closed to an applicant`).toBe(403);
    }
    expect((await authed(applicant.token).patch(`${AFFILIATE}/me`).send({ displayName: 'X Y' })).status)
      .toBe(403);
  });

  it('tells the applicant it arrived, and tells administrators it is waiting', async () => {
    const admin = await adminAccount();
    const applicant = await applyAsAffiliate({ displayName: 'Notify Me' });

    const received = await Notification.findOne({
      recipient: applicant.user.id,
      type: 'AFFILIATE_APPLICATION_RECEIVED',
    });
    expect(received).not.toBeNull();

    const queued = await Notification.findOne({
      recipient: admin.user.id,
      type: 'ADMIN_AFFILIATE_AWAITING_REVIEW',
    });
    expect(queued).not.toBeNull();
    expect(queued.body).toContain('Notify Me');
  });

  it('the old "join the programme" endpoint refuses everyone and creates nothing', async () => {
    await setAffiliateProgrammeOpen(true);
    const customer = await registerAndLogin();

    const res = await authed(customer.token)
      .post(`${AFFILIATE}/register`)
      .send({ displayName: 'Side Door' });

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/create account/i);
    expect(await AffiliateProfile.countDocuments({ user: customer.user.id })).toBe(0);
    expect(await rolesOf(customer.user.id)).not.toContain(ROLES.AFFILIATE);
  });

  it('an application is made with a customer account only', async () => {
    await setAffiliateProgrammeOpen(true);
    const body = signup({
      role: ROLES.B2B_BUYER,
      affiliateApplication: { displayName: 'Mixed Up' },
    });

    const res = await api().post(`${AUTH}/register`).send(body);

    expect(res.status).toBe(422);
    expect(await User.findOne({ email: body.email })).toBeNull();
  });

  it('validates the application like every other form', async () => {
    await setAffiliateProgrammeOpen(true);

    for (const affiliateApplication of [
      {},
      { displayName: 'A' },
      { displayName: 'x'.repeat(81) },
      { displayName: 'Fine Name', website: 'not a url' },
    ]) {
      const body = signup({ affiliateApplication });
      const res = await api().post(`${AUTH}/register`).send(body);
      expect(res.status, JSON.stringify(affiliateApplication)).toBe(422);
      expect(await User.findOne({ email: body.email })).toBeNull();
    }
  });
});

/* ========================================================================== *
 * The role follows the decision
 * ========================================================================== */

describe('only an approved affiliate holds the AFFILIATE role', () => {
  it('approval grants it, with the link and the earning features', async () => {
    const admin = await adminAccount();
    const account = await approved(admin);

    expect(await rolesOf(account.user.id)).toContain(ROLES.AFFILIATE);

    // The same token: roles are read live, no re-login needed.
    expect((await authed(account.token).get(`${AFFILIATE}/dashboard`)).status).toBe(200);
    const me = await authed(account.token).get(`${AFFILIATE}/me`);
    expect(me.body.data.affiliate.referralUrl).toMatch(new RegExp(`/r/${account.code}$`));
  });

  it('a rejection needs a reason, and nothing moves without one', async () => {
    const admin = await adminAccount();
    const applicant = await applyAsAffiliate();

    const res = await review(admin.token, applicant.affiliateId, { decision: 'REJECT' });

    expect(res.status).toBe(422);
    expect((await AffiliateProfile.findById(applicant.affiliateId)).status).toBe(
      AFFILIATE_STATUS.PENDING,
    );
  });

  it('rejection: no role, its OWN audit entry, the applicant is told why', async () => {
    const admin = await adminAccount();
    const applicant = await applyAsAffiliate();

    const res = await review(admin.token, applicant.affiliateId, {
      decision: 'REJECT',
      reason: 'Website could not be verified',
    });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Affiliate rejected');

    expect(await rolesOf(applicant.user.id)).not.toContain(ROLES.AFFILIATE);

    const audit = await AuditLog.findOne({ resourceId: applicant.affiliateId, action: 'AFFILIATE_REJECTED' });
    expect(audit, 'a rejection is not logged as a suspension').not.toBeNull();
    expect(
      await AuditLog.countDocuments({ resourceId: applicant.affiliateId, action: 'AFFILIATE_SUSPENDED' }),
    ).toBe(0);

    const told = await Notification.findOne({ recipient: applicant.user.id, type: 'AFFILIATE_REJECTED' });
    expect(told).not.toBeNull();

    const me = await authed(applicant.token).get(`${AFFILIATE}/me`);
    expect(me.body.data.affiliate.status).toBe(AFFILIATE_STATUS.REJECTED);
    expect(me.body.data.affiliate.rejectionReason).toBe('Website could not be verified');
  });

  it('suspension keeps READ-ONLY access to earnings and payouts, and nothing else', async () => {
    const admin = await adminAccount();
    const account = await approved(admin);

    await review(admin.token, account.affiliateId, { decision: 'SUSPEND', reason: 'Under review' });

    expect(await rolesOf(account.user.id), 'kept, so the history stays readable').toContain(
      ROLES.AFFILIATE,
    );

    for (const path of ['/me', '/dashboard', '/commissions', '/referrals', '/payouts', '/payouts/balance', '/payouts/history']) {
      const res = await authed(account.token).get(`${AFFILIATE}${path}`);
      expect(res.status, `${path} must stay readable when suspended`).toBe(200);
    }

    const writes = [
      authed(account.token).patch(`${AFFILIATE}/me`).send({ displayName: 'Still Here' }),
      authed(account.token).put(`${AFFILIATE}/payouts/destination`).send({}),
      authed(account.token).post(`${AFFILIATE}/payouts`).send({}),
    ];
    for (const res of await Promise.all(writes)) {
      expect(res.status, JSON.stringify(res.body)).toBe(403);
    }
    expect((await AffiliateProfile.findById(account.affiliateId)).displayName).toBe(
      'Approved Promotions',
    );

    // No link to hand out, and the code earns nobody new.
    const me = await authed(account.token).get(`${AFFILIATE}/me`);
    expect(me.body.data.affiliate.referralUrl).toBeNull();
    const customer = await registerAndLogin();
    const attributed = await authed(customer.token)
      .post(`${AFFILIATE}/attribute`)
      .send({ code: account.code });
    expect(attributed.status).toBe(400);
  });

  it('closure removes the role and deletes nothing', async () => {
    const admin = await adminAccount();
    const account = await approved(admin);

    const res = await review(admin.token, account.affiliateId, { decision: 'CLOSE', reason: 'Requested' });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Affiliate closed');

    expect(await rolesOf(account.user.id)).not.toContain(ROLES.AFFILIATE);
    const profile = await AffiliateProfile.findById(account.affiliateId);
    expect(profile, 'the record survives').not.toBeNull();
    expect(profile.statusHistory.map((entry) => entry.status)).toEqual([
      AFFILIATE_STATUS.PENDING,
      AFFILIATE_STATUS.ACTIVE,
      AFFILIATE_STATUS.CLOSED,
    ]);
    expect(await AuditLog.countDocuments({ resourceId: account.affiliateId, action: 'AFFILIATE_CLOSED' }))
      .toBe(1);
  });

  it('reinstatement after suspension restores full use', async () => {
    const admin = await adminAccount();
    const account = await approved(admin);

    await review(admin.token, account.affiliateId, { decision: 'SUSPEND', reason: 'Check' });
    await review(admin.token, account.affiliateId, { decision: 'ACTIVATE' });

    const res = await authed(account.token).patch(`${AFFILIATE}/me`).send({ displayName: 'Back Again' });
    expect(res.status).toBe(200);
    expect((await AffiliateProfile.findById(account.affiliateId)).displayName).toBe('Back Again');
  });
});

/* ========================================================================== *
 * Migration 030: existing accounts
 * ========================================================================== */

describe('migration 030 — the role follows the status for existing accounts', () => {
  const logger = { info: () => {} };

  it('removes the role from applicants, keeps it for active and suspended, and deletes nothing', async () => {
    const admin = await adminAccount();
    const pending = await applyAsAffiliate();
    const active = await approved(admin);
    const suspended = await approved(admin);
    await review(admin.token, suspended.affiliateId, { decision: 'SUSPEND', reason: 'Check' });

    // The old behaviour: the role arrived with the application.
    await User.updateOne({ _id: pending.user.id }, { $addToSet: { roles: ROLES.AFFILIATE } });
    // And an account that only ever held the role.
    const orphan = await registerAndLogin();
    await User.updateOne({ _id: orphan.user.id }, { $set: { roles: [ROLES.AFFILIATE] } });

    const profilesBefore = await AffiliateProfile.countDocuments({});

    await migrate030({ logger });
    await migrate030({ logger }); // twice: the second run changes nothing

    expect(await rolesOf(pending.user.id)).toEqual([ROLES.CUSTOMER]);
    expect(await rolesOf(active.user.id)).toContain(ROLES.AFFILIATE);
    expect(await rolesOf(suspended.user.id)).toContain(ROLES.AFFILIATE);
    expect(await rolesOf(orphan.user.id), 'can still sign in and shop').toEqual([ROLES.CUSTOMER]);
    expect(await AffiliateProfile.countDocuments({})).toBe(profilesBefore);
  });
});
