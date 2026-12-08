import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * ==========================================================================
 *  HOME BANNERS — managed by an administrator, read by both storefronts
 * ==========================================================================
 *
 * The storage provider is the only thing stood in for (as in
 * productMediaLifecycle.api.test.js): uploads return a public id in the banners
 * folder, deletions are recorded. Uploads still pass the real type-by-content
 * check, permissions are the real RBAC, and the storefront read uses the
 * catalogue's real visibility rule.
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
const { default: StorefrontBanner } = await import('../../src/models/StorefrontBanner.js');
const { default: AuditLog, AUDIT_ACTIONS } = await import('../../src/models/AuditLog.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { SELLER_STATUS, PRODUCT_STATUS, CHANNELS } = await import('../../src/constants/status.js');
const { default: sellerVisibility } = await import('../../src/services/sellerVisibility.service.js');

const ADMIN = '/api/v1/admin/banners';
const PUBLIC = '/api/v1/catalog/banners';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const NOT_AN_IMAGE = Buffer.from('this is plain text pretending to be a png');

let uploads = 0;
beforeEach(() => {
  uploads = 0;
  uploadAsset.mockReset();
  deleteAsset.mockReset();
  uploadAsset.mockImplementation(async (buffer, options) => {
    uploads += 1;
    return {
      publicId: `marketplace/${options.folder}/banner-${Date.now()}-${uploads}`,
      visibility: VISIBILITY.PUBLIC,
      url: `https://cdn.test/banner-${uploads}.png`,
      resourceType: 'image',
      format: 'png',
      width: 1500,
      height: 500,
      bytes: buffer.length,
      uploadedAt: new Date(),
    };
  });
  deleteAsset.mockResolvedValue({ result: 'ok' });
});

async function adminToken() {
  const admin = await registerAndLogin();
  await User.updateOne({ _id: admin.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: admin.email, password: admin.password });
  return login.body.data.accessToken;
}

async function visibleProduct({ sellerStatus = SELLER_STATUS.APPROVED, status = PRODUCT_STATUS.PUBLISHED } = {}) {
  const session = await registerAndLogin();
  const seller = await SellerProfile.create({
    user: session.user.id,
    businessName: `Banner Seller ${Date.now()}-${Math.random()}`,
    sellerType: 'MANUFACTURER',
    status: sellerStatus,
    sellingChannels: [CHANNELS.B2C],
  });
  return makeProduct({ seller, status, publishedAt: new Date(), channels: [CHANNELS.B2C] });
}

/** Create a banner through the real multipart route. */
function create(token, fields = {}, file = PNG) {
  let request = authed(token).post(ADMIN);
  const values = { name: 'Diwali sale', altText: 'Diwali sale — up to 40% off tools', ...fields };
  for (const [key, value] of Object.entries(values)) request = request.field(key, value === null ? '' : String(value));
  if (file) request = request.attach('file', file, { filename: 'banner.png', contentType: 'image/png' });
  return request;
}

const publicIds = async () => (await api().get(PUBLIC)).body.data.banners.map((banner) => banner.id);

/* ========================================================================== */

describe('an administrator manages banners', () => {
  it('creates a banner from an uploaded image, stored in the banners folder', async () => {
    const token = await adminToken();
    const product = await visibleProduct();

    const res = await create(token, { productId: String(product._id) });

    expect(res.status).toBe(201);
    const { banner } = res.body.data;
    expect(banner).toMatchObject({
      name: 'Diwali sale',
      altText: 'Diwali sale — up to 40% off tools',
      isActive: true,
      position: 0,
      status: 'LIVE',
      product: { id: String(product._id), visible: true },
      image: { url: 'https://cdn.test/banner-1.png', width: 1500, height: 500 },
    });
    expect(uploadAsset).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({
      folder: FOLDERS.STOREFRONT_BANNERS,
      visibility: VISIBILITY.PUBLIC,
    }));
    const audit = await AuditLog.findOne({ action: AUDIT_ACTIONS.STOREFRONT_BANNER_CREATED, resourceId: banner.id });
    expect(audit).not.toBeNull();
  });

  it('a new banner goes to the end of the list', async () => {
    const token = await adminToken();
    await create(token, { name: 'One' });
    const second = await create(token, { name: 'Two' });
    expect(second.body.data.banner.position).toBe(1);
  });

  it('requires an image, and refuses a file that is not really an image', async () => {
    const token = await adminToken();
    const missing = await create(token, {}, null);
    expect(missing.status).toBe(422);

    const fake = await authed(token)
      .post(ADMIN)
      .field('name', 'Fake')
      .field('altText', 'Fake')
      .attach('file', NOT_AN_IMAGE, { filename: 'banner.png', contentType: 'image/png' });
    expect(fake.status).toBe(400);
    expect(uploadAsset).not.toHaveBeenCalled();
    expect(await StorefrontBanner.countDocuments()).toBe(0);
  });

  it('refuses a product the storefront does not show — and removes the image it had stored', async () => {
    const token = await adminToken();
    const draft = await visibleProduct({ status: PRODUCT_STATUS.DRAFT });

    const res = await create(token, { productId: String(draft._id) });

    expect(res.status).toBe(422);
    expect(res.body.errors).toEqual([{ field: 'productId', message: 'PRODUCT_NOT_VISIBLE' }]);
    expect(await StorefrontBanner.countDocuments()).toBe(0);
    // The upload is rolled back: nothing is left behind in storage.
    expect(deleteAsset).toHaveBeenCalledTimes(1);
    expect(deleteAsset.mock.calls[0][0]).toMatch(/^marketplace\/storefront\/banners\//);
  });

  it('refuses a schedule that ends before it starts', async () => {
    const token = await adminToken();
    const res = await create(token, { startAt: '2026-12-10T00:00:00.000Z', endAt: '2026-12-01T00:00:00.000Z' });
    expect(res.status).toBe(422);
    expect(res.body.errors).toEqual([{ field: 'endAt', message: 'END_BEFORE_START' }]);
  });

  it('edits a banner, and logs what changed', async () => {
    const token = await adminToken();
    const { banner } = (await create(token)).body.data;
    const product = await visibleProduct();

    const res = await authed(token)
      .patch(`${ADMIN}/${banner.id}`)
      .send({ name: 'Diwali sale — week 2', productId: String(product._id) });

    expect(res.status).toBe(200);
    expect(res.body.data.banner.name).toBe('Diwali sale — week 2');
    expect(res.body.data.banner.product.id).toBe(String(product._id));
    const audit = await AuditLog.findOne({ action: AUDIT_ACTIONS.STOREFRONT_BANNER_UPDATED, resourceId: banner.id });
    expect(audit).not.toBeNull();
  });

  it('switches a banner off and on — the storefront follows', async () => {
    const token = await adminToken();
    const { banner } = (await create(token)).body.data;

    const off = await authed(token).patch(`${ADMIN}/${banner.id}/active`).send({ isActive: false });
    expect(off.body.data.banner.status).toBe('OFF');
    expect(await publicIds()).toEqual([]);

    await authed(token).patch(`${ADMIN}/${banner.id}/active`).send({ isActive: true });
    expect(await publicIds()).toEqual([banner.id]);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.STOREFRONT_BANNER_STATUS_CHANGED, resourceId: banner.id })).toBe(2);
  });

  it('replaces the image: the new one is saved first, then the old one is removed', async () => {
    const token = await adminToken();
    const { banner } = (await create(token)).body.data;
    const old = await StorefrontBanner.findById(banner.id);

    const res = await authed(token)
      .put(`${ADMIN}/${banner.id}/image`)
      .attach('file', PNG, { filename: 'new.png', contentType: 'image/png' });

    expect(res.status).toBe(200);
    expect(res.body.data.banner.image.url).toBe('https://cdn.test/banner-2.png');
    expect(deleteAsset).toHaveBeenCalledWith(old.image.publicId, expect.objectContaining({ visibility: VISIBILITY.PUBLIC }));
    expect(await AuditLog.findOne({ action: AUDIT_ACTIONS.STOREFRONT_BANNER_IMAGE_CHANGED, resourceId: banner.id })).not.toBeNull();
  });

  it('reorders every banner at once, and refuses an order that leaves one out', async () => {
    const token = await adminToken();
    const a = (await create(token, { name: 'A' })).body.data.banner;
    const b = (await create(token, { name: 'B' })).body.data.banner;
    const c = (await create(token, { name: 'C' })).body.data.banner;
    expect(await publicIds()).toEqual([a.id, b.id, c.id]);

    const res = await authed(token).put(`${ADMIN}/order`).send({ bannerIds: [c.id, a.id, b.id] });
    expect(res.status).toBe(200);
    expect(res.body.data.banners.map((banner) => banner.id)).toEqual([c.id, a.id, b.id]);
    expect(await publicIds()).toEqual([c.id, a.id, b.id]);

    const partial = await authed(token).put(`${ADMIN}/order`).send({ bannerIds: [a.id, b.id] });
    expect(partial.status).toBe(422);
    const twice = await authed(token).put(`${ADMIN}/order`).send({ bannerIds: [a.id, a.id, b.id] });
    expect(twice.status).toBe(422);
    expect(await publicIds()).toEqual([c.id, a.id, b.id]);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.STOREFRONT_BANNERS_REORDERED })).toBe(1);
  });

  it('deletes a banner and its own image — and never a product image', async () => {
    const token = await adminToken();
    const product = await visibleProduct();
    await Product.updateOne({ _id: product._id }, {
      $set: { media: [{ url: 'https://cdn.test/p.jpg', publicId: 'marketplace/products/p', kind: 'IMAGE', visibility: 'PUBLIC' }] },
    });
    const { banner } = (await create(token, { productId: String(product._id) })).body.data;
    const stored = await StorefrontBanner.findById(banner.id);

    const res = await authed(token).delete(`${ADMIN}/${banner.id}`);

    expect(res.status).toBe(200);
    expect(await StorefrontBanner.findById(banner.id)).toBeNull();
    expect(deleteAsset).toHaveBeenCalledTimes(1);
    expect(deleteAsset.mock.calls[0][0]).toBe(stored.image.publicId);
    expect((await Product.findById(product._id)).media).toHaveLength(1);
    expect(await AuditLog.findOne({ action: AUDIT_ACTIONS.STOREFRONT_BANNER_DELETED, resourceId: banner.id })).not.toBeNull();
    expect(await publicIds()).toEqual([]);
    expect((await authed(token).delete(`${ADMIN}/${banner.id}`)).status).toBe(404);
  });

  it('a banner whose image record is outside the banners folder never has that file deleted', async () => {
    const token = await adminToken();
    const { banner } = (await create(token)).body.data;
    await StorefrontBanner.updateOne({ _id: banner.id }, { $set: { 'image.publicId': 'marketplace/products/shared-photo' } });

    await authed(token).delete(`${ADMIN}/${banner.id}`);
    expect(deleteAsset).not.toHaveBeenCalled();
  });
});

describe('who may manage banners', () => {
  it('nobody signed out, and no non-administrator — for every route', async () => {
    const adminTokenValue = await adminToken();
    const { banner } = (await create(adminTokenValue)).body.data;
    const customer = await registerAndLogin();

    for (const [method, path] of [
      ['get', ADMIN],
      ['patch', `${ADMIN}/${banner.id}`],
      ['patch', `${ADMIN}/${banner.id}/active`],
      ['put', `${ADMIN}/order`],
      ['delete', `${ADMIN}/${banner.id}`],
    ]) {
      expect((await api()[method](path).send({})).status, `${method} ${path} signed out`).toBe(401);
      expect((await authed(customer.token)[method](path).send({})).status, `${method} ${path} customer`).toBe(403);
    }
    const created = await create(customer.token);
    expect(created.status).toBe(403);
    expect(uploadAsset).toHaveBeenCalledTimes(1); // only the admin's own banner was ever uploaded
  });
});

describe('what the storefront shows', () => {
  it('only live banners, in order, with only what a page needs', async () => {
    const token = await adminToken();
    const product = await visibleProduct();
    const live = (await create(token, { name: 'Live', productId: String(product._id) })).body.data.banner;
    await create(token, { name: 'Off', isActive: false });
    await create(token, { name: 'Future', startAt: new Date(Date.now() + 86_400_000).toISOString() });
    await create(token, { name: 'Past', endAt: new Date(Date.now() - 60_000).toISOString(), startAt: new Date(Date.now() - 86_400_000).toISOString() });
    const unlinked = (await create(token, { name: 'Unlinked' })).body.data.banner;

    const res = await api().get(PUBLIC);

    expect(res.status).toBe(200);
    expect(res.body.data.banners).toEqual([
      { id: live.id, imageUrl: 'https://cdn.test/banner-1.png', width: 1500, height: 500, altText: 'Diwali sale — up to 40% off tools', productId: String(product._id) },
      { id: unlinked.id, imageUrl: 'https://cdn.test/banner-5.png', width: 1500, height: 500, altText: 'Diwali sale — up to 40% off tools', productId: null },
    ]);
    // Nothing an administrator alone should see.
    expect(JSON.stringify(res.body)).not.toMatch(/Live|Unlinked|createdBy|publicId/);
  });

  it('a banner disappears when its product stops being visible — archived, or its seller suspended', async () => {
    const token = await adminToken();
    const archived = await visibleProduct();
    const suspendedSellers = await visibleProduct();
    const a = (await create(token, { productId: String(archived._id) })).body.data.banner;
    const b = (await create(token, { productId: String(suspendedSellers._id) })).body.data.banner;
    expect(await publicIds()).toEqual([a.id, b.id]);

    await Product.updateOne({ _id: archived._id }, { $set: { status: PRODUCT_STATUS.ARCHIVED } });
    await SellerProfile.updateOne({ _id: suspendedSellers.seller }, { $set: { status: SELLER_STATUS.SUSPENDED } });
    // The suspension was written straight to the database, so tell the
    // visibility cache — as the real suspension route does (b2bDiscovery, hardening).
    sellerVisibility.invalidate();

    expect(await publicIds()).toEqual([]);
    const admin = (await authed(token).get(ADMIN)).body.data.banners;
    expect(admin.map((banner) => banner.status)).toEqual(['PRODUCT_UNAVAILABLE', 'PRODUCT_UNAVAILABLE']);
    expect(admin[0].product.visible).toBe(false);
  });

  it('the same list for the website and the app — one endpoint, no client-specific data', async () => {
    const token = await adminToken();
    await create(token, { name: 'Shared' });
    const web = await api().get(PUBLIC).set('X-Client', 'web');
    const mobile = await api().get(PUBLIC).set('X-Client', 'mobile');
    expect(mobile.body.data).toEqual(web.body.data);
  });
});

/* ========================================================================== *
 * Two lists: the retail Home's (B2C) and the Wholesale Home's (B2B)
 * ========================================================================== */

const WHOLESALE = '/api/v1/customer/b2b/banners';

/** A published product, visible in exactly the given channels. */
async function productIn(channels) {
  const session = await registerAndLogin();
  const seller = await SellerProfile.create({
    user: session.user.id,
    businessName: `Channel Seller ${Date.now()}-${Math.random()}`,
    sellerType: 'WHOLESALER',
    status: SELLER_STATUS.APPROVED,
    sellingChannels: [CHANNELS.B2C, CHANNELS.B2B],
  });
  return makeProduct({ seller, status: PRODUCT_STATUS.PUBLISHED, publishedAt: new Date(), channels });
}

const wholesaleIds = async (token) => (await authed(token).get(WHOLESALE)).body.data.banners.map((banner) => banner.id);

describe('two banner lists: retail (B2C) and wholesale (B2B)', () => {
  it('each banner is in one list; the retail list is public, the wholesale list is for the signed-in', async () => {
    const token = await adminToken();
    const retail = (await create(token, { name: 'Retail' })).body.data.banner;
    const wholesale = (await create(token, { name: 'Wholesale', channel: 'B2B' })).body.data.banner;
    expect(retail).toMatchObject({ channel: 'B2C', position: 0 });
    // Positions count within a channel: the first wholesale banner is first in ITS list.
    expect(wholesale).toMatchObject({ channel: 'B2B', position: 0 });

    expect(await publicIds()).toEqual([retail.id]);
    const shopper = await registerAndLogin();
    expect(await wholesaleIds(shopper.token)).toEqual([wholesale.id]);
    // The wholesale list needs a sign-in, like the wholesale catalogue.
    expect((await api().get(WHOLESALE)).status).toBe(401);
  });

  it('a banner from before channels existed is a retail banner', async () => {
    const token = await adminToken();
    const legacy = (await create(token, { name: 'Legacy' })).body.data.banner;
    await StorefrontBanner.collection.updateOne({ name: 'Legacy' }, { $unset: { channel: '' } });
    expect((await StorefrontBanner.collection.findOne({ name: 'Legacy' })).channel).toBeUndefined();

    expect(await publicIds()).toEqual([legacy.id]);
    const shopper = await registerAndLogin();
    expect(await wholesaleIds(shopper.token)).toEqual([]);
    const admin = (await authed(token).get(`${ADMIN}?channel=B2C`)).body.data.banners;
    expect(admin.map((banner) => [banner.id, banner.channel])).toEqual([[legacy.id, 'B2C']]);
    expect((await authed(token).get(`${ADMIN}?channel=B2B`)).body.data.banners).toEqual([]);
  });

  it('a link must be visible in the banner’s own channel', async () => {
    const token = await adminToken();
    const retailOnly = await productIn([CHANNELS.B2C]);
    const wholesaleOnly = await productIn([CHANNELS.B2B]);

    const wrongWholesale = await create(token, { name: 'W', channel: 'B2B', productId: String(retailOnly._id) });
    expect(wrongWholesale.status).toBe(422);
    const wrongRetail = await create(token, { name: 'R', productId: String(wholesaleOnly._id) });
    expect(wrongRetail.status).toBe(422);
    expect(await StorefrontBanner.countDocuments()).toBe(0);

    const ok = await create(token, { name: 'W ok', channel: 'B2B', productId: String(wholesaleOnly._id) });
    expect(ok.status).toBe(201);
    expect(ok.body.data.banner).toMatchObject({ channel: 'B2B', status: 'LIVE', product: { id: String(wholesaleOnly._id), visible: true } });
    const shopper = await registerAndLogin();
    const live = (await authed(shopper.token).get(WHOLESALE)).body.data.banners;
    expect(live).toEqual([expect.objectContaining({ id: ok.body.data.banner.id, productId: String(wholesaleOnly._id) })]);

    // The product stops being visible wholesale: the banner leaves the wholesale list.
    await Product.updateOne({ _id: wholesaleOnly._id }, { $set: { status: PRODUCT_STATUS.ARCHIVED } });
    expect(await wholesaleIds(shopper.token)).toEqual([]);
  });

  it('an unknown channel is refused', async () => {
    const token = await adminToken();
    expect((await create(token, { name: 'X', channel: 'B2X' })).status).toBe(422);
    expect((await authed(token).get(`${ADMIN}?channel=B2X`)).status).toBe(422);
    expect(await StorefrontBanner.countDocuments()).toBe(0);
  });

  it('reordering is per channel and never touches the other list', async () => {
    const token = await adminToken();
    const r1 = (await create(token, { name: 'R1' })).body.data.banner;
    const r2 = (await create(token, { name: 'R2' })).body.data.banner;
    const w1 = (await create(token, { name: 'W1', channel: 'B2B' })).body.data.banner;
    const w2 = (await create(token, { name: 'W2', channel: 'B2B' })).body.data.banner;
    const shopper = await registerAndLogin();

    const res = await authed(token).put(`${ADMIN}/order`).send({ channel: 'B2B', bannerIds: [w2.id, w1.id] });
    expect(res.status).toBe(200);
    expect(await wholesaleIds(shopper.token)).toEqual([w2.id, w1.id]);
    expect(await publicIds()).toEqual([r1.id, r2.id]);

    // Without a channel, the channel of the banners named.
    expect((await authed(token).put(`${ADMIN}/order`).send({ bannerIds: [r2.id, r1.id] })).status).toBe(200);
    expect(await publicIds()).toEqual([r2.id, r1.id]);
    expect(await wholesaleIds(shopper.token)).toEqual([w2.id, w1.id]);

    // Mixing the two lists, or leaving one of a list out, is refused.
    expect((await authed(token).put(`${ADMIN}/order`).send({ channel: 'B2B', bannerIds: [w1.id, w2.id, r1.id] })).status).toBe(422);
    expect((await authed(token).put(`${ADMIN}/order`).send({ channel: 'B2B', bannerIds: [w1.id] })).status).toBe(422);
    expect(await wholesaleIds(shopper.token)).toEqual([w2.id, w1.id]);
    const last = await AuditLog.findOne({ action: AUDIT_ACTIONS.STOREFRONT_BANNERS_REORDERED }).sort({ createdAt: -1, _id: -1 }).lean();
    // The log keeps only what changed (the order); the message names the list.
    expect(last.message).toBe('Home banners reordered (B2C)');
  });

  it('moving a banner to the other list puts it at the end there and re-checks its link', async () => {
    const token = await adminToken();
    const retailOnly = await productIn([CHANNELS.B2C]);
    const both = await productIn([CHANNELS.B2C, CHANNELS.B2B]);
    const w1 = (await create(token, { name: 'W1', channel: 'B2B' })).body.data.banner;
    const linkedRetail = (await create(token, { name: 'Linked', productId: String(retailOnly._id) })).body.data.banner;
    const linkedBoth = (await create(token, { name: 'Both', productId: String(both._id) })).body.data.banner;

    // Its product is not sold wholesale: it cannot move.
    const refused = await authed(token).patch(`${ADMIN}/${linkedRetail.id}`).send({ channel: 'B2B' });
    expect(refused.status).toBe(422);
    expect((await StorefrontBanner.findById(linkedRetail.id).lean()).channel).toBe('B2C');

    const moved = await authed(token).patch(`${ADMIN}/${linkedBoth.id}`).send({ channel: 'B2B' });
    expect(moved.status).toBe(200);
    expect(moved.body.data.banner).toMatchObject({ channel: 'B2B', position: 1, status: 'LIVE' });
    const shopper = await registerAndLogin();
    expect(await wholesaleIds(shopper.token)).toEqual([w1.id, linkedBoth.id]);
    expect(await publicIds()).toEqual([linkedRetail.id]);
    const audit = await AuditLog.findOne({ action: AUDIT_ACTIONS.STOREFRONT_BANNER_UPDATED, resourceId: linkedBoth.id }).lean();
    expect(audit.before.channel).toBe('B2C');
    expect(audit.after.channel).toBe('B2B');
  });
});
