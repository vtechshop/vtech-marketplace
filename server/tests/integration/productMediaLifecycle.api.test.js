import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The storage PROVIDER is replaced, and nothing else — as in
 * `sellerDocuments.api.test.js`. Authentication, the seller context, the
 * permission, the type filter, the content check, validation, the controller,
 * the service and the database write all run for real.
 */
vi.mock('../../src/config/storage.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, uploadAsset: vi.fn(), deleteAsset: vi.fn() };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { makeProduct } = await import('../helpers/factories.js');
const { uploadAsset, deleteAsset, FOLDERS, VISIBILITY } = await import('../../src/config/storage.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Product } = await import('../../src/models/Product.js');
const { default: SellerProfile } = await import('../../src/models/SellerProfile.js');
const { default: AuditLog, AUDIT_ACTIONS } = await import('../../src/models/AuditLog.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { SELLER_STATUS, PRODUCT_STATUS, CHANNELS } = await import('../../src/constants/status.js');

/**
 * ==========================================================================
 *  A PRODUCT'S IMAGES ARE PART OF WHAT WAS REVIEWED
 * ==========================================================================
 *
 * Every other seller edit passes two checks in `product.service.js`: it is
 * refused while the product is under review or archived, and a live product
 * that is edited goes back to DRAFT to be reviewed again. The image endpoints
 * passed neither. A seller could pass review with one picture and swap in
 * another afterwards, on a listing that stayed live, or change the images of a
 * product a reviewer was looking at.
 *
 * Images now follow the SAME rule — no status of their own, no separate
 * workflow. And a refused upload stores nothing.
 */

const VENDOR = '/api/v1/vendor/products';

/** A 1×1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const EXISTING = { url: 'https://cdn.test/original.jpg', publicId: 'marketplace/products/original', kind: 'IMAGE' };

beforeEach(() => {
  uploadAsset.mockReset();
  deleteAsset.mockReset();
  uploadAsset.mockImplementation(async (buffer, options) => ({
    publicId: `marketplace/${options.folder}/new-${Math.round(performance.now() * 1000)}`,
    visibility: VISIBILITY.PUBLIC,
    url: 'https://cdn.test/new.png',
    resourceType: 'image',
    bytes: buffer.length,
    uploadedAt: new Date(),
  }));
  deleteAsset.mockResolvedValue({ result: 'ok' });
});

async function approvedSeller() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.VENDOR } });
  const seller = await SellerProfile.create({
    user: session.user.id,
    businessName: `Media Seller ${Math.round(performance.now() * 1000)}`,
    sellerType: 'WHOLESALER',
    status: SELLER_STATUS.APPROVED,
    sellingChannels: [CHANNELS.B2C, CHANNELS.B2B],
  });
  return { ...session, seller };
}

const productIn = (seller, status) =>
  makeProduct({
    seller,
    status,
    publishedAt: status === PRODUCT_STATUS.PUBLISHED ? new Date() : null,
    media: [EXISTING],
  });

const upload = (token, productId) =>
  authed(token).post(`${VENDOR}/${productId}/media`).attach('file', PNG, { filename: 'photo.png', contentType: 'image/png' });

const remove = (token, productId, publicId = EXISTING.publicId) =>
  authed(token).delete(`${VENDOR}/${productId}/media`).query({ publicId });

const mediaIds = async (productId) => (await Product.findById(productId)).media.map((asset) => asset.publicId);
const statusOf = async (productId) => (await Product.findById(productId)).status;

/* -------------------------------------------------------------------------- *
 * Where editing is open
 * -------------------------------------------------------------------------- */

describe('a product that may be edited', () => {
  for (const status of [PRODUCT_STATUS.DRAFT, PRODUCT_STATUS.REJECTED]) {
    it(`${status}: an image can be added, and the status does not move`, async () => {
      const { token, seller } = await approvedSeller();
      const product = await productIn(seller, status);

      const res = await upload(token, product.id);

      expect(res.status).toBe(201);
      expect(uploadAsset).toHaveBeenCalledTimes(1);
      // Public delivery, the product folder, as an image — as it always was.
      expect(uploadAsset.mock.calls[0][1]).toMatchObject({
        folder: FOLDERS.PRODUCT_MEDIA,
        visibility: VISIBILITY.PUBLIC,
        resourceType: 'image',
      });
      const stored = await uploadAsset.mock.results[0].value;
      expect(await mediaIds(product.id)).toEqual([EXISTING.publicId, stored.publicId]);
      expect(res.body.data.product.status).toBe(status);
      expect(await statusOf(product.id)).toBe(status);
      expect(deleteAsset).not.toHaveBeenCalled();
    });

    it(`${status}: an image can be removed, and the status does not move`, async () => {
      const { token, seller } = await approvedSeller();
      const product = await productIn(seller, status);

      const res = await remove(token, product.id);

      expect(res.status).toBe(200);
      expect(await mediaIds(product.id)).toEqual([]);
      expect(await statusOf(product.id)).toBe(status);
      // The stored asset goes only after the reference has.
      expect(deleteAsset).toHaveBeenCalledTimes(1);
      expect(deleteAsset.mock.calls[0][0]).toBe(EXISTING.publicId);
    });
  }

  it('records who added an image and who removed one', async () => {
    const { token, seller } = await approvedSeller();
    const product = await productIn(seller, PRODUCT_STATUS.DRAFT);

    expect((await upload(token, product.id)).status).toBe(201);
    expect((await remove(token, product.id)).status).toBe(200);

    const added = await AuditLog.findOne({ resourceId: product._id, action: AUDIT_ACTIONS.ATTACHMENT_UPLOADED });
    const removed = await AuditLog.findOne({ resourceId: product._id, action: AUDIT_ACTIONS.PRODUCT_UPDATED });
    expect(added).toBeTruthy();
    expect(removed).toBeTruthy();
    expect(String(removed.seller)).toBe(String(seller._id));
  });
});

/* -------------------------------------------------------------------------- *
 * A live product: the edit is taken, and it is reviewed again
 * -------------------------------------------------------------------------- */

describe('a product that is live', () => {
  for (const status of [PRODUCT_STATUS.PUBLISHED, PRODUCT_STATUS.APPROVED]) {
    it(`${status}: adding an image returns it to DRAFT, exactly as any other edit does`, async () => {
      const { token, seller } = await approvedSeller();
      const product = await productIn(seller, status);

      // The rule being matched: what an ordinary edit does to a twin of it.
      const twin = await productIn(seller, status);
      const edited = await authed(token).patch(`${VENDOR}/${twin.id}`).send({ shortDescription: 'Changed' });
      expect(edited.status).toBe(200);
      const rule = await Product.findById(twin.id);

      const res = await upload(token, product.id);

      expect(res.status).toBe(201);
      const after = await Product.findById(product.id);
      expect(after.status).toBe(rule.status);
      expect(after.status).toBe(PRODUCT_STATUS.DRAFT);
      expect(after.publishedAt).toBe(rule.publishedAt);
      expect(after.publishedAt).toBeNull();
      expect(res.body.data.product.status).toBe(PRODUCT_STATUS.DRAFT);
      expect(after.media).toHaveLength(2);
    });

    it(`${status}: removing an image returns it to DRAFT too`, async () => {
      const { token, seller } = await approvedSeller();
      const product = await productIn(seller, status);

      const res = await remove(token, product.id);

      expect(res.status).toBe(200);
      const after = await Product.findById(product.id);
      expect(after.status).toBe(PRODUCT_STATUS.DRAFT);
      expect(after.publishedAt).toBeNull();
      expect(after.media).toHaveLength(0);
    });
  }

  it('is no longer on the storefront once its image has changed', async () => {
    const { token, seller } = await approvedSeller();
    const product = await productIn(seller, PRODUCT_STATUS.PUBLISHED);

    expect((await upload(token, product.id)).status).toBe(201);

    const { default: productService } = await import('../../src/services/product.service.js');
    expect(productService.isSellable(await Product.findById(product.id))).toBe(false);
    // And it must be submitted again to come back.
    const log = await AuditLog.findOne({ resourceId: product._id, action: AUDIT_ACTIONS.ATTACHMENT_UPLOADED });
    expect(log.message).toMatch(/re-review/i);
  });
});

/* -------------------------------------------------------------------------- *
 * A suspended product: the seller's correction goes to DRAFT, never live
 * -------------------------------------------------------------------------- */

/**
 * The platform team can reinstate a SUSPENDED listing straight back to
 * PUBLISHED, so a changed image must never sit on it. An image change is a
 * correction like any edit: the product moves to DRAFT in the same write, and
 * must be submitted and reviewed again.
 */
describe('a product that is suspended', () => {
  it('adding an image returns it to DRAFT, as an ordinary edit does, and the change is audited as a correction', async () => {
    const { token, seller } = await approvedSeller();
    const product = await productIn(seller, PRODUCT_STATUS.SUSPENDED);

    const twin = await productIn(seller, PRODUCT_STATUS.SUSPENDED);
    expect((await authed(token).patch(`${VENDOR}/${twin.id}`).send({ shortDescription: 'Changed' })).status).toBe(200);
    expect(await statusOf(twin.id)).toBe(PRODUCT_STATUS.DRAFT);

    const res = await upload(token, product.id);

    expect(res.status).toBe(201);
    expect(res.body.data.product.status).toBe(PRODUCT_STATUS.DRAFT);
    const after = await Product.findById(product.id);
    expect(after.status).toBe(PRODUCT_STATUS.DRAFT);
    expect(after.publishedAt).toBeNull();
    expect(after.media).toHaveLength(2);
    const correction = await AuditLog.findOne({ resourceId: product._id, action: AUDIT_ACTIONS.PRODUCT_UPDATED, 'before.status': 'SUSPENDED' });
    expect(correction.after).toMatchObject({ status: 'DRAFT' });
  });

  it('removing an image returns it to DRAFT too', async () => {
    const { token, seller } = await approvedSeller();
    const product = await productIn(seller, PRODUCT_STATUS.SUSPENDED);

    const res = await remove(token, product.id);

    expect(res.status).toBe(200);
    expect(await statusOf(product.id)).toBe(PRODUCT_STATUS.DRAFT);
    expect(await mediaIds(product.id)).toEqual([]);
  });

  it('another seller can neither add to it nor remove from it, and it stays suspended', async () => {
    const owner = await approvedSeller();
    const other = await approvedSeller();
    const product = await productIn(owner.seller, PRODUCT_STATUS.SUSPENDED);

    expect((await upload(other.token, product.id)).status).toBe(404);
    expect((await remove(other.token, product.id)).status).toBe(404);
    expect(uploadAsset).not.toHaveBeenCalled();
    expect(await statusOf(product.id)).toBe(PRODUCT_STATUS.SUSPENDED);
    expect(await mediaIds(product.id)).toEqual([EXISTING.publicId]);
  });
});

/* -------------------------------------------------------------------------- *
 * Where editing is closed
 * -------------------------------------------------------------------------- */

describe('a product that may not be edited', () => {
  for (const status of [PRODUCT_STATUS.PENDING_REVIEW, PRODUCT_STATUS.ARCHIVED]) {
    it(`${status}: an upload is refused as an ordinary edit is, and nothing is stored`, async () => {
      const { token, seller } = await approvedSeller();
      const product = await productIn(seller, status);

      const edit = await authed(token).patch(`${VENDOR}/${product.id}`).send({ shortDescription: 'Changed' });
      const res = await upload(token, product.id);

      expect(res.status).toBe(400);
      expect(res.status).toBe(edit.status);
      expect(res.body.message).toBe(edit.body.message);
      // Refused before storage: no asset was made, so none is left behind.
      expect(uploadAsset).not.toHaveBeenCalled();
      expect(deleteAsset).not.toHaveBeenCalled();
      expect(await mediaIds(product.id)).toEqual([EXISTING.publicId]);
      expect(await statusOf(product.id)).toBe(status);
    });

    it(`${status}: a removal is refused, and the image and its asset stay`, async () => {
      const { token, seller } = await approvedSeller();
      const product = await productIn(seller, status);

      const res = await remove(token, product.id);

      expect(res.status).toBe(400);
      expect(deleteAsset).not.toHaveBeenCalled();
      expect(await mediaIds(product.id)).toEqual([EXISTING.publicId]);
      expect(await statusOf(product.id)).toBe(status);
    });
  }
});

/* -------------------------------------------------------------------------- *
 * Whose product it is
 * -------------------------------------------------------------------------- */

describe('somebody else’s product', () => {
  it('another seller can neither add to it nor remove from it, and learns nothing of it', async () => {
    const owner = await approvedSeller();
    const other = await approvedSeller();
    const product = await productIn(owner.seller, PRODUCT_STATUS.DRAFT);

    const added = await upload(other.token, product.id);
    const removed = await remove(other.token, product.id);

    expect(added.status).toBe(404);
    expect(removed.status).toBe(404);
    expect(uploadAsset).not.toHaveBeenCalled();
    expect(deleteAsset).not.toHaveBeenCalled();
    expect(await mediaIds(product.id)).toEqual([EXISTING.publicId]);
  });

  it('a live product is not sent back to DRAFT by a stranger’s attempt', async () => {
    const owner = await approvedSeller();
    const other = await approvedSeller();
    const product = await productIn(owner.seller, PRODUCT_STATUS.PUBLISHED);

    expect((await upload(other.token, product.id)).status).toBe(404);
    expect((await remove(other.token, product.id)).status).toBe(404);

    expect(await statusOf(product.id)).toBe(PRODUCT_STATUS.PUBLISHED);
  });

  it('an id that is not a product answers 404, with nothing stored', async () => {
    const { token } = await approvedSeller();

    expect((await upload(token, '507f1f77bcf86cd799439011')).status).toBe(404);
    expect(uploadAsset).not.toHaveBeenCalled();
  });
});

describe('an account that may not manage a catalogue', () => {
  it('nobody signed in: 401', async () => {
    const owner = await approvedSeller();
    const product = await productIn(owner.seller, PRODUCT_STATUS.DRAFT);

    const added = await api()
      .post(`${VENDOR}/${product.id}/media`)
      .attach('file', PNG, { filename: 'photo.png', contentType: 'image/png' });
    const removed = await api().delete(`${VENDOR}/${product.id}/media`).query({ publicId: EXISTING.publicId });

    expect(added.status).toBe(401);
    expect(removed.status).toBe(401);
    expect(uploadAsset).not.toHaveBeenCalled();
    expect(await mediaIds(product.id)).toEqual([EXISTING.publicId]);
  });

  it('a customer: refused, with nothing stored and nothing changed', async () => {
    const owner = await approvedSeller();
    const customer = await registerAndLogin();
    const product = await productIn(owner.seller, PRODUCT_STATUS.DRAFT);

    const added = await upload(customer.token, product.id);
    const removed = await remove(customer.token, product.id);

    expect([401, 403]).toContain(added.status);
    expect([401, 403]).toContain(removed.status);
    expect(uploadAsset).not.toHaveBeenCalled();
    expect(deleteAsset).not.toHaveBeenCalled();
    expect(await mediaIds(product.id)).toEqual([EXISTING.publicId]);
  });
});

/* -------------------------------------------------------------------------- *
 * Nothing is left behind
 * -------------------------------------------------------------------------- */

describe('an upload that cannot be attached', () => {
  it('the product was submitted while the image was uploading: refused, and the new asset is taken back', async () => {
    const { token, seller } = await approvedSeller();
    const product = await productIn(seller, PRODUCT_STATUS.DRAFT);

    // Storage succeeds — and meanwhile the product goes under review.
    uploadAsset.mockImplementationOnce(async () => {
      await Product.updateOne({ _id: product._id }, { $set: { status: PRODUCT_STATUS.PENDING_REVIEW } });
      return { publicId: 'marketplace/products/raced', url: 'https://cdn.test/raced.png', bytes: PNG.length };
    });

    const res = await upload(token, product.id);

    expect(res.status).toBe(400);
    expect(deleteAsset).toHaveBeenCalledTimes(1);
    expect(deleteAsset.mock.calls[0][0]).toBe('marketplace/products/raced');
    expect(await mediaIds(product.id)).toEqual([EXISTING.publicId]);
    expect(await statusOf(product.id)).toBe(PRODUCT_STATUS.PENDING_REVIEW);
  });

  it('storage itself failed: the error is returned and the product is untouched', async () => {
    const { token, seller } = await approvedSeller();
    const product = await productIn(seller, PRODUCT_STATUS.PUBLISHED);
    uploadAsset.mockRejectedValueOnce(Object.assign(new Error('storage down'), { statusCode: 502 }));

    const res = await upload(token, product.id);

    expect(res.status).toBeGreaterThanOrEqual(500);
    // Nothing was stored, so there is nothing to take back — and the listing stays live.
    expect(deleteAsset).not.toHaveBeenCalled();
    expect(await mediaIds(product.id)).toEqual([EXISTING.publicId]);
    expect(await statusOf(product.id)).toBe(PRODUCT_STATUS.PUBLISHED);
  });

  it('a cleanup that fails does not hide the real refusal', async () => {
    const { token, seller } = await approvedSeller();
    const product = await productIn(seller, PRODUCT_STATUS.DRAFT);
    uploadAsset.mockImplementationOnce(async () => {
      await Product.updateOne({ _id: product._id }, { $set: { status: PRODUCT_STATUS.ARCHIVED } });
      return { publicId: 'marketplace/products/raced', url: 'https://cdn.test/raced.png', bytes: PNG.length };
    });
    deleteAsset.mockRejectedValueOnce(new Error('storage down'));

    const res = await upload(token, product.id);

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/archived/i);
  });
});

describe('what was already checked about the file still is', () => {
  it('a file that is not an image is refused before storage, on an editable product', async () => {
    const { token, seller } = await approvedSeller();
    const product = await productIn(seller, PRODUCT_STATUS.DRAFT);

    const res = await authed(token)
      .post(`${VENDOR}/${product.id}/media`)
      .attach('file', Buffer.from('<script>alert(1)</script>'), { filename: 'photo.png', contentType: 'image/png' });

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(uploadAsset).not.toHaveBeenCalled();
    expect(await mediaIds(product.id)).toEqual([EXISTING.publicId]);
  });

  it('no file at all is refused', async () => {
    const { token, seller } = await approvedSeller();
    const product = await productIn(seller, PRODUCT_STATUS.DRAFT);

    const res = await authed(token).post(`${VENDOR}/${product.id}/media`).field('alt', 'x');

    expect(res.status).toBe(400);
    expect(uploadAsset).not.toHaveBeenCalled();
  });

  it('removing an image that is not on the product answers 404 and changes nothing', async () => {
    const { token, seller } = await approvedSeller();
    const product = await productIn(seller, PRODUCT_STATUS.PUBLISHED);

    const res = await remove(token, product.id, 'marketplace/products/not-there');

    expect(res.status).toBe(404);
    expect(deleteAsset).not.toHaveBeenCalled();
    expect(await mediaIds(product.id)).toEqual([EXISTING.publicId]);
    // Nothing changed, so nothing needs re-reviewing.
    expect(await statusOf(product.id)).toBe(PRODUCT_STATUS.PUBLISHED);
  });
});
