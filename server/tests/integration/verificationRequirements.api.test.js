import { describe, it, expect, vi } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { satisfyVerification } from '../helpers/factories.js';
import User from '../../src/models/User.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import SellerDocument from '../../src/models/SellerDocument.js';
import SellerVerification from '../../src/models/SellerVerification.js';
import sellerService from '../../src/services/seller.service.js';
import { ROLES } from '../../src/constants/roles.js';
import { SELLER_STATUS } from '../../src/constants/status.js';

/**
 * No Cloudinary here, as in CI: the reviewer's screen signs a link per document
 * through `signPrivateUrl`, which refuses without credentials. Only the signing
 * is stood in for — one placeholder per asset — as `sellerDocuments.api.test.js`
 * does; the permission check in front of it, and everything else, is real.
 */
vi.mock('../../src/config/storage.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    signPrivateUrl: vi.fn((publicId) => `https://signed.example.test/${publicId}`),
  };
});

/**
 * ==========================================================================
 *  THE FIVE MANDATORY VERIFICATION ITEMS
 * ==========================================================================
 *
 * Full name, email, phone, GST (number + certificate) and PAN (number + card).
 * Seven checks for five items, because a seller who typed a GST number but
 * attached no certificate has to be told which half is outstanding.
 *
 * WHAT THESE SPECS ARE FOR
 * ------------------------
 * The rule lives in ONE place — `seller.service.js::VERIFICATION_REQUIREMENTS`
 * — and is consumed by three surfaces: the submit gate refuses against it, the
 * seller's page draws its checklist from it, and the reviewer sees what was
 * captured. So the specs are ordered by what a wrong answer costs:
 *
 *   1. Can an incomplete application get into the review queue?   (the costly one)
 *   2. Does the PAN card stay private, like the GST certificate?
 *   3. Does the reviewer actually see all five?
 *   4. Does the existing approve/reject flow still work end to end?
 *
 * Each of the seven is withheld individually. A single "submit with nothing"
 * spec would pass just as well against a gate that only checked the first
 * field, which is the mistake this file is shaped to catch.
 */

const VENDOR = '/api/v1/vendor';
const ADMIN = '/api/v1/admin/sellers';

const COMPLETE = Object.freeze({
  contactPerson: 'Priya Raman',
  businessEmail: 'priya@verified.test',
  businessPhone: '+919876543210',
  gstNumber: '33ABCDE1234F1Z5',
  panNumber: 'ABCDE1234F',
});

/** A registered seller at PENDING, with nothing supplied beyond the minimum. */
async function registeredSeller(overrides = {}) {
  const session = await registerAndLogin();
  const res = await authed(session.token).post(`${VENDOR}/register`).send({
    businessName: `Verified Traders ${Date.now()}${Math.floor(Math.random() * 1000)}`,
    sellerType: 'WHOLESALER',
    address: { line1: '1 Trade Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' },
    ...overrides,
  });

  if (res.status !== 201) throw new Error(`register failed: ${JSON.stringify(res.body)}`);
  return { ...session, seller: res.body.data.seller };
}

async function addDocument(sellerId, userId, type) {
  return SellerDocument.create({
    seller: sellerId,
    uploadedBy: userId,
    type,
    storage: {
      publicId: `test/${new mongoose.Types.ObjectId()}`,
      resourceType: 'image',
      format: 'png',
    },
  });
}

/** Everything supplied: ready to submit. */
async function readySeller() {
  const session = await registeredSeller();
  await satisfyVerification(session.seller.id, session.user.id, COMPLETE);
  return session;
}

async function adminToken() {
  const admin = await registerAndLogin();
  await User.updateOne({ _id: admin.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: admin.email, password: admin.password });
  return login.body.data.accessToken;
}

const submit = (token) => authed(token).post(`${VENDOR}/verification/submit`).send({ acceptSellerTerms: true });

/* ========================================================================== *
 * 1. Nothing incomplete reaches the queue
 * ========================================================================== */

describe('SECURITY OF THE GATE: an incomplete application cannot be submitted', () => {
  it('refuses when every one of the five is missing, and names them all', async () => {
    const session = await registeredSeller();

    const res = await submit(session.token);

    expect(res.status).toBe(400);
    for (const label of [
      /full name/i,
      /email address/i,
      /phone number/i,
      /GST number/i,
      /GST certificate/i,
      /PAN number/i,
      /PAN card/i,
    ]) {
      expect(res.body.message, `the refusal never mentioned ${label}`).toMatch(label);
    }

    // Nothing was recorded, and the seller did not move off PENDING.
    expect(await SellerVerification.countDocuments({ seller: session.seller.id })).toBe(0);
    expect((await SellerProfile.findById(session.seller.id)).status).toBe(SELLER_STATUS.PENDING);
  });

  /**
   * EACH ONE, WITHHELD ON ITS OWN.
   *
   * This is the table that makes the gate real. With everything else in place,
   * removing any single item must still refuse — and must name that item, so a
   * check that silently passed would show up as a message that does not
   * mention it rather than as a submission that succeeded.
   */
  const FIELDS = [
    ['contactPerson', /full name/i],
    ['businessEmail', /email address/i],
    ['businessPhone', /phone number/i],
    ['gstNumber', /GST number/i],
    ['panNumber', /PAN number/i],
  ];

  for (const [field, label] of FIELDS) {
    it(`refuses when only ${field} is missing`, async () => {
      const session = await readySeller();
      await SellerProfile.updateOne({ _id: session.seller.id }, { $unset: { [field]: '' } });

      const res = await submit(session.token);

      expect(res.status, `${field} was not required`).toBe(400);
      expect(res.body.message).toMatch(label);
      expect(await SellerVerification.countDocuments({ seller: session.seller.id })).toBe(0);
    });
  }

  const DOCUMENTS = [
    ['GST_CERTIFICATE', /GST certificate/i],
    ['PAN_CARD', /PAN card/i],
  ];

  for (const [type, label] of DOCUMENTS) {
    it(`refuses when only the ${type} is missing`, async () => {
      const session = await readySeller();
      await SellerDocument.deleteMany({ seller: session.seller.id, type });

      const res = await submit(session.token);

      expect(res.status, `${type} was not required`).toBe(400);
      expect(res.body.message).toMatch(label);
    });

    it(`refuses when the ${type} was REJECTED by a reviewer`, async () => {
      const session = await readySeller();
      await SellerDocument.updateOne(
        { seller: session.seller.id, type },
        { $set: { status: 'REJECTED' } },
      );

      /**
       * A rejected file is not a supplied file. The reviewer has already said
       * it will not do, and counting it would let the seller resubmit the same
       * round unchanged and wait for the same refusal.
       */
      const res = await submit(session.token);

      expect(res.status, `a REJECTED ${type} still satisfied the requirement`).toBe(400);
      expect(res.body.message).toMatch(label);
    });
  }

  it('accepts a PENDING document — a file still being looked at counts', async () => {
    const session = await readySeller();
    await SellerDocument.updateMany(
      { seller: session.seller.id },
      { $set: { status: 'PENDING' } },
    );

    expect((await submit(session.token)).status).toBe(201);
  });

  it('is not satisfied by a soft-deleted document', async () => {
    const session = await readySeller();
    await SellerDocument.updateOne(
      { seller: session.seller.id, type: 'PAN_CARD' },
      { $set: { deletedAt: new Date() } },
    );

    const res = await submit(session.token);

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/PAN card/i);
  });

  it('accepts a complete application and opens round 1', async () => {
    const session = await readySeller();

    const res = await submit(session.token);

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.seller.status).toBe(SELLER_STATUS.UNDER_REVIEW);
    expect(res.body.data.submission.round).toBe(1);
  });

  it('refuses whitespace as a value — a space is not a name', async () => {
    const session = await readySeller();
    await SellerProfile.updateOne({ _id: session.seller.id }, { $set: { contactPerson: '   ' } });

    const res = await submit(session.token);

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/full name/i);
  });
});

/* ========================================================================== *
 * 2. The checklist the seller is shown is the one the server enforces
 * ========================================================================== */

describe('the checklist on /vendor/me', () => {
  it('reports each item unmet for a bare registration, and carries no values', async () => {
    const session = await registeredSeller();

    const me = await authed(session.token).get(`${VENDOR}/me`);

    expect(me.status).toBe(200);
    const { verificationChecklist: checklist } = me.body.data;

    expect(checklist).toHaveLength(7);
    expect(checklist.every((item) => item.satisfied === false)).toBe(true);
    expect(checklist.map((item) => item.key)).toEqual([
      'contactPerson',
      'businessEmail',
      'businessPhone',
      'gstNumber',
      'gstCertificate',
      'panNumber',
      'panCard',
    ]);

    /**
     * Labels and booleans only. This list is rendered on a page, so a GST or
     * PAN value travelling inside it would be a registration number in the DOM
     * of every seller who opened their dashboard.
     */
    const serialised = JSON.stringify(checklist);
    expect(serialised).not.toContain(COMPLETE.gstNumber);
    expect(serialised).not.toContain(COMPLETE.panNumber);
  });

  it('agrees with the gate: all satisfied exactly when the submit succeeds', async () => {
    const session = await readySeller();

    const me = await authed(session.token).get(`${VENDOR}/me`);
    const checklist = me.body.data.verificationChecklist;

    expect(checklist.filter((item) => !item.satisfied)).toEqual([]);
    expect((await submit(session.token)).status).toBe(201);
  });

  it('moves one entry to unsatisfied when one item is withdrawn', async () => {
    const session = await readySeller();
    await SellerDocument.deleteMany({ seller: session.seller.id, type: 'PAN_CARD' });

    const me = await authed(session.token).get(`${VENDOR}/me`);
    const unmet = me.body.data.verificationChecklist.filter((item) => !item.satisfied);

    expect(unmet).toHaveLength(1);
    expect(unmet[0].key).toBe('panCard');
    expect(unmet[0].kind).toBe('DOCUMENT');
    expect(unmet[0].documentType).toBe('PAN_CARD');
  });
});

/* ========================================================================== *
 * 3. PAN is stored, and stored privately
 * ========================================================================== */

describe('PAN details are kept as privately as the GST certificate', () => {
  it('stores the PAN card as a PRIVATE document with no URL', async () => {
    const session = await readySeller();

    const stored = await SellerDocument.findOne({
      seller: session.seller.id,
      type: 'PAN_CARD',
    });

    expect(stored.storage.visibility).toBe('PRIVATE');
    expect(stored.storage.publicId).toBeTruthy();

    /**
     * The model has no `url` field at all, which is the actual guarantee — a
     * URL cannot leak from a document that never held one. Asserted rather
     * than assumed, because adding one would be an easy and quiet mistake.
     */
    expect(stored.toObject().storage.url).toBeUndefined();
    expect(stored.toObject().url).toBeUndefined();

    // And the seller-facing projection carries none either.
    expect(Object.keys(stored.toSellerJSON())).not.toContain('url');
  });

  it('never returns a PAN card URL on the seller’s own document list', async () => {
    const session = await readySeller();

    const list = await authed(session.token).get(`${VENDOR}/documents`);

    expect(list.status).toBe(200);
    const panCard = list.body.data.documents.find((document) => document.type === 'PAN_CARD');
    expect(panCard).toBeTruthy();
    expect(panCard.url).toBeUndefined();
    expect(JSON.stringify(list.body)).not.toMatch(/cloudinary|https?:\/\//i);
  });

  it('keeps the PAN NUMBER out of the public storefront profile', async () => {
    const session = await readySeller();
    await SellerProfile.updateOne(
      { _id: session.seller.id },
      { $set: { status: SELLER_STATUS.APPROVED, slug: `verified-${Date.now()}` } },
    );

    const seller = await SellerProfile.findById(session.seller.id);
    const publicShape = sellerService.toPublicProfile(seller);

    /**
     * `toPublicProfile` is an independent allowlist rather than a redaction of
     * the owner shape, so this asserts the property that matters: a field added
     * for the reviewer cannot arrive on the storefront by default.
     */
    expect(publicShape.panNumber).toBeUndefined();
    expect(publicShape.gstNumber).toBeUndefined();
    expect(JSON.stringify(publicShape)).not.toContain(COMPLETE.panNumber);
  });

  it('does show the seller their own PAN on their own profile', async () => {
    const session = await readySeller();

    const me = await authed(session.token).get(`${VENDOR}/me`);

    expect(me.body.data.seller.panNumber).toBe(COMPLETE.panNumber);
  });
});

/* ========================================================================== *
 * 4. The reviewer sees all five
 * ========================================================================== */

describe('the review team sees what was submitted', () => {
  it('shows name, email, phone, GST and PAN, plus a signed link per document', async () => {
    const session = await readySeller();
    const submitted = await submit(session.token);
    expect(submitted.status).toBe(201);

    const token = await adminToken();
    const review = await authed(token).get(
      `${ADMIN}/verifications/${submitted.body.data.submission.id}`,
    );

    expect(review.status, JSON.stringify(review.body)).toBe(200);

    /**
     * From the SNAPSHOT, not from the live profile: these are now mandatory
     * for approval, so a reviewer opening round 1 after the seller has edited
     * their details must see what was actually submitted.
     */
    const snapshot = review.body.data.submittedSnapshot;
    expect(snapshot.contactPerson).toBe(COMPLETE.contactPerson);
    expect(snapshot.businessEmail).toBe(COMPLETE.businessEmail);
    expect(snapshot.businessPhone).toBe(COMPLETE.businessPhone);
    expect(snapshot.gstNumber).toBe(COMPLETE.gstNumber);
    expect(snapshot.panNumber).toBe(COMPLETE.panNumber);

    // Both documents, each with a short-lived link minted after the permission
    // check — never a stored URL.
    const types = review.body.data.documents.map((document) => document.type).sort();
    expect(types).toEqual(['GST_CERTIFICATE', 'PAN_CARD']);
    for (const document of review.body.data.documents) {
      expect(document.url, `${document.type} had no signed link`).toBeTruthy();
      // Minted by the signer for this request, not read back from storage.
      expect(document.url.startsWith('https://signed.example.test/')).toBe(true);
    }
  });

  it('keeps the snapshot even after the seller changes their details', async () => {
    const session = await readySeller();
    const submitted = await submit(session.token);

    await SellerProfile.updateOne(
      { _id: session.seller.id },
      { $set: { panNumber: 'ZZZZZ9999Z', contactPerson: 'Someone Else' } },
    );

    const token = await adminToken();
    const review = await authed(token).get(
      `${ADMIN}/verifications/${submitted.body.data.submission.id}`,
    );

    expect(review.body.data.submittedSnapshot.panNumber).toBe(COMPLETE.panNumber);
    expect(review.body.data.submittedSnapshot.contactPerson).toBe(COMPLETE.contactPerson);
    // The live profile moved on; the record of what was judged did not.
    expect(review.body.data.seller.panNumber).toBe('ZZZZZ9999Z');
  });
});

/* ========================================================================== *
 * 5. The existing flow still works
 * ========================================================================== */

describe('the approve / changes-required flow is unchanged', () => {
  it('approves a complete application and lets the seller trade', async () => {
    const session = await readySeller();
    const submitted = await submit(session.token);
    const token = await adminToken();

    const decided = await authed(token)
      .post(`${ADMIN}/verifications/${submitted.body.data.submission.id}/review`)
      .send({ decision: 'APPROVED' });

    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    expect(decided.body.data.seller.status).toBe(SELLER_STATUS.APPROVED);
    expect(decided.body.data.seller.canSell).toBe(true);
  });

  it('sends an application back and accepts a second round once fixed', async () => {
    const session = await readySeller();
    const first = await submit(session.token);
    const token = await adminToken();

    await authed(token)
      .post(`${ADMIN}/verifications/${first.body.data.submission.id}/review`)
      .send({ decision: 'CHANGES_REQUIRED', changesRequested: ['PAN card is unreadable'] });

    // The reviewer rejects that one file; the requirement is unmet again.
    await SellerDocument.updateOne(
      { seller: session.seller.id, type: 'PAN_CARD' },
      { $set: { status: 'REJECTED' } },
    );

    const blocked = await submit(session.token);
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toMatch(/PAN card/i);

    // A fresh upload satisfies it, and round 2 opens.
    await addDocument(session.seller.id, session.user.id, 'PAN_CARD');

    const second = await submit(session.token);
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body.data.submission.round).toBe(2);

    // Round 1 survives with its decision — the audit trail is intact.
    const rounds = await SellerVerification.find({ seller: session.seller.id }).sort({ round: 1 });
    expect(rounds).toHaveLength(2);
    expect(rounds[0].decision).toBe('CHANGES_REQUIRED');
  });

  it('does not disturb a seller who was already APPROVED before this rule', async () => {
    /**
     * EXISTING SELLERS ARE NOT RETROSPECTIVELY BROKEN.
     *
     * The checklist gates SUBMISSION only. An account approved before PAN was
     * mandatory has no PAN on file, and must keep trading — the rule applies to
     * the next application, not to decisions already taken.
     */
    const session = await registeredSeller();
    await SellerProfile.updateOne(
      { _id: session.seller.id },
      { $set: { status: SELLER_STATUS.APPROVED }, $unset: { panNumber: '' } },
    );

    const me = await authed(session.token).get(`${VENDOR}/me`);

    expect(me.status).toBe(200);
    expect(me.body.data.seller.status).toBe(SELLER_STATUS.APPROVED);
    expect(me.body.data.seller.canSell).toBe(true);
    // The checklist still reports the truth; it just gates nothing here.
    expect(me.body.data.verificationChecklist.some((item) => !item.satisfied)).toBe(true);
  });
});

/* ========================================================================== *
 * 6. Setting the details through the endpoint that already existed
 * ========================================================================== */

describe('a seller supplies the mandatory details through PATCH /vendor/profile', () => {
  it('accepts all five and makes the checklist fields satisfied', async () => {
    const session = await registeredSeller();

    const res = await authed(session.token).patch(`${VENDOR}/profile`).send(COMPLETE);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.seller.panNumber).toBe(COMPLETE.panNumber);

    const me = await authed(session.token).get(`${VENDOR}/me`);
    const unmet = me.body.data.verificationChecklist.filter((item) => !item.satisfied);

    // Only the two uploads are left.
    expect(unmet.map((item) => item.key)).toEqual(['gstCertificate', 'panCard']);
  });

  it('refuses a malformed PAN, without storing it', async () => {
    const session = await registeredSeller();

    const res = await authed(session.token)
      .patch(`${VENDOR}/profile`)
      .send({ panNumber: 'NOTAPAN123' });

    expect(res.status).toBe(422);
    expect((await SellerProfile.findById(session.seller.id)).panNumber).toBeUndefined();
  });

  it('upper-cases the PAN, so a lower-case entry is still the same number', async () => {
    const session = await registeredSeller();

    await authed(session.token).patch(`${VENDOR}/profile`).send({ panNumber: 'abcde1234f' });

    expect((await SellerProfile.findById(session.seller.id)).panNumber).toBe('ABCDE1234F');
  });
});

/* ========================================================================== *
 * 7. The phone number: an Indian mobile, exactly 10 digits
 * ========================================================================== */

describe('the phone number must be exactly 10 digits', () => {
  const patchPhone = (token, businessPhone) =>
    authed(token).patch(`${VENDOR}/profile`).send({ businessPhone });

  it('accepts a 10-digit mobile number and stores it as given', async () => {
    const session = await registeredSeller();

    const res = await patchPhone(session.token, '9876543210');

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await SellerProfile.findById(session.seller.id)).businessPhone).toBe('9876543210');
  });

  it('accepts +91, spaces and dashes, and stores the bare 10 digits', async () => {
    for (const typed of ['+91 98765 43210', '+919876543210', '98765-43210', '09876543210']) {
      const session = await registeredSeller();

      const res = await patchPhone(session.token, typed);

      expect(res.status, `${typed}: ${JSON.stringify(res.body)}`).toBe(200);
      expect((await SellerProfile.findById(session.seller.id)).businessPhone).toBe('9876543210');
    }
  });

  for (const [typed, why] of [
    ['987654321', 'nine digits'],
    ['98765432101', 'eleven digits'],
    ['98765abcde', 'letters'],
    ['5876543210', 'does not start with 6-9'],
    ['12', 'two digits'],
  ]) {
    it(`refuses ${typed} (${why}) and stores nothing`, async () => {
      const session = await registeredSeller();

      const res = await patchPhone(session.token, typed);

      expect(res.status).toBe(422);
      const phoneError = res.body.errors.find((error) => error.field === 'body.businessPhone');
      expect(phoneError?.message).toMatch(/10-digit mobile number/i);
      expect((await SellerProfile.findById(session.seller.id)).businessPhone).toBeUndefined();
    });
  }

  it('refuses an invalid phone at registration too', async () => {
    const session = await registerAndLogin();

    const res = await authed(session.token).post(`${VENDOR}/register`).send({
      businessName: `Phone Check ${Date.now()}`,
      sellerType: 'RETAILER',
      businessPhone: '98765',
    });

    expect(res.status).toBe(422);
    expect(res.body.errors.map((error) => error.field)).toContain('body.businessPhone');
  });

  it('does not count a phone saved before the rule: the checklist and the submit gate both refuse it', async () => {
    const session = await readySeller();
    // Written straight to the database, as an older record would be.
    await SellerProfile.updateOne({ _id: session.seller.id }, { $set: { businessPhone: '044-2345' } });

    const me = await authed(session.token).get(`${VENDOR}/me`);
    const phone = me.body.data.verificationChecklist.find((item) => item.key === 'businessPhone');
    expect(phone.satisfied).toBe(false);

    const res = await submit(session.token);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/phone number/i);
    expect(await SellerVerification.countDocuments({ seller: session.seller.id })).toBe(0);
  });
});

/* ========================================================================== *
 * 8. Mandatory documents, through the real endpoints
 * ========================================================================== */

describe('both mandatory documents are required to submit', () => {
  it('refuses with every detail filled in but no documents, and names both', async () => {
    const session = await registeredSeller();
    await authed(session.token).patch(`${VENDOR}/profile`).send({ ...COMPLETE, businessPhone: '9876543210' });

    const res = await submit(session.token);

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/GST certificate/i);
    expect(res.body.message).toMatch(/PAN card/i);
    expect(await SellerVerification.countDocuments({ seller: session.seller.id })).toBe(0);
  });

  it('accepts a complete application: five details with a 10-digit phone, and both documents', async () => {
    const session = await registeredSeller();
    const patched = await authed(session.token)
      .patch(`${VENDOR}/profile`)
      .send({ ...COMPLETE, businessPhone: '9876543210' });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    await addDocument(session.seller.id, session.user.id, 'GST_CERTIFICATE');
    await addDocument(session.seller.id, session.user.id, 'PAN_CARD');

    const res = await submit(session.token);

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.seller.status).toBe(SELLER_STATUS.UNDER_REVIEW);
  });
});
