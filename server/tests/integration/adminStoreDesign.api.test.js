import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  ADMINISTRATORS AND STORE DESIGNS (SaaS S6d)
 * ==========================================================================
 *
 * What these pin down:
 *
 *   the design routes need both switches (`stores` and `storeBuilder`) and an
 *     administrator; sellers and customers are refused
 *   an administrator reads any store's design: published, draft, the kept
 *     revisions (without their configs), the collections, the picture count;
 *     every read is audited
 *   the preview draws the published design, the draft or a kept revision
 *     exactly as shoppers would see it
 *   removing needs a reason and a published design; afterwards shoppers see
 *     the marketplace's look (no theme, no sections, the default menus with
 *     the policy links, no About page, no collection pages), the seller's
 *     draft, revisions and collections are kept, the seller sees why and is
 *     told in the app, and an audit row is written; other stores untouched
 *   the seller may publish again straight away, which ends the removal
 *   the admin list says which stores show a design, and filters by it
 *   administrators never edit a design: there is no route for it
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
const { STORE_PLATFORM_POLICIES } = await import('../../src/constants/storeSections.js');
const { toMinor } = await import('../../src/utils/money.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Store } = await import('../../src/models/Store.js');
const { default: Notification } = await import('../../src/models/Notification.js');
const { default: AuditLog, AUDIT_ACTIONS } = await import('../../src/models/AuditLog.js');
const { default: platformSettingsService } =
  await import('../../src/services/platformSettings.service.js');
const { default: sellerVisibility } =
  await import('../../src/services/sellerVisibility.service.js');

const ADMIN_STORES = '/api/v1/admin/stores';
const STORE = '/api/v1/vendor/store';
const DESIGN = `${STORE}/design`;
const PUBLIC = '/api/v1/stores';

let boss;

beforeEach(async () => {
  flags.preview = ['stores', 'storeBuilder'];
  platformSettingsService.invalidate();
  sellerVisibility.invalidate();
  boss = await admin();
  await setSwitch('stores', true);
  await setSwitch('storeBuilder', true);
});

async function admin() {
  const account = await registerAndLogin();
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });
  return { token: login.body.data.accessToken, id: account.user.id };
}

async function setSwitch(key, enabled) {
  const res = await authed(boss.token).patch(`/api/v1/admin/features/${key}`).send({ enabled });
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
  const doc = await makeProduct({
    seller: owner.seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({
      mrp: toMinor('599.00'),
      retailPrice: toMinor('499.00'),
      offerPrice: undefined,
    }),
  });
  doc.status = PRODUCT_STATUS.PUBLISHED;
  doc.publishedAt = new Date();
  await doc.save();
  const res = await authed(owner.token).post(`${STORE}/publish`).send({});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return doc;
}

const ok = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
};

/** A store with a published design (version 2), and a draft that differs from it. */
async function designedStore() {
  const owner = await seller();
  const product = await openStore(owner);
  const collection = ok(
    await authed(owner.token)
      .post(`${DESIGN}/collections`)
      .send({ title: 'Weekly picks', handle: 'weekly-picks', productIds: [String(product._id)] }),
    201,
  ).collection;
  ok(await authed(owner.token).put(`${DESIGN}/theme`).send({ preset: 'bold', brand: '#4c1d95' }));
  ok(
    await authed(owner.token)
      .put(`${DESIGN}/sections`)
      .send({ sections: [{ type: 'hero', settings: { heading: 'Version one' } }] }),
  );
  ok(await authed(owner.token).post(`${DESIGN}/publish`).send({}));
  ok(
    await authed(owner.token)
      .put(`${DESIGN}/sections`)
      .send({
        sections: [
          { type: 'hero', settings: { heading: 'Version two' } },
          { type: 'featuredCollection', settings: { collectionId: collection.id } },
        ],
      }),
  );
  ok(
    await authed(owner.token)
      .put(`${DESIGN}/navigation`)
      .send({
        header: [{ label: 'Picks', link: { kind: 'collection', collectionId: collection.id } }],
        footer: [{ label: 'Our story', link: { kind: 'page', page: 'about' } }],
      }),
  );
  ok(
    await authed(owner.token)
      .put(`${DESIGN}/pages`)
      .send({ about: { heading: 'Our story', body: 'We grind spices fresh.' } }),
  );
  ok(await authed(owner.token).post(`${DESIGN}/publish`).send({}));
  // The draft moves on: shoppers do not see this.
  ok(
    await authed(owner.token)
      .put(`${DESIGN}/sections`)
      .send({ sections: [{ type: 'hero', settings: { heading: 'Draft only' } }] }),
  );
  return { owner, collection };
}

const designOf = (token, storeId) => authed(token).get(`${ADMIN_STORES}/${storeId}/design`);
const previewOf = (token, storeId, query = {}) =>
  authed(token).get(`${ADMIN_STORES}/${storeId}/design/preview`).query(query);
const remove = (token, storeId, body) =>
  authed(token).post(`${ADMIN_STORES}/${storeId}/design/remove`).send(body);
const REASON = 'The banner shows another company’s logo.';

/* ========================================================================== *
 * Who may reach it
 * ========================================================================== */

describe('access', () => {
  it('needs both switches', async () => {
    const owner = await seller();
    await setSwitch('storeBuilder', false);
    for (const res of [
      await designOf(boss.token, owner.store.id),
      await previewOf(boss.token, owner.store.id),
      await remove(boss.token, owner.store.id, { reason: REASON }),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FEATURE_DISABLED');
    }
    await setSwitch('storeBuilder', true);
    await setSwitch('stores', false);
    const res = await designOf(boss.token, owner.store.id);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FEATURE_DISABLED');
  });

  it('is for administrators only: not the store’s own seller, another seller or a customer', async () => {
    const { owner } = await designedStore();
    const other = await seller();
    const customer = await registerAndLogin();
    for (const token of [owner.token, other.token, customer.token]) {
      for (const res of [
        await designOf(token, owner.store.id),
        await previewOf(token, owner.store.id, { view: 'draft' }),
        await remove(token, owner.store.id, { reason: REASON }),
      ]) {
        expect(res.status).toBe(403);
      }
    }
    expect((await api().get(`${ADMIN_STORES}/${owner.store.id}/design`)).status).toBe(401);
    // Nothing was removed.
    const store = await Store.findById(owner.store.id).lean();
    expect(store.design.published).not.toBeNull();
    expect(store.design.removal ?? null).toBeNull();
  });

  it('an unknown store is 404; a bad id or query is 422', async () => {
    const missing = '0123456789abcdef01234567';
    for (const res of [
      await designOf(boss.token, missing),
      await previewOf(boss.token, missing),
      await remove(boss.token, missing, { reason: REASON }),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('STORE_NOT_FOUND');
    }
    expect((await designOf(boss.token, 'not-an-id')).status).toBe(422);
    const owner = await seller();
    expect((await previewOf(boss.token, owner.store.id, { view: 'revision' })).status).toBe(422);
    expect(
      (await previewOf(boss.token, owner.store.id, { view: 'draft', version: 1 })).status,
    ).toBe(422);
    expect((await previewOf(boss.token, owner.store.id, { view: 'live' })).status).toBe(422);
    expect((await remove(boss.token, owner.store.id, { reason: 'no' })).status).toBe(422);
    expect(
      (await remove(boss.token, owner.store.id, { reason: REASON, design: null })).status,
    ).toBe(422);
  });

  it('offers no way for an administrator to edit a design', async () => {
    const { owner } = await designedStore();
    for (const [method, path] of [
      ['put', `${ADMIN_STORES}/${owner.store.id}/design`],
      ['put', `${ADMIN_STORES}/${owner.store.id}/design/sections`],
      ['patch', `${ADMIN_STORES}/${owner.store.id}/design`],
      ['post', `${ADMIN_STORES}/${owner.store.id}/design/publish`],
    ]) {
      expect((await authed(boss.token)[method](path).send({})).status).toBe(404);
    }
  });
});

/* ========================================================================== *
 * Reading a design
 * ========================================================================== */

describe('reading a store’s design', () => {
  it('shows the published design, the draft, the revisions and the collections, and audits it', async () => {
    const { owner, collection } = await designedStore();
    const data = ok(await designOf(boss.token, owner.store.id));

    expect(data.store).toMatchObject({ id: owner.store.id, slug: owner.store.slug });
    expect(data.design.version).toBe(2);
    expect(data.design.published.homepage.sections.map((s) => s.settings.heading)).toEqual([
      'Version two',
      undefined,
    ]);
    expect(data.design.draft.homepage.sections[0].settings.heading).toBe('Draft only');
    expect(data.design.hasUnpublishedChanges).toBe(true);
    expect(data.design.published.pages.about.body).toBe('We grind spices fresh.');
    expect(data.design.removal).toBeNull();
    expect(data.revisions.map((r) => [r.version, r.live])).toEqual([
      [2, true],
      [1, false],
    ]);
    // The list carries no configs: the preview draws one.
    expect(data.revisions[0].config).toBeUndefined();
    expect(data.collections).toHaveLength(1);
    expect(data.collections[0]).toMatchObject({
      id: collection.id,
      handle: 'weekly-picks',
      visible: true,
    });
    expect(data.imageCount).toBe(0);

    const reads = await AuditLog.find({
      resourceId: owner.store.id,
      'access.route': /\/design$/,
    }).lean();
    expect(reads).toHaveLength(1);
    expect(String(reads[0].actor)).toBe(boss.id);
  });

  it('a store that never published shows its draft and no revisions', async () => {
    const owner = await seller();
    const data = ok(await designOf(boss.token, owner.store.id));
    expect(data.design.published).toBeNull();
    expect(data.design.version).toBe(0);
    expect(data.revisions).toEqual([]);
    const res = await previewOf(boss.token, owner.store.id);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('DESIGN_NOT_PUBLISHED');
    expect(ok(await previewOf(boss.token, owner.store.id, { view: 'draft' })).preview.view).toBe(
      'draft',
    );
  });
});

describe('previewing a design', () => {
  it('draws the published design, the draft, or a kept revision, as shoppers would see it', async () => {
    const { owner } = await designedStore();

    const published = ok(await previewOf(boss.token, owner.store.id)).preview;
    expect(published.view).toBe('published');
    expect(published.version).toBe(2);
    expect(published.store.theme.colors.brand).toBe('#4c1d95');
    expect(published.sections.map((s) => s.type)).toEqual(['hero', 'featuredCollection']);
    expect(published.sections[0].heading).toBe('Version two');
    expect(published.store.navigation.header.map((item) => item.label)).toEqual(['Picks']);
    expect(published.store.navigation.policies.map((p) => p.key)).toEqual(
      STORE_PLATFORM_POLICIES.map((p) => p.key),
    );
    expect(published.about).toMatchObject({ heading: 'Our story' });

    const draft = ok(await previewOf(boss.token, owner.store.id, { view: 'draft' })).preview;
    expect(draft.sections.map((s) => s.heading)).toEqual(['Draft only']);
    expect(draft.version).toBeNull();

    const first = ok(
      await previewOf(boss.token, owner.store.id, { view: 'revision', version: 1 }),
    ).preview;
    expect(first.version).toBe(1);
    expect(first.sections.map((s) => s.heading)).toEqual(['Version one']);
    expect(first.about).toBeNull();

    const gone = await previewOf(boss.token, owner.store.id, { view: 'revision', version: 9 });
    expect(gone.status).toBe(404);
    expect(gone.body.code).toBe('REVISION_NOT_FOUND');

    // Previews are audited too, and change nothing.
    const reads = await AuditLog.find({
      resourceId: owner.store.id,
      'access.route': /\/design\/preview$/,
    }).lean();
    expect(reads).toHaveLength(3);
    expect(ok(await designOf(boss.token, owner.store.id)).design.version).toBe(2);
  });
});

/* ========================================================================== *
 * Removing a published design
 * ========================================================================== */

describe('removing a published design', () => {
  it('shoppers see the marketplace’s look; the draft, revisions and collections are kept', async () => {
    const { owner } = await designedStore();
    const bystander = await designedStore();
    const slug = owner.store.slug;

    const before = ok(await api().get(`${PUBLIC}/${slug}`)).store;
    expect(before.theme).not.toBeNull();
    expect(ok(await api().get(`${PUBLIC}/${slug}/collections/weekly-picks`))).toBeTruthy();

    const data = ok(await remove(boss.token, owner.store.id, { reason: REASON }));
    expect(data.design.published).toBeNull();
    expect(data.design.removal).toMatchObject({ reason: REASON, version: 2 });
    expect(data.store.id).toBe(owner.store.id);

    // Shoppers: no theme, no sections, the default menus with the policy links.
    const after = ok(await api().get(`${PUBLIC}/${slug}`)).store;
    expect(after.theme).toBeNull();
    expect(after.sections).toBeNull();
    expect(after.navigation.header.map((item) => item.link.kind)).toEqual(['storeHome', 'catalog']);
    expect(after.navigation.footer.map((item) => item.link.page)).toEqual(['contact']);
    expect(after.navigation.policies).toHaveLength(STORE_PLATFORM_POLICIES.length);
    expect((await api().get(`${PUBLIC}/${slug}/pages/about`)).status).toBe(404);
    expect((await api().get(`${PUBLIC}/${slug}/pages/contact`)).status).toBe(200);
    const collectionPage = await api().get(`${PUBLIC}/${slug}/collections/weekly-picks`);
    expect(collectionPage.status).toBe(404);
    expect(collectionPage.body.code).toBe('COLLECTION_NOT_FOUND');
    // The store stays open: products are still sold.
    expect(after.status ?? 'OPEN').toBeTruthy();
    expect((await api().get(`${PUBLIC}/${slug}/products`)).body.data).toHaveLength(1);

    // The seller: the draft, revisions and collections are kept, and they see why.
    const mine = ok(await authed(owner.token).get(DESIGN)).design;
    expect(mine.draft.homepage.sections[0].settings.heading).toBe('Draft only');
    expect(mine.published).toBeNull();
    expect(mine.removal).toMatchObject({ reason: REASON, version: 2 });
    expect(mine.removal.by).toBeUndefined();
    const revisions = ok(await authed(owner.token).get(`${DESIGN}/revisions`)).revisions;
    expect(revisions.map((r) => [r.version, r.live])).toEqual([
      [2, false],
      [1, false],
    ]);
    expect(ok(await authed(owner.token).get(`${DESIGN}/collections`)).collections).toHaveLength(1);

    // The administrator sees who removed it.
    const seen = ok(await designOf(boss.token, owner.store.id));
    expect(seen.design.removal).toMatchObject({ reason: REASON, by: boss.id, version: 2 });
    expect(seen.revisions.every((r) => r.live === false)).toBe(true);

    // Audited, and the seller told in the app (in-app only).
    const rows = await AuditLog.find({ action: AUDIT_ACTIONS.STORE_DESIGN_REMOVED }).lean();
    expect(rows).toHaveLength(1);
    expect(String(rows[0].actor)).toBe(boss.id);
    expect(rows[0].message).toContain(REASON);
    const notices = await Notification.find({
      recipient: owner.user.id,
      type: 'STORE_DESIGN_REMOVED',
    }).lean();
    expect(notices).toHaveLength(1);
    expect(notices[0].body).toContain(REASON);
    expect(notices[0].channels).toEqual(['IN_APP']);
    expect(notices[0].link).toBe('/vendor/store/design');

    // Another store is untouched.
    const other = ok(await api().get(`${PUBLIC}/${bystander.owner.store.slug}`)).store;
    expect(other.theme).not.toBeNull();
    expect(other.sections).toHaveLength(2);
  });

  it('needs a published design; a second removal is refused', async () => {
    const owner = await seller();
    const none = await remove(boss.token, owner.store.id, { reason: REASON });
    expect(none.status).toBe(409);
    expect(none.body.code).toBe('DESIGN_NOT_PUBLISHED');

    const { owner: designed } = await designedStore();
    ok(await remove(boss.token, designed.store.id, { reason: REASON }));
    const again = await remove(boss.token, designed.store.id, { reason: REASON });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('DESIGN_NOT_PUBLISHED');
  });

  it('works on a suspended store too', async () => {
    const { owner } = await designedStore();
    ok(
      await authed(boss.token)
        .post(`${ADMIN_STORES}/${owner.store.id}/suspend`)
        .send({ reason: REASON }),
    );
    ok(await designOf(boss.token, owner.store.id));
    ok(await remove(boss.token, owner.store.id, { reason: REASON }));
  });

  it('the seller may publish again straight away, which ends the removal', async () => {
    const { owner } = await designedStore();
    ok(await remove(boss.token, owner.store.id, { reason: REASON }));

    const published = ok(await authed(owner.token).post(`${DESIGN}/publish`).send({})).design;
    expect(published.version).toBe(3);
    expect(published.removal).toBeNull();
    expect(published.published.homepage.sections[0].settings.heading).toBe('Draft only');

    const store = ok(await api().get(`${PUBLIC}/${owner.store.slug}`)).store;
    expect(store.theme).not.toBeNull();
    expect(store.sections.map((s) => s.heading)).toEqual(['Draft only']);
    expect((await api().get(`${PUBLIC}/${owner.store.slug}/collections/weekly-picks`)).status).toBe(
      200,
    );
    const seen = ok(await designOf(boss.token, owner.store.id));
    expect(seen.design.removal).toBeNull();
    expect(seen.revisions.map((r) => [r.version, r.live])).toEqual([
      [3, true],
      [2, false],
      [1, false],
    ]);
  });
});

/* ========================================================================== *
 * The admin list
 * ========================================================================== */

describe('the admin list', () => {
  it('says which stores show a design, and filters by it', async () => {
    const { owner: shown } = await designedStore();
    const { owner: removed } = await designedStore();
    const plain = await seller();
    ok(await remove(boss.token, removed.store.id, { reason: REASON }));

    const all = await authed(boss.token).get(ADMIN_STORES);
    expect(all.status).toBe(200);
    const row = (id) => all.body.data.find((entry) => entry.id === id);
    expect(row(shown.store.id).design).toEqual({ published: true, version: 2, removed: false });
    expect(row(removed.store.id).design).toEqual({ published: false, version: 2, removed: true });
    expect(row(plain.store.id).design).toEqual({ published: false, version: 0, removed: false });

    const withDesign = await authed(boss.token).get(ADMIN_STORES).query({ design: 'published' });
    expect(withDesign.body.data.map((entry) => entry.id)).toEqual([shown.store.id]);
    const wasRemoved = await authed(boss.token).get(ADMIN_STORES).query({ design: 'removed' });
    expect(wasRemoved.body.data.map((entry) => entry.id)).toEqual([removed.store.id]);
    expect((await authed(boss.token).get(ADMIN_STORES).query({ design: 'all' })).status).toBe(422);
  });
});
