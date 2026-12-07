import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import SellerDocument from '../../src/models/SellerDocument.js';
import { satisfyVerification } from '../helpers/factories.js';
import SellerVerification from '../../src/models/SellerVerification.js';
import User from '../../src/models/User.js';
import { ROLES } from '../../src/constants/roles.js';
import { SELLER_STATUS } from '../../src/constants/status.js';
import { SELLER_TERMS_VERSION } from '../../src/constants/sellerTerms.js';

/**
 * /api/v1/vendor and /api/v1/admin/sellers
 *
 * The claims under test:
 *   1. Registering to sell does NOT create a second account (§1, §68.1-5).
 *   2. An unapproved seller can reach onboarding but not live business (§2).
 *   3. A seller cannot approve themselves.
 *   4. Approving a seller publishes nothing (§4, §68.16).
 *   5. Private documents never carry a URL.
 */

const VENDOR = '/api/v1/vendor';
const ADMIN = '/api/v1/admin';

const sellerInput = (overrides = {}) => ({
  businessName: 'Test Traders Pvt Ltd',
  sellerType: 'WHOLESALER',
  contactPerson: 'A Person',
  businessEmail: 'trade@example.test',
  businessPhone: '+91 98765 43210',
  gstNumber: '33ABCDE1234F1Z5',
  address: { line1: '1 Trade Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' },
  ...overrides,
});

/** A signed-in user who has registered as a seller. */
async function registeredSeller(overrides = {}) {
  const session = await registerAndLogin();
  const res = await authed(session.token).post(`${VENDOR}/register`).send(sellerInput(overrides));
  if (res.status !== 201) throw new Error(`register failed: ${JSON.stringify(res.body)}`);
  return { ...session, seller: res.body.data.seller };
}

/** An admin account, created directly since ADMIN is never self-assignable. */
async function adminSession() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.ADMIN } });
  return session;
}

/** Put a document on a seller without going through Cloudinary. */
async function seedDocument(sellerId, userId) {
  return SellerDocument.create({
    seller: sellerId,
    uploadedBy: userId,
    type: 'GST_CERTIFICATE',
    storage: { publicId: `test/${new mongoose.Types.ObjectId()}`, resourceType: 'image' },
  });
}

describe('one account, one seller identity (§1, §68.1-5)', () => {
  it('adds the VENDOR role rather than creating a second account', async () => {
    const session = await registerAndLogin();
    const before = await User.findById(session.user.id);
    expect(before.roles).toEqual([ROLES.CUSTOMER]);

    await authed(session.token).post(`${VENDOR}/register`).send(sellerInput());

    const after = await User.findById(session.user.id);
    // Still one user, still a customer, now also a vendor.
    expect(after.roles).toContain(ROLES.CUSTOMER);
    expect(after.roles).toContain(ROLES.VENDOR);
    expect(await User.countDocuments({ email: session.email })).toBe(1);
  });

  it('lets the new role take effect without forcing a re-login', async () => {
    const session = await registerAndLogin();
    await authed(session.token).post(`${VENDOR}/register`).send(sellerInput());

    // The SAME token still works: authenticate re-reads roles from the database
    // on every request, so no tokenVersion bump was needed.
    const res = await authed(session.token).get(`${VENDOR}/me`);
    expect(res.status).toBe(200);
    expect(res.body.data.isSeller).toBe(true);
  });

  it('refuses a second seller profile for the same account', async () => {
    const { token } = await registeredSeller();
    const again = await authed(token).post(`${VENDOR}/register`).send(sellerInput());

    expect(again.status).toBe(409);
    expect(await SellerProfile.countDocuments({})).toBe(1);
  });

  it('starts PENDING with no channels chosen', async () => {
    const { seller } = await registeredSeller();
    expect(seller.status).toBe(SELLER_STATUS.PENDING);
    expect(seller.sellingChannels).toEqual([]);
    expect(seller.canSell).toBe(false);
  });

  it('rejects an invalid GSTIN', async () => {
    const session = await registerAndLogin();
    const res = await authed(session.token)
      .post(`${VENDOR}/register`)
      .send(sellerInput({ gstNumber: 'NOT-A-GST' }));

    expect(res.status).toBe(422);
  });

  /**
   * The Become-a-seller form marks only the business name required and sends
   * the other fields as they stand — empty strings for anything left blank. Those
   * used to be refused ("Enter a valid business email" for an email nobody
   * typed), so a customer who skipped the optional contact details could not
   * register to sell at all.
   */
  it('accepts the optional contact fields a form leaves blank', async () => {
    const session = await registerAndLogin();
    const res = await authed(session.token)
      .post(`${VENDOR}/register`)
      .send(
        sellerInput({ contactPerson: '', businessEmail: '', businessPhone: '   ', gstNumber: '' }),
      );

    expect(res.status).toBe(201);
    const profile = await SellerProfile.findOne({ user: session.user.id }).lean();
    expect(profile.businessEmail ?? null).toBeNull();
    expect(profile.businessPhone ?? null).toBeNull();
    expect(profile.gstNumber ?? null).toBeNull();
  });

  it('still validates an optional contact field that was actually filled in', async () => {
    const session = await registerAndLogin();
    const res = await authed(session.token)
      .post(`${VENDOR}/register`)
      .send(sellerInput({ businessEmail: 'not-an-email', businessPhone: '12' }));

    expect(res.status).toBe(422);
    const fields = res.body.errors.map((error) => error.field);
    expect(fields).toContain('body.businessEmail');
    expect(fields).toContain('body.businessPhone');
  });

  it('requires authentication', async () => {
    const res = await api().post(`${VENDOR}/register`).send(sellerInput());
    expect(res.status).toBe(401);
  });
});

describe('an unapproved seller can onboard but not trade (§2)', () => {
  it('reads its own status while PENDING', async () => {
    const { token } = await registeredSeller();
    const res = await authed(token).get(`${VENDOR}/me`);

    expect(res.status).toBe(200);
    expect(res.body.data.seller.status).toBe(SELLER_STATUS.PENDING);
  });

  it('is blocked from live business routes, with a status-specific reason', async () => {
    const { token } = await registeredSeller();
    const res = await authed(token).get(`${VENDOR}/dashboard`);

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/under review/i);
  });

  it('tells a non-seller they are not registered', async () => {
    const { token } = await registerAndLogin();
    const res = await authed(token).get(`${VENDOR}/me`);

    expect(res.status).toBe(200);
    expect(res.body.data.isSeller).toBe(false);
    expect(res.body.data.seller).toBeNull();
  });
});

describe('one account, both channels (§5, §7)', () => {
  it('sets BOTH channels without creating a second seller', async () => {
    const { token } = await registeredSeller();

    const res = await authed(token).put(`${VENDOR}/channels`).send({
      sellingChannels: ['B2C', 'B2B'],
    });

    expect(res.status).toBe(200);
    expect(res.body.data.seller.sellingChannels).toEqual(['B2C', 'B2B']);
    expect(await SellerProfile.countDocuments({})).toBe(1);
  });

  it('rejects an empty channel list', async () => {
    const { token } = await registeredSeller();
    const res = await authed(token).put(`${VENDOR}/channels`).send({ sellingChannels: [] });
    expect(res.status).toBe(422);
  });

  it('de-duplicates a repeated channel', async () => {
    const { token } = await registeredSeller();
    const res = await authed(token).put(`${VENDOR}/channels`).send({
      sellingChannels: ['B2C', 'B2C'],
    });
    expect(res.body.data.seller.sellingChannels).toEqual(['B2C']);
  });
});

describe('a seller cannot approve themselves', () => {
  it('has no status field to patch', async () => {
    const { token } = await registeredSeller();

    const res = await authed(token).patch(`${VENDOR}/profile`).send({
      businessName: 'Renamed',
      status: SELLER_STATUS.APPROVED,
      approvedAt: new Date().toISOString(),
    });

    expect(res.status).toBe(200);
    expect(res.body.data.seller.businessName).toBe('Renamed');
    // The status fields were stripped, not honoured.
    expect(res.body.data.seller.status).toBe(SELLER_STATUS.PENDING);
    expect(res.body.data.seller.approvedAt).toBeNull();
  });

  it('is refused by the admin review endpoints', async () => {
    const { token } = await registeredSeller();

    const queue = await authed(token).get(`${ADMIN}/sellers/verifications`);
    expect(queue.status).toBe(403);
  });

  it('cannot suspend another seller', async () => {
    const attacker = await registeredSeller();
    const victim = await registeredSeller({ businessName: 'Victim Traders' });

    const res = await authed(attacker.token)
      .post(`${ADMIN}/sellers/${victim.seller.id}/suspension`)
      .send({ suspended: true });

    expect(res.status).toBe(403);
  });
});

describe('verification lifecycle', () => {
  it('refuses to submit with nothing supplied, naming every missing item', async () => {
    /**
     * Registered with only what REGISTRATION requires. Every one of the seven
     * mandatory checks is therefore unmet, which is what makes this spec able
     * to assert that each is named — `registeredSeller()` on its own supplies
     * name, email, phone and GST, so it would have proved far less.
     */
    const { token } = await registeredSeller({
      contactPerson: undefined,
      businessEmail: undefined,
      businessPhone: undefined,
      gstNumber: undefined,
    });
    const res = await authed(token).post(`${VENDOR}/verification/submit`).send({ acceptSellerTerms: true });

    expect(res.status).toBe(400);

    /**
     * The old assertion here was `/at least one verification document/`. That
     * gate was replaced by the full checklist, which is strictly stricter: a
     * GST certificate and a PAN card are both required, so "no documents" is
     * still refused — now alongside the other missing items, each named so the
     * seller knows what to do next rather than being told only the first fault.
     */
    for (const item of [
      /full name/i,
      /email address/i,
      /phone number/i,
      /GST number/i,
      /GST certificate/i,
      /PAN number/i,
      /PAN card/i,
    ]) {
      expect(res.body.message, `the refusal did not mention ${item}`).toMatch(item);
    }
  });

  it('submits and moves the seller to UNDER_REVIEW', async () => {
    const { token, seller, user } = await registeredSeller();
    await satisfyVerification(seller.id, user.id);

    const res = await authed(token).post(`${VENDOR}/verification/submit`).send({ acceptSellerTerms: true });

    expect(res.status).toBe(201);
    expect(res.body.data.seller.status).toBe(SELLER_STATUS.UNDER_REVIEW);
    expect(res.body.data.submission.round).toBe(1);
  });

  it('refuses to submit unless the Seller Terms are accepted, and changes nothing', async () => {
    const { token, seller, user } = await registeredSeller();
    await satisfyVerification(seller.id, user.id);

    for (const body of [{}, { acceptSellerTerms: false }, { acceptSellerTerms: 'true' }]) {
      const res = await authed(token).post(`${VENDOR}/verification/submit`).send(body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(JSON.stringify(res.body)).toMatch(/Accept the Seller Terms/);
    }

    const profile = await SellerProfile.findById(seller.id).lean();
    expect(profile.status).toBe(SELLER_STATUS.PENDING);
    expect(profile.sellerTermsAcceptance ?? null).toBeNull();
    expect(await SellerVerification.countDocuments({ seller: seller.id })).toBe(0);
  });

  it('records which Seller Terms were accepted, and when', async () => {
    const { token, seller, user } = await registeredSeller();
    await satisfyVerification(seller.id, user.id);
    const before = Date.now();

    const res = await authed(token).post(`${VENDOR}/verification/submit`).send({ acceptSellerTerms: true });
    expect(res.status).toBe(201);

    const profile = await SellerProfile.findById(seller.id).lean();
    expect(profile.sellerTermsAcceptance.version).toBe(SELLER_TERMS_VERSION);
    expect(new Date(profile.sellerTermsAcceptance.acceptedAt).getTime()).toBeGreaterThanOrEqual(before);
  });

  it('refuses a second submission while one is under review', async () => {
    const { token, seller, user } = await registeredSeller();
    await satisfyVerification(seller.id, user.id);
    await authed(token).post(`${VENDOR}/verification/submit`).send({ acceptSellerTerms: true });

    const again = await authed(token).post(`${VENDOR}/verification/submit`).send({ acceptSellerTerms: true });
    expect(again.status).toBe(400);
  });

  it('opens a NEW round on resubmission rather than editing the old one', async () => {
    const { token, seller, user } = await registeredSeller();
    await satisfyVerification(seller.id, user.id);
    await authed(token).post(`${VENDOR}/verification/submit`).send({ acceptSellerTerms: true });

    const admin = await adminSession();
    const queue = await authed(admin.token).get(`${ADMIN}/sellers/verifications`);
    const verificationId = queue.body.data[0].id;

    await authed(admin.token)
      .post(`${ADMIN}/sellers/verifications/${verificationId}/review`)
      .send({ decision: 'CHANGES_REQUIRED', changesRequested: ['GST certificate is unreadable'] });

    const resubmit = await authed(token).post(`${VENDOR}/verification/submit`).send({ acceptSellerTerms: true });
    expect(resubmit.status).toBe(201);
    expect(resubmit.body.data.submission.round).toBe(2);

    // Round 1 survives with its decision intact — that is the audit trail.
    const rounds = await SellerVerification.find({ seller: seller.id }).sort({ round: 1 });
    expect(rounds).toHaveLength(2);
    expect(rounds[0].decision).toBe('CHANGES_REQUIRED');
    expect(rounds[0].changesRequested).toEqual(['GST certificate is unreadable']);
  });
});

describe('admin review', () => {
  async function submitted() {
    const vendor = await registeredSeller();
    await satisfyVerification(vendor.seller.id, vendor.user.id);
    await authed(vendor.token).post(`${VENDOR}/verification/submit`).send({ acceptSellerTerms: true });

    const admin = await adminSession();
    const queue = await authed(admin.token).get(`${ADMIN}/sellers/verifications`);
    return { vendor, admin, verificationId: queue.body.data[0].id };
  }

  it('lists the queue oldest first', async () => {
    const { admin } = await submitted();
    const res = await authed(admin.token).get(`${ADMIN}/sellers/verifications`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].seller.businessName).toBe('Test Traders Pvt Ltd');
  });

  it('approves a seller and unlocks live business routes', async () => {
    const { vendor, admin, verificationId } = await submitted();

    const review = await authed(admin.token)
      .post(`${ADMIN}/sellers/verifications/${verificationId}/review`)
      .send({ decision: 'APPROVED', reviewNote: 'Documents check out' });

    expect(review.status).toBe(200);
    expect(review.body.data.seller.status).toBe(SELLER_STATUS.APPROVED);

    // The dashboard that was 403 a moment ago now opens.
    const dashboard = await authed(vendor.token).get(`${VENDOR}/dashboard`);
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.data.onboarding.verified).toBe(true);
  });

  it('approving a seller publishes NOTHING (§4, §68.16)', async () => {
    const { admin, verificationId } = await submitted();
    await authed(admin.token)
      .post(`${ADMIN}/sellers/verifications/${verificationId}/review`)
      .send({ decision: 'APPROVED' });

    // Seller approval and product approval are independent: the catalogue is
    // still empty and nothing was published as a side effect.
    const Product = (await import('../../src/models/Product.js')).default;
    expect(await Product.countDocuments({})).toBe(0);
  });

  it('rejects with a reason the seller can read', async () => {
    const { vendor, admin, verificationId } = await submitted();

    await authed(admin.token)
      .post(`${ADMIN}/sellers/verifications/${verificationId}/review`)
      .send({ decision: 'REJECTED', reviewNote: 'GST does not match the business name' });

    const me = await authed(vendor.token).get(`${VENDOR}/me`);
    expect(me.body.data.seller.status).toBe(SELLER_STATUS.REJECTED);
    expect(me.body.data.seller.statusReason).toBe('GST does not match the business name');
  });

  it('refuses to decide the same submission twice', async () => {
    const { admin, verificationId } = await submitted();
    await authed(admin.token)
      .post(`${ADMIN}/sellers/verifications/${verificationId}/review`)
      .send({ decision: 'APPROVED' });

    const again = await authed(admin.token)
      .post(`${ADMIN}/sellers/verifications/${verificationId}/review`)
      .send({ decision: 'REJECTED' });

    expect(again.status).toBe(400);
    expect(again.body.message).toMatch(/already decided/i);
  });

  it('suspends and reinstates', async () => {
    const { vendor, admin, verificationId } = await submitted();
    await authed(admin.token)
      .post(`${ADMIN}/sellers/verifications/${verificationId}/review`)
      .send({ decision: 'APPROVED' });

    const suspend = await authed(admin.token)
      .post(`${ADMIN}/sellers/${vendor.seller.id}/suspension`)
      .send({ suspended: true, reason: 'Policy breach' });
    expect(suspend.body.data.seller.status).toBe(SELLER_STATUS.SUSPENDED);

    // A suspended seller is locked out of live routes. They can still READ
    // their own account — see sellerSuspension.api.test.js for why that is not
    // a softening of this rule.
    const blocked = await authed(vendor.token).get(`${VENDOR}/dashboard`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.message).toMatch(/suspended/i);

    const reinstate = await authed(admin.token)
      .post(`${ADMIN}/sellers/${vendor.seller.id}/suspension`)
      .send({ suspended: false });
    expect(reinstate.body.data.seller.status).toBe(SELLER_STATUS.APPROVED);
  });

  it('refuses an illegal status jump', async () => {
    const vendor = await registeredSeller();

    const admin = await adminSession();
    // PENDING -> SUSPENDED is not in the transition table.
    const res = await authed(admin.token)
      .post(`${ADMIN}/sellers/${vendor.seller.id}/suspension`)
      .send({ suspended: true });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Cannot move Seller from PENDING/i);
  });

  it('requires admin permission on every review route', async () => {
    const { verificationId, vendor } = await submitted();

    for (const [method, url] of [
      ['get', `${ADMIN}/sellers`],
      ['get', `${ADMIN}/sellers/verifications`],
      ['get', `${ADMIN}/sellers/verifications/${verificationId}`],
      ['post', `${ADMIN}/sellers/verifications/${verificationId}/review`],
      ['post', `${ADMIN}/sellers/${vendor.seller.id}/suspension`],
    ]) {
      const anonymous = await api()[method](url).send({});
      expect(anonymous.status, `anon ${url}`).toBe(401);

      const seller = await authed(vendor.token)[method](url).send({});
      expect(seller.status, `seller ${url}`).toBe(403);
    }
  });
});

/* ========================================================================== *
 * The dashboard's own prompts must lead somewhere
 * ========================================================================== */

describe('what the dashboard tells a seller to do next', () => {
  /**
   * THE REGRESSION, STATED AS A TEST.
   *
   * `actionRequired[].href` is rendered by the dashboard as a link. Two of the
   * three pointed at `/vendor/channels` and `/vendor/verification`, and NEITHER
   * route exists in the client router — so the one prompt an approved seller
   * can actually see ("choose your selling channels") sent them to the 404
   * page. Onboarding lives at `/vendor`, and that is where all three belong.
   *
   * Only an APPROVED seller reaches this endpoint at all — `requireSellerContext`
   * refuses every other status — so an approved seller with no channels chosen
   * is the one state that both renders the dashboard and has something to do.
   */
  it('points every action at a route the client serves', async () => {
    const seller = await registeredSeller();
    await SellerProfile.updateOne(
      { user: seller.user.id },
      { $set: { status: SELLER_STATUS.APPROVED, sellingChannels: [] } },
    );

    const response = await authed(seller.token).get(`${VENDOR}/dashboard`);
    expect(response.status).toBe(200);

    const actions = response.body.data.actionRequired;
    // There must BE a prompt, or this test passes vacuously.
    expect(actions.length).toBeGreaterThan(0);

    const hrefs = actions.map((action) => action.href);
    for (const action of actions) {
      expect(action.href, `${action.key} points at a dead route`).toBe('/vendor');
    }

    // Named explicitly, so a future edit that reinstates either one fails here
    // rather than in a seller's browser.
    expect(hrefs).not.toContain('/vendor/channels');
    expect(hrefs).not.toContain('/vendor/verification');
  });
});

/* ========================================================================== *
 * The onboarding checklist must not untick itself
 * ========================================================================== */

describe('the onboarding checklist reflects what the seller has actually done', () => {
  /**
   * THE REGRESSION, STATED AS A TEST.
   *
   * `documentsUploaded` counted PENDING documents only, so the step unticked itself
   * the moment an administrator ACCEPTED the documents — telling a seller to
   * upload files that had already been approved.
   */
  it('keeps "documents uploaded" true once a document is accepted', async () => {
    const vendor = await registeredSeller();
    const document = await seedDocument(vendor.seller.id, vendor.user.id);

    await SellerProfile.updateOne(
      { user: vendor.user.id },
      { $set: { status: SELLER_STATUS.APPROVED } },
    );

    const before = await authed(vendor.token).get(`${VENDOR}/dashboard`);
    expect(before.status).toBe(200);
    expect(before.body.data.onboarding.documentsUploaded).toBe(true);

    // The administrator accepts it. Nothing about what the SELLER did changed.
    await SellerDocument.updateOne({ _id: document._id }, { $set: { status: 'ACCEPTED' } });

    const after = await authed(vendor.token).get(`${VENDOR}/dashboard`);
    expect(after.body.data.onboarding.documentsUploaded).toBe(true);
  });

  it('is false when the only document was rejected, because that is still to do', async () => {
    const vendor = await registeredSeller();
    const document = await seedDocument(vendor.seller.id, vendor.user.id);

    await SellerProfile.updateOne(
      { user: vendor.user.id },
      { $set: { status: SELLER_STATUS.APPROVED } },
    );
    await SellerDocument.updateOne({ _id: document._id }, { $set: { status: 'REJECTED' } });

    const response = await authed(vendor.token).get(`${VENDOR}/dashboard`);
    expect(response.body.data.onboarding.documentsUploaded).toBe(false);
  });

  it('is false when nothing has been uploaded at all', async () => {
    const vendor = await registeredSeller();
    await SellerProfile.updateOne(
      { user: vendor.user.id },
      { $set: { status: SELLER_STATUS.APPROVED } },
    );

    const response = await authed(vendor.token).get(`${VENDOR}/dashboard`);
    expect(response.body.data.onboarding.documentsUploaded).toBe(false);
  });
});

describe('private documents (§34, §50)', () => {
  it('never returns a URL in a document listing', async () => {
    const { token, seller, user } = await registeredSeller();
    await seedDocument(seller.id, user.id);

    const res = await authed(token).get(`${VENDOR}/documents`);

    expect(res.status).toBe(200);
    const document = res.body.data.documents[0];
    expect(document.url).toBeUndefined();
    expect(document.storage).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('publicId');
  });

  it("cannot read another seller's document", async () => {
    const alice = await registeredSeller();
    const bob = await registeredSeller({ businessName: 'Bob Traders' });
    const document = await seedDocument(bob.seller.id, bob.user.id);

    const res = await authed(alice.token).get(`${VENDOR}/documents/${document._id}/link`);
    expect(res.status).toBe(404);
  });
});
