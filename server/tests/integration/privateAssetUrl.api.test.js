import { describe, it, expect, beforeEach, vi } from 'vitest';
import { v2 as cloudinarySdk } from 'cloudinary';

/**
 * ==========================================================================
 *  A SIGNED URL MUST NAME THE ASSET THAT WAS ACTUALLY STORED
 * ==========================================================================
 *
 * A Cloudinary asset is found by a TRIPLE: resource type, delivery type and
 * public id. Private uploads here are stored as `authenticated`
 * (config/storage.js), but the signer never passed a delivery type, so the
 * signed request described an `upload`-type asset — the default — and
 * Cloudinary answered "Resource not found" for a document sitting safely in
 * the account. A seller's GST PDF was listed in the admin console and could
 * not be opened.
 *
 * Nothing here talks to Cloudinary. The SDK is configured with throwaway
 * credentials and the URL it BUILDS is inspected: that is the whole of what
 * went wrong, and it is checkable offline.
 *
 * The existing seller-document suite mocks `signPrivateUrl` outright, which is
 * why this never surfaced there. This file deliberately runs the real one.
 */

cloudinarySdk.config({
  cloud_name: 'test-cloud',
  api_key: 'test-key',
  api_secret: 'test-secret',
  secure: true,
});

vi.mock('../../src/config/cloudinary.js', async () => {
  const { v2 } = await import('cloudinary');
  return { default: v2, isCloudinaryConfigured: () => true };
});

/** Only the network call is stubbed; signing is the real thing. */
vi.mock('../../src/config/storage.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, uploadAsset: vi.fn() };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { makeSeller, satisfyVerificationForUser } = await import('../helpers/factories.js');
const storage = await import('../../src/config/storage.js');
const { signPrivateUrl, uploadAsset, VISIBILITY } = storage;
const { ROLES } = await import('../../src/constants/roles.js');
const { SELLER_STATUS } = await import('../../src/constants/status.js');
const { default: User } = await import('../../src/models/User.js');
const { default: SellerDocument } = await import('../../src/models/SellerDocument.js');

const DOCUMENTS = '/api/v1/vendor/documents';
const ADMIN_VERIFICATIONS = '/api/v1/admin/sellers/verifications';

/** The shape a PDF really takes: Cloudinary files it as an image, format pdf. */
const STORED_PDF = Object.freeze({
  publicId: 'marketplace/sellers/verification/gst-certificate-abc123',
  resourceType: 'image',
  format: 'pdf',
});

const PDF_BYTES = Buffer.from('%PDF-1.4\n%öäüß\n1 0 obj\n<< /Type /Catalog >>\nendobj\n', 'binary');

const paramsOf = (url) => Object.fromEntries(new URL(url).searchParams.entries());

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
});

describe('the URL minted for a private asset', () => {
  it('names the stored public id, resource type, delivery type and format', () => {
    const url = signPrivateUrl(STORED_PDF.publicId, {
      resourceType: STORED_PDF.resourceType,
      format: STORED_PDF.format,
    });
    const params = paramsOf(url);

    // The resource type the asset was filed under — its own, not a default.
    expect(url).toContain(`/${STORED_PDF.resourceType}/download`);
    // The public id, folder and all, byte for byte.
    expect(params.public_id).toBe(STORED_PDF.publicId);
    // THE REGRESSION: without this the request asks for an `upload` asset that
    // does not exist, and Cloudinary answers "Resource not found".
    expect(params.type).toBe('authenticated');
    // A PDF filed as an image carries no extension in its public id.
    expect(params.format).toBe('pdf');
  });

  it('is signed and short-lived, never a bare delivery URL', () => {
    const before = Math.floor(Date.now() / 1000);
    const url = signPrivateUrl(STORED_PDF.publicId, {
      resourceType: STORED_PDF.resourceType,
      format: STORED_PDF.format,
    });
    const params = paramsOf(url);

    expect(params.signature).toBeTruthy();
    expect(params.api_key).toBe('test-key');
    expect(url.startsWith('https://')).toBe(true);
    // Minutes, not forever.
    expect(Number(params.expires_at)).toBeGreaterThan(before);
    expect(Number(params.expires_at)).toBeLessThanOrEqual(before + 300 + 5);
    // Not the public CDN host, which would be readable by anyone holding it.
    expect(url).not.toContain('res.cloudinary.com');
  });

  it('changes the signature when the asset it names changes', () => {
    const mine = signPrivateUrl(STORED_PDF.publicId, {
      resourceType: STORED_PDF.resourceType,
      format: STORED_PDF.format,
    });
    const theirs = signPrivateUrl('marketplace/sellers/verification/someone-else', {
      resourceType: STORED_PDF.resourceType,
      format: STORED_PDF.format,
    });

    expect(paramsOf(mine).signature).not.toBe(paramsOf(theirs).signature);
  });

  it('follows a raw asset to the raw endpoint', () => {
    const url = signPrivateUrl('marketplace/b2b/contracts/agreement.zip', {
      resourceType: 'raw',
      format: null,
    });

    expect(url).toContain('/raw/download');
    expect(paramsOf(url).type).toBe('authenticated');
    // A raw public id already carries its extension; no format is invented.
    expect(paramsOf(url).format ?? '').toBe('');
  });

  it('refuses to sign nothing', () => {
    expect(() => signPrivateUrl('', { resourceType: 'image' })).toThrow(TypeError);
    expect(() => signPrivateUrl(undefined, { resourceType: 'image' })).toThrow(TypeError);
  });
});

describe('the document a seller uploaded, opened from the console', () => {
  /** A seller still awaiting review — the state a document is uploaded in. */
  async function sellerWithPdf({ status = SELLER_STATUS.PENDING } = {}) {
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    await makeSeller({ user: { _id: account.user.id }, status });

    const uploaded = await authed(account.token)
      .post(DOCUMENTS)
      .field('type', 'GST_CERTIFICATE')
      .attach('file', PDF_BYTES, { filename: 'gst-certificate.pdf', contentType: 'application/pdf' });

    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    return { account, documentId: uploaded.body.data.document.id };
  }

  async function adminAccount() {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
    const login = await api()
      .post('/api/v1/auth/login')
      .send({ email: account.email, password: account.password });
    return { ...account, token: login.body.data.accessToken };
  }

  it('stores the asset’s own resource type and format, not a guess', async () => {
    const { documentId } = await sellerWithPdf();

    const stored = await SellerDocument.findById(documentId);
    expect(stored.storage.publicId).toBe(STORED_PDF.publicId);
    expect(stored.storage.resourceType).toBe('image');
    expect(stored.storage.format).toBe('pdf');
  });

  it('gives the seller a link that points at their own asset', async () => {
    const { account, documentId } = await sellerWithPdf();

    const link = await authed(account.token).get(`${DOCUMENTS}/${documentId}/link`);
    expect(link.status).toBe(200);

    const params = paramsOf(link.body.data.url);
    expect(params.public_id).toBe(STORED_PDF.publicId);
    expect(params.type).toBe('authenticated');
    expect(params.format).toBe('pdf');
    expect(link.body.data.url).toContain('/image/download');
    expect(params.signature).toBeTruthy();
  });

  it('gives the admin console the same working link', async () => {
    const { account } = await sellerWithPdf();
    const admin = await adminAccount();

    // The seller submits, which is what puts them in the review queue — and
    // submission now needs the whole mandatory checklist behind it.
    await satisfyVerificationForUser(account.user.id);
    const submitted = await authed(account.token).post('/api/v1/vendor/verification/submit').send({ acceptSellerTerms: true });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
    const verificationId = submitted.body.data.submission.id;

    const review = await authed(admin.token).get(`${ADMIN_VERIFICATIONS}/${verificationId}`);
    expect(review.status, JSON.stringify(review.body)).toBe(200);

    const document = review.body.data.documents.find((entry) => entry.type === 'GST_CERTIFICATE');
    expect(document).toBeTruthy();

    const params = paramsOf(document.url);
    expect(document.url).toContain('/image/download');
    expect(params.public_id).toBe(STORED_PDF.publicId);
    expect(params.type).toBe('authenticated');
    expect(params.format).toBe('pdf');
    expect(params.signature).toBeTruthy();
  });

  it('still refuses a file type that is not a document', async () => {
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    await makeSeller({ user: { _id: account.user.id } });

    const refused = await authed(account.token)
      .post(DOCUMENTS)
      .field('type', 'GST_CERTIFICATE')
      .attach('file', Buffer.from('MZ binary'), {
        filename: 'payload.exe',
        contentType: 'application/x-msdownload',
      });

    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).toBeLessThan(500);
    expect(uploadAsset).not.toHaveBeenCalled();
  });

  it('still refuses a link for a document that does not exist', async () => {
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    await makeSeller({ user: { _id: account.user.id } });

    const missing = await authed(account.token).get(
      `${DOCUMENTS}/000000000000000000000000/link`,
    );
    expect(missing.status).toBe(404);
  });
});
