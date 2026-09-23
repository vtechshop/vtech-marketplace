import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import { SPACE_PLACEMENT } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Category from '../../src/models/Category.js';
import SponsoredSpace from '../../src/models/SponsoredSpace.js';

/**
 * STEP 1 — sponsored SPACES, the advertising inventory.
 *
 * The first step of the fixed-placement monthly auction system. What is under
 * test here is only WHERE advertising can be sold: there is no bidding, no
 * auction, no payment and no serving yet, and these specs assert none of it.
 *
 * The questions, ordered by what they cost when the answer is wrong:
 *
 *   1. Can a non-admin create or retire inventory?   (no)
 *   2. Can two spaces answer to one key?             (no — the index decides)
 *   3. Can a space be incoherent about its page?     (no)
 *   4. Can a space be sold to more than one winner?  (slotCount is pinned to 1)
 *   5. Can the stable address be renamed?            (no)
 *
 * Assertions read the DATABASE after the fact. A handler that answers 201 while
 * writing something different is exactly the failure being tested for.
 */

const ADMIN = '/api/v1/admin/sponsored-spaces';

async function adminToken() {
  const admin = await registerAndLogin();
  await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: admin.email, password: admin.password });
  return login.body.data.accessToken;
}

async function makeCategory(prefix) {
  const slug = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
  return Category.create({ name: slug, slug, path: `/${slug}`, depth: 0 });
}

/** A unique key per test, so specs cannot collide through the unique index. */
const uniqueKey = (prefix) =>
  `${prefix}_${Date.now()}_${Math.floor(Math.random() * 10_000)}`.toUpperCase();

const homeSpace = (overrides = {}) => ({
  key: uniqueKey('HOME_HERO'),
  name: 'Home hero banner',
  placement: SPACE_PLACEMENT.HOME,
  reservePrice: toMinor('5000.00'),
  description: 'Above the category strip on the landing page.',
  ...overrides,
});

/* ========================================================================== *
 * Creation
 * ========================================================================== */

describe('an administrator defines the advertising inventory', () => {
  it('creates a HOME space', async () => {
    const token = await adminToken();
    const body = homeSpace();

    const res = await authed(token).post(ADMIN).send(body);

    expect(res.status).toBe(201);
    expect(res.body.data.space.placement).toBe(SPACE_PLACEMENT.HOME);
    expect(res.body.data.space.categoryId).toBeNull();
    expect(res.body.data.space.slotCount).toBe(1);
    expect(res.body.data.space.isActive).toBe(true);

    const stored = await SponsoredSpace.findById(res.body.data.space.id);
    expect(stored.key).toBe(body.key);
    expect(stored.reservePrice).toBe(toMinor('5000.00'));
    expect(stored.category).toBeNull();
    // The actor is taken from the token, never from the request body.
    expect(stored.createdBy).not.toBeNull();
  });

  it('creates a CATEGORY space bound to its category', async () => {
    const token = await adminToken();
    const category = await makeCategory('power-tools');

    const res = await authed(token)
      .post(ADMIN)
      .send({
        key: uniqueKey('CAT_TOP_BANNER'),
        name: 'Power tools top banner',
        placement: SPACE_PLACEMENT.CATEGORY,
        categoryId: category._id.toString(),
        reservePrice: toMinor('2500.00'),
      });

    expect(res.status).toBe(201);
    expect(res.body.data.space.placement).toBe(SPACE_PLACEMENT.CATEGORY);
    expect(res.body.data.space.categoryId).toBe(category._id.toString());

    const stored = await SponsoredSpace.findById(res.body.data.space.id);
    expect(stored.category.toString()).toBe(category._id.toString());
  });

  it('refuses a CATEGORY space with no category, and writes nothing', async () => {
    const token = await adminToken();
    const key = uniqueKey('CAT_NO_CATEGORY');

    const res = await authed(token)
      .post(ADMIN)
      .send({ key, name: 'Nowhere in particular', placement: SPACE_PLACEMENT.CATEGORY });

    expect(res.status).toBe(422);
    expect(await SponsoredSpace.findOne({ key })).toBeNull();
  });

  it('refuses a HOME space that names a category', async () => {
    const token = await adminToken();
    const category = await makeCategory('tools');
    const key = uniqueKey('HOME_WITH_CATEGORY');

    const res = await authed(token)
      .post(ADMIN)
      .send({
        key,
        name: 'Confused placement',
        placement: SPACE_PLACEMENT.HOME,
        categoryId: category._id.toString(),
      });

    expect(res.status).toBe(422);
    expect(await SponsoredSpace.findOne({ key })).toBeNull();
  });

  it('refuses a CATEGORY space naming a category that does not exist', async () => {
    const token = await adminToken();
    const key = uniqueKey('CAT_GHOST');

    const res = await authed(token)
      .post(ADMIN)
      .send({
        key,
        name: 'Ghost category',
        placement: SPACE_PLACEMENT.CATEGORY,
        // Well-formed, and not a real category.
        categoryId: '64b7f2a1c8e4a51234567890',
      });

    expect(res.status).toBe(400);
    expect(await SponsoredSpace.findOne({ key })).toBeNull();
  });

  it('refuses a DUPLICATE key — the index decides, not a pre-check', async () => {
    const token = await adminToken();
    const key = uniqueKey('HOME_DUPLICATE');

    const first = await authed(token).post(ADMIN).send(homeSpace({ key }));
    expect(first.status).toBe(201);

    const second = await authed(token)
      .post(ADMIN)
      .send(homeSpace({ key, name: 'A different name, the same address' }));

    expect(second.status).toBe(409);
    expect(await SponsoredSpace.countDocuments({ key })).toBe(1);
  });

  it('refuses any slotCount other than 1 rather than quietly creating one', async () => {
    const token = await adminToken();
    const key = uniqueKey('HOME_THREE_SLOTS');

    const res = await authed(token).post(ADMIN).send(homeSpace({ key, slotCount: 3 }));

    // 422, not a 201 that silently wrote 1 — asking for three slots has to be
    // answered, because one winner per space per month is the whole rule.
    expect(res.status).toBe(422);
    expect(await SponsoredSpace.findOne({ key })).toBeNull();

    // The permitted value still works.
    const ok = await authed(token)
      .post(ADMIN)
      .send(homeSpace({ key: uniqueKey('HOME_ONE_SLOT'), slotCount: 1 }));
    expect(ok.status).toBe(201);
    expect(ok.body.data.space.slotCount).toBe(1);
  });

  it('refuses a decimal reserve price at the boundary', async () => {
    const token = await adminToken();
    const key = uniqueKey('HOME_DECIMAL');

    const res = await authed(token).post(ADMIN).send(homeSpace({ key, reservePrice: 2500.5 }));

    expect(res.status).toBe(422);
    expect(await SponsoredSpace.findOne({ key })).toBeNull();
  });

  it('refuses a negative reserve price, and accepts zero as "no floor"', async () => {
    const token = await adminToken();

    const negative = await authed(token)
      .post(ADMIN)
      .send(homeSpace({ key: uniqueKey('HOME_NEGATIVE'), reservePrice: -1 }));
    expect(negative.status).toBe(422);

    const free = await authed(token)
      .post(ADMIN)
      .send(homeSpace({ key: uniqueKey('HOME_NO_FLOOR'), reservePrice: 0 }));
    expect(free.status).toBe(201);
    expect(free.body.data.space.reservePrice).toBe(0);
  });

  it('refuses a key that is not a stable slug', async () => {
    const token = await adminToken();

    const res = await authed(token)
      .post(ADMIN)
      .send(homeSpace({ key: 'home hero/banner' }));

    expect(res.status).toBe(422);
  });
});

/* ========================================================================== *
 * Reading, editing, retiring
 * ========================================================================== */

describe('spaces can be listed, read, edited and retired', () => {
  it('lists them, newest first, and filters by placement', async () => {
    const token = await adminToken();
    const category = await makeCategory('safety');

    await authed(token).post(ADMIN).send(homeSpace({ key: uniqueKey('LIST_HOME') }));
    await authed(token)
      .post(ADMIN)
      .send({
        key: uniqueKey('LIST_CAT'),
        name: 'Safety banner',
        placement: SPACE_PLACEMENT.CATEGORY,
        categoryId: category._id.toString(),
      });

    const all = await authed(token).get(ADMIN);
    expect(all.status).toBe(200);
    expect(all.body.data.length).toBeGreaterThanOrEqual(2);
    expect(all.body.meta.pagination.total).toBeGreaterThanOrEqual(2);

    const homeOnly = await authed(token).get(`${ADMIN}?placement=${SPACE_PLACEMENT.HOME}`);
    expect(homeOnly.body.data.every((space) => space.placement === SPACE_PLACEMENT.HOME)).toBe(true);
  });

  it('reads one back', async () => {
    const token = await adminToken();
    const created = await authed(token).post(ADMIN).send(homeSpace());

    const res = await authed(token).get(`${ADMIN}/${created.body.data.space.id}`);

    expect(res.status).toBe(200);
    expect(res.body.data.space.id).toBe(created.body.data.space.id);
  });

  it('answers 404 for a space that does not exist', async () => {
    const token = await adminToken();

    expect((await authed(token).get(`${ADMIN}/64b7f2a1c8e4a51234567890`)).status).toBe(404);
  });

  it('edits the terms', async () => {
    const token = await adminToken();
    const created = await authed(token).post(ADMIN).send(homeSpace());
    const id = created.body.data.space.id;

    const res = await authed(token)
      .patch(`${ADMIN}/${id}`)
      .send({ name: 'Renamed hero', reservePrice: toMinor('7500.00') });

    expect(res.status).toBe(200);

    const stored = await SponsoredSpace.findById(id);
    expect(stored.name).toBe('Renamed hero');
    expect(stored.reservePrice).toBe(toMinor('7500.00'));
  });

  it('will not rename the KEY — it is the address, not a label', async () => {
    const token = await adminToken();
    const created = await authed(token).post(ADMIN).send(homeSpace());
    const id = created.body.data.space.id;
    const originalKey = created.body.data.space.key;

    const res = await authed(token).patch(`${ADMIN}/${id}`).send({ key: 'SOMETHING_ELSE' });

    // The key alone is stripped by the schema, leaving an empty patch — which
    // is itself refused. Either way the address cannot move.
    expect(res.status).toBe(422);
    expect((await SponsoredSpace.findById(id)).key).toBe(originalKey);

    // ...and paired with a valid field it is still ignored, never applied.
    const paired = await authed(token)
      .patch(`${ADMIN}/${id}`)
      .send({ name: 'Renamed but not re-addressed', key: 'SOMETHING_ELSE' });

    expect(paired.status).toBe(200);
    const stored = await SponsoredSpace.findById(id);
    expect(stored.name).toBe('Renamed but not re-addressed');
    expect(stored.key, 'the address never moves').toBe(originalKey);
  });

  it('moves a space between placements only with a coherent category', async () => {
    const token = await adminToken();
    const category = await makeCategory('grinders');
    const created = await authed(token).post(ADMIN).send(homeSpace());
    const id = created.body.data.space.id;

    // HOME -> CATEGORY with no category is incoherent.
    expect(
      (await authed(token).patch(`${ADMIN}/${id}`).send({ placement: SPACE_PLACEMENT.CATEGORY }))
        .status,
    ).toBe(422);

    const ok = await authed(token)
      .patch(`${ADMIN}/${id}`)
      .send({ placement: SPACE_PLACEMENT.CATEGORY, categoryId: category._id.toString() });

    expect(ok.status).toBe(200);
    expect((await SponsoredSpace.findById(id)).category.toString()).toBe(
      category._id.toString(),
    );
  });

  it('deactivates and reactivates, idempotently', async () => {
    const token = await adminToken();
    const created = await authed(token).post(ADMIN).send(homeSpace());
    const id = created.body.data.space.id;

    const off = await authed(token).patch(`${ADMIN}/${id}/active`).send({ isActive: false });
    expect(off.status).toBe(200);
    expect(off.body.data.space.isActive).toBe(false);
    expect((await SponsoredSpace.findById(id)).isActive).toBe(false);

    // Again: the same answer, and still one row.
    const again = await authed(token).patch(`${ADMIN}/${id}/active`).send({ isActive: false });
    expect(again.status).toBe(200);
    expect((await SponsoredSpace.findById(id)).isActive).toBe(false);

    const on = await authed(token).patch(`${ADMIN}/${id}/active`).send({ isActive: true });
    expect(on.status).toBe(200);
    expect((await SponsoredSpace.findById(id)).isActive).toBe(true);
  });

  it('retiring a space is not a delete — the row survives for its history', async () => {
    const token = await adminToken();
    const created = await authed(token).post(ADMIN).send(homeSpace());
    const id = created.body.data.space.id;

    await authed(token).patch(`${ADMIN}/${id}/active`).send({ isActive: false });

    expect(await SponsoredSpace.findById(id)).not.toBeNull();
    const listed = await authed(token).get(`${ADMIN}?isActive=false`);
    expect(listed.body.data.some((space) => space.id === id)).toBe(true);
  });
});

/* ========================================================================== *
 * Authorization
 * ========================================================================== */

describe('only an administrator may manage the inventory', () => {
  it('a vendor cannot create, list, edit or retire a space', async () => {
    const token = await adminToken();
    const created = await authed(token).post(ADMIN).send(homeSpace());
    const id = created.body.data.space.id;

    const vendor = await registerAndLogin({ role: ROLES.VENDOR });
    await makeSeller({ user: { _id: vendor.user.id } });

    expect((await authed(vendor.token).get(ADMIN)).status).toBe(403);
    expect((await authed(vendor.token).post(ADMIN).send(homeSpace())).status).toBe(403);
    expect((await authed(vendor.token).get(`${ADMIN}/${id}`)).status).toBe(403);
    expect(
      (await authed(vendor.token).patch(`${ADMIN}/${id}`).send({ name: 'Mine now' })).status,
    ).toBe(403);
    expect(
      (await authed(vendor.token).patch(`${ADMIN}/${id}/active`).send({ isActive: false })).status,
    ).toBe(403);

    const stored = await SponsoredSpace.findById(id);
    expect(stored.name).toBe('Home hero banner');
    expect(stored.isActive, 'nothing a vendor sent took effect').toBe(true);
  });

  it('an ordinary customer cannot either', async () => {
    const customer = await registerAndLogin();

    expect((await authed(customer.token).get(ADMIN)).status).toBe(403);
    expect((await authed(customer.token).post(ADMIN).send(homeSpace())).status).toBe(403);
  });

  it('the inventory is never public', async () => {
    const token = await adminToken();
    const created = await authed(token).post(ADMIN).send(homeSpace());

    expect((await api().get(ADMIN)).status).toBe(401);
    expect((await api().post(ADMIN).send(homeSpace())).status).toBe(401);
    expect((await api().get(`${ADMIN}/${created.body.data.space.id}`)).status).toBe(401);
  });
});

/* ========================================================================== *
 * What this step deliberately does NOT build
 * ========================================================================== */

describe('STEP 1 STOPS AT INVENTORY', () => {
  /**
   * These are not idle assertions. The agreed sequence is spaces, then
   * auctions, then payment, then content — and each of those introduces money
   * or authority that must not appear early. A route that quietly exists before
   * its guards are written is how a half-built flow reaches production.
   */

  /**
   * UPDATED IN STEP 3. Bookings now exist and are covered by
   * `spaceBookings.api.test.js`; what this still pins is PAYMENT and CONTENT,
   * which remain unbuilt. Leaving the old list here would have kept passing
   * while asserting something that had stopped being true.
   */
  it('exposes no payment or content surface yet', async () => {
    const token = await adminToken();

    for (const path of [
      '/api/v1/admin/space-payments',
      '/api/v1/vendor/space-payments',
      '/api/v1/vendor/ad-payments',
      '/api/v1/vendor/ad-content',
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await authed(token).get(path);
      expect(res.status, `${path} should not exist yet`).toBe(404);
    }
  });

  it('a space carries no vendor, product, price paid or month', async () => {
    const token = await adminToken();
    const created = await authed(token).post(ADMIN).send(homeSpace());

    const space = created.body.data.space;
    for (const field of ['seller', 'sellerId', 'vendor', 'product', 'productId', 'period', 'month', 'winner']) {
      expect(space, `a space must not carry ${field}`).not.toHaveProperty(field);
    }
  });
});
