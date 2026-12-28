import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  ADMINISTRATORS AND STORES (SaaS S5)
 * ==========================================================================
 *
 * What these pin down:
 *
 *   everything here needs the `stores` switch, and the admin permissions
 *   the list searches name and address, filters by status and by pending
 *     address requests, and carries no contact details; one store's detail
 *     does, and reading it is audited
 *   suspending needs a reason; it hides the store from shoppers and the
 *     directory, the seller cannot reopen it and sees why; nothing is deleted
 *   unsuspending needs a reason and brings the store back PAUSED (DRAFT if it
 *     was never open): the seller reopens it
 *   a live store's address changes only by request: refused for a draft, a
 *     suspended store, a taken or reserved address, or the same address;
 *     rejected with a reason the seller sees; withdrawn; approved, the old
 *     address still finds the store and nobody else can take it
 *   every change writes an audit row
 */

const flags = vi.hoisted(() => ({ preview: ['stores', 'storeDirectory'] }));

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
const { makeSeller } = await import('../helpers/factories.js');
const { withStoreReady } = await import('../helpers/stores.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { SELLER_STATUS } = await import('../../src/constants/status.js');
const { default: User } = await import('../../src/models/User.js');
const { default: Store } = await import('../../src/models/Store.js');
const { default: AuditLog, AUDIT_ACTIONS } = await import('../../src/models/AuditLog.js');
const { default: platformSettingsService } =
  await import('../../src/services/platformSettings.service.js');
const { default: sellerVisibility } =
  await import('../../src/services/sellerVisibility.service.js');

const ADMIN_STORES = '/api/v1/admin/stores';
const VENDOR_STORE = '/api/v1/vendor/store';
const PUBLIC = '/api/v1/stores';

beforeEach(() => {
  platformSettingsService.invalidate();
  sellerVisibility.invalidate();
});

async function admin() {
  const account = await registerAndLogin();
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });
  return { token: login.body.data.accessToken, id: account.user.id };
}

async function setSwitch(token, key, enabled) {
  const res = await authed(token).patch(`/api/v1/admin/features/${key}`).send({ enabled });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  platformSettingsService.invalidate();
}

async function seller(businessName) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller: profile } = await makeSeller({
    user: { _id: account.user.id },
    ...(businessName && { businessName }),
  });
  const store = (await authed(account.token).get(VENDOR_STORE)).body.data.store;
  return { ...account, seller: profile, store };
}

// S6a. With the readiness checks satisfied (tests/helpers/stores.js).
async function open(owner) {
  const res = await withStoreReady(owner.seller, () =>
    authed(owner.token).post(`${VENDOR_STORE}/publish`).send({}),
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.store;
}

async function setup() {
  const boss = await admin();
  await setSwitch(boss.token, 'stores', true);
  return boss;
}

const auditRows = (action) => AuditLog.find({ action }).lean();

/* ========================================================================== *
 * Who may reach it
 * ========================================================================== */

describe('access', () => {
  it('needs the stores switch', async () => {
    const boss = await admin();
    const res = await authed(boss.token).get(ADMIN_STORES);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FEATURE_DISABLED');
  });

  it('is for administrators only', async () => {
    await setup();
    const owner = await seller();
    for (const [method, path] of [
      ['get', ADMIN_STORES],
      ['get', `${ADMIN_STORES}/${owner.store.id}`],
      ['post', `${ADMIN_STORES}/${owner.store.id}/suspend`],
      ['post', `${ADMIN_STORES}/${owner.store.id}/slug-request/decision`],
    ]) {
      const res = await authed(owner.token)[method](path).send({ reason: 'not allowed here' });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    expect((await api().get(ADMIN_STORES)).status).toBe(401);
  });
});

/* ========================================================================== *
 * The list and one store
 * ========================================================================== */

describe('the list and one store', () => {
  it('searches name and address, filters by status, shows no contact details', async () => {
    const boss = await setup();
    const anbu = await seller('Anbu Fresh');
    await open(anbu);
    const kumar = await seller('Kumar Agencies');
    await authed(kumar.token)
      .patch(VENDOR_STORE)
      .send({ contact: { phone: '9876543210' } });

    const all = await authed(boss.token).get(ADMIN_STORES);
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.body.data.map((row) => row.name).sort()).toEqual(['Anbu Fresh', 'Kumar Agencies']);
    expect(all.body.data[0]).not.toHaveProperty('contact');
    expect(all.body.data.find((row) => row.name === 'Kumar Agencies').seller).toMatchObject({
      businessName: 'Kumar Agencies',
      status: SELLER_STATUS.APPROVED,
    });
    expect(all.body.meta).toMatchObject({ pendingSlugRequests: 0, pagination: { total: 2 } });

    const byName = await authed(boss.token).get(ADMIN_STORES).query({ q: 'kumar' });
    expect(byName.body.data.map((row) => row.name)).toEqual(['Kumar Agencies']);
    const bySlug = await authed(boss.token).get(ADMIN_STORES).query({ q: 'anbu-fr' });
    expect(bySlug.body.data.map((row) => row.name)).toEqual(['Anbu Fresh']);
    const regex = await authed(boss.token).get(ADMIN_STORES).query({ q: '.*' });
    expect(regex.body.data).toEqual([]);
    const drafts = await authed(boss.token).get(ADMIN_STORES).query({ status: 'DRAFT' });
    expect(drafts.body.data.map((row) => row.name)).toEqual(['Kumar Agencies']);

    expect((await authed(boss.token).get(ADMIN_STORES).query({ status: 'NOPE' })).status).toBe(422);
    expect((await authed(boss.token).get(ADMIN_STORES).query({ seller: 'x' })).status).toBe(422);
  });

  it('one store carries its contact details, and reading it is audited', async () => {
    const boss = await setup();
    const owner = await seller('Anbu Fresh');
    await authed(owner.token)
      .patch(VENDOR_STORE)
      .send({ contact: { phone: '9876543210', city: 'Madurai' } });

    const res = await authed(boss.token).get(`${ADMIN_STORES}/${owner.store.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.store).toMatchObject({
      id: owner.store.id,
      name: 'Anbu Fresh',
      contact: { phone: '9876543210', city: 'Madurai' },
      seller: { id: String(owner.seller._id), businessName: 'Anbu Fresh' },
      slugHistory: [],
      suspension: null,
    });

    const rows = await auditRows(AUDIT_ACTIONS.ADMIN_PERSONAL_DATA_VIEWED);
    const row = rows.find((entry) => entry.resourceType === 'Store');
    expect(row).toBeTruthy();
    expect(String(row.resourceId)).toBe(owner.store.id);

    const missing = await authed(boss.token).get(`${ADMIN_STORES}/${'0'.repeat(24)}`);
    expect(missing.status).toBe(404);
    expect((await authed(boss.token).get(`${ADMIN_STORES}/not-an-id`)).status).toBe(422);
  });
});

/* ========================================================================== *
 * Suspending
 * ========================================================================== */

describe('suspending a store', () => {
  it('needs a reason, hides the store, and the seller cannot reopen it', async () => {
    const boss = await setup();
    await setSwitch(boss.token, 'storeDirectory', true);
    const owner = await seller('Anbu Fresh');
    const live = await open(owner);
    expect((await api().get(`${PUBLIC}/${live.slug}`)).status).toBe(200);

    const blank = await authed(boss.token)
      .post(`${ADMIN_STORES}/${owner.store.id}/suspend`)
      .send({});
    expect(blank.status).toBe(422);
    const short = await authed(boss.token)
      .post(`${ADMIN_STORES}/${owner.store.id}/suspend`)
      .send({ reason: 'no' });
    expect(short.status).toBe(422);

    const res = await authed(boss.token)
      .post(`${ADMIN_STORES}/${owner.store.id}/suspend`)
      .send({ reason: 'Selling counterfeit goods' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.store).toMatchObject({
      status: 'SUSPENDED',
      suspension: { reason: 'Selling counterfeit goods', by: boss.id },
    });

    const hidden = await api().get(`${PUBLIC}/${live.slug}`);
    expect(hidden.status).toBe(404);
    expect(hidden.body.code).toBe('STORE_NOT_FOUND');
    expect((await api().get(PUBLIC)).body.data).toEqual([]);

    const mine = (await authed(owner.token).get(VENDOR_STORE)).body.data.store;
    expect(mine).toMatchObject({
      status: 'SUSPENDED',
      suspension: { reason: 'Selling counterfeit goods' },
    });
    expect(mine.suspension).not.toHaveProperty('by');
    const reopen = await authed(owner.token).post(`${VENDOR_STORE}/publish`).send({});
    expect(reopen.status).toBe(409);
    expect(reopen.body.code).toBe('STORE_SUSPENDED');

    const again = await authed(boss.token)
      .post(`${ADMIN_STORES}/${owner.store.id}/suspend`)
      .send({ reason: 'Selling counterfeit goods' });
    expect(again.status).toBe(409);

    // Nothing deleted: the store and its settings are all there.
    const kept = await Store.findById(owner.store.id).lean();
    expect(kept).toMatchObject({ name: 'Anbu Fresh', slug: live.slug });

    const [row] = await auditRows(AUDIT_ACTIONS.STORE_SUSPENDED);
    expect(row).toMatchObject({
      resourceType: 'Store',
      message: expect.stringContaining('counterfeit'),
    });
    expect(String(row.actor)).toBe(boss.id);
  });

  it('unsuspending needs a reason and brings it back paused (draft if never open)', async () => {
    const boss = await setup();
    const opened = await seller('Anbu Fresh');
    await open(opened);
    const neverOpened = await seller('Kumar Agencies');
    for (const owner of [opened, neverOpened]) {
      await authed(boss.token)
        .post(`${ADMIN_STORES}/${owner.store.id}/suspend`)
        .send({ reason: 'Checking documents' })
        .expect(200);
    }

    expect(
      (await authed(boss.token).post(`${ADMIN_STORES}/${opened.store.id}/unsuspend`).send({}))
        .status,
    ).toBe(422);
    const back = await authed(boss.token)
      .post(`${ADMIN_STORES}/${opened.store.id}/unsuspend`)
      .send({ reason: 'Documents checked' });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.data.store).toMatchObject({ status: 'PAUSED', suspension: null });
    const draft = await authed(boss.token)
      .post(`${ADMIN_STORES}/${neverOpened.store.id}/unsuspend`)
      .send({ reason: 'Documents checked' });
    expect(draft.body.data.store.status).toBe('DRAFT');

    // The seller reopens it themselves.
    expect((await api().get(`${PUBLIC}/${opened.store.slug}`)).status).toBe(404);
    await open(opened);
    expect((await api().get(`${PUBLIC}/${opened.store.slug}`)).status).toBe(200);

    const notSuspended = await authed(boss.token)
      .post(`${ADMIN_STORES}/${opened.store.id}/unsuspend`)
      .send({ reason: 'Documents checked' });
    expect(notSuspended.status).toBe(409);
    expect(await auditRows(AUDIT_ACTIONS.STORE_UNSUSPENDED)).toHaveLength(2);
  });
});

/* ========================================================================== *
 * Address requests
 * ========================================================================== */

describe('changing a live store’s address', () => {
  const request = (owner, body) =>
    authed(owner.token).post(`${VENDOR_STORE}/slug-request`).send(body);
  const decide = (boss, owner, body) =>
    authed(boss.token).post(`${ADMIN_STORES}/${owner.store.id}/slug-request/decision`).send(body);

  it('is refused for a draft, a taken, reserved or unchanged address, and a suspended store', async () => {
    const boss = await setup();
    const owner = await seller('Anbu Fresh');
    const other = await seller('Kumar Agencies');

    const draft = await request(owner, { slug: 'anbu-veg' });
    expect(draft.status).toBe(409);
    expect(draft.body.code).toBe('STORE_NOT_LIVE');

    await open(owner);
    expect((await request(owner, { slug: other.store.slug })).body.code).toBe('SLUG_TAKEN');
    expect((await request(owner, { slug: 'admin' })).body.code).toBe('SLUG_RESERVED');
    expect((await request(owner, { slug: owner.store.slug })).body.code).toBe('SLUG_UNCHANGED');
    expect((await request(owner, { slug: 'x', extra: 1 })).status).toBe(422);

    await authed(boss.token)
      .post(`${ADMIN_STORES}/${owner.store.id}/suspend`)
      .send({ reason: 'Checking documents' })
      .expect(200);
    expect((await request(owner, { slug: 'anbu-veg' })).body.code).toBe('STORE_SUSPENDED');
    expect(await auditRows(AUDIT_ACTIONS.STORE_SLUG_REQUESTED)).toHaveLength(0);
  });

  it('rejected with a reason the seller sees, asked again, withdrawn', async () => {
    const boss = await setup();
    const owner = await seller('Anbu Fresh');
    await open(owner);

    const asked = await request(owner, { slug: 'anbu-veg', note: 'We renamed the shop' });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    expect(asked.body.data.store.slugRequest).toMatchObject({
      slug: 'anbu-veg',
      note: 'We renamed the shop',
      status: 'PENDING',
    });

    const queue = await authed(boss.token).get(ADMIN_STORES).query({ slugRequest: 'PENDING' });
    expect(queue.body.data.map((row) => row.slugRequest.slug)).toEqual(['anbu-veg']);
    expect(queue.body.meta.pendingSlugRequests).toBe(1);

    expect((await decide(boss, owner, { decision: 'REJECTED' })).status).toBe(422);
    const rejected = await decide(boss, owner, {
      decision: 'REJECTED',
      reason: 'Too close to a brand',
    });
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    const seen = (await authed(owner.token).get(VENDOR_STORE)).body.data.store;
    expect(seen.slug).toBe(owner.store.slug);
    expect(seen.slugRequest).toMatchObject({ status: 'REJECTED', reason: 'Too close to a brand' });
    expect((await decide(boss, owner, { decision: 'APPROVED' })).body.code).toBe('NO_SLUG_REQUEST');

    await request(owner, { slug: 'anbu-greens' }).expect(200);
    const withdrawn = await authed(owner.token).delete(`${VENDOR_STORE}/slug-request`);
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.data.store.slugRequest).toBeNull();
    expect(await auditRows(AUDIT_ACTIONS.STORE_SLUG_REQUEST_WITHDRAWN)).toHaveLength(1);
    expect(await auditRows(AUDIT_ACTIONS.STORE_SLUG_REQUESTED)).toHaveLength(2);
  });

  it('approved: the address changes, the old one still finds the store, nobody else can take it', async () => {
    const boss = await setup();
    const owner = await seller('Anbu Fresh');
    await open(owner);
    const oldSlug = owner.store.slug;

    await request(owner, { slug: 'anbu-veg' }).expect(200);
    const approved = await decide(boss, owner, { decision: 'APPROVED' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.data.store).toMatchObject({
      slug: 'anbu-veg',
      path: '/store/anbu-veg',
      slugRequest: null,
      slugHistory: [{ slug: oldSlug }],
    });

    expect((await api().get(`${PUBLIC}/anbu-veg`)).body.data.store.slug).toBe('anbu-veg');
    const old = await api().get(`${PUBLIC}/${oldSlug}`);
    expect(old.status).toBe(200);
    expect(old.body.data.store.slug).toBe('anbu-veg');

    const other = await seller('Somebody Else');
    const taken = await authed(other.token).put(`${VENDOR_STORE}/slug`).send({ slug: oldSlug });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe('SLUG_TAKEN');

    const [row] = await auditRows(AUDIT_ACTIONS.STORE_SLUG_DECIDED);
    expect(row.after).toMatchObject({ slug: 'anbu-veg' });
  });

  it('cannot approve an address taken since the request', async () => {
    const boss = await setup();
    const owner = await seller('Anbu Fresh');
    await open(owner);
    await request(owner, { slug: 'anbu-veg' }).expect(200);

    const other = await seller('Somebody Else');
    await authed(other.token).put(`${VENDOR_STORE}/slug`).send({ slug: 'anbu-veg' }).expect(200);

    const res = await decide(boss, owner, { decision: 'APPROVED' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SLUG_TAKEN');
    expect((await Store.findById(owner.store.id).lean()).slug).toBe(owner.store.slug);
  });
});
