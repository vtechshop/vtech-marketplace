import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { v2 as cloudinarySdk } from 'cloudinary';

/**
 * ==========================================================================
 *  SECURITY FIX 5 — ADMIN DATA-ACCESS AUDIT AND REMAINING PRIVACY HARDENING
 * ==========================================================================
 *
 * Two sellers, two buyers, an administrator, through the real endpoints:
 *
 *   1. an administrator's read of personal data or a private document writes
 *      an append-only audit row — ids, categories and permission, never the
 *      values — and refused or failed reads write none;
 *   2. before an order exists, a buyer cannot hand a supplier their email or
 *      phone number through negotiation text; product specifications pass;
 *   3. nothing a telemetry adapter receives carries an email, a phone number,
 *      a token or a signed link, and a broken adapter breaks nothing;
 *   4. a private-file link always expires, and there is no path that mints
 *      one that does not;
 *   5. every owner-scoped service refuses without its owner, and refuses a
 *      foreign one; the wrong role is refused at the route.
 *
 * Nothing here talks to Cloudinary: the SDK signs offline with throwaway
 * credentials, and uploads are stubbed (as in privateAssetUrl.api.test.js).
 */

cloudinarySdk.config({ cloud_name: 'test-cloud', api_key: 'test-key', api_secret: 'test-secret', secure: true });

vi.mock('../../src/config/cloudinary.js', async () => {
  const { v2 } = await import('cloudinary');
  return { default: v2, isCloudinaryConfigured: () => true };
});

vi.mock('../../src/config/storage.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, uploadAsset: vi.fn() };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { makeSeller, makeProduct, b2bConfig, addressInput, satisfyVerificationForUser } = await import('../helpers/factories.js');
const { signPrivateUrl, uploadAsset, VISIBILITY } = await import('../../src/config/storage.js');
const { default: logger } = await import('../../src/config/logger.js');
const { default: User } = await import('../../src/models/User.js');
const { default: AuditLog, AUDIT_ACTIONS, DATA_CATEGORIES } = await import('../../src/models/AuditLog.js');
const { default: RFQ } = await import('../../src/models/RFQ.js');
const { default: Quotation } = await import('../../src/models/Quotation.js');
const { default: Conversation } = await import('../../src/models/Conversation.js');
const { default: Message } = await import('../../src/models/Message.js');
const { default: Inventory } = await import('../../src/models/Inventory.js');
const { default: inventoryService } = await import('../../src/services/inventory.service.js');
const rfqService = await import('../../src/services/rfq.service.js');
const quotationService = await import('../../src/services/quotation.service.js');
const conversationService = await import('../../src/services/conversation.service.js');
const orderService = await import('../../src/services/order.service.js');
const { default: disputeService } = await import('../../src/services/dispute.service.js');
const { default: fulfillmentService } = await import('../../src/services/fulfillment.service.js');
const { default: payoutService } = await import('../../src/services/payout.service.js');
const { default: payoutProfileService } = await import('../../src/services/payoutProfile.service.js');
const memory = await import('../../src/observability/providers/memory.provider.js');
const { default: memoryProvider } = memory;
const { CHANNELS, PRODUCT_STATUS, SELLER_STATUS } = await import('../../src/constants/status.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { PERMISSIONS } = await import('../../src/constants/permissions.js');
const { FAILURE } = await import('../../src/constants/observability.js');
const { toMinor } = await import('../../src/utils/money.js');

const ADMIN = '/api/v1/admin';
const BUYER_B2B = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';
const ADDRESSES = '/api/v1/customer/addresses';
const CONTACT_CODE = 'CONTACT_DETAILS_NOT_ALLOWED';

let seq = 0;
const tag = () => `${Date.now().toString(36)}${(seq += 1)}`;
const paramsOf = (url) => Object.fromEntries(new URL(url).searchParams.entries());

const PDF_BYTES = Buffer.from('%PDF-1.4\n%öäüß\n1 0 obj\n<< /Type /Catalog >>\nendobj\n', 'binary');
const STORED_PDF = Object.freeze({
  publicId: 'marketplace/sellers/verification/gst-certificate-sf5',
  resourceType: 'image',
  format: 'pdf',
});

beforeEach(() => {
  uploadAsset.mockReset();
  uploadAsset.mockImplementation(async () => ({
    ...STORED_PDF,
    visibility: VISIBILITY.PRIVATE,
    url: null,
    deliveryType: 'authenticated',
    bytes: PDF_BYTES.length,
    originalFilename: 'gst-certificate.pdf',
    uploadedAt: new Date(),
  }));
  memory.clearCapturedEvents();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/* -------------------------------------------------------------------------- *
 * Accounts
 * -------------------------------------------------------------------------- */

async function promoted(roles) {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  const phone = `97${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  await User.updateOne({ _id: account.user.id }, { $set: { roles, phone } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, phone, token: login.body.data.accessToken };
}

const adminAccount = () => promoted([ROLES.ADMIN]);

/** A business buyer with a phone and a delivery address. */
async function businessBuyer() {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  await User.updateOne({ _id: account.user.id }, { $set: { phone } });
  const address = await authed(account.token)
    .post(ADDRESSES)
    .send(addressInput({ recipientPhone: phone, city: 'Pune', state: 'Maharashtra', pincode: '411001' }));
  expect(address.status, JSON.stringify(address.body)).toBe(201);
  return { ...account, phone, addressId: address.body.data.address.id };
}

/** An approved supplier with one stocked wholesale listing. */
async function supplier() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  const wholesale = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, tierPrices: [] }),
  });
  wholesale.status = PRODUCT_STATUS.PUBLISHED;
  wholesale.publishedAt = new Date();
  await wholesale.save();
  const inv = await inventoryService.ensureFor(wholesale._id);
  await Inventory.updateOne({ _id: inv._id }, { $set: { 'buckets.ALL.onHand': 5000, 'buckets.ALL.available': 5000 } });
  return { ...account, seller, wholesale };
}

/** A seller awaiting review with one KYC document, submitted for verification. */
async function sellerWithSubmittedKyc() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  await makeSeller({ user: { _id: account.user.id }, status: SELLER_STATUS.PENDING });
  const uploaded = await authed(account.token)
    .post('/api/v1/vendor/documents')
    .field('type', 'GST_CERTIFICATE')
    .attach('file', PDF_BYTES, { filename: 'gst-certificate.pdf', contentType: 'application/pdf' });
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
  await satisfyVerificationForUser(account.user.id);
  const submitted = await authed(account.token).post('/api/v1/vendor/verification/submit').send({ acceptSellerTerms: true });
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
  return { account, documentId: uploaded.body.data.document.id, verificationId: submitted.body.data.submission.id };
}

/* -------------------------------------------------------------------------- *
 * B2B helpers
 * -------------------------------------------------------------------------- */

const createRfq = (buyer, supplierAccount, body = {}) =>
  authed(buyer.token)
    .post(`${BUYER_B2B}/rfqs`)
    .send({
      lines: [{ productId: supplierAccount.wholesale.id, quantity: 100, targetUnitPrice: toMinor('90.00'), ...(body.line ?? {}) }],
      requirements: body.requirements ?? `MS sheet IS 2062 E250, 3.2mm, 1250 x 2500 ${tag()}`,
      delivery: body.delivery ?? { city: 'Pune', state: 'Maharashtra', pincode: '411001' },
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
      submit: true,
    });

async function rfqFrom(buyer, supplierAccount) {
  const res = await createRfq(buyer, supplierAccount);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.rfq;
}

async function quoted(buyer, supplierAccount) {
  const rfq = await rfqFrom(buyer, supplierAccount);
  const res = await authed(supplierAccount.token)
    .post(`${VENDOR_B2B}/rfqs/${rfq.id}/quotations`)
    .send({
      lines: [{ productId: supplierAccount.wholesale.id, quantity: 100, unitPrice: toMinor('92.00') }],
      terms: { deliveryDays: 14, paymentTerms: '30 days net' },
      submit: true,
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { rfq, quotationId: res.body.data.quotation.id };
}

async function threadFor(buyer, rfqId) {
  const opened = await authed(buyer.token).post(`${BUYER_B2B}/conversations`).send({ rfqId });
  expect(opened.status, JSON.stringify(opened.body)).toBeLessThan(300);
  return opened.body.data.conversation.id;
}

const counter = (buyer, supplierAccount, quotationId, { message, terms = {}, notes } = {}) =>
  authed(buyer.token)
    .post(`${BUYER_B2B}/quotations/${quotationId}/counter`)
    .send({
      lines: [{ productId: supplierAccount.wholesale.id, quantity: 100, unitPrice: toMinor('88.00'), ...(notes ? { notes } : {}) }],
      terms,
      ...(message !== undefined ? { message } : {}),
    });

function expectContactRefusal(res, field) {
  expect(res.status, JSON.stringify(res.body)).toBe(422);
  expect(res.body.code).toBe(CONTACT_CODE);
  expect(res.body.message).toMatch(/contact details can't be shared during RFQ negotiation/i);
  expect(res.body.errors.map((e) => e.field)).toContain(field);
}

/* ========================================================================== *
 * 1. Admin access audit
 * ========================================================================== */

const accessRows = (filter = {}) =>
  AuditLog.find({ action: { $in: [AUDIT_ACTIONS.ADMIN_PERSONAL_DATA_VIEWED, AUDIT_ACTIONS.ADMIN_PRIVATE_DOCUMENT_ACCESSED] }, ...filter }).lean();

describe('an administrator reading personal data is audited', () => {
  it('a user record: one row with actor, target, categories and permission — and none of the values', async () => {
    const admin = await adminAccount();
    const buyerA = await businessBuyer();

    const res = await authed(admin.token).get(`${ADMIN}/users/${buyerA.user.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe(buyerA.email);

    const rows = await accessRows({ actor: admin.user.id });
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row.action).toBe(AUDIT_ACTIONS.ADMIN_PERSONAL_DATA_VIEWED);
    expect(row.actorRoles).toContain(ROLES.ADMIN);
    expect(String(row.resourceId)).toBe(buyerA.user.id);
    expect(row.resourceType).toBe('User');
    expect(row.access.scope).toBe('RECORD');
    expect(row.access.categories).toEqual(expect.arrayContaining([DATA_CATEGORIES.CONTACT_DETAILS]));
    expect(row.access.permission).toBe(PERMISSIONS.USER_READ_ANY);
    expect(row.access.route).toBe('/api/v1/admin/users/:userId');
    expect(String(row.access.subjectUser)).toBe(buyerA.user.id);
    expect(row.createdAt).toBeInstanceOf(Date);
    expect(row.metadata.requestId).toBeTruthy();

    const stored = JSON.stringify(row);
    for (const value of [buyerA.email, buyerA.phone, 'Tester']) expect(stored, value).not.toContain(value);
  });

  it('a refused read writes nothing: anonymous, customer, seller, and a missing record', async () => {
    const buyerA = await businessBuyer();
    const supplier1 = await supplier();
    const admin = await adminAccount();

    expect((await api().get(`${ADMIN}/users/${buyerA.user.id}`)).status).toBe(401);
    expect((await authed(buyerA.token).get(`${ADMIN}/users/${buyerA.user.id}`)).status).toBe(403);
    expect((await authed(supplier1.token).get(`${ADMIN}/users/${buyerA.user.id}`)).status).toBe(403);
    expect((await authed(admin.token).get(`${ADMIN}/users/${'0'.repeat(24)}`)).status).toBe(404);
    expect((await authed(admin.token).get(`${ADMIN}/users/not-an-id`)).status).toBe(422);

    expect(await accessRows()).toHaveLength(0);
  });

  it('a list records the row count and the NAMES of its filters, never the search text', async () => {
    const admin = await adminAccount();
    const buyerA = await businessBuyer();

    const res = await authed(admin.token).get(`${ADMIN}/users?search=${encodeURIComponent(buyerA.email)}`);
    expect(res.status).toBe(200);

    const [row] = await accessRows({ actor: admin.user.id });
    expect(row.access.scope).toBe('LIST');
    expect(row.access.resultCount).toBe(res.body.data.length);
    expect(row.access.filters).toEqual(['search']);
    expect(row.resourceId).toBeNull();
    expect(JSON.stringify(row)).not.toContain(buyerA.email);
  });

  it('a KYC review: a document-access row naming the documents — never the signed link, public id or business contact', async () => {
    const admin = await adminAccount();
    const { account, documentId, verificationId } = await sellerWithSubmittedKyc();

    const res = await authed(admin.token).get(`${ADMIN}/sellers/verifications/${verificationId}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const document = res.body.data.documents.find((entry) => entry.id === documentId);
    expect(document.url).toContain('signature=');

    const [row] = await accessRows({ actor: admin.user.id });
    expect(row.action).toBe(AUDIT_ACTIONS.ADMIN_PRIVATE_DOCUMENT_ACCESSED);
    expect(row.resourceType).toBe('SellerVerification');
    expect(String(row.resourceId)).toBe(verificationId);
    expect(row.access.scope).toBe('DOCUMENT');
    expect(row.access.categories).toEqual(expect.arrayContaining([DATA_CATEGORIES.KYC_DOCUMENT, DATA_CATEGORIES.TAX_IDENTITY]));
    expect(row.access.permission).toBe(PERMISSIONS.SELLER_APPROVE);
    expect(row.access.documentIds.map(String)).toContain(documentId);
    expect(String(row.access.subjectSeller)).toBe(res.body.data.seller.id);

    const stored = JSON.stringify(row);
    for (const value of [document.url, paramsOf(document.url).signature, STORED_PDF.publicId, 'download', account.email]) {
      expect(stored, value).not.toContain(value);
    }
    if (res.body.data.seller.businessEmail) expect(stored).not.toContain(res.body.data.seller.businessEmail);
  });

  it('billing details, an order and notification settings are audited with their subject', async () => {
    const admin = await adminAccount();
    const supplier1 = await supplier();
    const buyerA = await businessBuyer();

    expect((await authed(admin.token).get(`${ADMIN}/sellers/${supplier1.seller.id}/billing`)).status).toBe(200);
    expect((await authed(admin.token).get(`${ADMIN}/notification-preferences/${buyerA.user.id}`)).status).toBe(200);

    const { quotationId } = await quoted(buyerA, supplier1);
    const accepted = await authed(buyerA.token)
      .post(`${BUYER_B2B}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyerA.addressId });
    expect(accepted.status, JSON.stringify(accepted.body)).toBeLessThan(300);
    const orderId = accepted.body.data.orderId;
    const order = await authed(admin.token).get(`${ADMIN}/orders/${orderId}`);
    expect(order.status).toBe(200);

    const rows = await accessRows({ actor: admin.user.id });
    const byType = Object.fromEntries(rows.map((row) => [row.resourceType, row]));
    expect(byType.SellerProfile.action).toBe(AUDIT_ACTIONS.ADMIN_PRIVATE_DOCUMENT_ACCESSED);
    expect(String(byType.SellerProfile.access.subjectSeller)).toBe(supplier1.seller.id);
    expect(String(byType.NotificationPreference.access.subjectUser)).toBe(buyerA.user.id);
    expect(String(byType.Order.resourceId)).toBe(orderId);
    expect(String(byType.Order.access.subjectUser)).toBe(buyerA.user.id);
    expect(byType.Order.access.categories).toEqual([DATA_CATEGORIES.POSTAL_ADDRESS]);

    const stored = JSON.stringify(rows);
    for (const value of [buyerA.phone, buyerA.email, supplier1.email, 'Pune']) expect(stored, value).not.toContain(value);
  });

  it('the users module: your own record is not an administrative read; someone else’s is', async () => {
    const admin = await adminAccount();
    const buyerA = await businessBuyer();

    expect((await authed(buyerA.token).get(`/api/v1/users/${buyerA.user.id}`)).status).toBe(200);
    expect((await authed(admin.token).get(`/api/v1/users/${admin.user.id}`)).status).toBe(200);
    expect(await accessRows()).toHaveLength(0);

    expect((await authed(buyerA.token).get(`/api/v1/users/${admin.user.id}`)).status).toBe(403);
    expect((await authed(admin.token).get(`/api/v1/users/${buyerA.user.id}`)).status).toBe(200);
    const rows = await accessRows();
    expect(rows).toHaveLength(1);
    expect(String(rows[0].access.subjectUser)).toBe(buyerA.user.id);
  });

  it('if the audit row cannot be written, the data is not sent', async () => {
    const admin = await adminAccount();
    const buyerA = await businessBuyer();
    vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('audit store unavailable'));

    const res = await authed(admin.token).get(`${ADMIN}/users/${buyerA.user.id}`);
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toContain(buyerA.email);
    expect(res.body.success).toBe(false);

    // The next attempt, with the store back, succeeds and is recorded.
    expect((await authed(admin.token).get(`${ADMIN}/users/${buyerA.user.id}`)).status).toBe(200);
    expect(await accessRows({ actor: admin.user.id })).toHaveLength(1);
  });

  it('access rows are append-only, and the audit explorer shows them without values', async () => {
    const admin = await adminAccount();
    const buyerA = await businessBuyer();
    await authed(admin.token).get(`${ADMIN}/users/${buyerA.user.id}`);
    const [row] = await accessRows({ actor: admin.user.id });

    await expect(AuditLog.updateOne({ _id: row._id }, { $set: { 'access.categories': [] } })).rejects.toThrow(/append-only/);
    await expect(AuditLog.deleteOne({ _id: row._id })).rejects.toThrow(/append-only/);
    const doc = await AuditLog.findById(row._id);
    doc.message = 'edited';
    await expect(doc.save()).rejects.toThrow(/append-only/);
    // The typed sub-schema refuses a field nobody declared — no room for a value.
    await expect(
      AuditLog.create({ action: AUDIT_ACTIONS.ADMIN_PERSONAL_DATA_VIEWED, resourceType: 'User', access: { scope: 'RECORD', email: 'x@y.example' } }),
    ).rejects.toThrow();

    const explorer = await authed(admin.token).get(`${ADMIN}/audit?action=${AUDIT_ACTIONS.ADMIN_PERSONAL_DATA_VIEWED}`);
    expect(explorer.status, JSON.stringify(explorer.body)).toBe(200);
    const entry = explorer.body.data.find((item) => item.id === String(row._id));
    expect(entry.access).toMatchObject({ scope: 'RECORD', subjectUser: buyerA.user.id, permission: PERMISSIONS.USER_READ_ANY });
    expect(JSON.stringify(entry.access)).not.toContain(buyerA.email);
  });

  it('ordinary admin reads that carry no personal data write no access row', async () => {
    const admin = await adminAccount();
    for (const path of ['/dashboard', '/sellers/verifications', '/settings']) {
      const res = await authed(admin.token).get(`${ADMIN}${path}`);
      expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(200);
    }
    expect(await accessRows()).toHaveLength(0);
  });
});

/* ========================================================================== *
 * 2. Buyer contact details in negotiation text
 * ========================================================================== */

describe('before an order, a buyer cannot send a supplier their contact details', () => {
  it('an RFQ with a phone number or email is refused, field by field, and nothing is created', async () => {
    const buyerA = await businessBuyer();
    const supplier1 = await supplier();

    expectContactRefusal(await createRfq(buyerA, supplier1, { requirements: `Call me on ${buyerA.phone}` }), 'body.requirements');
    expectContactRefusal(await createRfq(buyerA, supplier1, { line: { notes: `mail ${buyerA.email}` } }), 'body.lines.0.notes');
    expectContactRefusal(await createRfq(buyerA, supplier1, { notes: 'WhatsApp +91 98765 43210' }), 'body.notes');
    // A city cannot carry a phone number at all now: the city rule (letters
    // only, fieldRules.js) refuses it before the contact check is reached.
    const cityWithPhone = await createRfq(buyerA, supplier1, {
      delivery: { city: 'Pune 9876543210', state: 'Maharashtra', pincode: '411001' },
    });
    expect(cityWithPhone.status, JSON.stringify(cityWithPhone.body)).toBe(422);
    expect(cityWithPhone.body.errors.map((e) => e.field)).toContain('body.delivery.city');
    // The buyer is shown exactly what matched.
    const refused = await createRfq(buyerA, supplier1, { requirements: `Call me on ${buyerA.phone}` });
    expect(refused.body.errors[0].message).toContain(buyerA.phone);

    expect(await RFQ.countDocuments({ buyer: buyerA.user.id })).toBe(0);
    expect(await Conversation.countDocuments({ buyer: buyerA.user.id })).toBe(0);
  });

  it('ordinary specifications, part numbers, quantities and prices go through', async () => {
    const buyerA = await businessBuyer();
    const supplier1 = await supplier();
    const res = await createRfq(buyerA, supplier1, {
      requirements:
        'Bearings 6205-2RS, SKU-9876543210, drawing 9876543210_rev2, IS 2062 E250, GSTIN 27AAPFU0939F1ZV, HSN 84821011, ' +
        'sizes 6000 7000 8000 9000, ISO 9001:2015, Ashok Leyland compatible, 30% advance.',
      notes: 'Price 9876543210.50 is a typo guard; lead time 21 days; MOQ 1200.',
      line: { notes: 'Pack in 50s, part/9876543210, PN9876543210A' },
      delivery: { city: 'Pune', state: 'Maharashtra', pincode: '411001', incoterms: 'FOB' },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it('a clarification answer, a counter-offer and a rejection reason are checked; a withdrawal reason (never shown) is not', async () => {
    const buyerA = await businessBuyer();
    const supplier1 = await supplier();
    const rfq = await rfqFrom(buyerA, supplier1);

    // The supplier asks; the buyer may not answer with a phone number.
    const asked = await authed(supplier1.token)
      .post(`${VENDOR_B2B}/rfqs/${rfq.id}/clarifications`)
      .send({ question: 'Which grade exactly?' });
    expect(asked.status, JSON.stringify(asked.body)).toBeLessThan(300);
    const clarificationId = String((await RFQ.findById(rfq.id)).clarifications[0]._id);
    const answerUrl = `${BUYER_B2B}/rfqs/${rfq.id}/clarifications/answer`;
    expectContactRefusal(await authed(buyerA.token).post(answerUrl).send({ clarificationId, answer: `Ring ${buyerA.phone}` }), 'body.answer');
    expect((await RFQ.findById(rfq.id)).clarifications[0].answer ?? null).toBeNull();
    expect((await authed(buyerA.token).post(answerUrl).send({ clarificationId, answer: 'E250 BR, 3.2mm' })).status).toBe(200);

    const quotedRes = await authed(supplier1.token)
      .post(`${VENDOR_B2B}/rfqs/${rfq.id}/quotations`)
      .send({
        lines: [{ productId: supplier1.wholesale.id, quantity: 100, unitPrice: toMinor('92.00') }],
        terms: { deliveryDays: 14, paymentTerms: '30 days net' },
        submit: true,
      });
    expect(quotedRes.status, JSON.stringify(quotedRes.body)).toBe(201);
    const quotationId = quotedRes.body.data.quotation.id;

    // Counter-offer: message, terms and line notes.
    expectContactRefusal(await counter(buyerA, supplier1, quotationId, { message: `email ${buyerA.email}` }), 'body.message');
    expectContactRefusal(await counter(buyerA, supplier1, quotationId, { terms: { paymentTerms: 'call 9876543210' } }), 'body.terms.paymentTerms');
    expectContactRefusal(await counter(buyerA, supplier1, quotationId, { notes: `${buyerA.phone}` }), 'body.lines.0.notes');
    const versionsBefore = String((await Quotation.findById(quotationId)).currentVersion);

    // Rejection reason.
    expectContactRefusal(
      await authed(buyerA.token).post(`${BUYER_B2B}/quotations/${quotationId}/reject`).send({ reason: `reach me at ${buyerA.email}` }),
      'body.reason',
    );
    expect((await Quotation.findById(quotationId)).status).not.toBe('REJECTED');
    expect(String((await Quotation.findById(quotationId)).currentVersion)).toBe(versionsBefore);

    // A legitimate counter goes through.
    const ok = await counter(buyerA, supplier1, quotationId, { message: 'Can you do 88 for 100 units of 6205-2RS?' });
    expect(ok.status, JSON.stringify(ok.body)).toBeLessThan(300);
  });

  it('a withdrawal reason is not shown to the supplier, so it is not restricted', async () => {
    const buyerA = await businessBuyer();
    const supplier1 = await supplier();
    const rfq = await rfqFrom(buyerA, supplier1);
    const res = await authed(buyerA.token).post(`${BUYER_B2B}/rfqs/${rfq.id}/withdraw`).send({ reason: `changed plans, ${buyerA.phone}` });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it('messages: refused from the buyer before the order, allowed after it; the supplier’s side is unchanged', async () => {
    const buyerA = await businessBuyer();
    const buyerB = await businessBuyer();
    const supplier1 = await supplier();
    const supplier2 = await supplier();
    const { rfq, quotationId } = await quoted(buyerA, supplier1);
    const conversationId = await threadFor(buyerA, rfq.id);
    const messagesUrl = (scope) => `${scope}/conversations/${conversationId}/messages`;

    const refused = await authed(buyerA.token).post(messagesUrl(BUYER_B2B)).send({ body: `My number is ${buyerA.phone}` });
    expectContactRefusal(refused, 'body.body');
    expect(await Message.countDocuments({ conversation: conversationId, senderType: 'BUYER' })).toBe(0);
    expect((await Conversation.findById(conversationId)).lastMessagePreview ?? '').not.toContain(buyerA.phone);

    expect((await authed(buyerA.token).post(messagesUrl(BUYER_B2B)).send({ body: 'Is 6205-2RS in stock?' })).status).toBe(201);
    expect((await authed(supplier1.token).post(messagesUrl(VENDOR_B2B)).send({ body: 'Yes. Sales desk 9123456780.' })).status).toBe(201);

    // The order is confirmed: delivery coordination may now use a phone number.
    const accepted = await authed(buyerA.token)
      .post(`${BUYER_B2B}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyerA.addressId });
    expect(accepted.status, JSON.stringify(accepted.body)).toBeLessThan(300);
    expect((await authed(buyerA.token).post(messagesUrl(BUYER_B2B)).send({ body: `Driver can call ${buyerA.phone}` })).status).toBe(201);

    // Isolation after the order: neither the other buyer nor the other supplier can read or post.
    for (const [account, scope] of [[buyerB, BUYER_B2B], [supplier2, VENDOR_B2B]]) {
      expect((await authed(account.token).get(messagesUrl(scope))).status).toBe(404);
      expect((await authed(account.token).post(messagesUrl(scope)).send({ body: 'hello' })).status).toBe(404);
    }
    const order = await authed(supplier2.token).get(`${VENDOR_B2B}/orders/${accepted.body.data.orderId}`);
    expect(order.status).toBe(404);
  });

  it('another supplier winning the same buyer’s other RFQ does not open this thread', async () => {
    const buyerA = await businessBuyer();
    const supplier1 = await supplier();
    const supplier2 = await supplier();
    const first = await quoted(buyerA, supplier1);
    const second = await quoted(buyerA, supplier2);
    const accepted = await authed(buyerA.token)
      .post(`${BUYER_B2B}/quotations/${second.quotationId}/accept`)
      .send({ shippingAddressId: buyerA.addressId });
    expect(accepted.status, JSON.stringify(accepted.body)).toBeLessThan(300);

    const conversationId = await threadFor(buyerA, first.rfq.id);
    const res = await authed(buyerA.token)
      .post(`${BUYER_B2B}/conversations/${conversationId}/messages`)
      .send({ body: `call ${buyerA.phone}` });
    expectContactRefusal(res, 'body.body');
  });
});

/* ========================================================================== *
 * 3. Telemetry
 * ========================================================================== */

describe('nothing a telemetry adapter receives carries personal data or secrets', () => {
  const SECRETS = [
    'priya.k@buyer.example',
    '9876543210',
    '+91 98765 43210',
    'eyJhbGciOiJIUzI1NiJ9.eyJpbnYiOiJ4eXoifQ.c2lnbmF0dXJlLXZhbHVl',
    'abc123invoicetoken',
    'sk_live_secretvalue',
    'deadbeefsignature',
  ];
  const wire = () => JSON.stringify(memory.capturedEvents(), (_k, v) => (v instanceof Error ? { name: v.name, message: v.message, stack: v.stack, cause: v.cause, errors: v.errors, details: v.details } : v));

  it('thrown messages, stacks, causes, aggregate errors and extra error fields are scrubbed', () => {
    const inner = new Error('upstream refused priya.k@buyer.example');
    const error = new TypeError(
      'dup key: { email: "priya.k@buyer.example" } phone 9876543210 GET /api/v1/invoices/file?token=abc123invoicetoken&download=1',
      { cause: inner },
    );
    error.keyValue = { email: 'priya.k@buyer.example', phone: '+91 98765 43210' };
    error.config = { headers: { Authorization: 'Bearer sk_live_secretvalue' }, url: 'https://x.example/a?signature=deadbeefsignature' };
    logger.error('Unexpected failure for priya.k@buyer.example', { failure: FAILURE.UNEXPECTED, stack: error.stack }, error);

    const aggregate = new AggregateError([new Error('call +91 98765 43210'), new Error('jwt eyJhbGciOiJIUzI1NiJ9.eyJpbnYiOiJ4eXoifQ.c2lnbmF0dXJlLXZhbHVl')], 'batch failed');
    logger.error('Batch failed', { failure: FAILURE.UNEXPECTED }, aggregate);

    const events = memory.capturedEvents();
    expect(events).toHaveLength(2);
    const text = wire();
    for (const secret of SECRETS) expect(text, secret).not.toContain(secret);

    // Still useful: the same error kind, the same frames, the shape of the message.
    const [first, second] = events;
    expect(first.error).toBeInstanceOf(Error);
    expect(first.error).not.toBe(error);
    expect(first.error.name).toBe('TypeError');
    expect(first.error.message).toContain('dup key');
    expect(first.error.message).toContain('[redacted-email]');
    expect(first.error.stack.split('\n').slice(1)).toEqual(error.stack.split('\n').slice(1));
    expect(first.error.cause.message).toBe('upstream refused [redacted-email]');
    expect(first.error.details.keyValue).toEqual({ email: '[redacted]', phone: '[redacted]' });
    expect(second.error.errors).toHaveLength(2);
    expect(second.error.errors[0].message).toBe('call [redacted-phone]');
  });

  it('context: nested objects, arrays and serialized errors are scrubbed by key and by value', () => {
    logger.warn('Webhook mismatch', {
      failure: FAILURE.WEBHOOK,
      buyer: { contactEmail: 'priya.k@buyer.example', notes: ['ring 9876543210', { text: 'or priya.k@buyer.example' }] },
      serialized: JSON.stringify({ reason: 'bounced priya.k@buyer.example' }),
      link: '/api/v1/invoices/file?token=abc123invoicetoken',
      nested: { error: new Error('auth Bearer sk_live_secretvalue failed') },
    });
    const text = wire();
    for (const secret of SECRETS) expect(text, secret).not.toContain(secret);
    const [event] = memory.capturedEvents();
    expect(event.context.link).toBe('/api/v1/invoices/file?token=[redacted]');
    expect(event.context.buyer.notes[0]).toBe('ring [redacted-phone]');
  });

  it('an unexpected 5xx from a real request reaches telemetry scrubbed', async () => {
    const buyerA = await businessBuyer();
    vi.spyOn(RFQ, 'countDocuments').mockImplementationOnce(() => {
      throw new Error(`driver exploded for ${buyerA.email} / ${buyerA.phone}`);
    });
    const res = await authed(buyerA.token).get(`${BUYER_B2B}/rfqs?token=abc123invoicetoken`);
    expect(res.status).toBe(500);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const text = wire();
    expect(memory.capturedEvents().length).toBeGreaterThan(0);
    for (const secret of [buyerA.email, buyerA.phone, 'abc123invoicetoken']) expect(text, secret).not.toContain(secret);
  });

  it('a broken adapter breaks nothing', async () => {
    vi.spyOn(memoryProvider, 'capture').mockImplementation(() => {
      throw new Error('tracker down');
    });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(() => logger.error('Something failed', { failure: FAILURE.UNEXPECTED }, new Error('boom'))).not.toThrow();
    stderr.mockRestore();
    const res = await api().get('/api/v1/health');
    expect(res.status).toBeLessThan(500);
  });
});

/* ========================================================================== *
 * 4. Signed URLs
 * ========================================================================== */

describe('a private-file link always expires', () => {
  it('is minted with an expiry inside its lifetime, and a lifetime past 15 minutes is refused', () => {
    const before = Math.floor(Date.now() / 1000);
    const url = signPrivateUrl(STORED_PDF.publicId, { resourceType: 'image', format: 'pdf' });
    expect(Number(paramsOf(url).expires_at)).toBeGreaterThan(before);
    expect(Number(paramsOf(url).expires_at)).toBeLessThanOrEqual(before + 300 + 5);
    const short = signPrivateUrl(STORED_PDF.publicId, { resourceType: 'image', format: 'pdf', ttlSeconds: 60 });
    expect(Number(paramsOf(short).expires_at)).toBeLessThanOrEqual(before + 60 + 5);

    for (const ttlSeconds of [0, -5, 901, 86_400, 1.5, Number.NaN, '300']) {
      expect(() => signPrivateUrl(STORED_PDF.publicId, { ttlSeconds }), String(ttlSeconds)).toThrow(TypeError);
    }
  });

  it('there is no fallback: without the expiring signer, signing fails closed instead of minting a permanent link', () => {
    const original = cloudinarySdk.utils.private_download_url;
    const permanent = vi.spyOn(cloudinarySdk, 'url');
    try {
      cloudinarySdk.utils.private_download_url = undefined;
      let thrown;
      try {
        signPrivateUrl(STORED_PDF.publicId, { resourceType: 'image', format: 'pdf' });
      } catch (error) {
        thrown = error;
      }
      expect(thrown?.statusCode).toBe(503);
      expect(permanent).not.toHaveBeenCalled();

      // A signer that forgets the expiry is refused too.
      cloudinarySdk.utils.private_download_url = () => 'https://api.cloudinary.com/v1_1/test-cloud/image/download?public_id=x&signature=y';
      expect(() => signPrivateUrl(STORED_PDF.publicId)).toThrow(/cannot be opened/);
    } finally {
      cloudinarySdk.utils.private_download_url = original;
    }
  });

  it('the KYC links a seller and an administrator are handed are time-limited, and only the owner gets the seller link', async () => {
    const admin = await adminAccount();
    const other = await supplier();
    const { account, documentId, verificationId } = await sellerWithSubmittedKyc();
    const now = Math.floor(Date.now() / 1000);

    const own = await authed(account.token).get(`/api/v1/vendor/documents/${documentId}/link`);
    expect(own.status).toBe(200);
    expect(Number(paramsOf(own.body.data.url).expires_at)).toBeLessThanOrEqual(now + 305);
    expect((await authed(other.token).get(`/api/v1/vendor/documents/${documentId}/link`)).status).toBe(404);

    const review = await authed(admin.token).get(`${ADMIN}/sellers/verifications/${verificationId}`);
    for (const document of review.body.data.documents) {
      expect(Number(paramsOf(document.url).expires_at)).toBeLessThanOrEqual(now + 305);
      expect(document.url).not.toContain('res.cloudinary.com');
    }
  });
});

/* ========================================================================== *
 * 5. Ownership, defence in depth
 * ========================================================================== */

/**
 * Every owner-scoped read and write, called four ways: with no owner (three
 * spellings of "none"), with a foreign seller, with a foreign buyer. Each must
 * refuse (404 or 403) or return nothing — never another account's record.
 */
async function expectFailsClosed(label, call) {
  let result;
  try {
    result = await call();
  } catch (error) {
    // A refusal: 403/404, or an owner the database cannot even cast (`''`).
    if (error?.name === 'CastError') return;
    expect([403, 404], `${label}: ${error.message}`).toContain(error.statusCode);
    return;
  }
  // A list may answer with nothing rather than refuse.
  const items = result?.items ?? result?.orders ?? result;
  expect(Array.isArray(items) ? items.length : result?.total, label).toBe(0);
}

const NONE = [undefined, null, ''];

describe('owner-scoped services fail closed', () => {
  it('without an owner, or with a foreign seller or buyer', async () => {
    const buyerA = await businessBuyer();
    const buyerB = await businessBuyer();
    const supplier1 = await supplier();
    const supplier2 = await supplier();
    const { rfq, quotationId } = await quoted(buyerA, supplier1);
    const conversationId = await threadFor(buyerA, rfq.id);
    const accepted = await authed(buyerA.token)
      .post(`${BUYER_B2B}/quotations/${quotationId}/accept`)
      .send({ shippingAddressId: buyerA.addressId });
    const orderId = accepted.body.data.orderId;
    const productId = supplier1.wholesale.id;

    const calls = [];
    for (const none of NONE) {
      calls.push(
        [`rfq.getForBuyer(${none})`, () => rfqService.getForBuyer(rfq.id, none)],
        [`rfq.getForSeller(${none})`, () => rfqService.getForSeller(rfq.id, none)],
        [`rfq.listForBuyer(${none})`, () => rfqService.listForBuyer(none)],
        [`rfq.listForSeller(${none})`, () => rfqService.listForSeller(none)],
        [`quotation.getForBuyer(${none})`, () => quotationService.getForBuyer(quotationId, none)],
        [`quotation.getForSeller(${none})`, () => quotationService.getForSeller(quotationId, none)],
        [`quotation.listForBuyer(${none})`, () => quotationService.listForBuyer(none)],
        [`quotation.listForSeller(${none})`, () => quotationService.listForSeller(none)],
        [`conversation.load(${none})`, () => conversationService.loadForParticipant(conversationId, none)],
        [`conversation.listMessages(${none})`, () => conversationService.listMessages(conversationId, none)],
        [`conversation.listForUser(${none})`, () => conversationService.listForUser(none)],
        [`order.getForCustomer(${none})`, () => orderService.getForCustomer(orderId, none)],
        [`inventory.getForSeller(${none})`, () => inventoryService.getForSeller(productId, none)],
        [`inventory.ensureForSeller(${none})`, () => inventoryService.ensureForSeller(productId, none)],
        [`dispute.getForBuyer(${none})`, () => disputeService.getForBuyer('a'.repeat(24), none)],
        [`dispute.getForSeller(${none})`, () => disputeService.getForSeller('a'.repeat(24), none)],
        [`shipments(${none})`, () => fulfillmentService.listShipments(orderId, { sellerId: none, buyerId: none })],
        [`payout.listForPayee(${none})`, () => payoutService.listForPayee({ seller: none, affiliate: none })],
        [`payoutProfile.getFor(${none})`, () => payoutProfileService.getFor({ seller: none, affiliate: none })],
      );
    }
    calls.push(
      ['rfq.getForBuyer(foreign buyer)', () => rfqService.getForBuyer(rfq.id, buyerB.user.id)],
      ['rfq.getForSeller(foreign seller)', () => rfqService.getForSeller(rfq.id, supplier2.seller._id)],
      ['quotation.getForBuyer(foreign buyer)', () => quotationService.getForBuyer(quotationId, buyerB.user.id)],
      ['quotation.getForSeller(foreign seller)', () => quotationService.getForSeller(quotationId, supplier2.seller._id)],
      ['conversation.load(foreign buyer)', () => conversationService.loadForParticipant(conversationId, buyerB.user.id)],
      ['conversation.load(foreign supplier)', () => conversationService.loadForParticipant(conversationId, supplier2.user.id)],
      ['conversation.send(foreign buyer)', () => conversationService.sendMessage(conversationId, buyerB.user.id, { body: 'hi' })],
      ['order.getForCustomer(foreign buyer)', () => orderService.getForCustomer(orderId, buyerB.user.id)],
      ['inventory.ensureForSeller(foreign seller)', () => inventoryService.ensureForSeller(productId, supplier2.seller._id)],
      ['shipments(foreign seller)', () => fulfillmentService.listShipments(orderId, { sellerId: supplier2.seller._id })],
      ['shipments(foreign buyer)', () => fulfillmentService.listShipments(orderId, { buyerId: buyerB.user.id })],
    );

    for (const [label, call] of calls) await expectFailsClosed(label, call);

    // The owners themselves are unaffected.
    expect(String((await rfqService.getForBuyer(rfq.id, buyerA.user.id))._id)).toBe(rfq.id);
    expect(String((await quotationService.getForSeller(quotationId, supplier1.seller._id))._id)).toBe(quotationId);
    expect(String((await conversationService.loadForParticipant(conversationId, supplier1.user.id))._id)).toBe(conversationId);
    expect(String((await orderService.getForCustomer(orderId, buyerA.user.id))._id)).toBe(orderId);
  });

  it('the wrong role or tenant is refused at the route', async () => {
    const retailCustomer = await registerAndLogin({ role: ROLES.CUSTOMER });
    const buyerA = await businessBuyer();
    const supplier1 = await supplier();
    const rfq = await rfqFrom(buyerA, supplier1);

    const cases = [
      ['retail customer creating an RFQ', retailCustomer, 'post', `${BUYER_B2B}/rfqs`, { lines: [{ productId: supplier1.wholesale.id, quantity: 100 }] }],
      ['buyer on the supplier RFQ list', buyerA, 'get', `${VENDOR_B2B}/rfqs`],
      ['buyer quoting', buyerA, 'post', `${VENDOR_B2B}/rfqs/${rfq.id}/quotations`, {}],
      ['supplier on the admin user list', supplier1, 'get', `${ADMIN}/users`],
      ['buyer on the admin KYC queue', buyerA, 'get', `${ADMIN}/sellers/verifications`],
      ['buyer on admin payouts', buyerA, 'get', `${ADMIN}/payouts`],
      ['supplier on another user record', supplier1, 'get', `/api/v1/users/${buyerA.user.id}`],
    ];
    for (const [label, account, method, url, body] of cases) {
      const req = authed(account.token)[method](url);
      const res = await (body ? req.send(body) : req);
      expect([403, 404], `${label}: ${res.status} ${JSON.stringify(res.body)}`).toContain(res.status);
    }
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.ADMIN_PERSONAL_DATA_VIEWED })).toBe(0);
  });
});
