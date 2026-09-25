import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import SellerDocument from '../../src/models/SellerDocument.js';
import SellerVerification from '../../src/models/SellerVerification.js';
import User from '../../src/models/User.js';
import { ROLES } from '../../src/constants/roles.js';
import { SELLER_STATUS } from '../../src/constants/status.js';

/**
 * A suspended seller must be able to read their own account.
 *
 * THE TRAP THIS FILE EXISTS TO PREVENT
 * ------------------------------------
 * `attachSellerContext` used to skip SUSPENDED, so `req.seller` was absent and
 * `GET /vendor/me` answered `{ isSeller: false }` — "not registered as a
 * seller". The portal reads exactly that flag to decide whether to show the
 * registration form, so a suspended vendor was sent to register, and
 * registration answered 409 "already registered as a seller".
 *
 * The account said no. The registration said yes. The vendor could not learn
 * they were suspended, why, or who to ask.
 *
 * The fix separates IDENTITY from CAPABILITY: the profile now resolves in every
 * status, and status alone decides what may be done. So this file has to hold
 * both halves at once — the account is readable, and nothing about it is
 * writable or tradable.
 */

const VENDOR = '/api/v1/vendor';
const ADMIN = '/api/v1/admin';

const sellerInput = (overrides = {}) => ({
  businessName: 'Suspended Traders Pvt Ltd',
  sellerType: 'WHOLESALER',
  contactPerson: 'A Person',
  businessEmail: 'suspended@example.test',
  businessPhone: '+91 98765 43210',
  address: { line1: '1 Trade Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' },
  ...overrides,
});

async function adminSession() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.ADMIN } });
  // The role was added after the token was minted, so take a fresh one.
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: session.email, password: session.password });
  return { ...session, token: login.body.data.accessToken };
}

/**
 * A seller taken all the way to APPROVED and then suspended by an admin —
 * the only route into SUSPENDED, since the state machine allows it from
 * APPROVED alone.
 */
async function suspendedSeller({ reason = 'Repeated late dispatch' } = {}) {
  const admin = await adminSession();
  const vendor = await registerAndLogin();

  const registered = await authed(vendor.token).post(`${VENDOR}/register`).send(sellerInput());
  expect(registered.status).toBe(201);
  const sellerId = registered.body.data.seller.id;

  await SellerDocument.create({
    seller: sellerId,
    uploadedBy: vendor.user.id,
    type: 'GST_CERTIFICATE',
    storage: { publicId: `test/${sellerId}/gst`, resourceType: 'image', format: 'png' },
  });

  /**
   * The status of THIS call was ignored until it caused a full-suite failure
   * that took an afternoon to read.
   *
   * `submit` is what moves the seller PENDING -> UNDER_REVIEW, and the state
   * machine only allows APPROVED from UNDER_REVIEW. So when submit fails for
   * any reason, the seller stays PENDING and the failure surfaces twenty lines
   * later as `400` from the REVIEW call — pointing at the wrong endpoint, with
   * a message about a transition rather than about the submission that never
   * happened.
   *
   * Asserting here does not make the helper more robust; it makes it fail
   * where the problem is.
   */
  const submitted = await authed(vendor.token).post(`${VENDOR}/verification/submit`).send({});
  expect(submitted.status, `verification submit failed: ${JSON.stringify(submitted.body)}`).toBe(
    201,
  );

  /**
   * The submission id comes from the model, not from the admin queue: that
   * queue is paginated oldest-first, so once enough specs in this file have
   * run, this seller's row is no longer on the first page. The DECISION still
   * goes through the admin endpoint — only the id lookup is a fixture read.
   */
  const submission = await SellerVerification.findOne({ seller: sellerId }).sort({ round: -1 });

  /**
   * The submission's own state is asserted before the decision is sent.
   *
   * This helper failed once in a full-suite run with a bare `expected 400 to be
   * 200`, which says nothing about WHY — the review endpoint returns 400 for
   * "already decided" and for a malformed decision, and a status code alone
   * cannot tell those apart. Both the pre-state and the response body are now
   * part of the failure message.
   */
  expect(submission, 'no verification submission was created').not.toBeNull();
  expect(submission.decision, 'the submission was already decided before review').toBe('PENDING');

  const approved = await authed(admin.token)
    .post(`${ADMIN}/sellers/verifications/${submission._id}/review`)
    .send({ decision: 'APPROVED' });
  expect(approved.status, `review refused: ${JSON.stringify(approved.body)}`).toBe(200);

  const suspended = await authed(admin.token)
    .post(`${ADMIN}/sellers/${sellerId}/suspension`)
    .send({ suspended: true, reason });
  expect(suspended.body.data.seller.status).toBe(SELLER_STATUS.SUSPENDED);

  return { admin, vendor, sellerId, reason };
}

/* ========================================================================== */

describe('a suspended seller can read their own account', () => {
  it('GET /vendor/me returns the suspension state, not "not a seller"', async () => {
    const { vendor, sellerId, reason } = await suspendedSeller();

    const res = await authed(vendor.token).get(`${VENDOR}/me`);

    expect(res.status).toBe(200);
    expect(res.body.data.isSeller).toBe(true);
    expect(res.body.data.seller).not.toBeNull();
    expect(res.body.data.seller.id).toBe(sellerId);
    expect(res.body.data.seller.status).toBe(SELLER_STATUS.SUSPENDED);
    expect(res.body.data.seller.statusReason).toBe(reason);
    expect(res.body.data.seller.canSell).toBe(false);
  });

  it('is never told to register again — the loop is gone', async () => {
    const { vendor } = await suspendedSeller();

    // The flag the portal branches on. `false` here is what sent a suspended
    // vendor to the registration form.
    const me = await authed(vendor.token).get(`${VENDOR}/me`);
    expect(me.body.data.isSeller).toBe(true);

    // And registration still refuses, which is correct — so had the flag stayed
    // false, there would have been no way out of the loop at all.
    const again = await authed(vendor.token).post(`${VENDOR}/register`).send(sellerInput());
    expect(again.status).toBe(409);
  });

  it('can still read the documents and verification history behind the decision', async () => {
    const { vendor } = await suspendedSeller();

    const me = await authed(vendor.token).get(`${VENDOR}/me`);
    expect(me.body.data.documents.length).toBeGreaterThan(0);
    expect(me.body.data.verifications.length).toBeGreaterThan(0);

    const documents = await authed(vendor.token).get(`${VENDOR}/documents`);
    expect(documents.status).toBe(200);
  });
});

describe('a suspended seller can change nothing', () => {
  it('cannot edit the seller profile', async () => {
    const { vendor } = await suspendedSeller();

    const res = await authed(vendor.token)
      .patch(`${VENDOR}/profile`)
      .send({ businessName: 'Renamed While Suspended' });

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/suspended/i);
    expect(res.body.errors?.[0]).toMatchObject({ field: 'sellerStatus' });

    const me = await authed(vendor.token).get(`${VENDOR}/me`);
    expect(me.body.data.seller.businessName).toBe(sellerInput().businessName);
  });

  it('cannot change selling channels', async () => {
    const { vendor } = await suspendedSeller();

    const res = await authed(vendor.token)
      .put(`${VENDOR}/channels`)
      .send({ sellingChannels: ['B2C', 'B2B'] });

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/suspended/i);
  });

  it('cannot delete a verification document', async () => {
    const { vendor } = await suspendedSeller();

    const documents = await authed(vendor.token).get(`${VENDOR}/documents`);
    const documentId = documents.body.data.documents[0].id;

    const res = await authed(vendor.token).delete(`${VENDOR}/documents/${documentId}`);

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/suspended/i);

    const still = await SellerDocument.findById(documentId);
    expect(still.deletedAt).toBeNull();
  });

  it('cannot resubmit for verification to escape the suspension', async () => {
    const { vendor } = await suspendedSeller();

    const res = await authed(vendor.token).post(`${VENDOR}/verification/submit`).send({});

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/suspended/i);

    const me = await authed(vendor.token).get(`${VENDOR}/me`);
    expect(me.body.data.seller.status).toBe(SELLER_STATUS.SUSPENDED);
  });
});

describe('a suspended seller reaches no live business surface', () => {
  const liveSurfaces = [
    ['dashboard', 'get', `${VENDOR}/dashboard`],
    ['product catalogue', 'get', `${VENDOR}/products`],
    ['inventory', 'get', `${VENDOR}/inventory`],
    ['B2B orders', 'get', `${VENDOR}/b2b/orders`],
    ['B2B RFQ inbox', 'get', `${VENDOR}/b2b/rfqs`],
    ['settlement balance', 'get', `${VENDOR}/settlements/balance`],
    ['settlement statement', 'get', `${VENDOR}/settlements`],
    // The pay-per-click campaign console was retired; buying placement now
    // happens at the monthly auction. Person 1's assertion is unchanged —
    // a suspended seller reaches no live business surface — and this is
    // the surface that still exists.
    ['placement auctions', 'get', `${VENDOR}/ad-auctions`],
  ];

  for (const [name, method, path] of liveSurfaces) {
    it(`is refused the ${name}`, async () => {
      const { vendor } = await suspendedSeller();

      const res = await authed(vendor.token)[method](path);

      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/suspended/i);
    });
  }

  it('cannot create a product', async () => {
    const { vendor } = await suspendedSeller();

    const res = await authed(vendor.token).post(`${VENDOR}/products`).send({
      name: 'Contraband',
      sku: 'SUSPENDED-1',
      category: '000000000000000000000000',
      channels: ['B2C'],
    });

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/suspended/i);
  });

  it('cannot adjust inventory', async () => {
    const { vendor } = await suspendedSeller();

    const res = await authed(vendor.token)
      .post(`${VENDOR}/inventory/000000000000000000000000/adjust`)
      .send({ setTo: 999, reason: 'while suspended' });

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/suspended/i);
  });
});

describe('the other statuses are untouched', () => {
  it('PENDING still reads its account and still onboards', async () => {
    const vendor = await registerAndLogin();
    await authed(vendor.token).post(`${VENDOR}/register`).send(sellerInput());

    const me = await authed(vendor.token).get(`${VENDOR}/me`);
    expect(me.body.data.isSeller).toBe(true);
    expect(me.body.data.seller.status).toBe(SELLER_STATUS.PENDING);

    // The onboarding writes a PENDING seller needs to escape PENDING.
    const channels = await authed(vendor.token)
      .put(`${VENDOR}/channels`)
      .send({ sellingChannels: ['B2C'] });
    expect(channels.status).toBe(200);

    const profile = await authed(vendor.token)
      .patch(`${VENDOR}/profile`)
      .send({ contactPerson: 'Someone Else' });
    expect(profile.status).toBe(200);
  });

  it('a non-seller is still told they are not registered', async () => {
    const { token } = await registerAndLogin();

    const res = await authed(token).get(`${VENDOR}/me`);

    expect(res.status).toBe(200);
    expect(res.body.data.isSeller).toBe(false);
    expect(res.body.data.seller).toBeNull();
  });

  it('APPROVED still trades, and reinstatement restores it', async () => {
    const { admin, vendor, sellerId } = await suspendedSeller();

    const reinstated = await authed(admin.token)
      .post(`${ADMIN}/sellers/${sellerId}/suspension`)
      .send({ suspended: false });
    expect(reinstated.body.data.seller.status).toBe(SELLER_STATUS.APPROVED);

    const me = await authed(vendor.token).get(`${VENDOR}/me`);
    expect(me.body.data.seller.canSell).toBe(true);

    const dashboard = await authed(vendor.token).get(`${VENDOR}/dashboard`);
    expect(dashboard.status).toBe(200);

    const channels = await authed(vendor.token)
      .put(`${VENDOR}/channels`)
      .send({ sellingChannels: ['B2C'] });
    expect(channels.status).toBe(200);
  });
});
