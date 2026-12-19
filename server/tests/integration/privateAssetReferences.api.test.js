import { describe, it, expect, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { v2 as cloudinarySdk } from 'cloudinary';
import { rfqDelivery } from '../helpers/factories.js';

/**
 * ==========================================================================
 *  A PRIVATE LINK IS SIGNED ONLY FOR AN ASSET THE SERVER STORED
 * ==========================================================================
 *
 * A chat message took `attachments: [{ publicId }]` from the client and stored
 * it; a dispute took `evidence: [{ publicId }]` the same way. The link
 * endpoints then signed whatever was stored. They checked, correctly, that the
 * caller belonged to the conversation or the dispute — but the caller had
 * chosen the id. So a participant could name ANY private asset in their own
 * message (another seller's GST certificate, another pair's contract) and be
 * handed a working link to it.
 *
 * There is no upload route for chat or evidence, so no id a client sends can
 * have come from one. Two things now hold:
 *
 *   1. A reference is never accepted from a client — at validation, and again
 *      in the service.
 *   2. A reference already stored is signed only if it points into its own
 *      folder. That is not authorisation (membership is, and is still checked
 *      first); it stops a row in one place reaching an asset in another.
 *
 * Nothing here talks to Cloudinary. The SDK has throwaway credentials and the
 * signer is the real one, counted.
 */

cloudinarySdk.config({ cloud_name: 'test-cloud', api_key: 'test-key', api_secret: 'test-secret', secure: true });

vi.mock('../../src/config/cloudinary.js', async () => {
  const { v2 } = await import('cloudinary');
  return { default: v2, isCloudinaryConfigured: () => true };
});

vi.mock('../../src/config/storage.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, uploadAsset: vi.fn(), signPrivateUrl: vi.fn(actual.signPrivateUrl) };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { makeSeller, makeProduct, b2bConfig, addressInput, satisfyVerificationForUser } =
  await import('../helpers/factories.js');
const { signPrivateUrl, uploadAsset, isAssetInFolder, FOLDERS, VISIBILITY } = await import('../../src/config/storage.js');
const { CHANNELS, PRODUCT_STATUS, SELLER_STATUS, DISPUTE_STATUS } = await import('../../src/constants/status.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { toMinor } = await import('../../src/utils/money.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Conversation } = await import('../../src/models/Conversation.js');
const { default: Message } = await import('../../src/models/Message.js');
const { default: Dispute } = await import('../../src/models/Dispute.js');
const { default: Inventory } = await import('../../src/models/Inventory.js');
const { default: SellerDocument } = await import('../../src/models/SellerDocument.js');
const { default: inventoryService } = await import('../../src/services/inventory.service.js');
const { default: conversationService } = await import('../../src/services/conversation.service.js');
const { default: disputeService } = await import('../../src/services/dispute.service.js');

const BUYER = '/api/v1/customer/b2b';
const VENDOR = '/api/v1/vendor/b2b';
const DOCUMENTS = '/api/v1/vendor/documents';
const ADMIN_VERIFICATIONS = '/api/v1/admin/sellers/verifications';

/** Ids as storage really issues them: `<root>/<folder>/<name>`. */
const CHAT_ASSET = 'marketplace/b2b/chat/spec-sheet-abc123';
const EVIDENCE_ASSET = 'marketplace/b2b/disputes/pallet-photo-abc123';
const SOMEONE_ELSES_DOCUMENT = 'marketplace/sellers/verification/gst-certificate-victim';

/** What a client might send in place of a real id. None of these is one. */
const NOT_AN_ASSET_ID = [
  ['another seller’s verification document', SOMEONE_ELSES_DOCUMENT],
  ['a seller document', 'marketplace/sellers/documents/pan-victim'],
  ['a contract', 'marketplace/b2b/contracts/master-agreement'],
  ['the folder without its root', 'b2b/chat/spec-sheet'],
  ['a deeper path', 'marketplace/b2b/chat/nested/spec-sheet'],
  ['a traversal', 'marketplace/b2b/chat/../../sellers/verification/gst-certificate-victim'],
  ['a traversal inside the name', 'marketplace/b2b/chat/..%2F..%2Fsellers'],
  ['a URL', 'https://res.cloudinary.com/test-cloud/image/authenticated/marketplace/b2b/chat/x'],
  ['the folder alone', 'marketplace/b2b/chat/'],
  ['a different root', 'othertenant/b2b/chat/spec-sheet'],
];

beforeEach(() => {
  signPrivateUrl.mockClear();
  uploadAsset.mockReset();
});

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

async function supplierAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function buyerAccount() {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  await authed(account.token).post('/api/v1/customer/addresses').send(addressInput());
  return account;
}

/** A real conversation, opened the real way: a buyer raises an RFQ. */
async function conversation() {
  const supplier = await supplierAccount();
  const buyer = await buyerAccount();

  const product = await makeProduct({
    seller: supplier.seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, taxRateBasisPoints: 1800, tierPrices: [] }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne({ _id: inventory._id }, { $set: { 'buckets.ALL.onHand': 5000, 'buckets.ALL.available': 5000 } });

  const rfq = await authed(buyer.token)
    .post(`${BUYER}/rfqs`)
    .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 100, targetUnitPrice: toMinor('90.00') }] });
  if (rfq.status !== 201) throw new Error(`rfq fixture failed: ${rfq.status} ${JSON.stringify(rfq.body)}`);

  const thread = await Conversation.findOne({ rfq: rfq.body.data.rfq.id });
  return { supplier, buyer, conversationId: thread._id.toString() };
}

/**
 * A message that already holds an attachment reference — written straight to
 * the database, because that is now the only way one can exist.
 */
async function storedAttachment(conversationId, senderId, publicId) {
  const message = await Message.create({
    conversation: conversationId,
    sender: senderId,
    senderType: 'BUYER',
    type: 'ATTACHMENT',
    attachments: [{ publicId, filename: 'spec.pdf', resourceType: 'image' }],
  });
  return { messageId: message._id.toString(), attachmentId: message.attachments[0]._id.toString() };
}

const attachmentLink = (token, base, conversationId, { messageId, attachmentId }) =>
  authed(token).get(`${base}/conversations/${conversationId}/messages/${messageId}/attachments/${attachmentId}`);

/** A dispute between a buyer and a supplier, holding one stored evidence reference. */
async function disputeWithEvidence(publicId) {
  const supplier = await supplierAccount();
  const buyer = await buyerAccount();

  const dispute = await Dispute.create({
    disputeNumber: `DSP-${new mongoose.Types.ObjectId()}`,
    order: new mongoose.Types.ObjectId(),
    buyer: buyer.user.id,
    seller: supplier.seller._id,
    reason: 'DAMAGED',
    description: 'The pallet arrived crushed.',
    status: DISPUTE_STATUS.OPEN,
    evidence: publicId
      ? [{ publicId, filename: 'pallet.jpg', resourceType: 'image', addedBy: buyer.user.id, addedByType: 'BUYER' }]
      : [],
  });

  return {
    supplier,
    buyer,
    disputeId: dispute._id.toString(),
    evidenceId: dispute.evidence[0]?._id.toString(),
  };
}

const evidenceLink = (token, base, disputeId, evidenceId) =>
  authed(token).get(`${base}/disputes/${disputeId}/evidence/${evidenceId}`);

/* ========================================================================== *
 * The folder check itself
 * ========================================================================== */

describe('where a stored reference points', () => {
  it('accepts an id inside the folder, as storage issues them', () => {
    expect(isAssetInFolder(CHAT_ASSET, FOLDERS.CHAT_ATTACHMENTS)).toBe(true);
    expect(isAssetInFolder('marketplace/b2b/chat/contract_v2.pdf', FOLDERS.CHAT_ATTACHMENTS)).toBe(true);
    expect(isAssetInFolder(EVIDENCE_ASSET, FOLDERS.DISPUTE_EVIDENCE)).toBe(true);
  });

  it.each(NOT_AN_ASSET_ID)('refuses %s as a chat attachment', (_label, publicId) => {
    expect(isAssetInFolder(publicId, FOLDERS.CHAT_ATTACHMENTS)).toBe(false);
  });

  it('does not let one private folder stand in for another', () => {
    expect(isAssetInFolder(CHAT_ASSET, FOLDERS.DISPUTE_EVIDENCE)).toBe(false);
    expect(isAssetInFolder(EVIDENCE_ASSET, FOLDERS.CHAT_ATTACHMENTS)).toBe(false);
  });

  it.each([[null], [undefined], [''], [42], [{}], [['marketplace/b2b/chat/x']]])('refuses %j', (value) => {
    expect(isAssetInFolder(value, FOLDERS.CHAT_ATTACHMENTS)).toBe(false);
  });

  it('refuses when no folder is named', () => {
    expect(isAssetInFolder(CHAT_ASSET, undefined)).toBe(false);
  });
});

/* ========================================================================== *
 * Chat: a reference is not accepted from a client
 * ========================================================================== */

describe('a message cannot carry an attachment by reference', () => {
  it.each([
    ['another seller’s document', SOMEONE_ELSES_DOCUMENT],
    ['an id in the chat folder that nobody uploaded', CHAT_ASSET],
    ['a made-up id', 'x'],
  ])('refuses %s, from the buyer and from the supplier, and stores nothing', async (_label, publicId) => {
    const { buyer, supplier, conversationId } = await conversation();
    const before = await Message.countDocuments({ conversation: conversationId });

    for (const [token, base] of [
      [buyer.token, BUYER],
      [supplier.token, VENDOR],
    ]) {
      const res = await authed(token)
        .post(`${base}/conversations/${conversationId}/messages`)
        .send({ body: 'See attached', attachments: [{ publicId, filename: 'x.pdf', resourceType: 'image' }] });

      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }

    expect(await Message.countDocuments({ conversation: conversationId })).toBe(before);
    expect(await Message.countDocuments({ 'attachments.publicId': publicId })).toBe(0);
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });

  it('refuses it in the service too, whoever calls', async () => {
    const { buyer, conversationId } = await conversation();

    await expect(
      conversationService.sendMessage(conversationId, buyer.user.id, {
        body: 'See attached',
        attachments: [{ publicId: SOMEONE_ELSES_DOCUMENT }],
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(await Message.countDocuments({ 'attachments.publicId': SOMEONE_ELSES_DOCUMENT })).toBe(0);
  });

  it('a message with words still goes through, both ways, with no attachment on it', async () => {
    const { buyer, supplier, conversationId } = await conversation();

    const fromBuyer = await authed(buyer.token)
      .post(`${BUYER}/conversations/${conversationId}/messages`)
      .send({ body: 'Can you do 90 a unit?' });
    const fromSupplier = await authed(supplier.token)
      .post(`${VENDOR}/conversations/${conversationId}/messages`)
      .send({ body: 'At 500 units, yes.', attachments: [] });

    expect(fromBuyer.status).toBe(201);
    expect(fromSupplier.status).toBe(201);
    const stored = await Message.find({ conversation: conversationId, sender: { $ne: null } });
    expect(stored.every((message) => message.attachments.length === 0)).toBe(true);
  });

  it('a message with neither words nor anything else is still refused', async () => {
    const { buyer, conversationId } = await conversation();

    const res = await authed(buyer.token).post(`${BUYER}/conversations/${conversationId}/messages`).send({});

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
});

/* ========================================================================== *
 * Chat: what is already stored
 * ========================================================================== */

describe('a link to a stored chat attachment', () => {
  it('is given to both participants when the reference is in the chat folder', async () => {
    const { buyer, supplier, conversationId } = await conversation();
    const ref = await storedAttachment(conversationId, buyer.user.id, CHAT_ASSET);

    const forBuyer = await attachmentLink(buyer.token, BUYER, conversationId, ref);
    const forSupplier = await attachmentLink(supplier.token, VENDOR, conversationId, ref);

    expect(forBuyer.status).toBe(200);
    expect(forSupplier.status).toBe(200);
    // Signed, private delivery, naming that asset — and the id itself is not returned.
    const url = new URL(forBuyer.body.data.asset.url);
    expect(url.searchParams.get('public_id')).toBe(CHAT_ASSET);
    expect(url.searchParams.get('type')).toBe('authenticated');
    expect(url.searchParams.get('signature')).toBeTruthy();
    expect(forBuyer.body.data.asset).not.toHaveProperty('publicId');
    expect(signPrivateUrl).toHaveBeenCalledTimes(2);
  });

  it.each(NOT_AN_ASSET_ID)('is refused when the stored reference is %s', async (_label, publicId) => {
    const { buyer, supplier, conversationId } = await conversation();
    const ref = await storedAttachment(conversationId, buyer.user.id, publicId);

    const forBuyer = await attachmentLink(buyer.token, BUYER, conversationId, ref);
    const forSupplier = await attachmentLink(supplier.token, VENDOR, conversationId, ref);

    expect(forBuyer.status).toBe(404);
    expect(forSupplier.status).toBe(404);
    expect(forBuyer.body.data?.asset).toBeUndefined();
    // Never signed — a signed URL cannot be taken back.
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });

  it('an evidence asset filed under a message is not opened through chat', async () => {
    const { buyer, conversationId } = await conversation();
    const ref = await storedAttachment(conversationId, buyer.user.id, EVIDENCE_ASSET);

    expect((await attachmentLink(buyer.token, BUYER, conversationId, ref)).status).toBe(404);
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });

  it('is refused to somebody who is not in the conversation, whatever the reference', async () => {
    const { buyer, conversationId } = await conversation();
    const ref = await storedAttachment(conversationId, buyer.user.id, CHAT_ASSET);
    const otherBuyer = await buyerAccount();
    const otherSupplier = await supplierAccount();

    expect((await attachmentLink(otherBuyer.token, BUYER, conversationId, ref)).status).toBe(404);
    expect((await attachmentLink(otherSupplier.token, VENDOR, conversationId, ref)).status).toBe(404);
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });

  it('a participant cannot reach a message from another conversation through their own', async () => {
    const mine = await conversation();
    const theirs = await conversation();
    const ref = await storedAttachment(theirs.conversationId, theirs.buyer.user.id, CHAT_ASSET);

    const res = await attachmentLink(mine.buyer.token, BUYER, mine.conversationId, ref);

    expect(res.status).toBe(404);
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });

  it('is refused without a session', async () => {
    const { buyer, conversationId } = await conversation();
    const ref = await storedAttachment(conversationId, buyer.user.id, CHAT_ASSET);

    const res = await api().get(
      `${BUYER}/conversations/${conversationId}/messages/${ref.messageId}/attachments/${ref.attachmentId}`,
    );

    expect(res.status).toBe(401);
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });
});

/* ========================================================================== *
 * Disputes: a reference is not accepted from a client
 * ========================================================================== */

describe('a dispute cannot carry evidence by reference', () => {
  it.each([
    ['another seller’s document', SOMEONE_ELSES_DOCUMENT],
    ['an id in the evidence folder that nobody uploaded', EVIDENCE_ASSET],
  ])('opening one with %s is refused, and no dispute is made', async (_label, publicId) => {
    const buyer = await buyerAccount();

    const res = await authed(buyer.token)
      .post(`${BUYER}/disputes`)
      .send({
        orderId: new mongoose.Types.ObjectId().toString(),
        reason: 'DAMAGED',
        description: 'The pallet arrived crushed.',
        evidence: [{ publicId, filename: 'pallet.jpg' }],
      });

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(await Dispute.countDocuments({ buyer: buyer.user.id })).toBe(0);
    expect(await Dispute.countDocuments({ 'evidence.publicId': publicId })).toBe(0);
  });

  it('neither party can add it in a response', async () => {
    const { buyer, supplier, disputeId } = await disputeWithEvidence(null);
    const evidence = [{ publicId: SOMEONE_ELSES_DOCUMENT, filename: 'x.pdf' }];

    const fromBuyer = await authed(buyer.token)
      .post(`${BUYER}/disputes/${disputeId}/responses`)
      .send({ body: 'Photographs attached.', evidence });
    const fromSupplier = await authed(supplier.token)
      .post(`${VENDOR}/disputes/${disputeId}/responses`)
      .send({ body: 'Our dispatch record attached.', evidence });

    for (const res of [fromBuyer, fromSupplier]) {
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }
    const after = await Dispute.findById(disputeId);
    expect(after.evidence).toHaveLength(0);
    expect(after.responses).toHaveLength(0);
    expect(after.status).toBe(DISPUTE_STATUS.OPEN);
  });

  it('refuses it in the service too, on every way in', async () => {
    const { buyer, supplier, disputeId } = await disputeWithEvidence(null);
    const input = { body: 'Attached.', evidence: [{ publicId: SOMEONE_ELSES_DOCUMENT }] };

    await expect(disputeService.respondAsBuyer(disputeId, buyer.user.id, input)).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      disputeService.respondAsSeller(disputeId, supplier.seller._id, input, { actorId: supplier.user.id }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const after = await Dispute.findById(disputeId);
    expect(after.evidence).toHaveLength(0);
    expect(after.responses).toHaveLength(0);
  });

  it('a response in words still goes through, from both sides', async () => {
    const { buyer, supplier, disputeId } = await disputeWithEvidence(null);

    const fromSupplier = await authed(supplier.token)
      .post(`${VENDOR}/disputes/${disputeId}/responses`)
      .send({ body: 'We will replace the pallet.' });
    const fromBuyer = await authed(buyer.token)
      .post(`${BUYER}/disputes/${disputeId}/responses`)
      .send({ body: 'Thank you, that works.', evidence: [] });

    expect(fromSupplier.status).toBe(201);
    expect(fromBuyer.status).toBe(201);
    expect((await Dispute.findById(disputeId)).responses).toHaveLength(2);
  });
});

/* ========================================================================== *
 * Disputes: what is already stored
 * ========================================================================== */

describe('a link to stored dispute evidence', () => {
  it('is given to the buyer and the supplier on that dispute when the reference is in the evidence folder', async () => {
    const { buyer, supplier, disputeId, evidenceId } = await disputeWithEvidence(EVIDENCE_ASSET);

    const forBuyer = await evidenceLink(buyer.token, BUYER, disputeId, evidenceId);
    const forSupplier = await evidenceLink(supplier.token, VENDOR, disputeId, evidenceId);

    expect(forBuyer.status).toBe(200);
    expect(forSupplier.status).toBe(200);
    const url = new URL(forSupplier.body.data.asset.url);
    expect(url.searchParams.get('public_id')).toBe(EVIDENCE_ASSET);
    expect(url.searchParams.get('type')).toBe('authenticated');
    expect(forSupplier.body.data.asset).not.toHaveProperty('publicId');
  });

  it.each([
    ['another seller’s verification document', SOMEONE_ELSES_DOCUMENT],
    ['a chat attachment', CHAT_ASSET],
    ['the folder without its root', 'b2b/disputes/pallet-photo'],
    ['a traversal', 'marketplace/b2b/disputes/../../sellers/verification/gst-certificate-victim'],
    ['a deeper path', 'marketplace/b2b/disputes/nested/pallet-photo'],
  ])('is refused when the stored reference is %s', async (_label, publicId) => {
    const { buyer, supplier, disputeId, evidenceId } = await disputeWithEvidence(publicId);

    expect((await evidenceLink(buyer.token, BUYER, disputeId, evidenceId)).status).toBe(404);
    expect((await evidenceLink(supplier.token, VENDOR, disputeId, evidenceId)).status).toBe(404);
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });

  it('is refused to a buyer and a supplier who are not on the dispute', async () => {
    const { disputeId, evidenceId } = await disputeWithEvidence(EVIDENCE_ASSET);
    const otherBuyer = await buyerAccount();
    const otherSupplier = await supplierAccount();

    expect((await evidenceLink(otherBuyer.token, BUYER, disputeId, evidenceId)).status).toBe(404);
    expect((await evidenceLink(otherSupplier.token, VENDOR, disputeId, evidenceId)).status).toBe(404);
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });

  it('is refused without a session', async () => {
    const { disputeId, evidenceId } = await disputeWithEvidence(EVIDENCE_ASSET);

    expect((await api().get(`${BUYER}/disputes/${disputeId}/evidence/${evidenceId}`)).status).toBe(401);
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });
});

/* ========================================================================== *
 * Seller documents: the route that was already right, held where it is
 * ========================================================================== */

describe('a seller’s own verification document', () => {
  const STORED = Object.freeze({
    publicId: 'marketplace/sellers/verification/gst-certificate-owner',
    resourceType: 'image',
    format: 'pdf',
  });
  const PDF = Buffer.from('%PDF-1.4\n%öäüß\n1 0 obj\n<< /Type /Catalog >>\nendobj\n', 'binary');

  async function uploadedDocument() {
    uploadAsset.mockImplementation(async () => ({
      ...STORED,
      visibility: VISIBILITY.PRIVATE,
      url: null,
      deliveryType: 'authenticated',
      bytes: PDF.length,
      originalFilename: 'gst.pdf',
      uploadedAt: new Date(),
    }));
    const owner = await registerAndLogin({ role: ROLES.VENDOR });
    const res = await authed(owner.token)
      .post(DOCUMENTS)
      .field('type', 'GST_CERTIFICATE')
      .attach('file', PDF, { filename: 'gst.pdf', contentType: 'application/pdf' });
    if (res.status !== 201) throw new Error(`document fixture failed: ${res.status} ${JSON.stringify(res.body)}`);
    expect((await SellerDocument.findById(res.body.data.document.id)).storage.publicId).toBe(STORED.publicId);
    return { owner, documentId: res.body.data.document.id };
  }

  it('opens for its owner, signed from the record the server wrote at upload', async () => {
    const { owner, documentId } = await uploadedDocument();

    const res = await authed(owner.token).get(`${DOCUMENTS}/${documentId}/link`);

    expect(res.status).toBe(200);
    expect(new URL(res.body.data.url).searchParams.get('public_id')).toBe(STORED.publicId);
    expect(signPrivateUrl).toHaveBeenCalledTimes(1);
  });

  it('does not open for another seller, an approved one included', async () => {
    const { documentId } = await uploadedDocument();
    const pending = await registerAndLogin({ role: ROLES.VENDOR });
    const approved = await supplierAccount();
    expect(approved.seller.status).toBe(SELLER_STATUS.APPROVED);

    expect((await authed(pending.token).get(`${DOCUMENTS}/${documentId}/link`)).status).toBe(404);
    expect((await authed(approved.token).get(`${DOCUMENTS}/${documentId}/link`)).status).toBe(404);
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });

  it('does not open for a customer or a business buyer, or with no session', async () => {
    const { documentId } = await uploadedDocument();
    const customer = await registerAndLogin();
    const buyer = await buyerAccount();

    for (const token of [customer.token, buyer.token]) {
      const res = await authed(token).get(`${DOCUMENTS}/${documentId}/link`);
      expect(res.status).toBeGreaterThanOrEqual(401);
      expect(res.status).toBeLessThan(500);
      expect(res.body.data?.url).toBeUndefined();
    }
    expect((await api().get(`${DOCUMENTS}/${documentId}/link`)).status).toBe(401);
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });

  it('is asked for by the document’s own id — a storage id in its place opens nothing', async () => {
    const { owner } = await uploadedDocument();

    const res = await authed(owner.token).get(`${DOCUMENTS}/${encodeURIComponent(STORED.publicId)}/link`);

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });

  it('the administrator’s verification view is closed to everybody who is not one', async () => {
    const { owner } = await uploadedDocument();
    const customer = await registerAndLogin();
    const supplier = await supplierAccount();
    const anyId = new mongoose.Types.ObjectId();

    for (const token of [owner.token, customer.token, supplier.token]) {
      expect((await authed(token).get(`${ADMIN_VERIFICATIONS}/${anyId}`)).status).toBe(403);
    }
    expect((await api().get(`${ADMIN_VERIFICATIONS}/${anyId}`)).status).toBe(401);
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });

  it('an administrator with the role is given the same signed private link, and no bare id', async () => {
    const { owner } = await uploadedDocument();
    const admin = await registerAndLogin();
    await User.updateOne({ _id: admin.user.id }, { $set: { roles: [ROLES.ADMIN] } });
    const login = await api().post('/api/v1/auth/login').send({ email: admin.email, password: admin.password });

    await satisfyVerificationForUser(owner.user.id);
    const submitted = await authed(owner.token).post('/api/v1/vendor/verification/submit').send({ acceptSellerTerms: true });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);

    const review = await authed(login.body.data.accessToken).get(
      `${ADMIN_VERIFICATIONS}/${submitted.body.data.submission.id}`,
    );

    expect(review.status).toBe(200);
    const [document] = review.body.data.documents;
    const url = new URL(document.url);
    expect(url.searchParams.get('public_id')).toBe(STORED.publicId);
    expect(url.searchParams.get('type')).toBe('authenticated');
    expect(url.searchParams.get('signature')).toBeTruthy();
    expect(document).not.toHaveProperty('publicId');
    expect(document).not.toHaveProperty('storage');
  });
});
