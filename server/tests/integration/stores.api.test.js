import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  STORE FOUNDATION (SaaS S3): a seller's own store settings
 * ==========================================================================
 *
 * What these pin down:
 *
 *   while the `stores` switch is off (it is, and stays locked in production)
 *     every store route answers 403 FEATURE_DISABLED and creates nothing
 *   FEATURE_PREVIEW lets a TEST or DEV server switch `stores` on; production
 *     ignores it, so the switch stays unavailable there
 *   the first visit makes exactly one DRAFT store, even when two visits race,
 *     with an address made from the business name
 *   only APPROVED sellers reach their store; a customer or a suspended seller
 *     is refused, and no route takes a store or seller id
 *   the settings write only the allowlisted fields, and each change is audited
 *   addresses: format, reserved and brand words, look-alikes of a taken
 *     address, and no change once the store is not a DRAFT
 *   logo and banner: upload, replace (the old picture is deleted), remove
 *   GET /platform/features answers which switches are on, publicly
 *   migration 034 builds the indexes and is held until the owner names it
 */

const flags = vi.hoisted(() => ({ preview: ['stores'], production: false }));

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    default: {
      ...actual.default,
      get featurePreview() {
        return flags.preview;
      },
      get isProduction() {
        return flags.production;
      },
    },
  };
});

let uploadCount = 0;
vi.mock('../../src/config/storage.js', async (importOriginal) => {
  const actual = await importOriginal();
  const { default: env } = await import('../../src/config/env.js');
  return {
    ...actual,
    uploadAsset: vi.fn(async (_buffer, { folder, filename }) => {
      uploadCount += 1;
      return {
        publicId: `${env.CLOUDINARY_FOLDER}/${folder}/test-${uploadCount}`,
        resourceType: 'image',
        format: 'png',
        bytes: 68,
        originalFilename: filename,
        visibility: 'PUBLIC',
        url: `https://cdn.test/${folder}/test-${uploadCount}.png`,
      };
    }),
    deleteAsset: vi.fn(async () => ({ result: 'ok' })),
  };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { makeSeller } = await import('../helpers/factories.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { SELLER_STATUS } = await import('../../src/constants/status.js');
const { STORE_STATUS, SLUG_PROBLEMS } = await import('../../src/constants/stores.js');
const storage = await import('../../src/config/storage.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Store } = await import('../../src/models/Store.js');
const { default: AuditLog, AUDIT_ACTIONS } = await import('../../src/models/AuditLog.js');
const { default: platformSettingsService } =
  await import('../../src/services/platformSettings.service.js');
const { default: storeService } = await import('../../src/services/store.service.js');
const { OWNER_GATED_MIGRATIONS, partitionPending } =
  await import('../../scripts/lib/migrationGates.js');

const STORE = '/api/v1/vendor/store';
const FEATURES_URL = '/api/v1/admin/features';

/** A 1×1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

beforeEach(() => {
  flags.preview = ['stores'];
  flags.production = false;
  uploadCount = 0;
  storage.uploadAsset.mockClear();
  storage.deleteAsset.mockClear();
  platformSettingsService.invalidate();
});

async function adminAccount() {
  const account = await registerAndLogin();
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function sellerAccount(overrides = {}) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id }, ...overrides });
  return { ...account, seller };
}

async function switchStores(enabled) {
  const admin = await adminAccount();
  const res = await authed(admin.token).patch(`${FEATURES_URL}/stores`).send({ enabled });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  platformSettingsService.invalidate();
  return admin;
}

const storeAudits = (action) => AuditLog.find({ action }).lean();

/* ========================================================================== *
 * The switch
 * ========================================================================== */

describe('while the stores switch is off', () => {
  it('every route answers 403 FEATURE_DISABLED and no store is made', async () => {
    const owner = await sellerAccount();
    const calls = [
      authed(owner.token).get(STORE),
      authed(owner.token).patch(STORE).send({ name: 'New name' }),
      authed(owner.token).get(`${STORE}/slug-check?slug=my-shop`),
      authed(owner.token).put(`${STORE}/slug`).send({ slug: 'my-shop' }),
      authed(owner.token).put(`${STORE}/media/logo`).attach('file', PNG, 'logo.png'),
      authed(owner.token).delete(`${STORE}/media/logo`),
    ];
    for (const res of await Promise.all(calls)) {
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expect(res.body.code).toBe('FEATURE_DISABLED');
    }
    expect(await Store.countDocuments()).toBe(0);
    expect(storage.uploadAsset).not.toHaveBeenCalled();
  });

  it('the public flags say so', async () => {
    const res = await api().get('/api/v1/platform/features');
    expect(res.status).toBe(200);
    expect(res.body.data.features).toMatchObject({ stores: false, sponsorAds: true, askAi: true });
    // Booleans only: no descriptions, no history.
    for (const value of Object.values(res.body.data.features)) expect(typeof value).toBe('boolean');
  });
});

describe('the preview list', () => {
  it('lets a test server switch stores on, and the public flags follow', async () => {
    await switchStores(true);
    const res = await api().get('/api/v1/platform/features');
    expect(res.body.data.features.stores).toBe(true);
  });

  it('never makes a feature available in production', async () => {
    flags.production = true;
    const admin = await adminAccount();

    const list = await authed(admin.token).get(FEATURES_URL);
    expect(list.body.data.features.find((entry) => entry.key === 'stores').available).toBe(false);

    const res = await authed(admin.token).patch(`${FEATURES_URL}/stores`).send({ enabled: true });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('FEATURE_NOT_AVAILABLE');
  });

  it('a switch left on reads as off once the preview is gone', async () => {
    await switchStores(true);
    flags.preview = [];
    platformSettingsService.invalidate();
    const owner = await sellerAccount();

    const res = await authed(owner.token).get(STORE);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FEATURE_DISABLED');
  });

  it('turning the switch off again keeps every store', async () => {
    await switchStores(true);
    const owner = await sellerAccount();
    await authed(owner.token).get(STORE).expect(200);
    await switchStores(false);

    expect(await Store.countDocuments()).toBe(1);
    expect((await authed(owner.token).get(STORE)).status).toBe(403);
  });
});

/* ========================================================================== *
 * Who may reach a store
 * ========================================================================== */

describe('access', () => {
  beforeEach(() => switchStores(true));

  it('a customer is refused', async () => {
    const customer = await registerAndLogin();
    const res = await authed(customer.token).get(STORE);
    expect(res.status).toBe(403);
    expect(await Store.countDocuments()).toBe(0);
  });

  it('a signed-out visitor is refused', async () => {
    expect((await api().get(STORE)).status).toBe(401);
  });

  it('a suspended seller is refused', async () => {
    const owner = await sellerAccount({ status: SELLER_STATUS.SUSPENDED });
    const res = await authed(owner.token).get(STORE);
    expect(res.status).toBe(403);
    expect(await Store.countDocuments()).toBe(0);
  });

  it('a seller reaches only their own store, whatever they send', async () => {
    const first = await sellerAccount();
    const second = await sellerAccount();
    const mine = (await authed(first.token).get(STORE)).body.data.store;
    const theirs = (await authed(second.token).get(STORE)).body.data.store;
    expect(mine.id).not.toBe(theirs.id);

    // Unknown fields (a store or seller id) are refused outright.
    const res = await authed(second.token)
      .patch(STORE)
      .send({ storeId: mine.id, seller: first.seller.id, name: 'Hijack' });
    expect(res.status).toBe(422);
    expect((await Store.findById(mine.id)).name).not.toBe('Hijack');
  });
});

/* ========================================================================== *
 * The first visit
 * ========================================================================== */

describe('the first visit', () => {
  beforeEach(() => switchStores(true));

  it('makes one DRAFT store named after the business, and audits it', async () => {
    const owner = await sellerAccount({ businessName: 'Sri Murugan Traders' });

    const res = await authed(owner.token).get(STORE);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { store } = res.body.data;
    expect(store).toMatchObject({
      slug: 'sri-murugan-traders',
      path: '/store/sri-murugan-traders',
      name: 'Sri Murugan Traders',
      description: '',
      status: STORE_STATUS.DRAFT,
      slugEditable: true,
      branding: { logo: null, banner: null },
    });
    expect(store.contact.showAddress).toBe(false);

    const audits = await storeAudits(AUDIT_ACTIONS.STORE_CREATED);
    expect(audits).toHaveLength(1);
    expect(String(audits[0].resourceId)).toBe(store.id);

    // A second visit reads the same store.
    const again = await authed(owner.token).get(STORE);
    expect(again.body.data.store.id).toBe(store.id);
    expect(await storeAudits(AUDIT_ACTIONS.STORE_CREATED)).toHaveLength(1);
  });

  it('two visits at once still make one store', async () => {
    await Store.createIndexes();
    const owner = await sellerAccount();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => authed(owner.token).get(STORE)),
    );
    const ids = new Set(
      results.map((res) => {
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        return res.body.data.store.id;
      }),
    );
    expect(ids.size).toBe(1);
    expect(await Store.countDocuments({ seller: owner.seller._id })).toBe(1);
  });

  it('numbers the address when the name is taken, including by a look-alike', async () => {
    const first = await sellerAccount({ businessName: 'Siva Stores' });
    const second = await sellerAccount({ businessName: 'Siva Stores' });
    const third = await sellerAccount({ businessName: 'S1va Stores' });

    expect((await authed(first.token).get(STORE)).body.data.store.slug).toBe('siva-stores');
    expect((await authed(second.token).get(STORE)).body.data.store.slug).toBe('siva-stores-2');
    expect((await authed(third.token).get(STORE)).body.data.store.slug).toBe('s1va-stores-3');
  });

  it('falls back to a plain address when the name gives none', async () => {
    const owner = await sellerAccount({ businessName: 'Khirana Official' });
    const { store } = (await authed(owner.token).get(STORE)).body.data;
    expect(store.slug).toMatch(/^store-[0-9a-f]{6}$/);
    expect(store.name).toBe('Khirana Official');
  });
});

/* ========================================================================== *
 * Settings
 * ========================================================================== */

describe('store settings', () => {
  beforeEach(() => switchStores(true));

  it('save name, description and contact, and audit the change', async () => {
    const owner = await sellerAccount();
    await authed(owner.token).get(STORE).expect(200);

    const res = await authed(owner.token)
      .patch(STORE)
      .send({
        name: '  Fresh Greens  ',
        description: 'Vegetables every morning.\nFree carry bags.',
        contact: {
          email: 'Shop@Example.com',
          phone: '9876543210',
          addressLine: '12 Market Road',
          city: 'Madurai',
          state: 'Tamil Nadu',
          pincode: '625001',
          showAddress: true,
        },
      });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.store).toMatchObject({
      name: 'Fresh Greens',
      description: 'Vegetables every morning.\nFree carry bags.',
      contact: {
        email: 'shop@example.com',
        city: 'Madurai',
        pincode: '625001',
        showAddress: true,
      },
    });
    // The address does not follow the name.
    expect(res.body.data.store.slug).not.toBe('fresh-greens');

    const audits = await storeAudits(AUDIT_ACTIONS.STORE_UPDATED);
    expect(audits).toHaveLength(1);
    expect(audits[0].after.name).toBe('Fresh Greens');
  });

  it('a blank optional field clears it, an absent one is kept', async () => {
    const owner = await sellerAccount();
    await authed(owner.token).get(STORE).expect(200);
    await authed(owner.token)
      .patch(STORE)
      .send({ description: 'Hello', contact: { city: 'Salem', phone: '9876543210' } })
      .expect(200);

    const res = await authed(owner.token)
      .patch(STORE)
      .send({ description: '', contact: { city: '' } });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.store.description).toBe('');
    expect(res.body.data.store.contact.city).toBeNull();
    expect(res.body.data.store.contact.phone).toBe('9876543210');
  });

  it.each([
    [{ name: 'x' }, 'name too short'],
    [{ name: 'a'.repeat(61) }, 'name too long'],
    [{ description: 'a'.repeat(501) }, 'description too long'],
    [{ contact: { email: 'not-an-email' } }, 'bad email'],
    [{ contact: { pincode: '12' } }, 'bad pincode'],
    [{ contact: { showAddress: 'yes' } }, 'showAddress not boolean'],
    [{ status: 'PUBLISHED' }, 'status is not a setting'],
    [{ slug: 'sneaky' }, 'slug has its own route'],
    [{ branding: { logo: { url: 'https://evil.test/x.png' } } }, 'branding has its own route'],
  ])('refuses %j (%s)', async (body) => {
    const owner = await sellerAccount();
    await authed(owner.token).get(STORE).expect(200);
    const res = await authed(owner.token).patch(STORE).send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    const store = await Store.findOne({ seller: owner.seller._id }).lean();
    expect(store.status).toBe(STORE_STATUS.DRAFT);
    expect(store.branding.logo ?? null).toBeNull();
  });

  it('settings before the first visit answer 404, not a new store', async () => {
    const owner = await sellerAccount();
    const res = await authed(owner.token).patch(STORE).send({ name: 'Early' });
    expect(res.status).toBe(404);
    expect(await Store.countDocuments()).toBe(0);
  });
});

/* ========================================================================== *
 * Addresses
 * ========================================================================== */

describe('the store address', () => {
  beforeEach(() => switchStores(true));

  async function ownerWithStore(businessName) {
    const owner = await sellerAccount(businessName ? { businessName } : {});
    const { store } = (await authed(owner.token).get(STORE)).body.data;
    return { ...owner, store };
  }

  it('checks availability while typing', async () => {
    const taken = await ownerWithStore('Anbu Stores');
    const owner = await ownerWithStore();

    const check = async (slug) =>
      (await authed(owner.token).get(`${STORE}/slug-check`).query({ slug })).body.data.check;

    expect(await check('Fresh-Corner')).toEqual({ slug: 'fresh-corner', available: true });
    expect(await check(owner.store.slug)).toMatchObject({ available: true, current: true });
    expect(await check('anbu-stores')).toMatchObject({
      available: false,
      problem: SLUG_PROBLEMS.TAKEN,
    });
    expect(await check('anbu-st0res')).toMatchObject({
      available: false,
      problem: SLUG_PROBLEMS.TAKEN,
    });
    expect(await check('anbustores')).toMatchObject({
      available: false,
      problem: SLUG_PROBLEMS.TAKEN,
    });
    expect(await check('admin')).toMatchObject({
      available: false,
      problem: SLUG_PROBLEMS.RESERVED,
    });
    expect(await check('khirana-deals')).toMatchObject({
      available: false,
      problem: SLUG_PROBLEMS.RESERVED,
    });
    expect(await check('a_b')).toMatchObject({ available: false, problem: SLUG_PROBLEMS.FORMAT });
    expect(taken.store.slug).toBe('anbu-stores');
  });

  it('changes a DRAFT store address and audits it', async () => {
    const owner = await ownerWithStore();

    const res = await authed(owner.token).put(`${STORE}/slug`).send({ slug: 'Fresh-Corner' });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.store).toMatchObject({
      slug: 'fresh-corner',
      path: '/store/fresh-corner',
    });
    const saved = await Store.findById(owner.store.id).lean();
    expect(saved.slugKey).toBe('freshcomer');

    const audits = await storeAudits(AUDIT_ACTIONS.STORE_SLUG_CHANGED);
    expect(audits).toHaveLength(1);
    expect(audits[0].before.slug).toBe(owner.store.slug);
    expect(audits[0].after.slug).toBe('fresh-corner');
  });

  it.each([
    ['admin', SLUG_PROBLEMS.RESERVED],
    ['vtech-store', SLUG_PROBLEMS.RESERVED],
    ['ab', SLUG_PROBLEMS.FORMAT],
  ])('refuses %j with %s', async (slug, problem) => {
    const owner = await ownerWithStore();
    const res = await authed(owner.token).put(`${STORE}/slug`).send({ slug });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(problem);
    expect((await Store.findById(owner.store.id)).slug).toBe(owner.store.slug);
  });

  it('refuses a look-alike of a taken address', async () => {
    await ownerWithStore('Kumar Agencies');
    const owner = await ownerWithStore();
    const res = await authed(owner.token).put(`${STORE}/slug`).send({ slug: 'kumar-agencles' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(SLUG_PROBLEMS.TAKEN);
  });

  it('cannot change once the store is not a DRAFT', async () => {
    const owner = await ownerWithStore();
    await Store.updateOne({ _id: owner.store.id }, { $set: { status: STORE_STATUS.PUBLISHED } });

    const res = await authed(owner.token).put(`${STORE}/slug`).send({ slug: 'new-address' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe(SLUG_PROBLEMS.LOCKED);
    expect((await authed(owner.token).get(STORE)).body.data.store.slugEditable).toBe(false);
  });

  it('the same address again is a no-op, not an audit row', async () => {
    const owner = await ownerWithStore();
    await authed(owner.token).put(`${STORE}/slug`).send({ slug: owner.store.slug }).expect(200);
    expect(await storeAudits(AUDIT_ACTIONS.STORE_SLUG_CHANGED)).toHaveLength(0);
  });
});

/* ========================================================================== *
 * Logo and banner
 * ========================================================================== */

describe('logo and banner', () => {
  beforeEach(() => switchStores(true));

  it('upload, replace (deleting the old one) and remove', async () => {
    const owner = await sellerAccount();
    await authed(owner.token).get(STORE).expect(200);

    const first = await authed(owner.token)
      .put(`${STORE}/media/logo`)
      .attach('file', PNG, 'logo.png');
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data.store.branding.logo.url).toMatch(/^https:\/\/cdn\.test\/stores\//);
    expect(storage.uploadAsset).toHaveBeenCalledWith(
      expect.any(Buffer),
      expect.objectContaining({
        folder: storage.FOLDERS.STORE_MEDIA,
        visibility: storage.VISIBILITY.PUBLIC,
      }),
    );
    // The owner view never shows storage ids.
    expect(first.body.data.store.branding.logo.publicId).toBeUndefined();
    const firstId = (await Store.findOne({ seller: owner.seller._id })).branding.logo.publicId;

    const second = await authed(owner.token)
      .put(`${STORE}/media/logo`)
      .attach('file', PNG, 'logo2.png');
    expect(second.status).toBe(200);
    expect(storage.deleteAsset).toHaveBeenCalledWith(firstId, expect.anything());

    const removed = await authed(owner.token).delete(`${STORE}/media/logo`);
    expect(removed.status).toBe(200);
    expect(removed.body.data.store.branding.logo).toBeNull();
    expect(storage.deleteAsset).toHaveBeenCalledTimes(2);

    const audits = await storeAudits(AUDIT_ACTIONS.STORE_MEDIA_CHANGED);
    expect(audits.map((row) => row.message)).toEqual([
      'Store logo added',
      'Store logo replaced',
      'Store logo removed',
    ]);
  });

  it('keeps the banner description', async () => {
    const owner = await sellerAccount();
    await authed(owner.token).get(STORE).expect(200);
    const res = await authed(owner.token)
      .put(`${STORE}/media/banner`)
      .field('alt', 'Our shop front')
      .attach('file', PNG, 'banner.png');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.store.branding.banner.alt).toBe('Our shop front');
  });

  it('refuses a file that is not an image, an unknown kind, and no file', async () => {
    const owner = await sellerAccount();
    await authed(owner.token).get(STORE).expect(200);

    const fake = await authed(owner.token)
      .put(`${STORE}/media/logo`)
      .attach('file', Buffer.from('MZ not an image at all'), {
        filename: 'logo.png',
        contentType: 'image/png',
      });
    expect(fake.status).toBeGreaterThanOrEqual(400);
    expect(fake.status).toBeLessThan(500);

    const kind = await authed(owner.token)
      .put(`${STORE}/media/favicon`)
      .attach('file', PNG, 'x.png');
    expect(kind.status).toBe(422);

    const none = await authed(owner.token).put(`${STORE}/media/logo`).field('alt', 'nothing');
    expect(none.status).toBe(422);

    expect(storage.uploadAsset).not.toHaveBeenCalled();
  });

  it('never deletes a picture that is not in the store folder', async () => {
    const owner = await sellerAccount();
    await authed(owner.token).get(STORE).expect(200);
    await Store.updateOne(
      { seller: owner.seller._id },
      {
        $set: {
          'branding.logo': {
            publicId: 'marketplace/products/shared',
            url: 'https://cdn.test/p.png',
            alt: null,
          },
        },
      },
    );

    await authed(owner.token).delete(`${STORE}/media/logo`).expect(200);
    expect(storage.deleteAsset).not.toHaveBeenCalled();
  });
});

/* ========================================================================== *
 * Service and migration
 * ========================================================================== */

describe('the owner view', () => {
  it('shows a non-DRAFT store as not editable', () => {
    const json = storeService.toOwnerJSON({
      _id: { toString: () => 'abc' },
      slug: 'x-shop',
      name: 'X Shop',
      status: STORE_STATUS.PAUSED,
      contact: {},
      branding: {},
    });
    expect(json.slugEditable).toBe(false);
    expect(json.branding).toEqual({ logo: null, banner: null });
  });
});

describe('migration 034', () => {
  it('builds the store indexes and is held until the owner names it', async () => {
    const migration = await import('../../migrations/034-store-indexes.js');
    expect(migration.name).toBe('034-store-indexes');
    expect(OWNER_GATED_MIGRATIONS['034-store-indexes']).toBeTruthy();
    expect(partitionPending([{ name: migration.name }], new Set()).runnable).toEqual([]);

    await Store.collection.dropIndexes().catch(() => {});
    await migration.up({ logger: { info: () => {} } });
    const names = (await Store.collection.indexes()).map((index) => index.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'store_seller_unique',
        'store_slug_unique',
        'store_slugkey_unique',
        'store_slug_history',
        'store_status',
      ]),
    );
    // Idempotent.
    await migration.up({ logger: { info: () => {} } });
  });
});
