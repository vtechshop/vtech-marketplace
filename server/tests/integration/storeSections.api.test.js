import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  STORE HOME PAGE SECTIONS (SaaS S6b): sections, pictures, collections,
 *  the owner's preview, and what shoppers see
 * ==========================================================================
 *
 * What these pin down:
 *
 *   every section route needs BOTH switches (`stores` and `storeBuilder`)
 *   all ten section types save; sections are added, moved and removed by
 *     saving the list, and keep their ids
 *   every setting is checked on the server: unknown types and fields,
 *     outside links, over-long text, missing choices, too many sections are
 *     refused, and nothing is saved
 *   a section can only name the store's OWN products, collections and
 *     uploaded pictures (and real categories); a picture's address always
 *     comes from the store's upload record, never from the request
 *   shoppers see the PUBLISHED sections, only while `storeBuilder` is on;
 *     links resolve to the store's own paths; products follow the usual
 *     visibility rules; a section with nothing to show is left out
 *   trust badges say only what real data supports
 *   the preview is the signed-in owner's own draft, never cached, never
 *     reachable by anyone else
 *   collections: the seller's own products only, per-store limit, cannot be
 *     deleted while a section uses them, invisible to other sellers
 *   publishing re-checks everything; revisions carry the sections
 *   migration 039 is owner-gated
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

let uploadCount = 0;
vi.mock('../../src/config/storage.js', async (importOriginal) => {
  const actual = await importOriginal();
  const { default: env } = await import('../../src/config/env.js');
  return {
    ...actual,
    uploadAsset: vi.fn(async (_buffer, { folder, filename }) => {
      uploadCount += 1;
      return {
        publicId: `${env.CLOUDINARY_FOLDER}/${folder}/section-${uploadCount}`,
        resourceType: 'image',
        format: 'png',
        bytes: 68,
        originalFilename: filename,
        visibility: 'PUBLIC',
        url: `https://cdn.test/${folder}/section-${uploadCount}.png`,
      };
    }),
    deleteAsset: vi.fn(async () => ({ result: 'ok' })),
  };
});

const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { makeSeller, makeProduct, b2cConfig } = await import('../helpers/factories.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { CHANNELS, PRODUCT_STATUS } = await import('../../src/constants/status.js');
const { STORE_SECTION_TYPES, STORE_SECTIONS_MAX, STORE_COLLECTION_LIMITS } =
  await import('../../src/constants/storeSections.js');
const { toMinor } = await import('../../src/utils/money.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Store } = await import('../../src/models/Store.js');
const { default: Product } = await import('../../src/models/Product.js');
const { default: Category } = await import('../../src/models/Category.js');
const { default: StoreImage } = await import('../../src/models/StoreImage.js');
const { default: StoreCollection } = await import('../../src/models/StoreCollection.js');
const { default: StoreRevision } = await import('../../src/models/StoreRevision.js');
const { default: AuditLog, AUDIT_ACTIONS } = await import('../../src/models/AuditLog.js');
const { default: platformSettingsService } =
  await import('../../src/services/platformSettings.service.js');
const { default: sellerVisibility } =
  await import('../../src/services/sellerVisibility.service.js');
const { OWNER_GATED_MIGRATIONS, partitionPending } =
  await import('../../scripts/lib/migrationGates.js');

const STORE = '/api/v1/vendor/store';
const DESIGN = `${STORE}/design`;
const PUBLIC = '/api/v1/stores';

/** A 1×1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

beforeEach(async () => {
  flags.preview = ['stores', 'storeBuilder'];
  uploadCount = 0;
  platformSettingsService.invalidate();
  sellerVisibility.invalidate();
  // Available in preview is not on: an administrator switches both on.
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

async function setCod(cod) {
  const res = await authed(await admin())
    .patch('/api/v1/admin/settings')
    .send({ cod });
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
  doc.status = PRODUCT_STATUS.PUBLISHED;
  doc.publishedAt = new Date();
  await doc.save();
  return doc;
}

/** Open the store: everything readiness needs, then publish it. */
async function openStore(owner) {
  await Store.updateOne(
    { seller: owner.seller._id },
    {
      $set: {
        'branding.logo': { publicId: 'test/stores/logo', url: 'https://cdn.test/logo.png' },
        'contact.email': 'shop@example.com',
        'contact.phone': '9876543210',
        'contact.addressLine': '12 Market Road',
        'contact.city': 'Chennai',
      },
    },
  );
  await product(owner.seller);
  const res = await authed(owner.token).post(`${STORE}/publish`).send({});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

async function upload(owner) {
  const res = await authed(owner.token).post(`${DESIGN}/images`).attach('file', PNG, 'section.png');
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.image;
}

const saveSections = (owner, sections) =>
  authed(owner.token).put(`${DESIGN}/sections`).send({ sections });
const publishDesign = (owner) => authed(owner.token).post(`${DESIGN}/publish`).send({});
const publicStore = (slug) => api().get(`${PUBLIC}/${slug}`);
const createCollection = (owner, body) =>
  authed(owner.token).post(`${DESIGN}/collections`).send(body);

async function category(name = 'Spices') {
  const slug = `${name.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`;
  return Category.create({ name, slug, path: `/${slug}`, depth: 0 });
}

/** One of every section type, for a store with a product, a collection and a picture. */
async function everySection(owner) {
  const item = await product(owner.seller);
  const cat = await category();
  await product(owner.seller, {}, { category: cat._id });
  const image = await upload(owner);
  const collection = await createCollection(owner, {
    title: 'Festive picks',
    productIds: [String(item._id)],
  });
  expect(collection.status, JSON.stringify(collection.body)).toBe(201);
  const collectionId = collection.body.data.collection.id;
  return {
    item,
    image,
    collectionId,
    sections: [
      {
        type: 'hero',
        settings: {
          heading: 'Fresh every morning',
          subheading: 'Straight from the farm',
          image: { publicId: image.publicId, alt: 'Our shop front' },
          cta: { label: 'Shop rice', link: { kind: 'storeSearch', q: 'rice' } },
          align: 'center',
        },
      },
      { type: 'featuredCollection', settings: { collectionId, maxItems: 4, layout: 'carousel' } },
      { type: 'productGrid', settings: { title: 'New in', source: 'newest', maxItems: 8 } },
      {
        type: 'productGrid',
        settings: { title: 'Spices', source: 'category', categoryId: String(cat._id) },
      },
      {
        type: 'imageWithText',
        settings: {
          image: { publicId: image.publicId },
          heading: 'Our story',
          body: 'Three generations of grocers.',
          imageSide: 'right',
        },
      },
      {
        type: 'richText',
        settings: { heading: 'Why us', body: '**Fresh** stock\n- Daily\n- Local' },
      },
      {
        type: 'banner',
        settings: {
          image: { publicId: image.publicId, alt: 'Sale' },
          link: { kind: 'product', productId: String(item._id) },
        },
      },
      {
        type: 'testimonials',
        settings: { title: 'Kind words', items: [{ quote: 'Lovely rice.', name: 'Asha' }] },
      },
      {
        type: 'faq',
        settings: { items: [{ question: 'Do you deliver?', answer: 'Yes, in Chennai.' }] },
      },
      { type: 'contact', settings: { showEmail: true, showPhone: true, showAddress: true } },
      { type: 'trustBadges', settings: { badges: ['replacement', 'cashOnDelivery'] } },
    ],
  };
}

/* ========================================================================== *
 * Switches
 * ========================================================================== */

describe('the section routes need both switches', () => {
  it('answers 403 FEATURE_DISABLED without storeBuilder, and without stores', async () => {
    const owner = await seller();
    const calls = [
      () => authed(owner.token).put(`${DESIGN}/sections`).send({ sections: [] }),
      () => authed(owner.token).get(`${DESIGN}/preview`),
      () => authed(owner.token).get(`${DESIGN}/collections`),
      () => authed(owner.token).post(`${DESIGN}/collections`).send({ title: 'Picks' }),
      () => authed(owner.token).post(`${DESIGN}/images`).attach('file', PNG, 'x.png'),
    ];
    for (const preview of [['stores'], []]) {
      flags.preview = preview;
      platformSettingsService.invalidate();
      for (const call of calls) {
        const res = await call();
        expect(res.status, JSON.stringify(res.body)).toBe(403);
        expect(res.body.code).toBe('FEATURE_DISABLED');
      }
    }
  });
});

/* ========================================================================== *
 * Saving: all ten types, add, move, remove
 * ========================================================================== */

describe('the home page draft', () => {
  it('saves all ten section types, each given an id, without touching the theme', async () => {
    const owner = await seller();
    await authed(owner.token).put(`${DESIGN}/theme`).send({ preset: 'bold' });
    const { sections, image, item } = await everySection(owner);
    expect(new Set(sections.map((section) => section.type))).toEqual(new Set(STORE_SECTION_TYPES));

    const res = await saveSections(owner, sections);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const saved = res.body.data.design.draft.homepage.sections;
    expect(saved.map((section) => section.type)).toEqual(sections.map((section) => section.type));
    saved.forEach((section) => expect(section.id).toMatch(/^sec_[a-z0-9]+$/));
    expect(new Set(saved.map((section) => section.id)).size).toBe(saved.length);
    // Defaults filled in, text trimmed, picture address from the upload record.
    expect(saved[0].settings).toMatchObject({
      heading: 'Fresh every morning',
      image: { publicId: image.publicId, url: image.url, alt: 'Our shop front' },
      align: 'center',
    });
    expect(saved[2].settings).toMatchObject({ categoryId: null, productIds: [] });
    expect(res.body.data.design.draft.theme.preset).toBe('bold');
    expect(res.body.data.design.hasUnpublishedChanges).toBe(true);
    // The editor gets the names of the products the sections name (ids only are stored).
    expect(res.body.data.references.products[String(item._id)]).toMatchObject({
      name: item.name,
      status: 'PUBLISHED',
    });

    const audit = await AuditLog.findOne({ action: AUDIT_ACTIONS.STORE_DESIGN_UPDATED })
      .sort({ createdAt: -1 })
      .lean();
    expect(audit.message).toContain('11 sections');
  });

  it('moves and removes sections by saving the list, and keeps each id', async () => {
    const owner = await seller();
    const first = await saveSections(owner, [
      { type: 'richText', settings: { body: 'One' } },
      { type: 'richText', settings: { body: 'Two' } },
      { type: 'faq', settings: { items: [{ question: 'Q', answer: 'A' }] } },
    ]);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const [one, two, faq] = first.body.data.design.draft.homepage.sections;

    // Move the FAQ to the top and drop "One".
    const moved = await saveSections(owner, [faq, two]);
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const after = moved.body.data.design.draft.homepage.sections;
    expect(after.map((section) => section.id)).toEqual([faq.id, two.id]);
    expect(after.some((section) => section.id === one.id)).toBe(false);

    // A copy with a repeated id gets a new one.
    const copied = await saveSections(owner, [faq, { ...faq }]);
    const ids = copied.body.data.design.draft.homepage.sections.map((section) => section.id);
    expect(ids[0]).toBe(faq.id);
    expect(ids[1]).not.toBe(faq.id);

    const emptied = await saveSections(owner, []);
    expect(emptied.body.data.design.draft.homepage.sections).toEqual([]);
  });
});

/* ========================================================================== *
 * Server-side validation of every setting
 * ========================================================================== */

describe('every section setting is checked on the server', () => {
  const cases = [
    [[{ type: 'script', settings: {} }], 'sections.0.type'],
    [[{ type: 'hero', settings: { heading: 'Hi', html: '<b>x</b>' } }], 'sections.0.settings'],
    [[{ type: 'hero', settings: {} }], 'sections.0.settings.heading'],
    [[{ type: 'hero', settings: { heading: 'x'.repeat(81) } }], 'sections.0.settings.heading'],
    [
      [
        {
          type: 'hero',
          settings: {
            heading: 'Hi',
            cta: { label: 'Go', link: { kind: 'url', href: 'https://evil.example' } },
          },
        },
      ],
      'sections.0.settings.cta.link.kind',
    ],
    [
      [{ type: 'banner', settings: { image: { publicId: 'p' }, link: 'https://evil.example' } }],
      'sections.0.settings.link',
    ],
    [[{ type: 'productGrid', settings: { source: 'manual' } }], 'sections.0.settings.productIds'],
    [[{ type: 'productGrid', settings: { source: 'category' } }], 'sections.0.settings.categoryId'],
    [[{ type: 'productGrid', settings: { maxItems: 100 } }], 'sections.0.settings.maxItems'],
    [
      [{ type: 'featuredCollection', settings: { collectionId: 'nope' } }],
      'sections.0.settings.collectionId',
    ],
    [[{ type: 'richText', settings: { body: 'x'.repeat(2001) } }], 'sections.0.settings.body'],
    [[{ type: 'testimonials', settings: { items: [] } }], 'sections.0.settings.items'],
    [
      [{ type: 'testimonials', settings: { items: Array(7).fill({ quote: 'Q', name: 'N' }) } }],
      'sections.0.settings.items',
    ],
    [
      [{ type: 'faq', settings: { items: Array(13).fill({ question: 'Q', answer: 'A' }) } }],
      'sections.0.settings.items',
    ],
    [
      [{ type: 'contact', settings: { showEmail: false, showPhone: false } }],
      'sections.0.settings',
    ],
    [
      [{ type: 'trustBadges', settings: { badges: ['freeDelivery', 'freeDelivery'] } }],
      'sections.0.settings.badges',
    ],
    [
      [{ type: 'trustBadges', settings: { badges: ['bestPrices'] } }],
      'sections.0.settings.badges.0',
    ],
    [Array(STORE_SECTIONS_MAX + 1).fill({ type: 'richText', settings: { body: 'x' } }), 'sections'],
  ];

  it.each(cases.map(([sections, field]) => ({ sections, field })))(
    'refuses a bad $field and saves nothing',
    async ({ sections, field }) => {
      const owner = await seller();
      const res = await saveSections(owner, sections);
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(res.body.errors.map((error) => error.field)).toContain(`body.${field}`);
      const store = await Store.findOne({ seller: owner.seller._id }).lean();
      expect(store.design?.draft?.homepage?.sections ?? []).toEqual([]);
    },
  );

  it('keeps text as text: markup is stored and returned verbatim, never interpreted', async () => {
    const owner = await seller();
    const res = await saveSections(owner, [
      { type: 'richText', settings: { body: '<script>alert(1)</script> **ok**' } },
    ]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.design.draft.homepage.sections[0].settings.body).toBe(
      '<script>alert(1)</script> **ok**',
    );
  });
});

/* ========================================================================== *
 * Only the store's own things
 * ========================================================================== */

describe('a section can only name the store’s own products, collections and pictures', () => {
  it('refuses another seller’s product, collection and picture', async () => {
    const owner = await seller();
    const other = await seller();
    const theirs = await product(other.seller);
    const theirCollection = await createCollection(other, { title: 'Theirs' });
    const theirImage = await upload(other);

    const cases = [
      [
        { type: 'productGrid', settings: { source: 'manual', productIds: [String(theirs._id)] } },
        'productIds.0',
      ],
      [
        {
          type: 'hero',
          settings: {
            heading: 'Hi',
            cta: { label: 'Go', link: { kind: 'product', productId: String(theirs._id) } },
          },
        },
        'cta.link',
      ],
      [
        {
          type: 'featuredCollection',
          settings: { collectionId: theirCollection.body.data.collection.id },
        },
        'collectionId',
      ],
      [{ type: 'banner', settings: { image: { publicId: theirImage.publicId } } }, 'image'],
      [
        {
          type: 'productGrid',
          settings: { source: 'category', categoryId: '64b5f0000000000000000099' },
        },
        'categoryId',
      ],
    ];
    for (const [section, field] of cases) {
      const res = await saveSections(owner, [section]);
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(res.body.code).toBe('SECTIONS_INVALID');
      expect(res.body.errors.map((error) => error.field)).toContain(`sections.0.settings.${field}`);
    }
  });

  it('takes a picture’s address from the upload record, never from the request', async () => {
    const owner = await seller();
    const image = await upload(owner);
    const res = await saveSections(owner, [
      {
        type: 'banner',
        settings: { image: { publicId: image.publicId, url: 'https://evil.example/x.png' } },
      },
    ]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.design.draft.homepage.sections[0].settings.image.url).toBe(image.url);

    const record = await StoreImage.findOne({ publicId: image.publicId }).lean();
    expect(String(record.seller)).toBe(String(owner.seller._id));
  });
});

/* ========================================================================== *
 * What shoppers see
 * ========================================================================== */

describe('shoppers see the published sections', () => {
  it('only after publishing, only while storeBuilder is on, drawn from real data', async () => {
    const owner = await seller();
    await openStore(owner);
    const { sections, item, image } = await everySection(owner);
    expect((await saveSections(owner, sections)).status).toBe(200);

    // Saved, not published: shoppers see no sections yet.
    let page = await publicStore(owner.store.slug);
    expect(page.status).toBe(200);
    expect(page.body.data.store.sections).toBeNull();

    expect((await publishDesign(owner)).status).toBe(200);
    page = await publicStore(owner.store.slug);
    const shown = page.body.data.store.sections;
    const byType = Object.fromEntries(shown.map((section) => [section.type, section]));

    expect(byType.hero).toMatchObject({
      heading: 'Fresh every morning',
      image: { url: image.url, alt: 'Our shop front' },
      cta: {
        label: 'Shop rice',
        link: { kind: 'storeSearch', q: 'rice', href: `/store/${owner.store.slug}?q=rice` },
      },
      align: 'center',
    });
    expect(byType.featuredCollection).toMatchObject({ title: 'Festive picks', layout: 'carousel' });
    expect(byType.featuredCollection.products.map((entry) => entry.id)).toEqual([String(item._id)]);
    const grids = shown.filter((section) => section.type === 'productGrid');
    expect(grids).toHaveLength(2);
    expect(grids[0].products.length).toBeGreaterThan(0);
    expect(grids[1].products).toHaveLength(1);
    // A retail shopper's product shape: no wholesale prices.
    expect(grids[0].products[0].b2b).toBeNull();
    expect(byType.banner.link).toEqual({
      kind: 'product',
      ref: String(item._id),
      href: `/store/${owner.store.slug}/products/${item._id}`,
    });
    expect(byType.richText.body).toBe('**Fresh** stock\n- Daily\n- Local');
    expect(byType.testimonials.items).toEqual([{ quote: 'Lovely rice.', name: 'Asha' }]);
    // The address stays hidden: the store has not chosen to show it.
    expect(byType.contact).toMatchObject({
      email: 'shop@example.com',
      phone: '9876543210',
      address: null,
    });
    // No storage ids reach shoppers.
    expect(JSON.stringify(shown)).not.toContain(image.publicId);

    // Switching the builder off hides the sections and deletes nothing.
    flags.preview = ['stores'];
    platformSettingsService.invalidate();
    page = await publicStore(owner.store.slug);
    expect(page.body.data.store.sections).toBeNull();
    const store = await Store.findOne({ seller: owner.seller._id }).lean();
    expect(store.design.published.homepage.sections).toHaveLength(sections.length);
  });

  it('leaves out what has nothing to show, and shows the address only when the store allows', async () => {
    const owner = await seller();
    await openStore(owner);
    const item = await product(owner.seller);
    const res = await saveSections(owner, [
      { type: 'productGrid', settings: { source: 'manual', productIds: [String(item._id)] } },
      { type: 'contact', settings: { showEmail: false, showPhone: false, showAddress: true } },
    ]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await publishDesign(owner)).status).toBe(200);

    let shown = (await publicStore(owner.store.slug)).body.data.store.sections;
    expect(shown.map((section) => section.type)).toEqual(['productGrid']);

    // The product goes off sale: its grid goes; the store shows its address: contact appears.
    await Product.updateOne({ _id: item._id }, { $set: { status: PRODUCT_STATUS.DRAFT } });
    await Store.updateOne({ seller: owner.seller._id }, { $set: { 'contact.showAddress': true } });
    shown = (await publicStore(owner.store.slug)).body.data.store.sections;
    expect(shown.map((section) => section.type)).toEqual(['contact']);
    expect(shown[0].address).toBe('12 Market Road, Chennai');
  });
});

/* ========================================================================== *
 * Trust badges: real data only
 * ========================================================================== */

describe('trust badges say only what real data supports', () => {
  async function badgesFor(owner) {
    const shown = (await publicStore(owner.store.slug)).body.data.store.sections ?? [];
    return shown.find((section) => section.type === 'trustBadges')?.badges ?? null;
  }

  it('drops free delivery while a product always charges, and names the highest threshold once none does', async () => {
    const owner = await seller();
    await openStore(owner); // its product charges ₹40 delivery with no free threshold
    await setCod({ enabled: false, maxOrderAmount: null });
    await saveSections(owner, [
      {
        type: 'trustBadges',
        settings: { badges: ['freeDelivery', 'replacement', 'cashOnDelivery'] },
      },
    ]);
    expect((await publishDesign(owner)).status).toBe(200);

    expect(await badgesFor(owner)).toEqual([{ key: 'replacement', days: 7 }]);

    await Product.updateMany(
      { seller: owner.seller._id },
      { $set: { 'b2c.freeDeliveryThresholdMinor': toMinor('499.00') } },
    );
    await product(owner.seller, { freeDeliveryThresholdMinor: toMinor('999.00') });
    await product(owner.seller, { deliveryChargeMinor: 0 });
    await setCod({ enabled: true, maxOrderAmount: toMinor('5000.00') });

    expect(await badgesFor(owner)).toEqual([
      { key: 'freeDelivery', thresholdMinor: toMinor('999.00') },
      { key: 'replacement', days: 7 },
      { key: 'cashOnDelivery', maxOrderMinor: toMinor('5000.00') },
    ]);
  });

  it('says free delivery on every order when no product charges for it', async () => {
    const owner = await seller();
    await openStore(owner);
    await Product.updateMany(
      { seller: owner.seller._id },
      { $set: { 'b2c.deliveryChargeMinor': 0 } },
    );
    await saveSections(owner, [{ type: 'trustBadges', settings: { badges: ['freeDelivery'] } }]);
    expect((await publishDesign(owner)).status).toBe(200);
    expect(await badgesFor(owner)).toEqual([{ key: 'freeDelivery', thresholdMinor: null }]);
  });
});

/* ========================================================================== *
 * The owner's preview
 * ========================================================================== */

describe('the draft preview', () => {
  it('shows the owner their draft theme and sections, before the store is even open, never cached', async () => {
    const owner = await seller();
    await product(owner.seller);
    await authed(owner.token).put(`${DESIGN}/theme`).send({ preset: 'fresh' });
    await saveSections(owner, [
      { type: 'hero', settings: { heading: 'Coming soon' } },
      { type: 'productGrid', settings: { source: 'newest' } },
    ]);

    const res = await authed(owner.token).get(`${DESIGN}/preview`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const { preview } = res.body.data;
    expect(preview.status).toBe('DRAFT');
    expect(preview.store.theme.preset).toBe('fresh');
    expect(preview.store.slug).toBe(owner.store.slug);
    expect(preview.sections.map((section) => section.type)).toEqual(['hero', 'productGrid']);
    expect(preview.hasUnpublishedChanges).toBe(true);

    // The public page knows nothing of it: the store is not open.
    expect((await publicStore(owner.store.slug)).status).toBe(404);
  });

  it('is the signed-in owner’s alone', async () => {
    const owner = await seller();
    await saveSections(owner, [{ type: 'richText', settings: { body: 'Secret draft' } }]);
    const other = await seller();

    expect((await api().get(`${DESIGN}/preview`)).status).toBe(401);
    const customer = await registerAndLogin();
    expect((await authed(customer.token).get(`${DESIGN}/preview`)).status).toBe(403);

    // Another seller gets their own (empty) preview, never this one.
    const theirs = await authed(other.token).get(`${DESIGN}/preview`);
    expect(theirs.status).toBe(200);
    expect(JSON.stringify(theirs.body)).not.toContain('Secret draft');
  });
});

/* ========================================================================== *
 * Publishing and revisions
 * ========================================================================== */

describe('publishing checks the sections again, and revisions carry them', () => {
  it('refuses to publish a draft naming a product that has gone', async () => {
    const owner = await seller();
    const item = await product(owner.seller);
    await saveSections(owner, [
      { type: 'productGrid', settings: { source: 'manual', productIds: [String(item._id)] } },
    ]);
    await Product.deleteOne({ _id: item._id });

    const res = await publishDesign(owner);
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.code).toBe('SECTIONS_INVALID');
    expect(res.body.errors[0].field).toBe('sections.0.settings.productIds.0');
    expect(await StoreRevision.countDocuments({})).toBe(0);
  });

  it('keeps the sections in each revision, and restoring brings them back to the draft', async () => {
    const owner = await seller();
    await saveSections(owner, [{ type: 'richText', settings: { body: 'Version one' } }]);
    expect((await publishDesign(owner)).status).toBe(200);
    await saveSections(owner, [{ type: 'richText', settings: { body: 'Version two' } }]);
    expect((await publishDesign(owner)).status).toBe(200);

    const revisions = await authed(owner.token).get(`${DESIGN}/revisions`);
    expect(
      revisions.body.data.revisions.map((entry) => entry.config.homepage.sections[0].settings.body),
    ).toEqual(['Version two', 'Version one']);

    const restored = await authed(owner.token).post(`${DESIGN}/revisions/1/restore`).send({});
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(restored.body.data.design.draft.homepage.sections[0].settings.body).toBe('Version one');
    expect(restored.body.data.design.published.homepage.sections[0].settings.body).toBe(
      'Version two',
    );
  });

  it('saving the theme keeps the sections, and saving sections keeps the theme', async () => {
    const owner = await seller();
    await saveSections(owner, [{ type: 'richText', settings: { body: 'Kept' } }]);
    const theme = await authed(owner.token).put(`${DESIGN}/theme`).send({ preset: 'minimal' });
    expect(theme.body.data.design.draft.homepage.sections[0].settings.body).toBe('Kept');
    const again = await saveSections(owner, [{ type: 'richText', settings: { body: 'Changed' } }]);
    expect(again.body.data.design.draft.theme.preset).toBe('minimal');
  });
});

/* ========================================================================== *
 * Pictures
 * ========================================================================== */

describe('section pictures', () => {
  it('uploads to the store’s public folder, records it for this store, and audits it', async () => {
    const owner = await seller();
    const image = await upload(owner);
    expect(image.url).toMatch(/^https:\/\/cdn\.test\/stores\//);
    expect(await StoreImage.countDocuments({ store: owner.store.id })).toBe(1);
    expect(
      await AuditLog.countDocuments({ action: AUDIT_ACTIONS.STORE_SECTION_IMAGE_UPLOADED }),
    ).toBe(1);
  });

  it('refuses a file that is not an image, and stores nothing', async () => {
    const owner = await seller();
    const res = await authed(owner.token)
      .post(`${DESIGN}/images`)
      .attach('file', Buffer.from('MZ not an image at all'), {
        filename: 'x.png',
        contentType: 'image/png',
      });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await StoreImage.countDocuments({})).toBe(0);
  });
});

/* ========================================================================== *
 * Collections
 * ========================================================================== */

describe('hand-picked collections', () => {
  it('creates, lists, updates and deletes a collection of the seller’s own products', async () => {
    const owner = await seller();
    const a = await product(owner.seller);
    const b = await product(owner.seller);

    const created = await createCollection(owner, {
      title: '  Festive picks ',
      description: 'For Pongal',
      productIds: [String(b._id), String(a._id), String(b._id)],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const collection = created.body.data.collection;
    expect(collection).toMatchObject({
      title: 'Festive picks',
      description: 'For Pongal',
      productIds: [String(b._id), String(a._id)],
      productCount: 2,
    });
    expect(collection.products.map((entry) => entry.id)).toEqual([String(b._id), String(a._id)]);

    const list = await authed(owner.token).get(`${DESIGN}/collections`);
    expect(list.body.data.collections.map((entry) => entry.id)).toEqual([collection.id]);

    const updated = await authed(owner.token)
      .patch(`${DESIGN}/collections/${collection.id}`)
      .send({ title: 'Pongal picks', productIds: [String(a._id)] });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data.collection).toMatchObject({ title: 'Pongal picks', productCount: 1 });

    const removed = await authed(owner.token).delete(`${DESIGN}/collections/${collection.id}`);
    expect(removed.status).toBe(200);
    expect(await StoreCollection.countDocuments({})).toBe(0);
    expect(
      await AuditLog.countDocuments({
        action: {
          $in: [
            AUDIT_ACTIONS.STORE_COLLECTION_CREATED,
            AUDIT_ACTIONS.STORE_COLLECTION_UPDATED,
            AUDIT_ACTIONS.STORE_COLLECTION_DELETED,
          ],
        },
      }),
    ).toBe(3);
  });

  it('refuses another seller’s product, and an unknown field', async () => {
    const owner = await seller();
    const other = await seller();
    const theirs = await product(other.seller);
    const res = await createCollection(owner, { title: 'Mixed', productIds: [String(theirs._id)] });
    expect(res.status).toBe(422);
    expect(res.body.errors[0].field).toBe('body.productIds.0');
    const extra = await createCollection(owner, {
      title: 'Picks',
      seller: String(other.seller._id),
    });
    expect(extra.status).toBe(422);
    expect(await StoreCollection.countDocuments({})).toBe(0);
  });

  it('keeps each seller’s collections their own', async () => {
    const owner = await seller();
    const other = await seller();
    const mine = (await createCollection(owner, { title: 'Mine' })).body.data.collection;

    for (const call of [
      () => authed(other.token).get(`${DESIGN}/collections/${mine.id}`),
      () => authed(other.token).patch(`${DESIGN}/collections/${mine.id}`).send({ title: 'Taken' }),
      () => authed(other.token).delete(`${DESIGN}/collections/${mine.id}`),
    ]) {
      const res = await call();
      expect(res.status).toBe(404);
    }
    expect((await authed(other.token).get(`${DESIGN}/collections`)).body.data.collections).toEqual(
      [],
    );
    expect((await StoreCollection.findById(mine.id).lean()).title).toBe('Mine');
  });

  it('cannot be deleted while a section uses it', async () => {
    const owner = await seller();
    const collection = (await createCollection(owner, { title: 'In use' })).body.data.collection;
    await saveSections(owner, [
      { type: 'featuredCollection', settings: { collectionId: collection.id } },
    ]);
    const res = await authed(owner.token).delete(`${DESIGN}/collections/${collection.id}`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('COLLECTION_IN_USE');
  });

  it(`stops at ${STORE_COLLECTION_LIMITS.perStore} per store`, async () => {
    const owner = await seller();
    await StoreCollection.insertMany(
      Array.from({ length: STORE_COLLECTION_LIMITS.perStore }, (_, index) => ({
        store: owner.store.id,
        seller: owner.seller._id,
        title: `Collection ${index}`,
      })),
    );
    const res = await createCollection(owner, { title: 'One too many' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('COLLECTIONS_FULL');
  });
});

/* ========================================================================== *
 * Migration
 * ========================================================================== */

describe('migration 039', () => {
  it('is owner-gated and builds the new indexes', async () => {
    expect(OWNER_GATED_MIGRATIONS['039-store-sections-indexes']).toBeTruthy();
    expect(partitionPending([{ name: '039-store-sections-indexes' }], new Set()).runnable).toEqual(
      [],
    );
    const migration = await import('../../migrations/039-store-sections-indexes.js');
    expect(migration.name).toBe('039-store-sections-indexes');
    const logger = { info: vi.fn() };
    await migration.up({ logger });
    const names = (await StoreImage.collection.indexes()).map((index) => index.name);
    expect(names).toContain('storeimage_store_public_id');
  });
});
