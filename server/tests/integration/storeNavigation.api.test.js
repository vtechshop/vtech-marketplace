import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  STORE COLLECTIONS, MENUS AND PAGES (SaaS S6c)
 * ==========================================================================
 *
 * What these pin down:
 *
 *   collections get a handle (their web address): made from the title,
 *     unique in the store, kept when the title changes, chosen by the seller
 *     only in a valid form and only if free
 *   category collections follow one active platform category, subcategories
 *     included, and show only the seller's own products that are on sale
 *   a hidden collection shows nowhere; its page, an unknown one, another
 *     store's, and any page with the builder off all answer the same 404
 *   collection pages: by handle or id, the seller's order or a chosen sort
 *   the header and footer menus: typed links only, the store's own products
 *     and collections only, length and count limits, drafts until published;
 *     drawn as the store's own paths, links to nothing left out, default
 *     menus when none are set, the platform's policy pages always there
 *   the About page: checked, a draft until published; Contact shows the
 *     store's details; neither shows with the builder off
 *   section links reach collections and pages too; a collection in a menu
 *     cannot be deleted
 *   the preview shows the draft menus and About page; publish re-checks the
 *     menus; revisions carry them
 *   the product-id narrowing of search cannot be reached by a client
 *   migration 040 is owner-gated and backfills handles once
 */

const flags = vi.hoisted(() => ({ preview: ['stores', 'storeBuilder'] }));

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    default: {
      ...actual.default,
      get featurePreview() {
        return flags.preview;
      },
      isProduction: false,
    },
  };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { makeSeller, makeProduct, b2cConfig } = await import('../helpers/factories.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { CHANNELS, PRODUCT_STATUS } = await import('../../src/constants/status.js');
const { STORE_NAVIGATION_LIMITS, STORE_PLATFORM_POLICIES } =
  await import('../../src/constants/storeSections.js');
const { toMinor } = await import('../../src/utils/money.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Store } = await import('../../src/models/Store.js');
const { default: Category } = await import('../../src/models/Category.js');
const { default: StoreCollection } = await import('../../src/models/StoreCollection.js');
const { default: StoreRevision } = await import('../../src/models/StoreRevision.js');
const { default: platformSettingsService } =
  await import('../../src/services/platformSettings.service.js');
const { default: sellerVisibility } =
  await import('../../src/services/sellerVisibility.service.js');
const { handleFromTitle, uniqueHandle, isValidHandle } =
  await import('../../src/services/storeCollectionHandles.js');
const { OWNER_GATED_MIGRATIONS, partitionPending } =
  await import('../../scripts/lib/migrationGates.js');

const STORE = '/api/v1/vendor/store';
const DESIGN = `${STORE}/design`;
const PUBLIC = '/api/v1/stores';

beforeEach(async () => {
  flags.preview = ['stores', 'storeBuilder'];
  platformSettingsService.invalidate();
  sellerVisibility.invalidate();
  await setSwitch('stores', true);
  await setSwitch('storeBuilder', true);
});

async function admin() {
  const account = await registerAndLogin();
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });
  return login.body.data.accessToken;
}

async function setSwitch(key, enabled) {
  const res = await authed(await admin())
    .patch(`/api/v1/admin/features/${key}`)
    .send({ enabled });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  platformSettingsService.invalidate();
}

async function seller() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller: profile } = await makeSeller({ user: { _id: account.user.id } });
  const res = await authed(account.token).get(STORE);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { ...account, seller: profile, store: res.body.data.store };
}

async function product(sellerDoc, b2c = {}, overrides = {}) {
  const doc = await makeProduct({
    seller: sellerDoc,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({
      mrp: toMinor('599.00'),
      retailPrice: toMinor('499.00'),
      offerPrice: undefined,
      ...b2c,
    }),
    ...overrides,
  });
  doc.status = overrides.status ?? PRODUCT_STATUS.PUBLISHED;
  doc.publishedAt = new Date();
  await doc.save();
  return doc;
}

async function openStore(owner) {
  await Store.updateOne(
    { seller: owner.seller._id },
    {
      $set: {
        'branding.logo': { publicId: 'test/stores/logo', url: 'https://cdn.test/logo.png' },
        'contact.email': 'shop@example.com',
        'contact.phone': '9876543210',
      },
    },
  );
  await product(owner.seller);
  const res = await authed(owner.token).post(`${STORE}/publish`).send({});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

const slugOf = (owner) => owner.store.slug;
const createCollection = (owner, body) =>
  authed(owner.token).post(`${DESIGN}/collections`).send(body);
const updateCollection = (owner, id, body) =>
  authed(owner.token).patch(`${DESIGN}/collections/${id}`).send(body);
const saveNavigation = (owner, body) => authed(owner.token).put(`${DESIGN}/navigation`).send(body);
const savePages = (owner, body) => authed(owner.token).put(`${DESIGN}/pages`).send(body);
const saveSections = (owner, sections) =>
  authed(owner.token).put(`${DESIGN}/sections`).send({ sections });
const publishDesign = (owner) => authed(owner.token).post(`${DESIGN}/publish`).send({});
const publicStore = (slug) => api().get(`${PUBLIC}/${slug}`);
const publicCollection = (slug, ref, query = '') =>
  api().get(`${PUBLIC}/${slug}/collections/${ref}${query}`);
const publicPage = (slug, page) => api().get(`${PUBLIC}/${slug}/pages/${page}`);

async function category(name = 'Grains', parent = null) {
  const slug = `${name.toLowerCase().replace(/\s+/g, '-')}-${Math.random().toString(36).slice(2, 8)}`;
  return Category.create({
    name,
    slug,
    parent: parent?._id ?? null,
    path: parent ? `${parent.path}/${slug}` : `/${slug}`,
    depth: parent ? (parent.depth ?? 0) + 1 : 0,
  });
}

async function made(res, status = 201) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data.collection;
}

/* ========================================================================== *
 * Switches
 * ========================================================================== */

describe('switches', () => {
  it('menus and pages need the store builder; its pages are 404 without it', async () => {
    const owner = await seller();
    await openStore(owner);
    const collection = await made(await createCollection(owner, { title: 'Weekly picks' }));
    await savePages(owner, { about: { body: 'We grind spices fresh.' } });
    await publishDesign(owner);

    await setSwitch('storeBuilder', false);
    for (const res of [
      await saveNavigation(owner, { header: [], footer: [] }),
      await savePages(owner, { about: null }),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FEATURE_DISABLED');
    }
    const page = await publicCollection(slugOf(owner), collection.handle);
    expect(page.status).toBe(404);
    expect(page.body.code).toBe('COLLECTION_NOT_FOUND');
    expect((await publicPage(slugOf(owner), 'about')).status).toBe(404);
    expect((await publicPage(slugOf(owner), 'contact')).status).toBe(404);
    const store = await publicStore(slugOf(owner));
    expect(store.status).toBe(200);
    expect(store.body.data.store.navigation).toBeNull();
  });
});

/* ========================================================================== *
 * Collections: handles, kinds, hiding
 * ========================================================================== */

describe('collection handles', () => {
  it('are made from the title, unique in the store, and kept when the title changes', async () => {
    const owner = await seller();
    const first = await made(await createCollection(owner, { title: 'Festive Picks!' }));
    expect(first.handle).toBe('festive-picks');
    expect(first.ref).toBe('festive-picks');
    expect(first.kind).toBe('MANUAL');
    expect(first.visible).toBe(true);

    const second = await made(await createCollection(owner, { title: 'Festive picks' }));
    expect(second.handle).toBe('festive-picks-2');

    const renamed = await made(await updateCollection(owner, first.id, { title: 'Diwali' }), 200);
    expect(renamed.title).toBe('Diwali');
    expect(renamed.handle).toBe('festive-picks');

    // Another store may use the same handle.
    const other = await seller();
    const theirs = await made(await createCollection(other, { title: 'Festive picks' }));
    expect(theirs.handle).toBe('festive-picks');
  });

  it('may be chosen, in a valid form, if no other collection has it', async () => {
    const owner = await seller();
    const one = await made(await createCollection(owner, { title: 'One', handle: 'rice-and-dal' }));
    expect(one.handle).toBe('rice-and-dal');

    for (const handle of [
      'Rice And Dal!',
      'rice--dal',
      '-rice',
      'a'.repeat(61),
      'a'.repeat(24).replace(/a/g, 'b'),
    ]) {
      const res = await createCollection(owner, { title: 'Two', handle });
      expect(res.status, handle).toBe(422);
    }
    const taken = await createCollection(owner, { title: 'Two', handle: 'rice-and-dal' });
    expect(taken.status).toBe(422);
    expect(JSON.stringify(taken.body)).toMatch(/already uses this web address/);

    const two = await made(await createCollection(owner, { title: 'Two' }));
    const clash = await updateCollection(owner, two.id, { handle: 'rice-and-dal' });
    expect(clash.status).toBe(422);
    const moved = await made(await updateCollection(owner, two.id, { handle: 'dal-only' }), 200);
    expect(moved.handle).toBe('dal-only');
    expect(await StoreCollection.countDocuments({ seller: owner.seller._id })).toBe(2);
  });

  it('helpers: never id-like, always within the length, suffixes when taken', () => {
    expect(handleFromTitle('  Ārogya  Rice  ')).toBe('arogya-rice');
    expect(handleFromTitle('!!!')).toBe('collection');
    expect(handleFromTitle('a'.repeat(24).replace(/a/g, 'c'))).toMatch(/^c-/);
    expect(handleFromTitle('x'.repeat(80))).toHaveLength(60);
    expect(uniqueHandle('rice', new Set(['rice', 'rice-2']))).toBe('rice-3');
    expect(uniqueHandle('x'.repeat(60), new Set(['x'.repeat(60)]))).toHaveLength(60);
    expect(isValidHandle('0123456789abcdef01234567')).toBe(false);
    expect(isValidHandle('ok')).toBe(true);
  });
});

describe('category collections', () => {
  it('need an active category and take no picked products', async () => {
    const owner = await seller();
    const item = await product(owner.seller);
    const none = await createCollection(owner, { title: 'Grains', kind: 'CATEGORY' });
    expect(none.status).toBe(422);

    const off = await category('Off');
    await Category.updateOne({ _id: off._id }, { $set: { isActive: false } });
    const inactive = await createCollection(owner, {
      title: 'Grains',
      kind: 'CATEGORY',
      categoryId: String(off._id),
    });
    expect(inactive.status).toBe(422);

    const grains = await category('Grains');
    const withPicks = await createCollection(owner, {
      title: 'Grains',
      kind: 'CATEGORY',
      categoryId: String(grains._id),
      productIds: [String(item._id)],
    });
    expect(withPicks.status).toBe(422);

    const ok = await made(
      await createCollection(owner, {
        title: 'Grains',
        kind: 'CATEGORY',
        categoryId: String(grains._id),
      }),
    );
    expect(ok.kind).toBe('CATEGORY');
    expect(ok.category).toEqual({ id: String(grains._id), name: 'Grains', active: true });
    expect(ok.productIds).toEqual([]);
  });

  it('switching kind keeps one meaning: category clears picks, manual clears the category', async () => {
    const owner = await seller();
    const item = await product(owner.seller);
    const grains = await category('Grains');
    const picked = await made(
      await createCollection(owner, { title: 'Mixed', productIds: [String(item._id)] }),
    );
    const toCategory = await made(
      await updateCollection(owner, picked.id, {
        kind: 'CATEGORY',
        categoryId: String(grains._id),
      }),
      200,
    );
    expect(toCategory.productIds).toEqual([]);
    expect(toCategory.category.id).toBe(String(grains._id));

    const back = await made(
      await updateCollection(owner, picked.id, { kind: 'MANUAL', productIds: [String(item._id)] }),
      200,
    );
    expect(back.category).toBeNull();
    expect(back.productIds).toEqual([String(item._id)]);
  });

  it("show the seller's own on-sale products of the category and its subcategories", async () => {
    const owner = await seller();
    await openStore(owner);
    const grains = await category('Grains');
    const rice = await category('Rice', grains);
    const other = await category('Oil');
    const inGrains = await product(owner.seller, {}, { category: grains._id, name: 'Wheat' });
    const inRice = await product(owner.seller, {}, { category: rice._id, name: 'Basmati' });
    await product(owner.seller, {}, { category: other._id, name: 'Sesame oil' });
    await product(
      owner.seller,
      {},
      { category: rice._id, name: 'Draft rice', status: PRODUCT_STATUS.DRAFT },
    );
    const someoneElse = await seller();
    await product(someoneElse.seller, {}, { category: rice._id, name: 'Their rice' });

    const collection = await made(
      await createCollection(owner, {
        title: 'Grains',
        kind: 'CATEGORY',
        categoryId: String(grains._id),
      }),
    );
    const res = await publicCollection(slugOf(owner), collection.handle);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const ids = res.body.data.map((item) => item.id).sort();
    expect(ids).toEqual([String(inGrains._id), String(inRice._id)].sort());
    expect(res.body.meta.sort).toBe('newest');
    expect(res.body.meta.collection).toMatchObject({
      ref: 'grains',
      title: 'Grains',
      kind: 'CATEGORY',
    });
  });
});

/* ========================================================================== *
 * Collection pages
 * ========================================================================== */

describe('collection pages', () => {
  it("open by handle or id, in the seller's order, or a chosen sort, paged", async () => {
    const owner = await seller();
    await openStore(owner);
    const cheap = await product(owner.seller, {
      retailPrice: toMinor('100.00'),
      mrp: toMinor('200.00'),
    });
    const dear = await product(owner.seller, {
      retailPrice: toMinor('900.00'),
      mrp: toMinor('999.00'),
    });
    const mid = await product(owner.seller, {
      retailPrice: toMinor('400.00'),
      mrp: toMinor('599.00'),
    });
    const hidden = await product(owner.seller, {}, { status: PRODUCT_STATUS.DRAFT });
    const order = [mid, hidden, dear, cheap].map((doc) => String(doc._id));
    const collection = await made(
      await createCollection(owner, { title: 'Picks', productIds: order }),
    );

    const byHandle = await publicCollection(slugOf(owner), 'picks');
    expect(byHandle.status, JSON.stringify(byHandle.body)).toBe(200);
    expect(byHandle.body.data.map((item) => item.id)).toEqual(
      [mid, dear, cheap].map((doc) => String(doc._id)),
    );
    expect(byHandle.body.meta.sort).toBe('featured');
    expect(byHandle.body.meta.pagination.total).toBe(3);
    expect(byHandle.body.meta.store.slug).toBe(slugOf(owner));
    expect(byHandle.body.meta.store.navigation.policies).toHaveLength(
      STORE_PLATFORM_POLICIES.length,
    );

    const byId = await publicCollection(slugOf(owner), collection.id, '?sort=price_asc');
    expect(byId.status).toBe(200);
    expect(byId.body.data.map((item) => item.id)).toEqual(
      [cheap, mid, dear].map((doc) => String(doc._id)),
    );

    const paged = await publicCollection(slugOf(owner), 'picks', '?limit=2&page=2');
    expect(paged.body.data.map((item) => item.id)).toEqual([String(cheap._id)]);

    const bad = await publicCollection(slugOf(owner), 'picks', '?sort=relevance');
    expect(bad.status).toBe(422);
    const widen = await publicCollection(slugOf(owner), 'picks', `?sellerId=${owner.seller._id}`);
    expect(widen.status).toBe(422);
  });

  it('hidden, unknown and other stores’ collections are the same 404', async () => {
    const owner = await seller();
    await openStore(owner);
    const item = await product(owner.seller);
    const hiddenOne = await made(
      await createCollection(owner, {
        title: 'Secret',
        productIds: [String(item._id)],
        visible: false,
      }),
    );
    const other = await seller();
    await openStore(other);
    const theirs = await made(await createCollection(other, { title: 'Theirs' }));

    const answers = [
      await publicCollection(slugOf(owner), hiddenOne.handle),
      await publicCollection(slugOf(owner), hiddenOne.id),
      await publicCollection(slugOf(owner), 'no-such-thing'),
      await publicCollection(slugOf(owner), theirs.handle),
      await publicCollection(slugOf(owner), theirs.id),
    ];
    for (const res of answers) {
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('COLLECTION_NOT_FOUND');
      expect(res.body.message).toBe(answers[0].body.message);
    }

    const shown = await made(await updateCollection(owner, hiddenOne.id, { visible: true }), 200);
    expect(shown.visible).toBe(true);
    expect((await publicCollection(slugOf(owner), 'secret')).status).toBe(200);
  });

  it('a store that is not open has no collection pages', async () => {
    const owner = await seller();
    const collection = await made(await createCollection(owner, { title: 'Early' }));
    const res = await publicCollection(slugOf(owner), collection.handle);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('STORE_NOT_FOUND');
  });

  it('another seller cannot see, change or delete a collection', async () => {
    const owner = await seller();
    const collection = await made(await createCollection(owner, { title: 'Mine' }));
    const intruder = await seller();
    const read = await authed(intruder.token).get(`${DESIGN}/collections/${collection.id}`);
    const change = await updateCollection(intruder, collection.id, { visible: false });
    const remove = await authed(intruder.token).delete(`${DESIGN}/collections/${collection.id}`);
    for (const res of [read, change, remove]) expect(res.status).toBe(404);
    const stored = await StoreCollection.findById(collection.id).lean();
    expect(stored.visible).toBe(true);
  });
});

/* ========================================================================== *
 * Menus
 * ========================================================================== */

describe('menus', () => {
  it('save typed links to the store’s own pages, as a draft until published', async () => {
    const owner = await seller();
    await openStore(owner);
    const item = await product(owner.seller);
    const collection = await made(
      await createCollection(owner, { title: 'Weekly', productIds: [String(item._id)] }),
    );
    await savePages(owner, { about: { body: 'Family grocers since 1980.' } });

    const res = await saveNavigation(owner, {
      header: [
        { label: 'Home', link: { kind: 'storeHome' } },
        { label: 'Everything', link: { kind: 'catalog' } },
        { label: 'Weekly picks', link: { kind: 'collection', collectionId: collection.id } },
        { label: 'Our rice', link: { kind: 'product', productId: String(item._id) } },
        { label: 'Masala', link: { kind: 'storeSearch', q: 'masala' } },
      ],
      footer: [
        { label: 'About', link: { kind: 'page', page: 'about' } },
        { label: 'Contact', link: { kind: 'page', page: 'contact' } },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.design.draft.navigation.header).toHaveLength(5);
    expect(res.body.data.design.hasUnpublishedChanges).toBe(true);
    expect(res.body.data.references.products[String(item._id)]).toBeTruthy();

    // Nothing of it public before publishing: the default menus meanwhile.
    const before = await publicStore(slugOf(owner));
    expect(before.body.data.store.navigation.header.map((entry) => entry.label)).toEqual([
      'Home',
      'All products',
    ]);
    expect(before.body.data.store.navigation.footer.map((entry) => entry.label)).toEqual([
      'Contact',
    ]);
    expect((await publicPage(slugOf(owner), 'about')).status).toBe(404);
    expect((await publicPage(slugOf(owner), 'contact')).status).toBe(200);

    expect((await publishDesign(owner)).status).toBe(200);
    const after = await publicStore(slugOf(owner));
    const nav = after.body.data.store.navigation;
    const base = `/store/${slugOf(owner)}`;
    expect(nav.header.map((entry) => [entry.label, entry.link.href])).toEqual([
      ['Home', base],
      ['Everything', `${base}/products`],
      ['Weekly picks', `${base}/collections/weekly`],
      ['Our rice', expect.stringMatching(new RegExp(`^${base}/products/`))],
      ['Masala', `${base}?q=masala`],
    ]);
    expect(nav.footer.map((entry) => entry.link.href)).toEqual([
      `${base}/pages/about`,
      `${base}/pages/contact`,
    ]);
    expect(nav.policies.map((policy) => policy.href)).toEqual(
      STORE_PLATFORM_POLICIES.map((policy) => policy.href),
    );
  });

  it('refuse anything but typed links, and enforce counts and lengths', async () => {
    const owner = await seller();
    const link = { kind: 'storeHome' };
    const bad = [
      { header: [{ label: 'Out', link: { kind: 'url', href: 'https://evil.test' } }] },
      { header: [{ label: 'Out', link: { kind: 'storeHome', href: 'https://evil.test' } }] },
      { header: [{ label: 'x'.repeat(STORE_NAVIGATION_LIMITS.labelMax + 1), link }] },
      { header: [{ label: '', link }] },
      { header: [{ label: 'Hi', link, extra: true }] },
      {
        header: Array.from({ length: STORE_NAVIGATION_LIMITS.headerMax + 1 }, () => ({
          label: 'Hi',
          link,
        })),
      },
      {
        footer: Array.from({ length: STORE_NAVIGATION_LIMITS.footerMax + 1 }, () => ({
          label: 'Hi',
          link,
        })),
      },
      { header: [{ label: 'Hi', link: { kind: 'page', page: 'returns' } }] },
      { header: [], footer: [], sidebar: [] },
    ];
    for (const body of bad) {
      const res = await saveNavigation(owner, body);
      expect(res.status, JSON.stringify(body).slice(0, 120)).toBe(422);
    }
    const stored = await Store.findOne({ seller: owner.seller._id }).lean();
    expect(stored.design?.draft?.navigation?.header ?? []).toEqual([]);
  });

  it("refuse another seller's products and collections", async () => {
    const owner = await seller();
    const other = await seller();
    const theirProduct = await product(other.seller);
    const theirCollection = await made(await createCollection(other, { title: 'Theirs' }));
    const res = await saveNavigation(owner, {
      header: [
        { label: 'P', link: { kind: 'product', productId: String(theirProduct._id) } },
        { label: 'C', link: { kind: 'collection', collectionId: theirCollection.id } },
      ],
    });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('NAVIGATION_INVALID');
    expect(res.body.errors.map((error) => error.field).sort()).toEqual([
      'navigation.header.0.link',
      'navigation.header.1.link',
    ]);
  });

  it('leave out links to nothing, and show default menus when none are set', async () => {
    const owner = await seller();
    await openStore(owner);
    const draftProduct = await product(owner.seller, {}, { status: PRODUCT_STATUS.DRAFT });
    const hiddenOne = await made(
      await createCollection(owner, { title: 'Hidden', visible: false }),
    );
    await saveNavigation(owner, {
      header: [
        { label: 'Hidden', link: { kind: 'collection', collectionId: hiddenOne.id } },
        { label: 'Draft', link: { kind: 'product', productId: String(draftProduct._id) } },
        { label: 'About', link: { kind: 'page', page: 'about' } },
        { label: 'Shop', link: { kind: 'catalog' } },
      ],
    });
    await publishDesign(owner);
    const nav = (await publicStore(slugOf(owner))).body.data.store.navigation;
    expect(nav.header.map((entry) => entry.label)).toEqual(['Shop']);
    // Footer not set: the default, with About left out (no About page) and Contact kept.
    expect(nav.footer.map((entry) => entry.label)).toEqual(['Contact']);

    await saveNavigation(owner, { header: [], footer: [] });
    await savePages(owner, { about: { body: 'Hello.' } });
    await publishDesign(owner);
    const defaults = (await publicStore(slugOf(owner))).body.data.store.navigation;
    expect(defaults.header.map((entry) => entry.link.kind)).toEqual(['storeHome', 'catalog']);
    expect(defaults.footer.map((entry) => entry.label)).toEqual(['About us', 'Contact']);
  });

  it('a collection in a menu cannot be deleted; publish re-checks the menus', async () => {
    const owner = await seller();
    await openStore(owner);
    const collection = await made(await createCollection(owner, { title: 'Menu one' }));
    await saveNavigation(owner, {
      footer: [{ label: 'Menu one', link: { kind: 'collection', collectionId: collection.id } }],
    });
    const refused = await authed(owner.token).delete(`${DESIGN}/collections/${collection.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('COLLECTION_IN_USE');

    // Gone behind the editor's back: publishing names the broken link.
    await StoreCollection.deleteOne({ _id: collection.id });
    const res = await publishDesign(owner);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('NAVIGATION_INVALID');
    expect(res.body.errors[0].field).toBe('navigation.footer.0.link');
  });
});

/* ========================================================================== *
 * Pages
 * ========================================================================== */

describe('pages', () => {
  it('About is checked, a draft until published, and removable', async () => {
    const owner = await seller();
    await openStore(owner);
    const tooLong = await savePages(owner, {
      about: { body: 'x'.repeat(STORE_NAVIGATION_LIMITS.aboutBodyMax + 1) },
    });
    expect(tooLong.status).toBe(422);
    expect((await savePages(owner, { about: { body: '' } })).status).toBe(422);
    expect((await savePages(owner, { about: { body: 'Hi', html: '<b>x</b>' } })).status).toBe(422);
    expect((await savePages(owner, { returns: { body: 'Refund in 30 days' } })).status).toBe(422);

    const saved = await savePages(owner, {
      about: { heading: 'Our story', body: '**Three** generations\n- Fresh\n- Local' },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data.design.draft.pages.about.heading).toBe('Our story');
    expect((await publicPage(slugOf(owner), 'about')).status).toBe(404);

    await publishDesign(owner);
    const page = await publicPage(slugOf(owner), 'about');
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect(page.body.data.page).toEqual({
      key: 'about',
      heading: 'Our story',
      body: '**Three** generations\n- Fresh\n- Local',
    });
    expect(page.body.data.store.navigation.footer.map((entry) => entry.label)).toContain(
      'About us',
    );

    await savePages(owner, { about: null });
    await publishDesign(owner);
    expect((await publicPage(slugOf(owner), 'about')).status).toBe(404);
    expect((await publicPage(slugOf(owner), 'returns')).status).toBe(422);
  });

  it("Contact shows the store's details, the address only when the store shows it", async () => {
    const owner = await seller();
    await openStore(owner);
    await Store.updateOne(
      { seller: owner.seller._id },
      { $set: { 'contact.addressLine': '12 Market Road', 'contact.city': 'Chennai' } },
    );
    await savePages(owner, { about: null });
    await publishDesign(owner);
    const hidden = await publicPage(slugOf(owner), 'contact');
    expect(hidden.status, JSON.stringify(hidden.body)).toBe(200);
    expect(hidden.body.data.page).toEqual({
      key: 'contact',
      email: 'shop@example.com',
      phone: '9876543210',
      address: null,
    });

    await Store.updateOne({ seller: owner.seller._id }, { $set: { 'contact.showAddress': true } });
    const shown = await publicPage(slugOf(owner), 'contact');
    expect(shown.body.data.page.address).toBe('12 Market Road, Chennai');
  });
});

/* ========================================================================== *
 * Sections, preview, revisions
 * ========================================================================== */

describe('sections, preview and revisions', () => {
  it('section links reach collections and pages; featured collections link to their page', async () => {
    const owner = await seller();
    await openStore(owner);
    const grains = await category('Grains');
    const wheat = await product(owner.seller, {}, { category: grains._id });
    const collection = await made(
      await createCollection(owner, {
        title: 'Grains',
        kind: 'CATEGORY',
        categoryId: String(grains._id),
      }),
    );
    await savePages(owner, { about: { body: 'About us.' } });
    const res = await saveSections(owner, [
      {
        type: 'hero',
        settings: {
          heading: 'Fresh grains',
          cta: { label: 'See grains', link: { kind: 'collection', collectionId: collection.id } },
        },
      },
      { type: 'featuredCollection', settings: { collectionId: collection.id } },
      {
        type: 'richText',
        settings: { body: 'Read about us' },
      },
    ]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await publishDesign(owner);

    const sections = (await publicStore(slugOf(owner))).body.data.store.sections;
    const base = `/store/${slugOf(owner)}`;
    expect(sections[0].cta.link).toEqual({
      kind: 'collection',
      ref: 'grains',
      href: `${base}/collections/grains`,
    });
    expect(sections[1].collection).toEqual({ ref: 'grains', href: `${base}/collections/grains` });
    expect(sections[1].products.map((item) => item.id)).toEqual([String(wheat._id)]);

    // Hidden: the featured section and the button go.
    await updateCollection(owner, collection.id, { visible: false });
    const after = (await publicStore(slugOf(owner))).body.data.store.sections;
    expect(after.map((section) => section.type)).toEqual(['hero', 'richText']);
    expect(after[0].cta).toBeNull();
  });

  it('the preview shows the draft menus and About page, to the owner only', async () => {
    const owner = await seller();
    await openStore(owner);
    await saveNavigation(owner, { header: [{ label: 'Draft menu', link: { kind: 'catalog' } }] });
    await savePages(owner, { about: { body: 'Draft about text.' } });

    const preview = await authed(owner.token).get(`${DESIGN}/preview`);
    expect(preview.status).toBe(200);
    expect(preview.headers['cache-control']).toBe('private, no-store');
    expect(preview.body.data.preview.store.navigation.header[0].label).toBe('Draft menu');
    expect(preview.body.data.preview.about).toEqual({ heading: null, body: 'Draft about text.' });

    const other = await seller();
    const theirs = await authed(other.token).get(`${DESIGN}/preview`);
    expect(JSON.stringify(theirs.body)).not.toMatch(/Draft menu|Draft about text/);
    expect((await api().get(`${DESIGN}/preview`)).status).toBe(401);
    expect(JSON.stringify((await publicStore(slugOf(owner))).body)).not.toMatch(/Draft menu/);
  });

  it('revisions carry the menus and About page, and restore them into the draft', async () => {
    const owner = await seller();
    await openStore(owner);
    await saveNavigation(owner, { header: [{ label: 'First', link: { kind: 'catalog' } }] });
    await savePages(owner, { about: { body: 'First about.' } });
    expect((await publishDesign(owner)).status).toBe(200);
    expect(await StoreRevision.countDocuments({ seller: owner.seller._id })).toBe(1);

    await saveNavigation(owner, { header: [{ label: 'Second', link: { kind: 'catalog' } }] });
    await savePages(owner, { about: null });
    await publishDesign(owner);

    const list = await authed(owner.token).get(`${DESIGN}/revisions`);
    expect(list.status).toBe(200);
    const v1 = list.body.data.revisions.find((revision) => revision.version === 1);
    expect(v1.config.navigation.header[0].label).toBe('First');
    expect(v1.config.pages.about.body).toBe('First about.');

    const restored = await authed(owner.token).post(`${DESIGN}/revisions/1/restore`).send({});
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(restored.body.data.design.draft.navigation.header[0].label).toBe('First');
    expect(restored.body.data.design.draft.pages.about.body).toBe('First about.');
    expect((await publicStore(slugOf(owner))).body.data.store.navigation.header[0].label).toBe(
      'Second',
    );
  });

  it('a design published before S6c reads as no menus and no About page', async () => {
    const owner = await seller();
    await openStore(owner);
    await publishDesign(owner);
    await Store.collection.updateOne(
      { seller: owner.seller._id },
      { $unset: { 'design.published.navigation': '', 'design.published.pages': '' } },
    );
    const res = await publicStore(slugOf(owner));
    expect(res.status).toBe(200);
    expect(res.body.data.store.navigation.header.map((entry) => entry.label)).toEqual([
      'Home',
      'All products',
    ]);
    expect((await publicPage(slugOf(owner), 'about')).status).toBe(404);
  });
});

/* ========================================================================== *
 * Search narrowing, migration
 * ========================================================================== */

describe('search narrowing', () => {
  it('a client cannot send product ids to any search', async () => {
    const owner = await seller();
    await openStore(owner);
    const item = await product(owner.seller);
    // The marketplace search drops unknown fields: the list is not narrowed.
    const catalog = await api().get(
      `/api/v1/catalog/search?sellerId=${owner.seller._id}&productIds=${item._id}`,
    );
    expect(catalog.status).toBe(200);
    expect(catalog.body.data.length).toBeGreaterThan(1);
    // The store search refuses them.
    const store = await api().get(`${PUBLIC}/${slugOf(owner)}/products?productIds=${item._id}`);
    expect(store.status).toBe(422);
  });
});

describe('migration 040', () => {
  it('is owner-gated, backfills missing handles uniquely per store, and runs once', async () => {
    expect(OWNER_GATED_MIGRATIONS['040-store-collection-handles']).toBeTruthy();
    expect(
      partitionPending([{ name: '040-store-collection-handles' }], new Set()).runnable,
    ).toEqual([]);

    const owner = await seller();
    const kept = await made(await createCollection(owner, { title: 'Festive picks' }));
    const store = await Store.findOne({ seller: owner.seller._id }).lean();
    // Two made before S6c, without a handle (straight into the database).
    await StoreCollection.collection.insertMany([
      { store: store._id, seller: owner.seller._id, title: 'Festive picks', products: [] },
      { store: store._id, seller: owner.seller._id, title: 'Festive picks', products: [] },
    ]);

    const migration = await import('../../migrations/040-store-collection-handles.js');
    expect(migration.name).toBe('040-store-collection-handles');
    const logger = { info: vi.fn() };
    await migration.up({ logger });
    const handles = (await StoreCollection.find({ seller: owner.seller._id }).lean())
      .map((row) => row.handle)
      .sort();
    expect(handles).toEqual(['festive-picks', 'festive-picks-2', 'festive-picks-3']);
    expect((await StoreCollection.findById(kept.id).lean()).handle).toBe('festive-picks');

    await migration.up({ logger });
    expect(logger.info).toHaveBeenCalledWith('Collection handles backfilled', {
      found: 0,
      written: 0,
    });
    const names = (await StoreCollection.collection.indexes()).map((index) => index.name);
    expect(names).toContain('storecollection_seller_handle');
  });

  it('a collection without a handle is still reached by its id, and gets one when edited', async () => {
    const owner = await seller();
    await openStore(owner);
    const store = await Store.findOne({ seller: owner.seller._id }).lean();
    const { insertedId } = await StoreCollection.collection.insertOne({
      store: store._id,
      seller: owner.seller._id,
      title: 'Old one',
      products: [],
    });
    const res = await publicCollection(slugOf(owner), String(insertedId));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.meta.collection.ref).toBe(String(insertedId));

    const edited = await made(
      await updateCollection(owner, String(insertedId), { description: 'Now with a handle' }),
      200,
    );
    expect(edited.handle).toBe('old-one');
  });
});
