import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The storage PROVIDER is replaced, and nothing else.
 *
 * Cloudinary is not configured in the test environment, so a real upload would
 * stop at `assertConfigured()` with a 503 before any of the behaviour below
 * could be observed. Everything in front of the provider — authentication, the
 * seller context, the permission, multer's type filter, the content check, the
 * validation, the controller and the database write — runs for real.
 */
vi.mock('../../src/config/storage.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, uploadAsset: vi.fn(), signPrivateUrl: vi.fn() };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { makeSeller, makeProduct, b2cConfig } = await import('../helpers/factories.js');
const { uploadAsset, signPrivateUrl, FOLDERS, VISIBILITY } = await import('../../src/config/storage.js');
const { detectDocumentType, detectImageType } = await import('../../src/middleware/upload.js');
const { default: SellerDocument } = await import('../../src/models/SellerDocument.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { SELLER_STATUS, CHANNELS } = await import('../../src/constants/status.js');

/**
 * ==========================================================================
 *  "Unsupported file type: application/pdf"
 * ==========================================================================
 *
 * A seller uploading their GST certificate as a PDF was refused with that
 * message. The upload form offered PDFs and the controller already stored them
 * correctly (`resourceType: 'auto'`, private delivery, the resulting type kept
 * for the signed link) — but the route was mounted on the product-PHOTO filter,
 * which only knows images, so no PDF ever reached the controller.
 */

const DOCUMENTS = '/api/v1/vendor/documents';

/** A small, well-formed, single-page PDF — header, objects, xref table, trailer. */
function realPdf(text = 'GST certificate') {
  const content = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];

  let body = '%PDF-1.4\n%âãÏÓ\n';
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });

  const xref = Buffer.byteLength(body, 'latin1');
  body +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

  return Buffer.from(body, 'latin1');
}

/** 1×1 images. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);

const upload = (token, { buffer, filename, contentType, type = 'GST_CERTIFICATE' }) =>
  authed(token).post(DOCUMENTS).field('type', type).attach('file', buffer, { filename, contentType });

beforeEach(() => {
  uploadAsset.mockReset();
  signPrivateUrl.mockReset();
  uploadAsset.mockImplementation(async (buffer, options) => ({
    publicId: `marketplace/${options.folder}/probe-${Date.now()}`,
    visibility: VISIBILITY.PRIVATE,
    url: null,
    resourceType: 'image',
    format: options.filename?.split('.').pop()?.toLowerCase() ?? null,
    bytes: buffer.length,
    originalFilename: options.filename ?? null,
    uploadedAt: new Date(),
  }));
  signPrivateUrl.mockImplementation(() => 'https://signed.example.test/private-document');
});

describe('what a seller may upload as a verification document', () => {
  it('recognises a PDF by its bytes, and product photos still do not accept one', () => {
    expect(detectDocumentType(realPdf())).toBe('application/pdf');
    expect(detectImageType(realPdf())).toBeNull();
    // Bytes in front of the header are a polyglot, not a PDF.
    expect(detectDocumentType(Buffer.concat([Buffer.from('<script>'), realPdf()]))).toBeNull();
  });

  it('accepts a real PDF from a PENDING seller, stores it privately, and lists it', async () => {
    const session = await registerAndLogin({ role: ROLES.VENDOR });
    expect(session.seller.status).toBe(SELLER_STATUS.PENDING);

    const res = await upload(session.token, {
      buffer: realPdf(),
      filename: 'gst-certificate.pdf',
      contentType: 'application/pdf',
    });

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(JSON.stringify(res.body)).not.toMatch(/https?:\/\//);

    expect(uploadAsset).toHaveBeenCalledTimes(1);
    const [buffer, options] = uploadAsset.mock.calls[0];
    expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(options).toMatchObject({
      folder: FOLDERS.VERIFICATION,
      visibility: VISIBILITY.PRIVATE,
      resourceType: 'auto',
      filename: 'gst-certificate.pdf',
    });

    const stored = await SellerDocument.findOne({ seller: session.seller.id }).lean();
    expect(stored.type).toBe('GST_CERTIFICATE');
    expect(stored.status).toBe('PENDING');
    expect(stored.storage).toMatchObject({
      format: 'pdf',
      originalFilename: 'gst-certificate.pdf',
      visibility: 'PRIVATE',
    });

    const listed = await authed(session.token).get(DOCUMENTS);
    expect(listed.status).toBe(200);
    expect(listed.body.data.documents).toHaveLength(1);
    expect(listed.body.data.documents[0]).toMatchObject({ originalFilename: 'gst-certificate.pdf', format: 'pdf' });
    expect(JSON.stringify(listed.body)).not.toMatch(/https?:\/\//);
  });

  it.each([
    ['a JPEG photo', JPEG, 'pan-card.jpg', 'image/jpeg'],
    ['a PNG scan', PNG, 'bank-proof.png', 'image/png'],
  ])('still accepts %s', async (_label, buffer, filename, contentType) => {
    const session = await registerAndLogin({ role: ROLES.VENDOR });

    const res = await upload(session.token, { buffer, filename, contentType });

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(uploadAsset).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['plain text', Buffer.from('not a document'), 'notes.txt', 'text/plain'],
    ['a zip archive', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]), 'docs.zip', 'application/zip'],
    ['an SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'logo.svg', 'image/svg+xml'],
    ['a Word document', Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), 'gst.doc', 'application/msword'],
  ])('refuses %s by type, before storage', async (_label, buffer, filename, contentType) => {
    const session = await registerAndLogin({ role: ROLES.VENDOR });

    const res = await upload(session.token, { buffer, filename, contentType });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(`Unsupported file type: ${contentType}`);
    expect(uploadAsset).not.toHaveBeenCalled();
    expect(await SellerDocument.countDocuments({ seller: session.seller.id })).toBe(0);
  });

  it.each([
    ['an HTML page labelled as a PDF', Buffer.from('<!doctype html><script>alert(1)</script>'), 'application/pdf'],
    ['a PNG labelled as a PDF', PNG, 'application/pdf'],
    ['a PDF labelled as a PNG', realPdf(), 'image/png'],
    // A browser types a file by its extension, so a renamed file arrives
    // declaring application/pdf.
    ['a ZIP archive renamed to .pdf', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0]), 'application/pdf'],
    ['a text file renamed to .pdf', Buffer.from('GST certificate - see attached'), 'application/pdf'],
  ])('refuses %s by content, before storage', async (_label, buffer, contentType) => {
    const session = await registerAndLogin({ role: ROLES.VENDOR });

    const res = await upload(session.token, { buffer, filename: 'document', contentType });

    expect(res.status).toBe(400);
    expect(uploadAsset).not.toHaveBeenCalled();
    expect(await SellerDocument.countDocuments({ seller: session.seller.id })).toBe(0);
  });

  it('refuses an empty file as empty — not as an unsupported format — before storage', async () => {
    const session = await registerAndLogin({ role: ROLES.VENDOR });

    // The file behind the report: the right name, the right type, no bytes.
    const res = await upload(session.token, {
      buffer: Buffer.alloc(0),
      filename: 'Vtech RC GST.pdf',
      contentType: 'application/pdf',
    });

    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.message).toMatch(/empty \(0 bytes\)/);
    expect(res.body.message).not.toMatch(/not a supported/i);
    expect(uploadAsset).not.toHaveBeenCalled();
    expect(await SellerDocument.countDocuments({ seller: session.seller.id })).toBe(0);
  });
});

describe('who may upload and open a verification document', () => {
  it('refuses a signed-out upload', async () => {
    const res = await api()
      .post(DOCUMENTS)
      .field('type', 'GST_CERTIFICATE')
      .attach('file', realPdf(), { filename: 'gst.pdf', contentType: 'application/pdf' });

    expect(res.status).toBe(401);
    expect(uploadAsset).not.toHaveBeenCalled();
  });

  it('refuses a customer who is not a seller', async () => {
    const customer = await registerAndLogin();

    const res = await upload(customer.token, { buffer: realPdf(), filename: 'gst.pdf', contentType: 'application/pdf' });

    expect(res.status).toBe(403);
    expect(uploadAsset).not.toHaveBeenCalled();
  });

  it('refuses a SUSPENDED seller', async () => {
    const session = await registerAndLogin({ role: ROLES.VENDOR });
    await makeSeller({ user: { _id: session.user.id }, status: SELLER_STATUS.SUSPENDED });

    const res = await upload(session.token, { buffer: realPdf(), filename: 'gst.pdf', contentType: 'application/pdf' });

    expect(res.status).toBe(403);
    expect(uploadAsset).not.toHaveBeenCalled();
  });

  it('opens an uploaded PDF only for its owner, signed with the stored resource type', async () => {
    const owner = await registerAndLogin({ role: ROLES.VENDOR });
    const uploaded = await upload(owner.token, { buffer: realPdf(), filename: 'gst.pdf', contentType: 'application/pdf' });
    expect(uploaded.status).toBe(201);
    const { _id: documentId } = await SellerDocument.findOne({ seller: owner.seller.id }).lean();

    const mine = await authed(owner.token).get(`${DOCUMENTS}/${documentId}/link`);
    expect(mine.status).toBe(200);
    // The asset's OWN resource type and format: an asset is found by the
    // triple (resource type, delivery type, public id), so a URL that names
    // either one wrongly points at nothing (privateAssetUrl.api.test.js).
    expect(signPrivateUrl).toHaveBeenCalledWith(expect.any(String), {
      resourceType: 'image',
      format: 'pdf',
    });

    signPrivateUrl.mockClear();

    const otherSeller = await registerAndLogin({ role: ROLES.VENDOR });
    const theirs = await authed(otherSeller.token).get(`${DOCUMENTS}/${documentId}/link`);
    expect(theirs.status).toBe(404);

    const customer = await registerAndLogin();
    expect((await authed(customer.token).get(`${DOCUMENTS}/${documentId}/link`)).status).toBe(403);

    expect((await api().get(`${DOCUMENTS}/${documentId}/link`)).status).toBe(401);

    // Not one of the refusals minted a link.
    expect(signPrivateUrl).not.toHaveBeenCalled();
  });
});

describe('product photos are unchanged', () => {
  it('still refuses a PDF as a product image', async () => {
    const session = await registerAndLogin({ role: ROLES.VENDOR });
    const { seller } = await makeSeller({ user: { _id: session.user.id } });
    const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig() });

    const res = await authed(session.token)
      .post(`/api/v1/vendor/products/${product.id}/media`)
      .attach('file', realPdf(), { filename: 'photo.pdf', contentType: 'application/pdf' });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Unsupported file type: application/pdf');
    expect(uploadAsset).not.toHaveBeenCalled();
  });
});
