import zlib from 'node:zlib';
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * ==========================================================================
 *  SELLER BILLING & INVOICE DETAILS
 * ==========================================================================
 *
 * The real routes, guards, validation, models, audit log and invoice issue.
 * Only storage is a stand-in: nothing here may reach a real media account, so
 * an upload is recorded and answered, never sent.
 */

vi.mock('../../src/config/storage.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    uploadAsset: vi.fn(),
    deleteAsset: vi.fn(),
    signPrivateUrl: vi.fn((publicId) => `https://signed.test/${encodeURIComponent(publicId)}?expires=300`),
  };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { makeSeller, makeProduct, b2cConfig, addressInput } = await import('../helpers/factories.js');
const { uploadAsset, deleteAsset, FOLDERS, VISIBILITY } = await import('../../src/config/storage.js');
const { default: User } = await import('../../src/models/User.js');
const { default: SellerProfile } = await import('../../src/models/SellerProfile.js');
const { default: Order } = await import('../../src/models/Order.js');
const { default: Payment } = await import('../../src/models/Payment.js');
const { default: Inventory } = await import('../../src/models/Inventory.js');
const { default: Invoice } = await import('../../src/models/Invoice.js');
const { default: InvoiceCounter } = await import('../../src/models/InvoiceCounter.js');
const { issueForSeller } = await import('../../src/services/invoice.service.js');
const { default: AuditLog, AUDIT_ACTIONS } = await import('../../src/models/AuditLog.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { CHANNELS, PRODUCT_STATUS, ORDER_STATUS, SELLER_STATUS } = await import('../../src/constants/status.js');
const { default: inventoryService } = await import('../../src/services/inventory.service.js');
const { signResult } = await import('../../src/services/payment/providers/mock.provider.js');
const { PROVIDER_OUTCOME } = await import('../../src/services/payment/provider.contract.js');
const { renderInvoicePdf } = await import('../../src/services/invoicePdf.js');
const { fetchInvoiceImage } = await import('../../src/services/invoiceImages.js');

const BILLING = '/api/v1/vendor/billing';
const PAN = 'AAPFU0939F';
const GSTIN = '27AAPFU0939F1ZV';

/* Whole, well-formed images, built here so every byte is accounted for. */
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};
const makePng = (width, height) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height, 0x80);
  for (let row = 0; row < height; row += 1) raw[row * (width * 4 + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};
const makeJpeg = (width, height) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    Buffer.from('JFIF\0', 'latin1'),
    Buffer.alloc(9),
    Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x01, 0x01, 0x11, 0x00]),
    Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]),
    Buffer.alloc(32, 0x11),
    Buffer.from([0xff, 0xd9]),
  ]);

const PNG = makePng(300, 100);
const JPEG = makeJpeg(320, 96);
/** Starts like a PNG, but its last chunk claims to be gigabytes long. */
const TRUNCATED_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(32)]);
const NOT_AN_IMAGE = Buffer.from('plain text dressed up as a png');
const oversized = (bytes) => Buffer.concat([PNG, Buffer.alloc(bytes - PNG.length + 1)]);

/** What `invoicePhone` is stored as: the 10-digit mobile number. */
const SAVED_PHONE = '9876543210';

const DETAILS = {
  legalBusinessName: 'Acme Tools Private Limited',
  address: { line1: '12 MG Road', line2: 'Camp', city: 'Pune', state: 'Maharashtra', pincode: '411001' },
  invoiceEmail: 'billing@acme.example',
  invoicePhone: '+91 98765 43210',
  authorizedSignatoryName: 'Riya Sharma',
};

let uploads = 0;
beforeEach(() => {
  uploads = 0;
  uploadAsset.mockReset();
  deleteAsset.mockReset();
  uploadAsset.mockImplementation(async (buffer, options) => {
    uploads += 1;
    const isPrivate = options.folder === FOLDERS.SELLER_SIGNATURES;
    return {
      publicId: `marketplace/${options.folder}/billing-${Date.now()}-${uploads}`,
      visibility: isPrivate ? VISIBILITY.PRIVATE : VISIBILITY.PUBLIC,
      url: isPrivate ? null : `https://cdn.test/billing-${uploads}.png`,
      resourceType: 'image',
      format: 'png',
      width: 300,
      height: 100,
      bytes: buffer.length,
      uploadedAt: new Date(),
    };
  });
  deleteAsset.mockResolvedValue({ result: 'ok' });
});

/* ------------------------------------------------------------------ accounts and orders */

async function vendorAccount(profile = {}) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  await SellerProfile.updateOne(
    { _id: seller._id },
    { $set: { gstNumber: GSTIN, panNumber: PAN, businessEmail: 'shop@acme.example', businessPhone: '+91 90000 00000', ...profile } },
  );
  return { ...account, seller };
}

async function adminToken() {
  const admin = await registerAndLogin();
  await User.updateOne({ _id: admin.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: admin.email, password: admin.password });
  return login.body.data.accessToken;
}

async function retailProduct(seller) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig() });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne({ _id: inventory._id }, { $set: { 'buckets.ALL.onHand': 100, 'buckets.ALL.available': 100 } });
  return product;
}

async function shippedOrder(product) {
  const customer = await registerAndLogin();
  const address = await authed(customer.token).post('/api/v1/customer/addresses').send(addressInput());
  await authed(customer.token).post('/api/v1/customer/cart/items').send({ productId: String(product._id), quantity: 1 });
  const placed = await authed(customer.token)
    .post('/api/v1/customer/orders')
    .send({ shippingAddressId: address.body.data.address.id });
  const orderId = placed.body.data.order.id;
  const initiated = await authed(customer.token).post('/api/v1/customer/payments').send({ orderId, method: 'UPI' });
  const payment = await Payment.findById(initiated.body.data.payment.paymentId);
  await authed(customer.token)
    .post(`/api/v1/customer/payments/${payment._id}/verify`)
    .send({
      providerPayload: {
        outcome: PROVIDER_OUTCOME.PAID,
        signature: signResult({
          providerPaymentId: payment.providerPaymentId,
          amount: payment.amount,
          currency: payment.currency,
          outcome: PROVIDER_OUTCOME.PAID,
        }),
      },
    });
  await Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.SHIPPED, 'fulfillment.shippedAt': new Date() } });
  return { customer, orderId };
}

/** Issue (or fetch) this order's invoice the way a customer would, and return the stored document. */
async function invoiceFor({ customer, orderId }) {
  const res = await authed(customer.token).get(`/api/v1/customer/orders/${orderId}/invoices`);
  expect(res.status).toBe(200);
  return Invoice.findById(res.body.data.invoices[0].id).lean();
}

const putImage = (token, kind, buffer, { name = 'art.png', type = 'image/png' } = {}) =>
  authed(token).put(`${BILLING}/${kind}`).attach('file', buffer, { filename: name, contentType: type });

/* ========================================================================== */

describe('who may read and write billing details', () => {
  it('nobody signed out', async () => {
    expect((await api().get(BILLING)).status).toBe(401);
    expect((await api().put(BILLING).send(DETAILS)).status).toBe(401);
    expect((await api().put(`${BILLING}/logo`)).status).toBe(401);
    expect((await api().delete(`${BILLING}/signature`)).status).toBe(401);
  });

  it('a customer who is not a seller: refused, and nothing is created', async () => {
    const customer = await registerAndLogin();
    expect((await authed(customer.token).get(BILLING)).status).toBe(403);
    expect((await authed(customer.token).put(BILLING).send(DETAILS)).status).toBe(403);
    expect((await putImage(customer.token, 'logo', PNG)).status).toBe(403);
    expect(uploadAsset).not.toHaveBeenCalled();
  });

  it('a seller only ever reaches their own: no route takes a seller id, and one in the body is refused', async () => {
    const alice = await vendorAccount();
    const bob = await vendorAccount();

    const sneaky = await authed(alice.token).put(BILLING).send({ ...DETAILS, sellerId: String(bob.seller._id) });
    expect(sneaky.status).toBe(422);
    expect((await authed(alice.token).put(`${BILLING}/${bob.seller._id}`).send(DETAILS)).status).toBe(404);

    expect((await authed(alice.token).put(BILLING).send(DETAILS)).status).toBe(200);
    expect((await SellerProfile.findById(alice.seller._id)).billingDetails.legalBusinessName).toBe(DETAILS.legalBusinessName);
    expect((await SellerProfile.findById(bob.seller._id)).billingDetails).toBeNull();
    expect((await authed(bob.token).get(BILLING)).body.data.billingDetails).toBeNull();
  });

  it('a suspended seller may read them but not change them', async () => {
    const vendor = await vendorAccount();
    await authed(vendor.token).put(BILLING).send(DETAILS);
    await SellerProfile.updateOne({ _id: vendor.seller._id }, { $set: { status: SELLER_STATUS.SUSPENDED } });

    expect((await authed(vendor.token).get(BILLING)).status).toBe(200);
    expect((await authed(vendor.token).put(BILLING).send({ ...DETAILS, legalBusinessName: 'Changed' })).status).toBe(403);
    expect((await putImage(vendor.token, 'logo', PNG)).status).toBe(403);
    expect((await authed(vendor.token).delete(`${BILLING}/logo`)).status).toBe(403);
    expect(uploadAsset).not.toHaveBeenCalled();
    expect((await SellerProfile.findById(vendor.seller._id)).billingDetails.legalBusinessName).toBe(DETAILS.legalBusinessName);
  });

  it('a seller still being reviewed may fill them in, as they may their profile', async () => {
    const vendor = await vendorAccount({ status: SELLER_STATUS.PENDING });
    expect((await authed(vendor.token).put(BILLING).send(DETAILS)).status).toBe(200);
  });
});

describe('saving the details', () => {
  it('starts empty, saves every field, and shows GSTIN and PAN from the registration, read-only', async () => {
    const vendor = await vendorAccount();
    const empty = await authed(vendor.token).get(BILLING);
    expect(empty.body.data).toMatchObject({
      billingDetails: null,
      complete: false,
      registration: { gstNumber: GSTIN, panNumber: PAN },
    });

    const saved = await authed(vendor.token).put(BILLING).send(DETAILS);
    expect(saved.status).toBe(200);
    expect(saved.body.data.complete).toBe(true);
    expect(saved.body.data.billingDetails).toMatchObject({
      legalBusinessName: DETAILS.legalBusinessName,
      address: { ...DETAILS.address, country: 'India' },
      invoiceEmail: DETAILS.invoiceEmail,
      // Stored as the 10-digit number (fieldRules.js strips +91 and spaces).
      invoicePhone: SAVED_PHONE,
      authorizedSignatoryName: DETAILS.authorizedSignatoryName,
      logo: null,
      signature: null,
    });
    expect((await authed(vendor.token).get(BILLING)).body.data.billingDetails.legalBusinessName).toBe(DETAILS.legalBusinessName);
  });

  it('refuses GSTIN and PAN by name — they change only through the registration — and changes neither', async () => {
    const vendor = await vendorAccount();
    for (const field of ['gstNumber', 'panNumber', 'gstin']) {
      const res = await authed(vendor.token).put(BILLING).send({ ...DETAILS, [field]: field === 'panNumber' ? 'ZZZZZ9999Z' : '29ZZZZZ9999Z1Z5' });
      expect(res.status).toBe(422);
      expect(res.body.errors.find((error) => error.field === `body.${field}`)?.message).toMatch(/registration/i);
    }
    const profile = await SellerProfile.findById(vendor.seller._id);
    expect(profile.gstNumber).toBe(GSTIN);
    expect(profile.panNumber).toBe(PAN);
    expect(profile.billingDetails).toBeNull();
  });

  it('requires every invoice field, names each one that is missing, and checks the pincode', async () => {
    const vendor = await vendorAccount();
    const empty = await authed(vendor.token).put(BILLING).send({});
    expect(empty.status).toBe(422);
    const fields = empty.body.errors.map((error) => error.field);
    expect(fields).toEqual(expect.arrayContaining(['body.legalBusinessName', 'body.address', 'body.invoiceEmail', 'body.invoicePhone']));

    const partial = await authed(vendor.token).put(BILLING).send({ ...DETAILS, address: { city: 'Pune' } });
    expect(partial.body.errors.map((error) => error.field)).toEqual(
      expect.arrayContaining(['body.address.line1', 'body.address.state', 'body.address.pincode']),
    );

    const pincode = await authed(vendor.token).put(BILLING).send({ ...DETAILS, address: { ...DETAILS.address, pincode: '4110' } });
    expect(pincode.body.errors.find((error) => error.field === 'body.address.pincode')?.message).toMatch(/6-digit/);

    const contact = await authed(vendor.token).put(BILLING).send({ ...DETAILS, invoiceEmail: 'nope', invoicePhone: '12' });
    expect(contact.body.errors.map((error) => error.field)).toEqual(expect.arrayContaining(['body.invoiceEmail', 'body.invoicePhone']));

    expect((await SellerProfile.findById(vendor.seller._id)).billingDetails).toBeNull();
  });

  it('leaves the onboarding registration exactly as it was', async () => {
    const vendor = await vendorAccount();
    const before = (await SellerProfile.findById(vendor.seller._id)).toObject();
    await authed(vendor.token).put(BILLING).send(DETAILS);
    const after = (await SellerProfile.findById(vendor.seller._id)).toObject();
    for (const field of ['businessName', 'businessEmail', 'businessPhone', 'gstNumber', 'panNumber', 'address', 'status']) {
      expect(after[field]).toEqual(before[field]);
    }
  });

  it('records each change in the audit log, with no PAN anywhere in it', async () => {
    const vendor = await vendorAccount();
    await authed(vendor.token).put(BILLING).send(DETAILS);
    await authed(vendor.token).put(BILLING).send({ ...DETAILS, invoiceEmail: 'accounts@acme.example' });

    const entries = await AuditLog.find({ action: AUDIT_ACTIONS.SELLER_BILLING_UPDATED, resourceId: vendor.seller._id })
      .sort({ createdAt: 1 })
      .lean();
    expect(entries).toHaveLength(2);
    expect(entries[1].before.invoiceEmail).toBe(DETAILS.invoiceEmail);
    expect(entries[1].after.invoiceEmail).toBe('accounts@acme.example');
    expect(JSON.stringify(entries)).not.toContain(PAN);
  });
});

describe('the logo and the signature', () => {
  it('a logo goes to the public seller folder and is shown by its URL', async () => {
    const vendor = await vendorAccount();
    const res = await putImage(vendor.token, 'logo', PNG);

    expect(res.status).toBe(200);
    expect(uploadAsset).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({ folder: FOLDERS.SELLER_PUBLIC, visibility: VISIBILITY.PUBLIC }));
    expect(res.body.data.billingDetails.logo).toMatchObject({ url: expect.stringContaining('https://cdn.test/'), width: 300, height: 100 });
    expect((await AuditLog.countDocuments({ action: AUDIT_ACTIONS.SELLER_BILLING_LOGO_CHANGED, resourceId: vendor.seller._id }))).toBe(1);
  });

  it('a signature is private: never a stored URL, never its storage id, only a short-lived preview', async () => {
    const vendor = await vendorAccount();
    const res = await putImage(vendor.token, 'signature', JPEG, { name: 'sign.jpg', type: 'image/jpeg' });

    expect(res.status).toBe(200);
    expect(uploadAsset).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({ folder: FOLDERS.SELLER_SIGNATURES }));
    const stored = (await SellerProfile.findById(vendor.seller._id)).billingDetails.signature;
    expect(stored.url).toBeNull();
    expect(res.body.data.billingDetails.signature).toMatchObject({ present: true, previewExpiresInSeconds: 300 });
    expect(res.body.data.billingDetails.signature.previewUrl).toMatch(/^https:\/\/signed\.test\/.*expires=300$/);
    for (const body of [res.body, (await authed(vendor.token).get(BILLING)).body]) {
      expect(JSON.stringify(body.data.billingDetails.signature)).not.toContain('publicId');
      expect(JSON.stringify(body)).not.toContain(`"${stored.publicId}"`);
    }
    const audit = await AuditLog.findOne({ action: AUDIT_ACTIONS.SELLER_BILLING_SIGNATURE_CHANGED, resourceId: vendor.seller._id }).lean();
    expect(audit.after.signatoryImageId).toBe(stored.publicId);
  });

  it('only PNG or JPEG, checked by the bytes, within each image’s own size limit — and nothing is uploaded otherwise', async () => {
    const vendor = await vendorAccount();

    const webp = await putImage(vendor.token, 'logo', WEBP, { name: 'art.webp', type: 'image/webp' });
    expect(webp.status).toBe(400);
    expect(webp.body.message).toMatch(/PNG or JPEG/);

    const disguised = await putImage(vendor.token, 'logo', NOT_AN_IMAGE);
    expect(disguised.status).toBe(400);
    const truncated = await putImage(vendor.token, 'logo', TRUNCATED_PNG);
    expect(truncated.status).toBe(400);
    expect(truncated.body.message).toMatch(/complete PNG or JPEG/);
    const giant = await putImage(vendor.token, 'signature', makePng(4001, 1));
    expect(giant.status).toBe(400);
    const mislabelled = await putImage(vendor.token, 'signature', JPEG, { name: 'sign.png', type: 'image/png' });
    expect(mislabelled.status).toBe(400);

    const bigLogo = await putImage(vendor.token, 'logo', oversized(2 * 1024 * 1024));
    expect(bigLogo.status).toBe(400);
    expect(bigLogo.body.message).toMatch(/2 MB/);
    const bigSignature = await putImage(vendor.token, 'signature', oversized(1024 * 1024));
    expect(bigSignature.status).toBe(400);
    expect(bigSignature.body.message).toMatch(/1 MB/);

    const none = await authed(vendor.token).put(`${BILLING}/logo`);
    expect(none.status).toBe(422);

    expect(uploadAsset).not.toHaveBeenCalled();
  });

  it('an upload that cannot be saved onto the profile is removed again', async () => {
    const vendor = await vendorAccount();
    const save = vi.spyOn(SellerProfile.prototype, 'save').mockRejectedValueOnce(new Error('write refused'));
    try {
      const res = await putImage(vendor.token, 'logo', PNG);
      expect(res.status).toBe(500);
    } finally {
      save.mockRestore();
    }
    const uploaded = await uploadAsset.mock.results[0].value;
    expect(deleteAsset).toHaveBeenCalledWith(uploaded.publicId, expect.objectContaining({ resourceType: 'image' }));
    expect((await SellerProfile.findById(vendor.seller._id)).billingDetails).toBeNull();
  });

  it('a replaced or removed image no invoice uses is deleted — but one an invoice uses is kept', async () => {
    const vendor = await vendorAccount();
    await authed(vendor.token).put(BILLING).send(DETAILS);

    // Unused: replacing it deletes the old file, from its own folder only.
    const first = (await putImage(vendor.token, 'logo', PNG)) && (await SellerProfile.findById(vendor.seller._id)).billingDetails.logo.publicId;
    await putImage(vendor.token, 'logo', PNG);
    expect(deleteAsset).toHaveBeenCalledWith(first, expect.objectContaining({ resourceType: 'image' }));

    // Used by an issued invoice: replacing and removing both keep it.
    await putImage(vendor.token, 'signature', PNG);
    const inUseLogo = (await SellerProfile.findById(vendor.seller._id)).billingDetails.logo.publicId;
    const inUseSignature = (await SellerProfile.findById(vendor.seller._id)).billingDetails.signature.publicId;
    const invoice = await invoiceFor(await shippedOrder(await retailProduct(vendor.seller)));
    expect(invoice.sellerSnapshot.logo.publicId).toBe(inUseLogo);
    expect(invoice.sellerSnapshot.signature.publicId).toBe(inUseSignature);

    deleteAsset.mockClear();
    await putImage(vendor.token, 'logo', PNG);
    await authed(vendor.token).delete(`${BILLING}/signature`);
    expect(deleteAsset).not.toHaveBeenCalled();
    expect((await SellerProfile.findById(vendor.seller._id)).billingDetails.signature).toBeNull();
  });
});

describe('an image changed while an invoice is being issued', () => {
  it('the invoice never ends up using a file that was deleted', async () => {
    const vendor = await vendorAccount();
    await authed(vendor.token).put(BILLING).send(DETAILS);
    await putImage(vendor.token, 'logo', PNG);
    const oldLogo = (await SellerProfile.findById(vendor.seller._id)).billingDetails.logo.publicId;
    const order = await Order.findById((await shippedOrder(await retailProduct(vendor.seller))).orderId);

    // Tests build indexes on first use (production builds them only by migration). An index
    // build waits for an open transaction and everything after it queues behind the build, so
    // build them now, before a transaction is held open on purpose.
    await Promise.all([Invoice, InvoiceCounter, SellerProfile, AuditLog].map((Model) => Model.init()));
    await Promise.all([Invoice, InvoiceCounter, SellerProfile, AuditLog].map((Model) => Model.createIndexes()));

    /*
     * Hold the issuing transaction after it has read the seller — the OLD logo —
     * and before it commits; replace the logo in that moment, exactly as a seller
     * could; then let the transaction finish.
     */
    let reached;
    const atGate = new Promise((resolve) => {
      reached = resolve;
    });
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const original = InvoiceCounter.findOneAndUpdate.bind(InvoiceCounter);
    let held = false;
    const hold = vi.spyOn(InvoiceCounter, 'findOneAndUpdate').mockImplementation(async (...args) => {
      if (!held) {
        held = true;
        reached();
        await gate;
      }
      return original(...args);
    });

    try {
      const issuing = issueForSeller(order, vendor.seller._id);
      await atGate;

      deleteAsset.mockClear();
      const replaced = await putImage(vendor.token, 'logo', PNG);
      expect(replaced.status).toBe(200);
      // Nothing had committed an invoice yet, so the old logo looked unused and was deleted.
      expect(deleteAsset.mock.calls.map(([publicId]) => publicId)).toContain(oldLogo);

      release();
      const invoice = await issuing;

      // The transaction collided with the change and was retried: it copied the NEW logo.
      const used = invoice.sellerSnapshot.logo.publicId;
      expect(used).not.toBe(oldLogo);
      expect(used).toBe((await SellerProfile.findById(vendor.seller._id)).billingDetails.logo.publicId);
      expect(deleteAsset.mock.calls.map(([publicId]) => publicId)).not.toContain(used);
    } finally {
      hold.mockRestore();
    }
  });

  it('the write that makes it safe moves no timestamp and is never shown', async () => {
    const vendor = await vendorAccount();
    await authed(vendor.token).put(BILLING).send(DETAILS);
    await putImage(vendor.token, 'logo', PNG);
    const before = await SellerProfile.findById(vendor.seller._id).lean();

    await invoiceFor(await shippedOrder(await retailProduct(vendor.seller)));

    const after = await SellerProfile.findById(vendor.seller._id).lean();
    expect(after.billingDetails.invoiceImageUses).toBe((before.billingDetails.invoiceImageUses ?? 0) + 1);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(after.billingDetails.updatedAt).toEqual(before.billingDetails.updatedAt);
    expect(JSON.stringify((await authed(vendor.token).get(BILLING)).body)).not.toContain('invoiceImageUses');
  });
});

describe('invoices take a copy at issue', () => {
  it('a new invoice uses the billing details — and the registered GSTIN, never PAN', async () => {
    const vendor = await vendorAccount();
    await authed(vendor.token).put(BILLING).send(DETAILS);
    await putImage(vendor.token, 'logo', PNG);

    const invoice = await invoiceFor(await shippedOrder(await retailProduct(vendor.seller)));
    expect(invoice.sellerSnapshot).toMatchObject({
      businessName: vendor.seller.businessName,
      legalBusinessName: DETAILS.legalBusinessName,
      gstNumber: GSTIN,
      businessEmail: DETAILS.invoiceEmail,
      businessPhone: SAVED_PHONE,
      signatoryName: DETAILS.authorizedSignatoryName,
      address: { line1: '12 MG Road', city: 'Pune', state: 'Maharashtra', pincode: '411001' },
    });
    expect(invoice.sellerSnapshot.logo.publicId).toMatch(/sellers\/public\//);
    // The GSTIN contains the PAN by design; the PAN itself is never copied.
    expect(invoice.sellerSnapshot).not.toHaveProperty('panNumber');
    expect(JSON.stringify(invoice).replaceAll(GSTIN, '')).not.toContain(PAN);
  });

  it('an edit afterwards never changes an issued invoice; the next invoice has the new details', async () => {
    const vendor = await vendorAccount();
    await authed(vendor.token).put(BILLING).send(DETAILS);
    const product = await retailProduct(vendor.seller);
    const firstOrder = await shippedOrder(product);
    const first = await invoiceFor(firstOrder);

    await authed(vendor.token).put(BILLING).send({ ...DETAILS, legalBusinessName: 'Acme Renamed LLP', invoiceEmail: 'new@acme.example' });

    const again = await invoiceFor(firstOrder);
    expect(again.sellerSnapshot).toEqual(first.sellerSnapshot);
    expect(again.invoiceNumber).toBe(first.invoiceNumber);

    const next = await invoiceFor(await shippedOrder(product));
    expect(next.sellerSnapshot.legalBusinessName).toBe('Acme Renamed LLP');
    expect(next.sellerSnapshot.businessEmail).toBe('new@acme.example');
  });

  it('a seller without billing details gets the invoice they always did', async () => {
    const vendor = await vendorAccount();
    const invoice = await invoiceFor(await shippedOrder(await retailProduct(vendor.seller)));
    expect(invoice.sellerSnapshot).toMatchObject({
      businessName: vendor.seller.businessName,
      gstNumber: GSTIN,
      businessEmail: 'shop@acme.example',
      businessPhone: '+91 90000 00000',
      legalBusinessName: null,
      logo: null,
      signatoryName: null,
      signature: null,
    });
  });

  it('the PDF still renders when the invoice’s images cannot be fetched', async () => {
    const vendor = await vendorAccount();
    await authed(vendor.token).put(BILLING).send(DETAILS);
    await putImage(vendor.token, 'logo', PNG);
    await putImage(vendor.token, 'signature', PNG);
    const order = await shippedOrder(await retailProduct(vendor.seller));
    const invoice = await invoiceFor(order);

    // This suite has no media storage, so neither image can be loaded.
    const pdf = await authed(order.customer.token)
      .get(`/api/v1/customer/orders/${order.orderId}/invoices/${invoice._id}/pdf`)
      .buffer(true)
      .parse((res, done) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(pdf.status).toBe(200);
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
  });
});

describe('the invoice PDF and its images', () => {
  const invoice = {
    invoiceNumber: 'INV/26-27/000001',
    orderNumber: 'ORD-1',
    issuedAt: new Date('2026-10-01T06:00:00Z'),
    orderPlacedAt: new Date('2026-09-30T06:00:00Z'),
    sellerSnapshot: {
      businessName: 'Acme',
      legalBusinessName: 'Acme Tools Private Limited',
      gstNumber: GSTIN,
      address: { line1: '12 MG Road', city: 'Pune', state: 'Maharashtra', pincode: '411001' },
      signatoryName: 'Riya Sharma',
      logo: { publicId: 'x' },
      signature: { publicId: 'y' },
    },
    billTo: { name: 'A Buyer', line1: '1 Lane', city: 'Mumbai' },
    shipTo: { name: 'A Buyer', line1: '1 Lane', city: 'Mumbai' },
    lines: [{ name: 'Drill', sku: 'D1', quantity: 1, unitPrice: 100000, lineSubtotal: 100000, taxRate: 1800, taxAmount: 18000, lineTotal: 118000 }],
    totals: { subtotal: 100000, taxTotal: 18000, deliveryTotal: 0, discountTotal: 0, grandTotal: 118000 },
    sharedOrder: false,
    currency: 'INR',
  };
  /** Images drawn: image objects, less the transparency masks a PNG with alpha brings with it. */
  const images = (pdf) => {
    const text = pdf.toString('latin1');
    return (text.match(/\/Subtype \/Image/g) ?? []).length - (text.match(/\/SMask \d+ 0 R/g) ?? []).length;
  };

  it('draws the logo and the signature when it has them, the same way every time', async () => {
    const one = await renderInvoicePdf(invoice, { images: { logo: PNG, signature: PNG } });
    const two = await renderInvoicePdf(invoice, { images: { logo: PNG, signature: PNG } });
    expect(images(one)).toBe(2);
    expect(images(two)).toBe(2);
    // pdfkit prepares a transparent PNG asynchronously, so with two of them the PDF's internal
    // object numbering can differ between renders; the content and its size do not.
    expect(two.length).toBe(one.length);
    // Without transparency, the document is byte for byte the same.
    const jpegOnce = await renderInvoicePdf(invoice, { images: { logo: JPEG, signature: JPEG } });
    const jpegTwice = await renderInvoicePdf(invoice, { images: { logo: JPEG, signature: JPEG } });
    expect(jpegOnce.equals(jpegTwice)).toBe(true);
  });

  it('leaves out an image it cannot draw, and never fails the invoice', async () => {
    const pdf = await renderInvoicePdf(invoice, { images: { logo: NOT_AN_IMAGE, signature: Buffer.from([0x89, 0x50]) } });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(images(pdf)).toBe(0);
    expect(images(await renderInvoicePdf(invoice))).toBe(0);
  });

  it('a malformed PNG is never handed to the PDF library, so it cannot stall the render', async () => {
    const started = Date.now();
    const pdf = await renderInvoicePdf(invoice, { images: { logo: TRUNCATED_PNG, signature: TRUNCATED_PNG } });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(images(pdf)).toBe(0);
  });

  it('a JPEG is drawn as well as a PNG', async () => {
    expect(images(await renderInvoicePdf(invoice, { images: { logo: JPEG } }))).toBe(1);
  });

  it('never prints PAN', async () => {
    const pdf = await renderInvoicePdf({ ...invoice, sellerSnapshot: { ...invoice.sellerSnapshot, panNumber: PAN } });
    expect(pdf.toString('latin1')).not.toContain(PAN);
  });

  it('fetching an image: a refusal, an error, a slow answer, a wrong type or too many bytes all give nothing', async () => {
    const answer = (body, { ok = true, length } = {}) => async () => ({
      ok,
      headers: { get: (name) => (name === 'content-length' && length !== undefined ? String(length) : null) },
      arrayBuffer: async () => body,
    });
    const options = { kind: 'logo', maxBytes: 1024 };

    expect(await fetchInvoiceImage('https://x.test/a', { ...options, fetchImpl: answer(PNG) })).toEqual(PNG);
    expect(await fetchInvoiceImage('https://x.test/a', { ...options, fetchImpl: answer(PNG, { ok: false }) })).toBeNull();
    expect(await fetchInvoiceImage('https://x.test/a', { ...options, fetchImpl: async () => { throw new Error('offline'); } })).toBeNull();
    expect(await fetchInvoiceImage('https://x.test/a', { ...options, fetchImpl: answer(WEBP) })).toBeNull();
    expect(await fetchInvoiceImage('https://x.test/a', { ...options, fetchImpl: answer(TRUNCATED_PNG) })).toBeNull();
    expect(await fetchInvoiceImage('https://x.test/a', { ...options, fetchImpl: answer(PNG, { length: 5000 }) })).toBeNull();
    expect(await fetchInvoiceImage('https://x.test/a', { ...options, fetchImpl: answer(oversized(2048)) })).toBeNull();
    const slow = (_url, { signal }) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    expect(await fetchInvoiceImage('https://x.test/a', { ...options, fetchImpl: slow, timeoutMs: 20 })).toBeNull();
    expect(await fetchInvoiceImage(null, options)).toBeNull();
  });
});

describe('an administrator’s read-only view', () => {
  it('shows the details with PAN masked and the signature only as a short-lived preview', async () => {
    const vendor = await vendorAccount();
    await authed(vendor.token).put(BILLING).send(DETAILS);
    await putImage(vendor.token, 'signature', PNG);
    const token = await adminToken();

    const res = await authed(token).get(`/api/v1/admin/sellers/${vendor.seller._id}/billing`);
    expect(res.status).toBe(200);
    expect(res.body.data.billingDetails.legalBusinessName).toBe(DETAILS.legalBusinessName);
    expect(res.body.data.registration.gstNumber).toBe(GSTIN);
    expect(res.body.data.registration.panNumber).toBe('XXXXXX939F');
    // Outside the GSTIN (which contains it by design), the PAN appears nowhere.
    expect(JSON.stringify(res.body).replaceAll(GSTIN, '')).not.toContain(PAN);
    expect(res.body.data.billingDetails.signature).toMatchObject({ present: true, previewExpiresInSeconds: 300 });
    expect(JSON.stringify(res.body.data.billingDetails.signature)).not.toContain('publicId');
  });

  it('cannot edit anything, and needs the seller-reading permission', async () => {
    const vendor = await vendorAccount();
    const token = await adminToken();
    const path = `/api/v1/admin/sellers/${vendor.seller._id}/billing`;
    expect((await authed(token).put(path).send(DETAILS)).status).toBe(404);
    expect((await authed(token).patch(path).send(DETAILS)).status).toBe(404);

    const customer = await registerAndLogin();
    expect((await authed(customer.token).get(path)).status).toBe(403);
    expect((await authed(vendor.token).get(path)).status).toBe(403);
    expect((await api().get(path)).status).toBe(401);
    expect((await authed(token).get('/api/v1/admin/sellers/0123456789abcdef01234567/billing')).status).toBe(404);
  });
});

describe('never public', () => {
  it('a product’s public page carries none of the seller’s billing details', async () => {
    const vendor = await vendorAccount();
    await authed(vendor.token).put(BILLING).send(DETAILS);
    const product = await retailProduct(vendor.seller);

    const res = await api().get(`/api/v1/catalog/products/${product._id}`);
    expect(res.status).toBe(200);
    const body = JSON.stringify(res.body);
    for (const value of [DETAILS.legalBusinessName, DETAILS.invoiceEmail, DETAILS.invoicePhone, SAVED_PHONE, 'billingDetails', PAN]) {
      expect(body).not.toContain(value);
    }
  });
});
