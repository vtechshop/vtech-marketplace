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

/* ========================================================================== *
 * The "Required for verification" checklist follows the stored documents
 * ========================================================================== */

describe('the verification checklist follows the uploaded GST and PAN documents', () => {
  const ME = '/api/v1/vendor/me';
  const DETAILS = {
    contactPerson: 'Priya Raman',
    businessEmail: 'priya@verified.test',
    businessPhone: '9876543210',
    gstNumber: '33ABCDE1234F1Z7', // check character valid for this PAN
    panNumber: 'ABCDE1234F',
  };

  /** What the seller's page is drawn from, read fresh from the server. */
  async function state(token) {
    const res = await authed(token).get(ME);
    const byKey = Object.fromEntries(res.body.data.verificationChecklist.map((item) => [item.key, item]));
    return {
      gst: byKey.gstCertificate.satisfied,
      pan: byKey.panCard.satisfied,
      missingDocuments: res.body.data.verificationChecklist
        .filter((item) => item.kind === 'DOCUMENT' && !item.satisfied)
        .map((item) => item.documentType),
      documents: res.body.data.documents,
    };
  }

  const pdf = (type, filename) => ({
    buffer: realPdf(type),
    filename,
    contentType: 'application/pdf',
    type,
  });

  async function pendingSeller() {
    const session = await registerAndLogin({ role: ROLES.VENDOR });
    const patched = await authed(session.token).patch('/api/v1/vendor/profile').send(DETAILS);
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    return session;
  }

  it('before any upload, both are missing', async () => {
    const session = await pendingSeller();
    expect(await state(session.token)).toMatchObject({ gst: false, pan: false, missingDocuments: ['GST_CERTIFICATE', 'PAN_CARD'] });
  });

  it('PAN only: PAN ticked under PAN_CARD with its filename, GST still missing', async () => {
    const session = await pendingSeller();

    const res = await upload(session.token, pdf('PAN_CARD', 'my-pan.pdf'));
    expect(res.status, JSON.stringify(res.body)).toBe(201);

    const now = await state(session.token);
    expect(now).toMatchObject({ gst: false, pan: true, missingDocuments: ['GST_CERTIFICATE'] });
    expect(now.documents).toHaveLength(1);
    expect(now.documents[0]).toMatchObject({ type: 'PAN_CARD', originalFilename: 'my-pan.pdf' });
  });

  it('GST only: GST ticked under GST_CERTIFICATE, PAN still missing', async () => {
    const session = await pendingSeller();

    await upload(session.token, pdf('GST_CERTIFICATE', 'gst.pdf'));

    const now = await state(session.token);
    expect(now).toMatchObject({ gst: true, pan: false, missingDocuments: ['PAN_CARD'] });
    expect(now.documents[0].type).toBe('GST_CERTIFICATE');
  });

  it('both: both ticked, nothing missing, and it holds on every later read (a page refresh)', async () => {
    const session = await pendingSeller();
    await upload(session.token, pdf('PAN_CARD', 'pan.pdf'));
    await upload(session.token, pdf('GST_CERTIFICATE', 'gst.pdf'));

    for (let read = 0; read < 2; read += 1) {
      expect(await state(session.token)).toMatchObject({ gst: true, pan: true, missingDocuments: [] });
    }
  });

  it('a failed upload stores nothing and ticks nothing', async () => {
    const session = await pendingSeller();

    const refused = await upload(session.token, {
      buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]),
      filename: 'pan.pdf',
      contentType: 'application/pdf',
      type: 'PAN_CARD',
    });
    expect(refused.status).toBeGreaterThanOrEqual(400);

    expect(await state(session.token)).toMatchObject({ gst: false, pan: false, documents: [] });
  });

  it('an unknown document type is refused, so nothing is stored under the wrong type', async () => {
    const session = await pendingSeller();
    const res = await upload(session.token, pdf('PAN', 'pan.pdf'));
    expect(res.status).toBe(422);
    expect(await SellerDocument.countDocuments({})).toBe(0);
  });

  it('deleting PAN, then GST, takes each tick away again', async () => {
    const session = await pendingSeller();
    const pan = await upload(session.token, pdf('PAN_CARD', 'pan.pdf'));
    const gst = await upload(session.token, pdf('GST_CERTIFICATE', 'gst.pdf'));

    expect((await authed(session.token).delete(`${DOCUMENTS}/${pan.body.data.document.id}`)).status).toBeLessThan(300);
    expect(await state(session.token)).toMatchObject({ gst: true, pan: false, missingDocuments: ['PAN_CARD'] });

    expect((await authed(session.token).delete(`${DOCUMENTS}/${gst.body.data.document.id}`)).status).toBeLessThan(300);
    expect(await state(session.token)).toMatchObject({ gst: false, pan: false });
  });

  it('submission is refused without both documents and accepted with both', async () => {
    const session = await pendingSeller();
    const submit = () =>
      authed(session.token).post('/api/v1/vendor/verification/submit').send({ acceptSellerTerms: true });

    await upload(session.token, pdf('PAN_CARD', 'pan.pdf'));
    const refused = await submit();
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/GST certificate/);

    await upload(session.token, pdf('GST_CERTIFICATE', 'gst.pdf'));
    const accepted = await submit();
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(201);
  });
});
