import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import { ROLES } from '../../src/constants/roles.js';
import { PERMISSIONS, hasPermission } from '../../src/constants/permissions.js';
import { SELLER_STATUS } from '../../src/constants/status.js';
import User from '../../src/models/User.js';
import Category from '../../src/models/Category.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import Notification from '../../src/models/Notification.js';
import AuditLog from '../../src/models/AuditLog.js';
import categoryService from '../../src/services/category.service.js';

/**
 * ==========================================================================
 *  A SELLER MAY ADD A CATEGORY, AND MAY DO NOTHING ELSE TO THE TREE
 * ==========================================================================
 *
 * The product form needs a way to file a product under a category that does
 * not exist yet. The risk in granting that is obvious: curating the category
 * tree means renaming and re-parenting, and moving a category rewrites every
 * descendant's materialised path. One seller must not be able to restructure
 * the catalogue every other seller files into.
 *
 * So the capability is split. `CATEGORY_CREATE` is create-only and sits in the
 * vendor bundle; `CATEGORY_MANAGE` stays admin-only. These specs are ordered by
 * what a wrong answer costs:
 *
 *   1. Can a seller reach the admin curation routes?   (the expensive one)
 *   2. Can a non-seller create a category at all?
 *   3. Is the payload actually narrow, or merely the permission?
 *   4. Does a request wait for an administrator, and refuse a name the tree
 *      already has under another spelling?
 */

const VENDOR = '/api/v1/vendor/categories';
const ADMIN = '/api/v1/admin/categories';

const unique = (prefix) =>
  `${prefix} ${Date.now()}${Math.floor(Math.random() * 10_000)}`;

async function ensureIndexes() {
  await Category.init();
}

async function approvedSeller() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function adminAccount() {
  const admin = await registerAndLogin();
  await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: admin.email, password: admin.password });
  return login.body.data.accessToken;
}

/* ========================================================================== *
 * (c) The seller cannot curate — the expensive question
 * ========================================================================== */

describe('SECURITY: a seller holds create, never CATEGORY_MANAGE', () => {
  /**
   * THE ASSERTION THAT ACTUALLY CATCHES A BAD GRANT.
   *
   * The route test below is worth having, but it cannot prove this on its own:
   * `admin.routes.js` gates the whole router on ADMIN_PANEL_ACCESS, so a seller
   * is refused there whether or not they hold CATEGORY_MANAGE. Granting a
   * vendor CATEGORY_MANAGE leaves that test green — verified by doing it.
   *
   * This reads the bundle directly, so widening the grant fails here loudly.
   */
  it('does NOT carry category:manage in the VENDOR bundle', () => {
    expect(hasPermission([ROLES.VENDOR], PERMISSIONS.CATEGORY_CREATE)).toBe(true);
    expect(
      hasPermission([ROLES.VENDOR], PERMISSIONS.CATEGORY_MANAGE),
      'a vendor was granted CATEGORY_MANAGE — they can now restructure the catalogue',
    ).toBe(false);

    // Nobody but an administrator curates.
    for (const role of [ROLES.CUSTOMER, ROLES.B2B_BUYER, ROLES.AFFILIATE]) {
      expect(hasPermission([role], PERMISSIONS.CATEGORY_CREATE), role).toBe(false);
      expect(hasPermission([role], PERMISSIONS.CATEGORY_MANAGE), role).toBe(false);
    }
    expect(hasPermission([ROLES.ADMIN], PERMISSIONS.CATEGORY_MANAGE)).toBe(true);
  });

  it('is refused the admin category routes (by the ADMIN_PANEL_ACCESS gate)', async () => {
    await ensureIndexes();
    const seller = await approvedSeller();
    const existing = await Category.create({
      name: unique('Existing'),
      slug: `existing-${Date.now()}`,
      path: `/existing-${Date.now()}/`,
      depth: 0,
    });

    const list = await authed(seller.token).get(ADMIN);
    const create = await authed(seller.token).post(ADMIN).send({ name: unique('Sneaky') });
    const patch = await authed(seller.token)
      .patch(`${ADMIN}/${existing._id}`)
      .send({ name: unique('Renamed') });

    for (const [label, res] of [['list', list], ['create', create], ['patch', patch]]) {
      expect(res.status, `admin ${label} was reachable by a seller`).toBe(403);
    }

    // The rename was refused in the database as well as in the response.
    const unchanged = await Category.findById(existing._id);
    expect(unchanged.name).toBe(existing.name);
  });

  it('exposes no vendor route that renames, moves or deletes a category', async () => {
    await ensureIndexes();
    const seller = await approvedSeller();
    const category = await Category.create({
      name: unique('Fixed'),
      slug: `fixed-${Date.now()}`,
      path: `/fixed-${Date.now()}/`,
      depth: 0,
    });

    const patch = await authed(seller.token)
      .patch(`${VENDOR}/${category._id}`)
      .send({ name: unique('Moved') });
    const remove = await authed(seller.token).delete(`${VENDOR}/${category._id}`);

    // 404 — the route does not exist at all, rather than existing and refusing.
    expect(patch.status).toBe(404);
    expect(remove.status).toBe(404);

    const stored = await Category.findById(category._id);
    expect(stored.name).toBe(category.name);
    expect(stored.parent).toBeNull();
  });
});

/* ========================================================================== *
 * (b) Who may call it
 * ========================================================================== */

describe('only an approved seller may add a category', () => {
  it('refuses an unauthenticated request', async () => {
    const res = await api().post(VENDOR).send({ name: unique('Anonymous') });
    expect(res.status).toBe(401);
  });

  it('refuses a plain customer — the permission is not in their bundle', async () => {
    const customer = await registerAndLogin();
    const res = await authed(customer.token).post(VENDOR).send({ name: unique('Customer') });
    expect(res.status).toBe(403);
  });

  it('refuses a seller who is not APPROVED', async () => {
    await ensureIndexes();
    const seller = await approvedSeller();
    await SellerProfile.updateOne(
      { _id: seller.seller._id },
      { $set: { status: SELLER_STATUS.SUSPENDED } },
    );

    const res = await authed(seller.token).post(VENDOR).send({ name: unique('Suspended') });

    expect(res.status).toBe(403);
    expect(await Category.countDocuments({ name: /^Suspended/ })).toBe(0);
  });
});

/* ========================================================================== *
 * (a, d, e) The capability itself
 * ========================================================================== */

describe('asking for a category from the product form', () => {
  it('sends it for approval: top level, switched off, PENDING, and who asked', async () => {
    await ensureIndexes();
    const seller = await approvedSeller();
    const name = unique('Hand Tools');

    const res = await authed(seller.token).post(VENDOR).send({ name });

    expect(res.status).toBe(201);
    expect(res.body.message).toBe('Category sent for approval');
    expect(res.body.data.category.name).toBe(name);
    expect(res.body.data.category.approvalStatus).toBe('PENDING');

    // The service derived the placement; the seller supplied only a name.
    const stored = await Category.findById(res.body.data.category.id);
    expect(stored.parent, 'a seller-created category is top level').toBeNull();
    expect(stored.depth).toBe(0);
    expect(stored.path).toBe(`/${stored.slug}/`);
    expect(stored.isActive, 'a request is not switched on').toBe(false);
    expect(stored.approvalStatus).toBe('PENDING');
    expect(stored.requestedBySeller.toString()).toBe(seller.seller._id.toString());
    expect(stored.requestedBy.toString()).toBe(seller.user.id);
  });

  it('REFUSES the same name again while it waits', async () => {
    await ensureIndexes();
    const seller = await approvedSeller();
    const name = unique('Duplicate');

    const first = await authed(seller.token).post(VENDOR).send({ name });
    expect(first.status).toBe(201);

    const second = await authed(seller.token).post(VENDOR).send({ name });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('CATEGORY_EXISTS');
    expect(second.body.message).toMatch(/already been requested and is waiting for approval/i);

    expect(await Category.countDocuments({ name })).toBe(1);
  });

  it('refuses an empty or whitespace-only name', async () => {
    await ensureIndexes();
    const seller = await approvedSeller();

    for (const name of ['', '   ']) {
      // eslint-disable-next-line no-await-in-loop
      const res = await authed(seller.token).post(VENDOR).send({ name });
      expect(res.status, `"${name}" was accepted`).toBe(422);
    }
  });

  it('refuses a name with no letters or numbers in it', async () => {
    await ensureIndexes();
    const seller = await approvedSeller();

    // Passes the length check, then fails slugification in the service.
    const res = await authed(seller.token).post(VENDOR).send({ name: '---' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/letters or numbers/i);
  });

  it('IGNORES a parent, position, tax rate or approval smuggled into the body', async () => {
    await ensureIndexes();
    const seller = await approvedSeller();
    const parent = await Category.create({
      name: unique('Parent'),
      slug: `parent-${Date.now()}`,
      path: `/parent-${Date.now()}/`,
      depth: 0,
    });

    const res = await authed(seller.token).post(VENDOR).send({
      name: unique('Smuggled'),
      parentId: parent._id.toString(),
      position: 99,
      defaultTaxRateBasisPoints: 2800,
      isActive: true,
      approvalStatus: 'APPROVED',
    });

    expect(res.status).toBe(201);

    /**
     * The narrowness is in the SCHEMA, not only the permission. `validate()`
     * strips every undeclared field, so the extra keys never reach the service
     * and the category lands top level, with platform defaults, waiting.
     */
    const stored = await Category.findById(res.body.data.category.id);
    expect(stored.parent, 'a smuggled parentId was honoured').toBeNull();
    expect(stored.depth).toBe(0);
    expect(stored.position).toBe(0);
    expect(stored.defaultTaxRateBasisPoints).toBe(0);
    expect(stored.isActive, 'a smuggled isActive was honoured').toBe(false);
    expect(stored.approvalStatus, 'a smuggled approval was honoured').toBe('PENDING');
  });
});

/* ========================================================================== *
 * A name the tree already has is refused
 * ========================================================================== */

describe('a category the tree already has, under another spelling', () => {
  it('is refused, naming the existing one — and giving its id, so the form can choose it', async () => {
    await ensureIndexes();
    const token = await adminAccount();
    const seller = await approvedSeller();
    const stamp = `${Date.now()}`;
    const parent = await authed(token).post(ADMIN).send({ name: `Electronics ${stamp}` });
    const existing = await authed(token)
      .post(ADMIN)
      .send({ name: `Mobile Accessories ${stamp}`, parentId: parent.body.data.category.id });
    expect(existing.status).toBe(201);

    for (const name of [`mobile accessory ${stamp}`, `Accessories - Mobile ${stamp}`, `Moblie Accessories ${stamp}`]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await authed(seller.token).post(VENDOR).send({ name });
      expect(res.status, `"${name}" was accepted`).toBe(409);
      expect(res.body.code).toBe('CATEGORY_EXISTS');
      expect(res.body.message).toBe(`“Electronics ${stamp} › Mobile Accessories ${stamp}” already exists. Choose it from the category list.`);
      expect(res.body.errors).toContainEqual({ field: 'existingCategoryId', message: existing.body.data.category.id });
    }

    expect(await Category.countDocuments({ name: { $regex: stamp } })).toBe(2);
  });

  it('a switched-off category still counts, and says so', async () => {
    await ensureIndexes();
    const token = await adminAccount();
    const seller = await approvedSeller();
    const name = unique('Garden Hoses');
    const created = await authed(token).post(ADMIN).send({ name });
    await authed(token).patch(`${ADMIN}/${created.body.data.category.id}`).send({ isActive: false });

    const res = await authed(seller.token).post(VENDOR).send({ name: name.replace('Hoses', 'Hose') });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/already exists but is switched off/);
  });

  it('a different category one letter apart is NOT refused', async () => {
    await ensureIndexes();
    const token = await adminAccount();
    const seller = await approvedSeller();
    const stamp = `${Date.now()}`;
    await authed(token).post(ADMIN).send({ name: `Seeds ${stamp}` });

    const res = await authed(seller.token).post(VENDOR).send({ name: `Feeds ${stamp}` });
    expect(res.status).toBe(201);
  });
});

/* ========================================================================== *
 * Until approved, nobody sees it
 * ========================================================================== */

describe('a request is nowhere until an administrator approves it', () => {
  it('is not offered to the product form, the storefront or product filing — then is, once approved', async () => {
    await ensureIndexes();
    const token = await adminAccount();
    const seller = await approvedSeller();
    const name = unique('Irrigation Pumps');

    const created = await authed(seller.token).post(VENDOR).send({ name });
    const id = created.body.data.category.id;

    const picker = () =>
      authed(seller.token).get('/api/v1/vendor/pickers/categories').query({ q: name, limit: 20 });
    const storefront = () => api().get('/api/v1/catalog/categories');
    const tree = () => api().get('/api/v1/catalog/categories/tree');

    expect(JSON.stringify((await picker()).body.data)).not.toContain(id);
    expect(JSON.stringify((await storefront()).body.data)).not.toContain(id);
    expect(JSON.stringify((await tree()).body.data)).not.toContain(id);
    await expect(categoryService.assertAssignable(id)).rejects.toThrow(/not currently available/);

    // Switching it on by the ordinary edit is not approval, and is refused.
    const sneaked = await authed(token).patch(`${ADMIN}/${id}`).send({ isActive: true });
    expect(sneaked.status).toBe(400);
    expect(sneaked.body.message).toMatch(/waiting for approval/);

    const approved = await authed(token).post(`${ADMIN}/${id}/approve`);
    expect(approved.status).toBe(200);
    expect(approved.body.data.category.approvalStatus).toBe('APPROVED');
    expect(approved.body.data.category.isActive).toBe(true);

    expect(JSON.stringify((await picker()).body.data)).toContain(id);
    expect(JSON.stringify((await storefront()).body.data)).toContain(id);
    await expect(categoryService.assertAssignable(id)).resolves.toBeTruthy();
  });
});

/* ========================================================================== *
 * The administrator's answer
 * ========================================================================== */

describe('the administrator approves or rejects a request', () => {
  it('lists it with who asked, and tells administrators it is waiting', async () => {
    await ensureIndexes();
    const token = await adminAccount();
    const seller = await approvedSeller();
    const name = unique('Drip Kits');

    const created = await authed(seller.token).post(VENDOR).send({ name });
    const id = created.body.data.category.id;

    const list = await authed(token).get(ADMIN);
    const row = list.body.data.categories.find((category) => category.id === id);
    expect(row.approvalStatus).toBe('PENDING');
    expect(row.isActive).toBe(false);
    expect(row.requestedBy.businessName).toBe(seller.seller.businessName);

    const alert = await Notification.findOne({ type: 'ADMIN_CATEGORY_AWAITING_REVIEW', scopeId: id });
    expect(alert).not.toBeNull();
    expect(alert.body).toContain(name);
  });

  it('approving tells the seller; approving twice is refused', async () => {
    await ensureIndexes();
    const token = await adminAccount();
    const seller = await approvedSeller();
    const name = unique('Sprayers');
    const id = (await authed(seller.token).post(VENDOR).send({ name })).body.data.category.id;

    expect((await authed(token).post(`${ADMIN}/${id}/approve`)).status).toBe(200);
    const told = await Notification.findOne({ recipient: seller.user.id, type: 'CATEGORY_APPROVED' });
    expect(told).not.toBeNull();
    expect(told.body).toContain(name);
    expect(await AuditLog.findOne({ action: 'CATEGORY_APPROVED', resourceId: id })).not.toBeNull();

    const again = await authed(token).post(`${ADMIN}/${id}/approve`);
    expect(again.status).toBe(409);
  });

  it('rejecting needs a reason, deletes the request, frees the name and tells the seller why', async () => {
    await ensureIndexes();
    const token = await adminAccount();
    const seller = await approvedSeller();
    const name = unique('Misc Stuff');
    const id = (await authed(seller.token).post(VENDOR).send({ name })).body.data.category.id;

    const noReason = await authed(token).post(`${ADMIN}/${id}/reject`).send({ reason: ' ' });
    expect(noReason.status).toBe(422);

    const rejected = await authed(token)
      .post(`${ADMIN}/${id}/reject`)
      .send({ reason: 'Please use General Goods instead.' });
    expect(rejected.status).toBe(200);
    expect(await Category.findById(id)).toBeNull();

    const told = await Notification.findOne({ recipient: seller.user.id, type: 'CATEGORY_REJECTED' });
    expect(told).not.toBeNull();
    expect(told.body).toContain(name);
    expect(told.body).toContain('Please use General Goods instead.');
    expect(await AuditLog.findOne({ action: 'CATEGORY_REJECTED', resourceId: id })).not.toBeNull();

    // The name is free again.
    expect((await authed(seller.token).post(VENDOR).send({ name })).status).toBe(201);
  });

  it('a seller cannot approve their own request', async () => {
    await ensureIndexes();
    const seller = await approvedSeller();
    const id = (await authed(seller.token).post(VENDOR).send({ name: unique('Self Approved') })).body.data.category.id;

    expect((await authed(seller.token).post(`${ADMIN}/${id}/approve`)).status).toBe(403);
    expect((await Category.findById(id)).approvalStatus).toBe('PENDING');
  });

  it('a seller sees their own requests still waiting — and nobody else’s', async () => {
    await ensureIndexes();
    const mine = await approvedSeller();
    const theirs = await approvedSeller();
    const myName = unique('My Request');
    const theirName = unique('Their Request');
    await authed(mine.token).post(VENDOR).send({ name: myName });
    await authed(theirs.token).post(VENDOR).send({ name: theirName });

    const res = await authed(mine.token).get(`${VENDOR}/requests`);
    expect(res.status).toBe(200);
    const names = res.body.data.categories.map((category) => category.name);
    expect(names).toContain(myName);
    expect(names).not.toContain(theirName);
  });
});

/* ========================================================================== *
 * Admin curation is untouched
 * ========================================================================== */

describe('the administrator keeps full curation', () => {
  it('can still create, rename and re-parent', async () => {
    await ensureIndexes();
    const token = await adminAccount();

    const parent = await authed(token).post(ADMIN).send({ name: unique('Admin Parent') });
    expect(parent.status).toBe(201);

    const child = await authed(token)
      .post(ADMIN)
      .send({ name: unique('Admin Child'), parentId: parent.body.data.category.id });
    expect(child.status).toBe(201);
    expect(child.body.data.category.depth, 'admin may still choose a parent').toBe(1);

    const renamed = await authed(token)
      .patch(`${ADMIN}/${child.body.data.category.id}`)
      .send({ name: unique('Admin Renamed') });
    expect(renamed.status).toBe(200);
  });
});
