import { describe, it, expect, vi, beforeEach } from 'vitest';
import { rfqDelivery } from '../helpers/factories.js';

/**
 * ==========================================================================
 *  BUSINESS BUYER VERIFICATION (Phase 3)
 * ==========================================================================
 *
 *   1. The switch: OFF (default) keeps today's behaviour exactly.
 *   2. Applying: Create Account and the account page, as a CUSTOMER.
 *   3. Documents: private storage, accepted types, masked Aadhaar rules.
 *   4. Review: approve / request changes / reject / revoke / block, reasons,
 *      no self-review, masked lists, access-logged detail and links.
 *   5. Enforcement in the SERVICES: RFQ, quotation, order, chat, payment —
 *      with the one exception for orders recorded by migration 031.
 *   6. History stays readable after a demotion.
 *   7. Migration 031, the notice script and the retention job.
 *
 * Only storage is a stand-in: nothing here reaches a real media account.
 */

let uploadCount = 0;
vi.mock('../../src/config/storage.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    uploadAsset: vi.fn(async (_buffer, { folder, filename }) => {
      uploadCount += 1;
      return {
        publicId: `marketplace/${folder}/test-${uploadCount}`,
        resourceType: 'image',
        format: 'pdf',
        bytes: 64,
        originalFilename: filename,
        visibility: 'PRIVATE',
        url: null,
      };
    }),
    deleteAsset: vi.fn(async () => ({ result: 'ok' })),
    signPrivateUrl: vi.fn((publicId) => `https://signed.test/${encodeURIComponent(publicId)}?expires=300`),
  };
});

const { api, authed, registerAndLogin, setB2bVerification } = await import('../helpers/api.js');
const { makeSeller, makeProduct, b2bConfig, addressInput } = await import('../helpers/factories.js');
const { uploadAsset, deleteAsset, FOLDERS } = await import('../../src/config/storage.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { CHANNELS, PRODUCT_STATUS } = await import('../../src/constants/status.js');
const { toMinor } = await import('../../src/utils/money.js');
const { default: mongoose } = await import('mongoose');
const { default: User } = await import('../../src/models/User.js');
const { default: Order } = await import('../../src/models/Order.js');
const { default: Inventory } = await import('../../src/models/Inventory.js');
const { default: AuditLog } = await import('../../src/models/AuditLog.js');
const { default: Notification } = await import('../../src/models/Notification.js');
const { default: BusinessBuyerApplication } = await import('../../src/models/BusinessBuyerApplication.js');
const { default: BuyerDocument } = await import('../../src/models/BuyerDocument.js');
const { default: BuyerVerificationRound } = await import('../../src/models/BuyerVerificationRound.js');
const { default: inventoryService } = await import('../../src/services/inventory.service.js');
const { verificationNotices, purgeExpiredDocuments } = await import(
  '../../src/services/businessBuyerMaintenance.service.js'
);
const { up: migrate031 } = await import('../../migrations/031-b2b-buyers-to-verification.js');
const { planB2bBuyerMigration, maskEmail } = await import('../../src/services/b2bVerificationMigration.service.js');
const { formatReport } = await import('../../scripts/b2b-migration-031-dry-run.js');

const AUTH = '/api/v1/auth';
const BUYER = '/api/v1/customer/b2b';
const APP = `${BUYER}/application`;
const VENDOR = '/api/v1/vendor/b2b';
const ADMIN = '/api/v1/admin';
const PAYMENTS = '/api/v1/customer/payments';
const ADDRESSES = '/api/v1/customer/addresses';

const PAN = 'AAPFU0939F';
const GSTIN = '27AAPFU0939F1ZV';
const OTHER_PAN = 'ABCDE1234F';
const OTHER_GSTIN = '33ABCDE1234F1Z7';
const PDF = Buffer.from('%PDF-1.4\n%öäüß\n1 0 obj\n<< /Type /Catalog >>\nendobj\n', 'binary');
const quietLogger = { info: () => {}, warn: () => {}, error: () => {} };

let seq = 0;
const email = () => {
  seq += 1;
  return `b2bver.${Date.now().toString(36)}.${seq}@example.test`;
};

const signup = (extra = {}) => ({
  firstName: 'Ravi',
  lastName: 'Shankar',
  email: email(),
  password: 'TestPass123',
  ...extra,
});

const DETAILS = Object.freeze({
  legalName: 'Shankar Traders',
  gstin: GSTIN,
  pan: PAN,
  contactPerson: 'Ravi Shankar',
  address: { line1: '12 Market Road', city: 'Pune', state: 'Maharashtra', pincode: '411001' },
});

async function adminAccount() {
  const admin = await registerAndLogin();
  await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
  return admin;
}

const rolesOf = async (userId) => [...(await User.findById(userId)).roles];

const upload = (token, type, extra = {}) => {
  let req = authed(token).post(`${APP}/documents`).field('type', type);
  for (const [key, value] of Object.entries(extra)) req = req.field(key, String(value));
  return req.attach('file', PDF, { filename: `${type.toLowerCase()}.pdf`, contentType: 'application/pdf' });
};

/** A customer with a complete, submitted (PENDING) application. */
async function pendingApplicant(details = DETAILS) {
  const account = await registerAndLogin();
  const started = await authed(account.token).post(APP).send(details);
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  expect((await upload(account.token, 'PAN_CARD')).status).toBe(201);
  expect((await upload(account.token, 'GST_CERTIFICATE')).status).toBe(201);
  const submitted = await authed(account.token).post(`${APP}/submit`);
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  return { ...account, applicationId: submitted.body.data.application.id };
}

const review = (token, id, body) => authed(token).post(`${ADMIN}/business-buyers/${id}/review`).send(body);

/** An approved business buyer, the way a real one becomes one. */
async function approvedBuyer(admin) {
  const account = await pendingApplicant();
  const res = await review(admin.token, account.applicationId, { decision: 'APPROVE' });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  return { ...account, addressId: address.body.data.address.id };
}

async function supplierWithProduct() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, taxRateBasisPoints: 1800, tierPrices: [] }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': 5000, 'buckets.ALL.available': 5000 } },
  );
  return { ...account, seller, product };
}

/** RFQ → a SENT quotation, for `buyer`. Returns the quotation id. */
async function quotationFor(buyer, supplier, quantity = 100) {
  const rfq = await authed(buyer.token)
    .post(`${BUYER}/rfqs`)
    .send({ delivery: rfqDelivery(), lines: [{ productId: supplier.product.id, quantity }] });
  expect(rfq.status, JSON.stringify(rfq.body)).toBe(201);
  const quotation = await authed(supplier.token)
    .post(`${VENDOR}/rfqs/${rfq.body.data.rfq.id}/quotations`)
    .send({
      lines: [{ productId: supplier.product.id, quantity, unitPrice: toMinor('92.00') }],
      terms: { deliveryDays: 14, paymentTerms: '30 days net' },
      submit: true,
    });
  expect(quotation.status, JSON.stringify(quotation.body)).toBe(201);
  return { rfqId: rfq.body.data.rfq.id, quotationId: quotation.body.data.quotation.id };
}

beforeEach(() => {
  uploadAsset.mockClear();
  deleteAsset.mockClear();
});

/* ========================================================================== *
 * 1. The switch
 * ========================================================================== */

describe('the verification switch (OFF by default)', () => {
  it('is reported to the Create Account page, signed out', async () => {
    const off = await api().get(`${AUTH}/registration-options`);
    expect(off.status).toBe(200);
    expect(off.body.data.b2bVerificationRequired).toBe(false);

    await setB2bVerification({ enforced: true });
    const on = await api().get(`${AUTH}/registration-options`);
    expect(on.body.data.b2bVerificationRequired).toBe(true);
  });

  it('while OFF, signing up as a business buyer still grants the role at once (legacy)', async () => {
    const res = await api().post(`${AUTH}/register`).send(signup({ role: ROLES.B2B_BUYER }));
    expect(res.status).toBe(201);
    expect(res.body.data.user.roles).toEqual([ROLES.B2B_BUYER]);
    expect(await BusinessBuyerApplication.countDocuments({})).toBe(0);
  });

  it('while OFF, the old self-upgrade still works and no wholesale action is checked', async () => {
    const account = await registerAndLogin();
    const res = await authed(account.token).post(`${BUYER}/register`);
    expect(res.status).toBe(200);
    expect(await rolesOf(account.user.id)).toContain(ROLES.B2B_BUYER);

    const supplier = await supplierWithProduct();
    await quotationFor(account, supplier); // RFQ creation passes with no application at all
  });

  it('while OFF, a seller still opens and reads a buyer conversation as before (CHAT_READ)', async () => {
    const supplier = await supplierWithProduct();
    const otherSeller = await supplierWithProduct();

    const opened = await authed(otherSeller.token)
      .post(`${BUYER}/conversations`)
      .send({ productId: supplier.product.id });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const id = opened.body.data.conversation.id;

    expect((await authed(otherSeller.token).get(`${BUYER}/conversations`)).status).toBe(200);
    expect((await authed(otherSeller.token).get(`${BUYER}/conversations/${id}`)).status).toBe(200);
    expect((await authed(otherSeller.token).get(`${BUYER}/conversations/${id}/messages`)).status).toBe(200);
    // ...but not the rest of a buyer's history, which it never had.
    expect((await authed(otherSeller.token).get(`${BUYER}/rfqs`)).status).toBe(403);
  });

  it('only an administrator with platform settings may turn it on; PAN and GST stay required', async () => {
    const admin = await adminAccount();
    const customer = await registerAndLogin();

    const refused = await authed(customer.token).patch(`${ADMIN}/settings`).send({ b2bVerification: { enforced: true } });
    expect(refused.status).toBe(403);

    const res = await authed(admin.token)
      .patch(`${ADMIN}/settings`)
      .send({ b2bVerification: { enforced: true, requiredDocumentTypes: ['UDYAM_CERTIFICATE'] } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.settings.b2bVerification.enforced).toBe(true);
    expect(res.body.data.settings.b2bVerification.requiredDocumentTypes).toEqual(
      expect.arrayContaining(['PAN_CARD', 'GST_CERTIFICATE', 'UDYAM_CERTIFICATE']),
    );

    // Aadhaar can never be made a required document.
    const aadhaar = await authed(admin.token)
      .patch(`${ADMIN}/settings`)
      .send({ b2bVerification: { requiredDocumentTypes: ['MASKED_AADHAAR'] } });
    expect(aadhaar.status).toBe(422);
  });
});

/* ========================================================================== *
 * 2. Applying
 * ========================================================================== */

describe('applying from Create Account', () => {
  beforeEach(() => setB2bVerification({ enforced: true }));

  it('opens a CUSTOMER account with a DRAFT application — no business role', async () => {
    const res = await api()
      .post(`${AUTH}/register`)
      .send(signup({ role: ROLES.B2B_BUYER, businessApplication: { legalName: 'Shankar Traders', gstin: GSTIN, pan: PAN } }));

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.user.roles).toEqual([ROLES.CUSTOMER]);
    expect(res.body.data.businessApplication).toMatchObject({ status: 'DRAFT', source: 'SIGNUP', gstin: GSTIN });
    const stored = await BusinessBuyerApplication.findOne({ user: res.body.data.user.id });
    expect(stored.status).toBe('DRAFT');
  });

  it('refuses a GSTIN that does not contain the PAN, and creates nothing', async () => {
    const body = signup({
      role: ROLES.B2B_BUYER,
      businessApplication: { legalName: 'Shankar Traders', gstin: OTHER_GSTIN, pan: PAN },
    });
    const res = await api().post(`${AUTH}/register`).send(body);
    expect(res.status).toBe(422);
    expect(await User.countDocuments({ email: body.email })).toBe(0);
  });

  it('business details are refused on any other kind of account', async () => {
    const res = await api()
      .post(`${AUTH}/register`)
      .send(signup({ businessApplication: { legalName: 'Shankar Traders', gstin: GSTIN, pan: PAN } }));
    expect(res.status).toBe(422);
  });

  it('an older app sending only role B2B_BUYER gets a customer account and an empty draft', async () => {
    const res = await api().post(`${AUTH}/register`).send(signup({ role: ROLES.B2B_BUYER }));
    expect(res.status).toBe(201);
    expect(res.body.data.user.roles).toEqual([ROLES.CUSTOMER]);
    expect(res.body.data.businessApplication.source).toBe('LEGACY_SIGNUP');
  });

  it('the old self-upgrade route now points to the account page', async () => {
    const account = await registerAndLogin();
    const res = await authed(account.token).post(`${BUYER}/register`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('B2B_VERIFICATION_REQUIRED');
    expect(await rolesOf(account.user.id)).toEqual([ROLES.CUSTOMER]);
  });
});

describe('applying from the account page', () => {
  beforeEach(() => setB2bVerification({ enforced: true }));

  it('a signed-in customer starts, completes and submits an application on the same account', async () => {
    const account = await registerAndLogin();

    const empty = await authed(account.token).get(APP);
    expect(empty.status).toBe(200);
    expect(empty.body.data).toMatchObject({ application: null, canStartNew: true });
    expect(empty.body.data.requirements.requiredDocumentTypes).toEqual(['PAN_CARD', 'GST_CERTIFICATE']);

    expect((await authed(account.token).post(APP).send({ legalName: 'Shankar Traders' })).status).toBe(201);

    // Incomplete: every missing piece is named.
    const early = await authed(account.token).post(`${APP}/submit`);
    expect(early.status).toBe(422);
    const fields = early.body.errors.map((error) => error.field);
    expect(fields).toEqual(
      expect.arrayContaining(['body.gstin', 'body.pan', 'documents.PAN_CARD', 'documents.GST_CERTIFICATE']),
    );

    const saved = await authed(account.token).put(APP).send(DETAILS);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await upload(account.token, 'PAN_CARD')).status).toBe(201);
    expect((await upload(account.token, 'GST_CERTIFICATE')).status).toBe(201);

    const res = await authed(account.token).post(`${APP}/submit`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.application).toMatchObject({ status: 'PENDING', round: 1 });

    // Still a customer, on the same account.
    expect(await rolesOf(account.user.id)).toEqual([ROLES.CUSTOMER]);
    expect(await BuyerVerificationRound.countDocuments({ user: account.user.id })).toBe(1);

    // Told, and the administrators told — with no PAN or GSTIN anywhere.
    const received = await Notification.findOne({ recipient: account.user.id, type: 'BUYER_APPLICATION_RECEIVED' });
    expect(received).toBeTruthy();
    const all = await Notification.find({}).lean();
    expect(JSON.stringify(all)).not.toContain(PAN);
    expect(JSON.stringify(all)).not.toContain(GSTIN);
  });

  it('cannot be changed while under review, and a second one cannot be opened', async () => {
    const account = await pendingApplicant();
    expect((await authed(account.token).put(APP).send({ legalName: 'Other Name' })).status).toBe(409);
    expect((await upload(account.token, 'TRADE_LICENCE')).status).toBe(409);
    expect((await authed(account.token).post(APP).send({})).status).toBe(409);
  });

  it('refuses a GSTIN that does not belong to the PAN', async () => {
    const account = await registerAndLogin();
    const res = await authed(account.token).post(APP).send({ ...DETAILS, gstin: OTHER_GSTIN });
    expect(res.status).toBe(422);
  });
});

/* ========================================================================== *
 * 3. Documents
 * ========================================================================== */

describe('application documents', () => {
  beforeEach(() => setB2bVerification({ enforced: true }));

  it('are stored PRIVATELY in the buyer folder, with no URL on the record', async () => {
    const account = await registerAndLogin();
    await authed(account.token).post(APP).send(DETAILS);
    const res = await upload(account.token, 'PAN_CARD');

    expect(res.status).toBe(201);
    expect(uploadAsset).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({
      folder: FOLDERS.BUYER_VERIFICATION,
      visibility: 'PRIVATE',
    }));
    expect(JSON.stringify(res.body)).not.toMatch(/https?:\/\//);

    const link = await authed(account.token).get(`${APP}/documents/${res.body.data.document.id}/link`);
    expect(link.status).toBe(200);
    expect(link.body.data.expiresInSeconds).toBe(300);
  });

  it('open only for their owner', async () => {
    const owner = await registerAndLogin();
    await authed(owner.token).post(APP).send(DETAILS);
    const doc = await upload(owner.token, 'PAN_CARD');
    const stranger = await registerAndLogin();
    const res = await authed(stranger.token).get(`${APP}/documents/${doc.body.data.document.id}/link`);
    expect(res.status).toBe(404);
  });

  it('refuses a file that is not really a PDF or image', async () => {
    const account = await registerAndLogin();
    await authed(account.token).post(APP).send(DETAILS);
    const res = await authed(account.token)
      .post(`${APP}/documents`)
      .field('type', 'PAN_CARD')
      .attach('file', Buffer.from('MZ not a pdf at all'), { filename: 'pan.pdf', contentType: 'application/pdf' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(uploadAsset).not.toHaveBeenCalled();
  });

  it('Aadhaar: refused unless allowed, and then only a copy confirmed masked', async () => {
    const account = await registerAndLogin();
    await authed(account.token).post(APP).send(DETAILS);

    expect((await upload(account.token, 'MASKED_AADHAAR', { maskedConfirmed: true })).status).toBe(400);

    await setB2bVerification({ acceptMaskedAadhaar: true });
    expect((await upload(account.token, 'MASKED_AADHAAR')).status).toBe(400);
    expect((await upload(account.token, 'MASKED_AADHAAR', { maskedConfirmed: true })).status).toBe(201);
  });

  it('removing an unreviewed document deletes the stored file; a reviewed one is kept', async () => {
    const admin = await adminAccount();
    const account = await registerAndLogin();
    await authed(account.token).post(APP).send(DETAILS);
    const draftDoc = await upload(account.token, 'TRADE_LICENCE');
    const removed = await authed(account.token).delete(`${APP}/documents/${draftDoc.body.data.document.id}`);
    expect(removed.status).toBe(200);
    expect(deleteAsset).toHaveBeenCalledTimes(1);

    await upload(account.token, 'PAN_CARD');
    await upload(account.token, 'GST_CERTIFICATE');
    const submitted = await authed(account.token).post(`${APP}/submit`);
    await review(admin.token, submitted.body.data.application.id, { decision: 'REQUEST_CHANGES', reason: 'Blurred PAN' });

    const pan = await BuyerDocument.findOne({ user: account.user.id, type: 'PAN_CARD' });
    deleteAsset.mockClear();
    expect((await authed(account.token).delete(`${APP}/documents/${pan.id}`)).status).toBe(200);
    expect(deleteAsset).not.toHaveBeenCalled();
    const after = await BuyerDocument.findById(pan.id);
    expect(after.deletedAt).toBeTruthy();
    expect(after.storage.publicId).toBeTruthy();
  });
});

/* ========================================================================== *
 * 4. Review
 * ========================================================================== */

describe('administrator review', () => {
  beforeEach(() => setB2bVerification({ enforced: true }));

  it('the queue shows masked numbers; the detail is full and access-logged', async () => {
    const admin = await adminAccount();
    const applicant = await pendingApplicant();

    const list = await authed(admin.token).get(`${ADMIN}/business-buyers?status=PENDING`);
    expect(list.status).toBe(200);
    expect(list.body.data[0]).toMatchObject({ pan: 'AAPFU****F', status: 'PENDING' });
    expect(JSON.stringify(list.body)).not.toContain(PAN);
    expect(JSON.stringify(list.body)).not.toContain(GSTIN);

    const detail = await authed(admin.token).get(`${ADMIN}/business-buyers/${applicant.applicationId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.application).toMatchObject({ pan: PAN, gstin: GSTIN });
    expect(detail.body.data.documents).toHaveLength(2);

    const docId = detail.body.data.documents[0].id;
    const link = await authed(admin.token).get(`${ADMIN}/business-buyers/${applicant.applicationId}/documents/${docId}/link`);
    expect(link.status).toBe(200);

    const accessRows = await AuditLog.find({ resourceType: { $in: ['BusinessBuyerApplication', 'BuyerDocument'] }, action: { $in: ['ADMIN_PERSONAL_DATA_VIEWED', 'ADMIN_PRIVATE_DOCUMENT_ACCESSED'] } });
    expect(accessRows.length).toBeGreaterThanOrEqual(3);
    // Audit rows never hold the numbers.
    const audit = await AuditLog.find({}).lean();
    expect(JSON.stringify(audit)).not.toContain(PAN);
  });

  it('is closed to accounts without the permission', async () => {
    const applicant = await pendingApplicant();
    const customer = await registerAndLogin();
    expect((await authed(customer.token).get(`${ADMIN}/business-buyers`)).status).toBe(403);
    expect((await review(customer.token, applicant.applicationId, { decision: 'APPROVE' })).status).toBe(403);
  });

  it('nobody reviews their own application', async () => {
    const admin = await adminAccount();
    await authed(admin.token).post(APP).send(DETAILS);
    await upload(admin.token, 'PAN_CARD');
    await upload(admin.token, 'GST_CERTIFICATE');
    const submitted = await authed(admin.token).post(`${APP}/submit`);
    const res = await review(admin.token, submitted.body.data.application.id, { decision: 'APPROVE' });
    expect(res.status).toBe(403);
  });

  it('APPROVE grants the role — the only way it is granted', async () => {
    const admin = await adminAccount();
    const applicant = await pendingApplicant();
    const res = await review(admin.token, applicant.applicationId, { decision: 'APPROVE' });
    expect(res.status).toBe(200);
    expect(await rolesOf(applicant.user.id)).toEqual(expect.arrayContaining([ROLES.CUSTOMER, ROLES.B2B_BUYER]));
    expect(await Notification.findOne({ recipient: applicant.user.id, type: 'BUYER_APPROVED' })).toBeTruthy();
    expect(await AuditLog.findOne({ action: 'BUYER_APPROVED' })).toBeTruthy();
  });

  it('REJECT, REQUEST_CHANGES, REVOKE and BLOCK_REAPPLY need a reason', async () => {
    const admin = await adminAccount();
    const applicant = await pendingApplicant();
    for (const decision of ['REJECT', 'REQUEST_CHANGES', 'REVOKE', 'BLOCK_REAPPLY']) {
      expect((await review(admin.token, applicant.applicationId, { decision })).status).toBe(422);
    }
  });

  it('REQUEST_CHANGES sends it back; the applicant corrects and resubmits as round 2', async () => {
    const admin = await adminAccount();
    const applicant = await pendingApplicant();
    const pan = await BuyerDocument.findOne({ user: applicant.user.id, type: 'PAN_CARD' });

    const res = await review(admin.token, applicant.applicationId, {
      decision: 'REQUEST_CHANGES',
      reason: 'The PAN card copy is not readable.',
      documentNotes: [{ documentId: pan.id, note: 'Please upload a clearer scan' }],
    });
    expect(res.status).toBe(200);

    const own = await authed(applicant.token).get(APP);
    expect(own.body.data.application).toMatchObject({
      status: 'CHANGES_REQUESTED',
      decisionReason: 'The PAN card copy is not readable.',
    });
    expect(own.body.data.documents.find((d) => d.id === pan.id)).toMatchObject({
      status: 'NEEDS_CORRECTION',
      reviewNote: 'Please upload a clearer scan',
    });

    // The flagged PAN no longer counts: resubmitting without a new one is refused.
    expect((await authed(applicant.token).post(`${APP}/submit`)).status).toBe(422);
    expect((await upload(applicant.token, 'PAN_CARD')).status).toBe(201);
    const again = await authed(applicant.token).post(`${APP}/submit`);
    expect(again.status).toBe(200);
    expect(again.body.data.application).toMatchObject({ status: 'PENDING', round: 2 });
    expect(await BuyerVerificationRound.countDocuments({ application: applicant.applicationId })).toBe(2);
    expect(await Notification.countDocuments({ recipient: applicant.user.id, type: 'BUYER_APPLICATION_RECEIVED' })).toBe(2);
  });

  it('REJECT is final for that application; a new one may follow, unless blocked', async () => {
    const admin = await adminAccount();
    const applicant = await pendingApplicant();
    const rejected = await review(admin.token, applicant.applicationId, { decision: 'REJECT', reason: 'Documents do not match.' });
    expect(rejected.status).toBe(200);
    expect(await rolesOf(applicant.user.id)).toEqual([ROLES.CUSTOMER]);
    const told = await Notification.findOne({ recipient: applicant.user.id, type: 'BUYER_REJECTED' });
    expect(told.body).toContain('Documents do not match.');

    const own = await authed(applicant.token).get(APP);
    expect(own.body.data).toMatchObject({ canStartNew: true });
    expect(own.body.data.application.status).toBe('REJECTED');

    // The admin blocks re-applying: refused.
    expect((await review(admin.token, applicant.applicationId, { decision: 'BLOCK_REAPPLY', reason: 'Suspected fraud' })).status).toBe(200);
    const blocked = await authed(applicant.token).post(APP).send(DETAILS);
    expect(blocked.status).toBe(403);
  });

  it('a cooldown and a cap apply when the owner sets them', async () => {
    const admin = await adminAccount();
    const applicant = await pendingApplicant();
    await review(admin.token, applicant.applicationId, { decision: 'REJECT', reason: 'Incomplete' });

    await setB2bVerification({ reapplyCooldownDays: 30 });
    expect((await authed(applicant.token).post(APP).send(DETAILS)).status).toBe(409);

    await setB2bVerification({ reapplyCooldownDays: null, maxApplicationsPerAccount: 1 });
    expect((await authed(applicant.token).post(APP).send(DETAILS)).status).toBe(403);

    await setB2bVerification({ maxApplicationsPerAccount: null });
    expect((await authed(applicant.token).post(APP).send(DETAILS)).status).toBe(201);
  });

  it('flags the same GSTIN or PAN on another account for the reviewer', async () => {
    const admin = await adminAccount();
    await pendingApplicant();
    const second = await pendingApplicant();
    const detail = await authed(admin.token).get(`${ADMIN}/business-buyers/${second.applicationId}`);
    expect(detail.body.data.application.duplicateFlags.map((flag) => flag.field)).toEqual(
      expect.arrayContaining(['gstin', 'pan']),
    );
  });

  it('a flagged duplicate is approved only with a note saying why, and the note is recorded', async () => {
    const admin = await adminAccount();
    await pendingApplicant();
    const second = await pendingApplicant();

    const bare = await review(admin.token, second.applicationId, { decision: 'APPROVE' });
    expect(bare.status).toBe(422);
    expect(JSON.stringify(bare.body)).toMatch(/also on another account/);
    expect(await rolesOf(second.user.id)).not.toContain(ROLES.B2B_BUYER);

    const note = 'Same proprietor; second shop under the same GST registration — confirmed by phone.';
    const approved = await review(admin.token, second.applicationId, { decision: 'APPROVE', reason: note });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(await rolesOf(second.user.id)).toContain(ROLES.B2B_BUYER);

    const round = await BuyerVerificationRound.findOne({ application: second.applicationId, round: 1 });
    expect(round.reason).toBe(note);
    const audit = await AuditLog.findOne({ resourceId: second.applicationId, action: 'BUYER_APPROVED' });
    expect(audit.message).toContain('shared GSTIN/PAN reviewed');
    expect(audit.message).toContain(note);
  });

  it('a masked Aadhaar copy must be confirmed checked before approval', async () => {
    await setB2bVerification({ acceptMaskedAadhaar: true });
    const admin = await adminAccount();
    const account = await registerAndLogin();
    await authed(account.token).post(APP).send(DETAILS);
    await upload(account.token, 'PAN_CARD');
    await upload(account.token, 'GST_CERTIFICATE');
    await upload(account.token, 'MASKED_AADHAAR', { maskedConfirmed: true });
    const submitted = await authed(account.token).post(`${APP}/submit`);
    const id = submitted.body.data.application.id;

    expect((await review(admin.token, id, { decision: 'APPROVE' })).status).toBe(400);
    expect((await review(admin.token, id, { decision: 'APPROVE', maskedAadhaarChecked: true })).status).toBe(200);
  });

  it('an administrator cannot hand out the role around the review while enforced', async () => {
    const admin = await adminAccount();
    const customer = await registerAndLogin();
    const res = await authed(admin.token)
      .patch(`${ADMIN}/users/${customer.user.id}/roles`)
      .send({ roles: [ROLES.CUSTOMER, ROLES.B2B_BUYER] });
    expect(res.status).toBe(409);
    expect(await rolesOf(customer.user.id)).toEqual([ROLES.CUSTOMER]);
  });

  it('the dashboard counts applications waiting for review', async () => {
    const admin = await adminAccount();
    await pendingApplicant();
    const res = await authed(admin.token).get(`${ADMIN}/dashboard`);
    expect(res.status).toBe(200);
    expect(res.body.data.summary.actionRequired.businessBuyers).toBe(1);
  });
});

/* ========================================================================== *
 * 5–6. Enforcement in the services, history kept
 * ========================================================================== */

describe('wholesale actions while verification is enforced', () => {
  beforeEach(() => setB2bVerification({ enforced: true }));

  it('a customer, a pending applicant and a rejected applicant cannot request quotations', async () => {
    const admin = await adminAccount();
    const supplier = await supplierWithProduct();
    const customer = await registerAndLogin();
    const pending = await pendingApplicant();
    const rejected = await pendingApplicant();
    await review(admin.token, rejected.applicationId, { decision: 'REJECT', reason: 'No' });

    // A customer lacks even the permission; the others hold B2B nothing either.
    for (const account of [customer, pending, rejected]) {
      const res = await authed(account.token)
        .post(`${BUYER}/rfqs`)
        .send({ delivery: rfqDelivery(), lines: [{ productId: supplier.product.id, quantity: 100 }] });
      expect(res.status).toBe(403);
    }
  });

  it('an approved buyer can; the check is in the service, not only the route', async () => {
    const admin = await adminAccount();
    const supplier = await supplierWithProduct();
    const buyer = await approvedBuyer(admin);
    const { quotationId } = await quotationFor(buyer, supplier);

    // An account holding the ROLE without an approved application (e.g. set
    // straight in the database) is still refused by the service.
    const rogue = await registerAndLogin();
    await User.updateOne({ _id: rogue.user.id }, { $set: { roles: [ROLES.B2B_BUYER] } });
    const res = await authed(rogue.token)
      .post(`${BUYER}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: supplier.product.id, quantity: 100 }] });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('B2B_VERIFICATION_REQUIRED');

    const accepted = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);

    const paid = await authed(buyer.token).post(PAYMENTS).send({ orderId: accepted.body.data.orderId, method: 'UPI' });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
  });

  it('after REVOKE: no new actions, but history and existing orders stay reachable', async () => {
    const admin = await adminAccount();
    const supplier = await supplierWithProduct();
    const buyer = await approvedBuyer(admin);
    const first = await quotationFor(buyer, supplier);
    const accepted = await authed(buyer.token)
      .post(`${BUYER}/quotations/${first.quotationId}/accept`)
      .send({ shippingAddressId: buyer.addressId });
    const orderId = accepted.body.data.orderId;
    const second = await quotationFor(buyer, supplier);

    const revoked = await review(admin.token, buyer.applicationId, { decision: 'REVOKE', reason: 'GST registration cancelled' });
    expect(revoked.status).toBe(200);
    expect(await rolesOf(buyer.user.id)).toEqual([ROLES.CUSTOMER]);

    // New actions refused.
    expect((await authed(buyer.token).post(`${BUYER}/quotations/${second.quotationId}/accept`).send({ shippingAddressId: buyer.addressId })).status).toBe(403);
    expect((await authed(buyer.token).post(`${BUYER}/rfqs`).send({ delivery: rfqDelivery(), lines: [{ productId: supplier.product.id, quantity: 100 }] })).status).toBe(403);
    const pay = await authed(buyer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
    expect(pay.status).toBe(403);
    expect(pay.body.code).toBe('B2B_VERIFICATION_REQUIRED');

    // History is still theirs to read.
    expect((await authed(buyer.token).get(`${BUYER}/rfqs`)).status).toBe(200);
    expect((await authed(buyer.token).get(`${BUYER}/rfqs/${first.rfqId}`)).status).toBe(200);
    expect((await authed(buyer.token).get(`${BUYER}/quotations`)).status).toBe(200);
    expect((await authed(buyer.token).get(`${BUYER}/orders`)).status).toBe(200);
    expect((await authed(buyer.token).get(`${BUYER}/orders/${orderId}`)).status).toBe(200);
    const threads = await authed(buyer.token).get(`${BUYER}/conversations`);
    expect(threads.status).toBe(200);

    // ...but not to write in, or to open new ones.
    const threadId = (threads.body.data.conversations ?? threads.body.data)[0]?.id;
    expect(threadId).toBeTruthy();
    expect((await authed(buyer.token).get(`${BUYER}/conversations/${threadId}/messages`)).status).toBe(200);
    const message = await authed(buyer.token)
      .post(`${BUYER}/conversations/${threadId}/messages`)
      .send({ body: 'Any update on delivery?' });
    expect(message.status).toBe(403);
    // ...and declining an offer still works.
    expect((await authed(buyer.token).post(`${BUYER}/quotations/${second.quotationId}/reject`).send({ reason: 'No longer needed' })).status).toBe(200);
  });

  it('history routes: an applicant may read their own; an account with no application may not', async () => {
    const pending = await pendingApplicant();
    const customer = await registerAndLogin();

    // Under review: their own (empty) history, read-only.
    expect((await authed(pending.token).get(`${BUYER}/rfqs`)).status).toBe(200);
    expect((await authed(pending.token).get(`${BUYER}/quotations`)).status).toBe(200);
    expect((await authed(pending.token).get(`${BUYER}/conversations`)).status).toBe(200);

    // A shopper who never applied holds the permission but not the history.
    expect((await authed(customer.token).get(`${BUYER}/rfqs`)).status).toBe(403);
    expect((await authed(customer.token).get(`${BUYER}/quotations`)).status).toBe(403);
    expect((await authed(customer.token).get(`${BUYER}/conversations`)).status).toBe(403);
    const dispute = await authed(customer.token)
      .post(`${BUYER}/disputes`)
      .send({ orderId: '64b7f9e2c1a2b3d4e5f60718', reason: 'DAMAGED', description: 'Arrived broken in transit.' });
    expect(dispute.status).toBe(403);
  });

  it('retail orders are never affected', async () => {
    const customer = await registerAndLogin();
    const { assertCanPayOrder } = await import('../../src/services/businessBuyerAccess.service.js');
    await expect(assertCanPayOrder({ channel: CHANNELS.B2C, _id: customer.user.id }, customer.user.id)).resolves.toBeUndefined();
  });
});

/* ========================================================================== *
 * 7. Migration 031, the notice, retention
 * ========================================================================== */

describe('migration 031 (existing business buyers)', () => {
  it('moves buyers to a legacy DRAFT, keeps their unpaid orders payable, and sends nothing', async () => {
    // Before: the legacy world (switch OFF) — a buyer with an unpaid wholesale order.
    const supplier = await supplierWithProduct();
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
    const address = await authed(buyer.token).post(ADDRESSES).send(addressInput());
    const { quotationId } = await quotationFor(buyer, supplier);
    const accepted = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: address.body.data.address.id });
    const orderId = accepted.body.data.orderId;
    const second = await quotationFor(buyer, supplier);

    const admin = await adminAccount();
    await User.updateOne({ _id: admin.user.id }, { $addToSet: { roles: ROLES.B2B_BUYER } });

    await migrate031({ logger: quietLogger });

    expect(await rolesOf(buyer.user.id)).toEqual([ROLES.CUSTOMER]);
    expect(await rolesOf(admin.user.id)).toContain(ROLES.B2B_BUYER); // administrators are skipped
    const application = await BusinessBuyerApplication.findOne({ user: buyer.user.id });
    expect(application).toMatchObject({ status: 'DRAFT', source: 'MIGRATION' });
    expect(application.legacy.noticeStatus).toBe('PREPARED');
    expect(application.legacy.payableOrders.map(String)).toEqual([orderId]);
    expect(await Notification.countDocuments({ type: 'B2B_VERIFICATION_REQUIRED' })).toBe(0);
    expect(await Order.countDocuments({ _id: orderId })).toBe(1);

    // Idempotent.
    await migrate031({ logger: quietLogger });
    expect(await BusinessBuyerApplication.countDocuments({ user: buyer.user.id })).toBe(1);

    // Switch ON: the recorded order may still be paid; nothing new may start.
    await setB2bVerification({ enforced: true });
    const pay = await authed(buyer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
    expect(pay.status, JSON.stringify(pay.body)).toBe(200);
    const accept = await authed(buyer.token)
      .post(`${BUYER}/quotations/${second.quotationId}/accept`)
      .send({ shippingAddressId: address.body.data.address.id });
    expect(accept.status).toBe(403);
    expect((await authed(buyer.token).get(`${BUYER}/orders/${orderId}`)).status).toBe(200);
  });

  it('the payment exception is exactly the orders recorded by the migration, for their owner only', async () => {
    const supplier = await supplierWithProduct();
    const unpaidOrderOf = async (account, addressId) => {
      const { quotationId } = await quotationFor(account, supplier);
      const res = await authed(account.token)
        .post(`${BUYER}/quotations/${quotationId}/accept`)
        .send({ shippingAddressId: addressId });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.data.orderId;
    };

    // A buyer with an unpaid order when the migration runs.
    const early = await registerAndLogin({ role: ROLES.B2B_BUYER });
    const earlyAddress = (await authed(early.token).post(ADDRESSES).send(addressInput())).body.data.address.id;
    const recorded = await unpaidOrderOf(early, earlyAddress);
    await migrate031({ logger: quietLogger });

    // A buyer who signed up (switch still OFF) AFTER it ran, with an unpaid order.
    const late = await registerAndLogin({ role: ROLES.B2B_BUYER });
    const lateAddress = (await authed(late.token).post(ADDRESSES).send(addressInput())).body.data.address.id;
    const unrecorded = await unpaidOrderOf(late, lateAddress);

    await setB2bVerification({ enforced: true });

    // Not recorded: refused (the late account still holds the old role, but no approval).
    const refused = await authed(late.token).post(PAYMENTS).send({ orderId: unrecorded, method: 'UPI' });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('B2B_VERIFICATION_REQUIRED');

    // Recorded, but someone else asking: not their order.
    const stranger = await authed(late.token).post(PAYMENTS).send({ orderId: recorded, method: 'UPI' });
    expect(stranger.status).toBe(404);

    // Recorded, its owner: allowed.
    const paid = await authed(early.token).post(PAYMENTS).send({ orderId: recorded, method: 'UPI' });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);

    // Running the migration again (as the deployment checklist says, right
    // before switching on) moves the late account too and records its order.
    await migrate031({ logger: quietLogger });
    expect(await rolesOf(late.user.id)).toEqual([ROLES.CUSTOMER]);
    const again = await authed(late.token).post(PAYMENTS).send({ orderId: unrecorded, method: 'UPI' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
  });

  it('the dry run reports exactly what it would do, and changes nothing', async () => {
    const supplier = await supplierWithProduct();
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
    const address = await authed(buyer.token).post(ADDRESSES).send(addressInput());
    const { quotationId } = await quotationFor(buyer, supplier);
    const accepted = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: address.body.data.address.id });
    const orderId = accepted.body.data.orderId;
    const admin = await adminAccount();
    await User.updateOne({ _id: admin.user.id }, { $addToSet: { roles: ROLES.B2B_BUYER } });

    const plan = await planB2bBuyerMigration();

    expect(plan.writesNothing).toBe(true);
    expect(plan.summary).toMatchObject({
      accountsToMove: 1,
      draftsToCreate: 1,
      openApplicationsToMark: 0,
      unpaidOrdersToKeepPayable: 1,
      unpaidOrdersNotRecorded: 0,
      administratorsSkipped: 1,
    });
    const [account] = plan.accounts;
    expect(account.userId).toBe(buyer.user.id);
    expect(account.email).toBe(maskEmail(buyer.email));
    expect(account.email).not.toBe(buyer.email);
    expect(account.rolesBefore).toEqual([ROLES.B2B_BUYER]);
    expect(account.rolesAfter).toEqual([ROLES.CUSTOMER]);
    expect(account.unpaidOrders.map((order) => order.id)).toEqual([orderId]);
    expect(formatReport(plan)).toContain('nothing was changed');
    expect(formatReport(plan)).not.toContain(buyer.email);

    // Nothing changed.
    expect(await rolesOf(buyer.user.id)).toEqual([ROLES.B2B_BUYER]);
    expect(await BusinessBuyerApplication.countDocuments({})).toBe(0);

    // The migration does what the plan said; afterwards the plan is empty.
    await migrate031({ logger: quietLogger });
    const application = await BusinessBuyerApplication.findOne({ user: buyer.user.id });
    expect(application.legacy.payableOrders.map(String)).toEqual([orderId]);
    expect((await planB2bBuyerMigration()).summary.accountsToMove).toBe(0);
  });

  it('records only unpaid orders made from a quotation, and warns about any other', async () => {
    const supplier = await supplierWithProduct();
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
    const address = await authed(buyer.token).post(ADDRESSES).send(addressInput());
    const orderIds = [];
    for (let i = 0; i < 2; i += 1) {
      const { quotationId } = await quotationFor(buyer, supplier);
      const accepted = await authed(buyer.token)
        .post(`${BUYER}/quotations/${quotationId}/accept`)
        .send({ shippingAddressId: address.body.data.address.id });
      orderIds.push(accepted.body.data.orderId);
    }
    // An unpaid wholesale order with no quotation behind it.
    await Order.collection.updateOne({ _id: new mongoose.Types.ObjectId(orderIds[1]) }, { $set: { 'b2b.quotation': null } });

    const plan = await planB2bBuyerMigration();
    expect(plan.summary.unpaidOrdersToKeepPayable).toBe(1);
    expect(plan.summary.unpaidOrdersNotRecorded).toBe(1);
    expect(plan.warnings.join(' ')).toMatch(/would NOT stay payable/);

    await migrate031({ logger: quietLogger });
    const application = await BusinessBuyerApplication.findOne({ user: buyer.user.id });
    expect(application.legacy.payableOrders.map(String)).toEqual([orderIds[0]]);
  });

  it('while still OFF, a moved account cannot take the role back — by itself or from an administrator', async () => {
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
    const customer = await registerAndLogin();
    const admin = await adminAccount();
    await migrate031({ logger: quietLogger });

    const self = await authed(buyer.token).post(`${BUYER}/register`);
    expect(self.status).toBe(403);
    expect(self.body.code).toBe('B2B_VERIFICATION_REQUIRED');

    const granted = await authed(admin.token)
      .patch(`${ADMIN}/users/${buyer.user.id}/roles`)
      .send({ roles: [ROLES.CUSTOMER, ROLES.B2B_BUYER] });
    expect(granted.status).toBe(409);
    expect(await rolesOf(buyer.user.id)).toEqual([ROLES.CUSTOMER]);

    // Accounts the migration never touched keep the legacy behaviour while OFF.
    expect((await authed(customer.token).post(`${BUYER}/register`)).status).toBe(200);
  });

  it('leaves an already-approved buyer alone', async () => {
    await setB2bVerification({ enforced: true });
    const admin = await adminAccount();
    const buyer = await approvedBuyer(admin);
    await migrate031({ logger: quietLogger });
    expect(await rolesOf(buyer.user.id)).toContain(ROLES.B2B_BUYER);
    expect(await BusinessBuyerApplication.countDocuments({ user: buyer.user.id })).toBe(1);
  });
});

describe('the one-time notice and document retention', () => {
  it('the notice reports only, unless told to send; it is sent once', async () => {
    await registerAndLogin({ role: ROLES.B2B_BUYER });
    await migrate031({ logger: quietLogger });

    expect(await verificationNotices()).toMatchObject({ mode: 'report', prepared: 1, sent: 0 });
    expect(await Notification.countDocuments({ type: 'B2B_VERIFICATION_REQUIRED' })).toBe(0);

    expect(await verificationNotices({ send: true })).toMatchObject({ mode: 'send', sent: 1 });
    expect(await Notification.countDocuments({ type: 'B2B_VERIFICATION_REQUIRED' })).toBe(1);
    expect(await verificationNotices({ send: true })).toMatchObject({ prepared: 0, sent: 0 });
  });

  it('retention does nothing until a period is set, then reports, then purges files only', async () => {
    await setB2bVerification({ enforced: true });
    const admin = await adminAccount();
    const applicant = await pendingApplicant();
    await review(admin.token, applicant.applicationId, { decision: 'REJECT', reason: 'No' });

    expect(await purgeExpiredDocuments()).toMatchObject({ mode: 'disabled', purged: 0 });

    await setB2bVerification({ documentRetentionDays: 30 });
    const later = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
    expect(await purgeExpiredDocuments({ now: later })).toMatchObject({ mode: 'report', eligible: 2, purged: 0 });
    expect(deleteAsset).not.toHaveBeenCalled();

    expect(await purgeExpiredDocuments({ now: later, confirm: true })).toMatchObject({ purged: 2 });
    expect(deleteAsset).toHaveBeenCalledTimes(2);
    expect(await BuyerDocument.countDocuments({ application: applicant.applicationId })).toBe(2);
    const application = await BusinessBuyerApplication.findById(applicant.applicationId);
    expect(application.pan).toBe('AAPFU****F');
  });
});
