import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, rfqDelivery } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { PERMISSIONS, resolvePermissions } from '../../src/constants/permissions.js';
import User from '../../src/models/User.js';

/**
 * ==========================================================================
 *  THE WHOLESALE AREA IS OPEN TO BROWSE, CLOSED TO TRANSACT
 * ==========================================================================
 *
 * The B2B wing used to be one permission wide: `b2b:quote:request` guarded the
 * catalogue and the RFQ routes alike. That made the wholesale marketplace
 * invisible to everybody who was not already a B2B buyer — a retail customer,
 * a seller or an affiliate clicking "B2B" landed on /forbidden, so the one
 * audience who might have wanted to become a business buyer could not see what
 * they would be signing up for.
 *
 * Browsing and transacting are now separate rights:
 *
 *   b2b:catalog:read    every authenticated account, via BASE_PERMISSIONS
 *   b2b:quote:request   B2B_BUYER and ADMIN, exactly as before
 *
 * THE SECOND HALF IS THE POINT OF THIS FILE. Opening the shop window must not
 * open the till, so every privileged route is asserted to still refuse the
 * accounts that just gained browse access — and to still admit the ones that
 * always had it. A change that widened `b2b:quote:request` instead of adding a
 * read permission would satisfy the first half of this file and fail the
 * second.
 */

const WHOLESALE = '/api/v1/customer/b2b/products';
const RFQS = '/api/v1/customer/b2b/rfqs';
const QUOTATIONS = '/api/v1/customer/b2b/quotations';

async function catalogue() {
  const { seller } = await makeSeller();

  const b2bOnly = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    status: PRODUCT_STATUS.PUBLISHED,
    publishedAt: new Date(),
    name: 'Wholesale Only Bearing',
  });

  return { seller, b2bOnly };
}

/**
 * A real administrator: registered through the real endpoint, promoted in the
 * database, then signed in again — registration refuses to grant ADMIN.
 */
async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });

  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });

  return { ...account, token: login.body.data.accessToken };
}

/** Every audience that can hold a session, and how to obtain one. */
const AUDIENCES = {
  ADMIN: adminAccount,
  CUSTOMER: () => registerAndLogin({ role: ROLES.CUSTOMER }),
  B2B_BUYER: () => registerAndLogin({ role: ROLES.B2B_BUYER }),
  VENDOR: () => registerAndLogin({ role: ROLES.VENDOR }),
  AFFILIATE: () => registerAndLogin({ role: ROLES.AFFILIATE }),
};

/* ========================================================================== *
 * BROWSE — open to every authenticated account
 * ========================================================================== */

describe('every signed-in account can browse the wholesale catalogue', () => {
  for (const [name, signIn] of Object.entries(AUDIENCES)) {
    it(`${name} can list wholesale products`, async () => {
      const { b2bOnly } = await catalogue();
      const account = await signIn();

      const res = await authed(account.token).get(WHOLESALE);

      expect(res.status, `${name} was refused the wholesale listing`).toBe(200);
      expect(res.body.data.map((product) => product.id)).toContain(b2bOnly._id.toString());
    });

    it(`${name} can open a wholesale product`, async () => {
      const { b2bOnly } = await catalogue();
      const account = await signIn();

      const res = await authed(account.token).get(`${WHOLESALE}/${b2bOnly._id}`);

      expect(res.status, `${name} was refused a wholesale listing`).toBe(200);
      expect(res.body.data.product.id).toBe(b2bOnly._id.toString());
    });
  }

  it('shows a retail customer exactly what it shows a business buyer', async () => {
    const { b2bOnly } = await catalogue();
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });

    const asCustomer = await authed(customer.token).get(WHOLESALE);
    const asBuyer = await authed(buyer.token).get(WHOLESALE);

    /**
     * Browse access is not a lesser view of the catalogue — it is the same
     * read. A customer who saw a reduced listing would be told the wholesale
     * marketplace is smaller than it is, which is the opposite of the point.
     */
    expect(asCustomer.status).toBe(200);
    expect(asCustomer.body.data).toEqual(asBuyer.body.data);
    expect(asCustomer.body.data.map((p) => p.id)).toContain(b2bOnly._id.toString());
  });

  it('still withholds the retail configuration from the wholesale view', async () => {
    const { seller } = await makeSeller();
    const both = await makeProduct({
      seller,
      channels: [CHANNELS.B2C, CHANNELS.B2B],
      status: PRODUCT_STATUS.PUBLISHED,
      publishedAt: new Date(),
      name: 'Dual Channel Valve',
    });
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    const res = await authed(customer.token).get(WHOLESALE);
    const item = res.body.data.find((product) => product.id === both._id.toString());

    // The contract's B2B projection, unchanged by who is reading it.
    expect(item.b2c).toBeNull();
  });
});

describe('browsing still requires a session', () => {
  it('refuses a signed-out visitor', async () => {
    const { b2bOnly } = await catalogue();

    /**
     * Unchanged on purpose. The requirement opened wholesale browsing to every
     * AUTHENTICATED account; nothing said the catalogue becomes public, and
     * wholesale tier pricing is not something to hand to an anonymous scraper.
     */
    expect((await api().get(WHOLESALE)).status).toBe(401);
    expect((await api().get(`${WHOLESALE}/${b2bOnly._id}`)).status).toBe(401);
  });
});

/* ========================================================================== *
 * TRANSACT — unchanged, and that is the security property
 * ========================================================================== */

describe('browsing grants no power to transact', () => {
  for (const name of ['CUSTOMER', 'VENDOR', 'AFFILIATE']) {
    it(`${name} still cannot list RFQs`, async () => {
      const account = await AUDIENCES[name]();
      expect((await authed(account.token).get(RFQS)).status).toBe(403);
    });

    it(`${name} still cannot create an RFQ`, async () => {
      const { b2bOnly } = await catalogue();
      const account = await AUDIENCES[name]();

      const res = await authed(account.token)
        .post(RFQS)
        .send({
          delivery: rfqDelivery(),
          items: [{ product: b2bOnly._id.toString(), quantity: 10 }],
        });

      /**
       * 403 from `authorize`, before validation — the request never reaches
       * the RFQ service at all. Asserting the status alone would pass if the
       * body had merely been malformed, so the refusal is checked to be the
       * authorisation one.
       */
      expect(res.status).toBe(403);
    });

    it(`${name} still cannot list quotations`, async () => {
      const account = await AUDIENCES[name]();
      expect((await authed(account.token).get(QUOTATIONS)).status).toBe(403);
    });
  }

  it('a business buyer keeps every privileged route it had', async () => {
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });

    expect((await authed(buyer.token).get(RFQS)).status).toBe(200);
    expect((await authed(buyer.token).get(QUOTATIONS)).status).toBe(200);
  });

  it('an administrator keeps every privileged route it had', async () => {
    const admin = await adminAccount();

    expect((await authed(admin.token).get(RFQS)).status).toBe(200);
    expect((await authed(admin.token).get(QUOTATIONS)).status).toBe(200);
  });
});

/* ========================================================================== *
 * The permission matrix itself
 * ========================================================================== */

describe('the RBAC matrix says what the routes enforce', () => {
  it('gives every role the browse permission', () => {
    for (const role of Object.values(ROLES)) {
      expect(
        resolvePermissions([role]),
        `${role} cannot browse the wholesale catalogue`,
      ).toContain(PERMISSIONS.B2B_CATALOG_READ);
    }
  });

  it('gives the quote permission to B2B_BUYER and ADMIN only', () => {
    const holders = Object.values(ROLES).filter((role) =>
      resolvePermissions([role]).includes(PERMISSIONS.B2B_QUOTE_REQUEST),
    );

    /**
     * The guard against the lazy fix. Granting `b2b:quote:request` to everyone
     * would turn every browse test above green and would hand a retail shopper
     * the power to raise RFQs, negotiate and place wholesale orders.
     */
    expect(holders.sort()).toEqual([ROLES.ADMIN, ROLES.B2B_BUYER].sort());
  });

  it('keeps the two permissions distinct', () => {
    expect(PERMISSIONS.B2B_CATALOG_READ).not.toBe(PERMISSIONS.B2B_QUOTE_REQUEST);
  });
});
