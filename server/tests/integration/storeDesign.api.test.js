import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  STORE DESIGN (SaaS S6a): readiness, themes, draft/publish, revisions
 * ==========================================================================
 *
 * What these pin down:
 *
 *   a store opens only when every readiness check passes (approved seller,
 *     name, address, logo, contact email, a product on sale), first time and
 *     on reopening; the refusal lists what is missing
 *   the design routes need BOTH switches (`stores` and `storeBuilder`)
 *   themes: four presets, all readable; colours outside `#rrggbb`, unknown
 *     presets and unknown fields are refused; unreadable colours are refused
 *     with the failing pairing named, and nothing is saved
 *   publishing copies the draft, bumps the version, writes one revision, and
 *     is a no-op when nothing changed; two at once make one version
 *   shoppers see the PUBLISHED theme only while `storeBuilder` is on; turning
 *     it off hides the theme and deletes nothing
 *   restore copies a revision into the draft only; discard goes back to what
 *     shoppers see; the last 20 revisions are kept
 *   one seller cannot reach another's revisions; a suspended store cannot
 *     publish its design but can still edit it
 *   migration 038 is owner-gated and builds the unique index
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
const { STORE_STATUS } = await import('../../src/constants/stores.js');
const { STORE_THEME_PRESET_NAMES, STORE_REVISIONS_KEPT } =
  await import('../../src/constants/storeThemes.js');
const { toMinor } = await import('../../src/utils/money.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Store } = await import('../../src/models/Store.js');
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

beforeEach(() => {
  flags.preview = ['stores', 'storeBuilder'];
  platformSettingsService.invalidate();
  sellerVisibility.invalidate();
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

async function product(sellerDoc) {
  const doc = await makeProduct({
    seller: sellerDoc,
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
  return doc;
}

/** Everything the readiness checks ask for, put in place directly. */
async function makeReady(owner) {
  await Store.updateOne(
    { seller: owner.seller._id },
    {
      $set: {
        'branding.logo': { publicId: 'test/stores/logo', url: 'https://cdn.test/logo.png' },
        'contact.email': 'shop@example.com',
      },
    },
  );
  await product(owner.seller);
}

async function openStore(owner) {
  await makeReady(owner);
  const res = await authed(owner.token).post(`${STORE}/publish`).send({});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

const saveTheme = (owner, body) => authed(owner.token).put(`${DESIGN}/theme`).send(body);
const publishDesign = (owner) => authed(owner.token).post(`${DESIGN}/publish`).send({});

/* ========================================================================== *
 * Readiness
 * ========================================================================== */

describe('a store opens only when it is ready', () => {
  beforeEach(() => setSwitch('stores', true));

  it('lists what is missing, refuses to open, and opens once all is in place', async () => {
    const owner = await seller();

    const readiness = await authed(owner.token).get(`${STORE}/readiness`);
    expect(readiness.status).toBe(200);
    const byKey = Object.fromEntries(
      readiness.body.data.readiness.checks.map((check) => [check.key, check.ok]),
    );
    expect(readiness.body.data.readiness.ready).toBe(false);
    expect(byKey).toEqual({
      sellerApproved: true,
      name: true,
      slug: true,
      logo: false,
      contactEmail: false,
      publishedProduct: false,
    });

    const refused = await authed(owner.token).post(`${STORE}/publish`).send({});
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('STORE_NOT_READY');
    expect(refused.body.errors.map((error) => error.field).sort()).toEqual([
      'contactEmail',
      'logo',
      'publishedProduct',
    ]);
    expect((await Store.findOne({ seller: owner.seller._id })).status).toBe(STORE_STATUS.DRAFT);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.STORE_PUBLISHED })).toBe(0);

    await makeReady(owner);
    const ready = await authed(owner.token).get(`${STORE}/readiness`);
    expect(ready.body.data.readiness.ready).toBe(true);
    const opened = await authed(owner.token).post(`${STORE}/publish`).send({});
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body.data.store.status).toBe(STORE_STATUS.PUBLISHED);
  });

  it('a product that is not on sale does not count', async () => {
    const owner = await seller();
    await makeReady(owner);
    await (
      await import('../../src/models/Product.js')
    ).default.updateMany({ seller: owner.seller._id }, { $set: { status: PRODUCT_STATUS.DRAFT } });
    const res = await authed(owner.token).post(`${STORE}/publish`).send({});
    expect(res.status).toBe(409);
    expect(res.body.errors.map((error) => error.field)).toEqual(['publishedProduct']);
  });

  it('reopening a paused store checks again', async () => {
    const owner = await seller();
    await openStore(owner);
    await authed(owner.token).post(`${STORE}/pause`).send({}).expect(200);
    await Store.updateOne({ seller: owner.seller._id }, { $set: { 'branding.logo': null } });

    const res = await authed(owner.token).post(`${STORE}/publish`).send({});
    expect(res.status).toBe(409);
    expect(res.body.errors.map((error) => error.field)).toEqual(['logo']);
    expect((await Store.findOne({ seller: owner.seller._id })).status).toBe(STORE_STATUS.PAUSED);
  });

  it('readiness needs the stores switch, like every store route', async () => {
    await setSwitch('stores', false);
    const owner = await registerAndLogin({ role: ROLES.VENDOR });
    await makeSeller({ user: { _id: owner.user.id } });
    const res = await authed(owner.token).get(`${STORE}/readiness`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FEATURE_DISABLED');
  });
});

/* ========================================================================== *
 * The switches
 * ========================================================================== */

describe('the design routes need both switches', () => {
  it('stores on, storeBuilder off: 403 FEATURE_DISABLED, nothing written', async () => {
    await setSwitch('stores', true);
    const owner = await seller();
    const calls = [
      authed(owner.token).get(DESIGN),
      saveTheme(owner, { preset: 'bold' }),
      publishDesign(owner),
      authed(owner.token).post(`${DESIGN}/discard`).send({}),
      authed(owner.token).get(`${DESIGN}/revisions`),
      authed(owner.token).post(`${DESIGN}/revisions/1/restore`).send({}),
    ];
    for (const res of await Promise.all(calls)) {
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expect(res.body.code).toBe('FEATURE_DISABLED');
    }
    const store = await Store.findOne({ seller: owner.seller._id }).lean();
    expect(store.design?.version ?? 0).toBe(0);
    expect(await StoreRevision.countDocuments()).toBe(0);
  });

  it('storeBuilder cannot be switched on where it is not available', async () => {
    flags.preview = ['stores'];
    const res = await authed(await admin())
      .patch('/api/v1/admin/features/storeBuilder')
      .send({ enabled: true });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('FEATURE_NOT_AVAILABLE');
  });
});

/* ========================================================================== *
 * Themes and the draft
 * ========================================================================== */

describe('themes and the draft', () => {
  beforeEach(async () => {
    await setSwitch('stores', true);
    await setSwitch('storeBuilder', true);
  });

  it('a new store has the classic draft, nothing published, and four readable presets', async () => {
    const owner = await seller();
    const res = await authed(owner.token).get(DESIGN);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { design, themes } = res.body.data;
    expect(design.draft.theme).toEqual({
      preset: 'classic',
      brand: null,
      accent: null,
      headingFont: null,
      radius: null,
    });
    expect(design.published).toBeNull();
    expect(design.version).toBe(0);
    expect(design.resolved.draft.colors.brand).toBe('#00716c');
    expect(themes.map((theme) => theme.name)).toEqual(STORE_THEME_PRESET_NAMES);
    for (const theme of themes) expect(theme.tokens.readable, theme.name).toBe(true);
  });

  it('saves a readable theme, audited, with unpublished changes flagged', async () => {
    const owner = await seller();
    const res = await saveTheme(owner, {
      preset: 'fresh',
      brand: '#1B5E20',
      accent: null,
      headingFont: 'bricolage',
      radius: 'sharp',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { design } = res.body.data;
    expect(design.draft.theme).toEqual({
      preset: 'fresh',
      brand: '#1b5e20',
      accent: null,
      headingFont: 'bricolage',
      radius: 'sharp',
    });
    expect(design.resolved.draft.colors.brand).toBe('#1b5e20');
    expect(design.resolved.draft.colors.accent).toBe('#ffd54f');
    expect(design.resolved.draft.scale.brand['600']).toBe('#1b5e20');
    expect(design.resolved.draft.radius).toEqual({ name: 'sharp', control: 2, card: 4, panel: 6 });
    expect(design.hasUnpublishedChanges).toBe(true);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.STORE_DESIGN_UPDATED })).toBe(1);
  });

  it('refuses colours that would be hard to read, and saves nothing', async () => {
    const owner = await seller();
    const res = await saveTheme(owner, { preset: 'classic', brand: '#9be7e2', accent: '#202020' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('THEME_NOT_READABLE');
    const fields = res.body.errors.map((error) => error.field);
    expect(fields).toContain('theme.brand');
    expect(fields).toContain('theme.accent');
    expect(res.body.errors[0].message).toMatch(/needs at least 4\.5:1/);
    const store = await Store.findOne({ seller: owner.seller._id }).lean();
    expect(store.design.draft.theme.preset).toBe('classic');
    expect(store.design.draft.theme.brand).toBeNull();
  });

  it('refuses anything that is not a theme setting', async () => {
    const owner = await seller();
    const bad = [
      { preset: 'neon' },
      { preset: 'classic', brand: 'red' },
      { preset: 'classic', brand: '#fff' },
      { preset: 'classic', brand: 'url(javascript:alert(1))' },
      { preset: 'classic', headingFont: 'Comic Sans' },
      { preset: 'classic', radius: 'huge' },
      { preset: 'classic', css: 'body{display:none}' },
      {},
    ];
    for (const body of bad) {
      const res = await saveTheme(owner, body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(res.body.code, JSON.stringify(body)).toBe('VALIDATION_ERROR');
    }
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.STORE_DESIGN_UPDATED })).toBe(0);
  });

  it('previews a theme without saving it, naming any unreadable pairing', async () => {
    const owner = await seller();
    const good = await authed(owner.token)
      .post(`${DESIGN}/theme/preview`)
      .send({ preset: 'bold', brand: '#312e81' });
    expect(good.status, JSON.stringify(good.body)).toBe(200);
    expect(good.body.data.preview.resolved.colors.brand).toBe('#312e81');
    expect(good.body.data.preview.problems).toEqual([]);

    const bad = await authed(owner.token)
      .post(`${DESIGN}/theme/preview`)
      .send({ preset: 'bold', accent: '#111111' });
    expect(bad.status).toBe(200);
    expect(bad.body.data.preview.resolved.readable).toBe(false);
    expect(bad.body.data.preview.problems.map((problem) => problem.field)).toContain(
      'theme.accent',
    );

    const store = await Store.findOne({ seller: owner.seller._id }).lean();
    expect(store.design.draft.theme.preset).toBe('classic');
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.STORE_DESIGN_UPDATED })).toBe(0);
  });

  it('a customer cannot reach the design', async () => {
    const customer = await registerAndLogin();
    expect((await authed(customer.token).get(DESIGN)).status).toBe(403);
    expect(
      (await authed(customer.token).put(`${DESIGN}/theme`).send({ preset: 'bold' })).status,
    ).toBe(403);
  });
});

/* ========================================================================== *
 * Publishing, and what shoppers see
 * ========================================================================== */

describe('publishing the design', () => {
  beforeEach(async () => {
    await setSwitch('stores', true);
    await setSwitch('storeBuilder', true);
  });

  it('copies the draft, bumps the version, writes one revision; again is a no-op', async () => {
    const owner = await seller();
    await saveTheme(owner, { preset: 'bold' }).expect(200);

    const first = await publishDesign(owner);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data.design.version).toBe(1);
    expect(first.body.data.design.published.theme.preset).toBe('bold');
    expect(first.body.data.design.hasUnpublishedChanges).toBe(false);

    const again = await publishDesign(owner);
    expect(again.status).toBe(200);
    expect(again.body.data.design.version).toBe(1);

    const revisions = await StoreRevision.find({ seller: owner.seller._id }).lean();
    expect(revisions).toHaveLength(1);
    expect(revisions[0].version).toBe(1);
    expect(revisions[0].config.theme.preset).toBe('bold');
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.STORE_DESIGN_PUBLISHED })).toBe(1);
  });

  it('shoppers see the published theme only while storeBuilder is on; off deletes nothing', async () => {
    const owner = await seller();
    await openStore(owner);
    const slug = owner.store.slug;

    // Before any design is published: the marketplace look.
    expect((await api().get(`${PUBLIC}/${slug}`)).body.data.store.theme).toBeNull();

    await saveTheme(owner, { preset: 'bold', brand: '#4c1d95' }).expect(200);
    // A saved draft is not shown.
    expect((await api().get(`${PUBLIC}/${slug}`)).body.data.store.theme).toBeNull();

    await publishDesign(owner).expect(200);
    const shown = (await api().get(`${PUBLIC}/${slug}`)).body.data.store.theme;
    expect(shown.preset).toBe('bold');
    expect(shown.colors.brand).toBe('#4c1d95');
    expect(shown.scale.brand['600']).toBe('#4c1d95');
    expect(shown.radius.name).toBe('sharp');
    expect(shown).not.toHaveProperty('contrast');

    // The draft moves on; shoppers still see version 1.
    await saveTheme(owner, { preset: 'minimal' }).expect(200);
    expect((await api().get(`${PUBLIC}/${slug}`)).body.data.store.theme.preset).toBe('bold');

    await setSwitch('storeBuilder', false);
    expect((await api().get(`${PUBLIC}/${slug}`)).body.data.store.theme).toBeNull();
    const kept = await Store.findOne({ seller: owner.seller._id }).lean();
    expect(kept.design.published.theme.preset).toBe('bold');
    expect(kept.design.draft.theme.preset).toBe('minimal');
    expect(await StoreRevision.countDocuments({ seller: owner.seller._id })).toBe(1);
  });

  it('two publishes at once make exactly one version', async () => {
    const owner = await seller();
    await saveTheme(owner, { preset: 'fresh' }).expect(200);
    const results = await Promise.all([publishDesign(owner), publishDesign(owner)]);
    for (const res of results) expect([200, 409]).toContain(res.status);
    const conflicts = results.filter((res) => res.status === 409);
    for (const res of conflicts) expect(res.body.code).toBe('DESIGN_VERSION_CONFLICT');
    expect(await StoreRevision.countDocuments({ seller: owner.seller._id })).toBe(1);
    expect((await Store.findOne({ seller: owner.seller._id }).lean()).design.version).toBe(1);
  });

  it('a suspended store cannot publish its design, but can still edit the draft', async () => {
    const owner = await seller();
    await Store.updateOne(
      { seller: owner.seller._id },
      {
        $set: { status: STORE_STATUS.SUSPENDED, suspension: { reason: 'Checks', at: new Date() } },
      },
    );
    await saveTheme(owner, { preset: 'bold' }).expect(200);
    const res = await publishDesign(owner);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('STORE_SUSPENDED');
    const design = (await authed(owner.token).get(DESIGN)).body.data.design;
    expect(design.canPublish).toBe(false);
    expect(design.version).toBe(0);
  });
});

/* ========================================================================== *
 * Revisions, restore, discard
 * ========================================================================== */

describe('revisions', () => {
  beforeEach(async () => {
    await setSwitch('stores', true);
    await setSwitch('storeBuilder', true);
  });

  it('restore copies a version into the draft only; publishing it makes a new version', async () => {
    const owner = await seller();
    await saveTheme(owner, { preset: 'bold' }).expect(200);
    await publishDesign(owner).expect(200);
    await saveTheme(owner, { preset: 'fresh' }).expect(200);
    await publishDesign(owner).expect(200);

    const list = await authed(owner.token).get(`${DESIGN}/revisions`);
    expect(list.status).toBe(200);
    expect(list.body.data.revisions.map((revision) => revision.version)).toEqual([2, 1]);
    expect(list.body.data.revisions[0].live).toBe(true);
    expect(list.body.data.revisions[1].config.theme.preset).toBe('bold');

    const restored = await authed(owner.token).post(`${DESIGN}/revisions/1/restore`).send({});
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(restored.body.data.design.draft.theme.preset).toBe('bold');
    expect(restored.body.data.design.published.theme.preset).toBe('fresh');
    expect(restored.body.data.design.restoredFrom).toBe(1);
    expect(restored.body.data.design.hasUnpublishedChanges).toBe(true);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.STORE_DESIGN_RESTORED })).toBe(1);

    const republished = await publishDesign(owner);
    expect(republished.body.data.design.version).toBe(3);
    expect(republished.body.data.design.published.theme.preset).toBe('bold');
    const v3 = await StoreRevision.findOne({ seller: owner.seller._id, version: 3 }).lean();
    expect(v3.restoredFrom).toBe(1);
  });

  it('discard goes back to what shoppers see (or classic if never published)', async () => {
    const owner = await seller();
    await saveTheme(owner, { preset: 'minimal' }).expect(200);
    let res = await authed(owner.token).post(`${DESIGN}/discard`).send({});
    expect(res.body.data.design.draft.theme.preset).toBe('classic');

    await saveTheme(owner, { preset: 'bold' }).expect(200);
    await publishDesign(owner).expect(200);
    await saveTheme(owner, { preset: 'fresh', radius: 'round' }).expect(200);
    res = await authed(owner.token).post(`${DESIGN}/discard`).send({});
    expect(res.status).toBe(200);
    expect(res.body.data.design.draft.theme.preset).toBe('bold');
    expect(res.body.data.design.hasUnpublishedChanges).toBe(false);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.STORE_DESIGN_DISCARDED })).toBe(2);
  });

  it(`keeps the last ${STORE_REVISIONS_KEPT} versions`, async () => {
    const owner = await seller();
    const presets = ['bold', 'fresh'];
    for (let n = 0; n < STORE_REVISIONS_KEPT + 2; n += 1) {
      await saveTheme(owner, { preset: presets[n % 2] }).expect(200);
      await publishDesign(owner).expect(200);
    }
    const versions = (await StoreRevision.find({ seller: owner.seller._id }).lean())
      .map((revision) => revision.version)
      .sort((a, b) => a - b);
    expect(versions).toHaveLength(STORE_REVISIONS_KEPT);
    expect(versions[0]).toBe(3);
    expect(versions.at(-1)).toBe(STORE_REVISIONS_KEPT + 2);

    const gone = await authed(owner.token).post(`${DESIGN}/revisions/1/restore`).send({});
    expect(gone.status).toBe(404);
    expect(gone.body.code).toBe('REVISION_NOT_FOUND');
  }, 60_000);

  it("one seller cannot see or restore another seller's versions", async () => {
    const first = await seller();
    const second = await seller();
    await saveTheme(first, { preset: 'bold' }).expect(200);
    await publishDesign(first).expect(200);

    expect((await authed(second.token).get(`${DESIGN}/revisions`)).body.data.revisions).toEqual([]);
    const res = await authed(second.token).post(`${DESIGN}/revisions/1/restore`).send({});
    expect(res.status).toBe(404);
    const theirs = (await authed(second.token).get(DESIGN)).body.data.design;
    expect(theirs.draft.theme.preset).toBe('classic');
  });
});

/* ========================================================================== *
 * Migration
 * ========================================================================== */

describe('migration 038', () => {
  it('is held by the owner gate and builds the unique index', async () => {
    expect(OWNER_GATED_MIGRATIONS['038-store-revision-indexes']).toBeTruthy();
    expect(partitionPending([{ name: '038-store-revision-indexes' }], new Set()).runnable).toEqual(
      [],
    );
    const migration = await import('../../migrations/038-store-revision-indexes.js');
    expect(migration.name).toBe('038-store-revision-indexes');
    await migration.up({ logger: { info: () => {} } });
    const indexes = await StoreRevision.collection.indexes();
    const unique = indexes.find((index) => index.name === 'storerevision_store_version_unique');
    expect(unique?.unique).toBe(true);
  });
});
