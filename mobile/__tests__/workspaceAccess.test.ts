/**
 * ==========================================================================
 *  WHICH WORKSPACES AN ACCOUNT IS OFFERED — the rule, on both platforms
 * ==========================================================================
 *
 * `workspaceAccess` in `src/lib/accountType.ts` is the app's copy of the
 * website's (`client/src/lib/accountType.js`). Every case below runs against
 * BOTH copies — the website's file is loaded as it is, under the same transform
 * — so the menu on the website and the Profile in the app cannot disagree, and
 * the website's rule is unit-tested here too (it has no unit runner of its own).
 *
 * The owner's rules:
 *   Vendor      shopping + Seller + Earnings; NEVER Affiliate, whatever old
 *               affiliate application the account has; Procurement only with
 *               a separately approved `b2b:quote:request`
 *   Affiliate   shopping + Affiliate; NEVER Seller or seller Earnings
 *   Customer    shopping only; an affiliate applicant's application is a
 *               status row in the account area, not a workspace
 *   B2B buyer   Procurement only
 *   Legacy Vendor + Affiliate   Vendor only; the affiliate screens show the
 *               administrator-review notice in place of any affiliate data
 */
import * as app from '../src/lib/accountType';

/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs') as typeof import('fs');
const path = require('path') as typeof import('path');
const web = require('../../client/src/lib/accountType.js') as typeof app;
/* eslint-enable @typescript-eslint/no-require-imports */

const repo = path.join(__dirname, '..', '..');

/* ------------------------------------------------------------------ accounts */

const SHOP = ['order:read:own', 'payment:initiate', 'b2b:catalog:read'];
const SELLER_PERMS = [...SHOP, 'seller:profile:manage', 'catalog:manage', 'settlement:read:own', 'payout:request:own'];
const AFFILIATE_PERMS = [...SHOP, 'commission:read:own', 'payout:read:own'];
const B2B_PERMS = [...SHOP, 'b2b:quote:request'];
const ADMIN_PERMS = ['admin:panel:access', 'b2b:quote:request', 'seller:profile:manage', 'settlement:read:own'];

type Fixture = {
  name: string;
  user: { roles: string[]; permissions: string[]; accountType?: string; roleConflict?: boolean };
  isSeller?: boolean;
  affiliateRecord?: { status: string } | string | null;
  expected: Partial<app.WorkspaceAccess>;
};

const NOTHING = {
  seller: false,
  sellerEarnings: false,
  affiliate: false,
  procurement: false,
  affiliateApplication: null,
  sellerBlocked: false,
  affiliateBlocked: null,
};

const FIXTURES: Fixture[] = [
  {
    name: 'a vendor with a shop',
    user: { roles: ['CUSTOMER', 'VENDOR'], permissions: SELLER_PERMS },
    isSeller: true,
    expected: { ...NOTHING, accountType: 'VENDOR', roleConflict: false, seller: true, sellerEarnings: true, affiliateBlocked: 'SELLER_CANNOT_AFFILIATE' },
  },
  ...['PENDING', 'REJECTED', 'CLOSED', 'SUSPENDED', 'ACTIVE'].map((status) => ({
    name: `a vendor with an old ${status} affiliate application`,
    user: { roles: ['CUSTOMER', 'VENDOR'], permissions: SELLER_PERMS },
    isSeller: true,
    affiliateRecord: { status },
    expected: { ...NOTHING, accountType: 'VENDOR' as const, roleConflict: false, seller: true, sellerEarnings: true, affiliateBlocked: 'SELLER_CANNOT_AFFILIATE' as const },
  })),
  {
    name: 'a vendor whose shop is not registered yet (role only): Seller, no Earnings',
    user: { roles: ['CUSTOMER', 'VENDOR'], permissions: SELLER_PERMS },
    isSeller: false,
    expected: { ...NOTHING, accountType: 'VENDOR', seller: true, sellerEarnings: false, affiliateBlocked: 'SELLER_CANNOT_AFFILIATE' },
  },
  {
    name: 'a vendor with approved B2B buying keeps Procurement',
    user: { roles: ['CUSTOMER', 'B2B_BUYER', 'VENDOR'], permissions: [...SELLER_PERMS, 'b2b:quote:request'] },
    isSeller: true,
    expected: { ...NOTHING, accountType: 'VENDOR', seller: true, sellerEarnings: true, procurement: true, affiliateBlocked: 'SELLER_CANNOT_AFFILIATE' },
  },
  {
    name: 'a legacy Vendor + Affiliate account (server flags)',
    user: { roles: ['CUSTOMER', 'AFFILIATE', 'VENDOR'], permissions: [...SELLER_PERMS, ...AFFILIATE_PERMS], accountType: 'VENDOR', roleConflict: true },
    isSeller: true,
    affiliateRecord: { status: 'ACTIVE' },
    expected: { ...NOTHING, accountType: 'VENDOR', roleConflict: true, seller: true, sellerEarnings: true, affiliateBlocked: 'ROLE_CONFLICT' },
  },
  {
    name: 'a legacy Vendor + Affiliate account (roles only, an older server)',
    user: { roles: ['CUSTOMER', 'AFFILIATE', 'VENDOR'], permissions: [...SELLER_PERMS, ...AFFILIATE_PERMS] },
    isSeller: true,
    affiliateRecord: 'ACTIVE',
    expected: { ...NOTHING, accountType: 'VENDOR', roleConflict: true, seller: true, sellerEarnings: true, affiliateBlocked: 'ROLE_CONFLICT' },
  },
  {
    name: 'an affiliate',
    user: { roles: ['CUSTOMER', 'AFFILIATE'], permissions: AFFILIATE_PERMS },
    affiliateRecord: { status: 'ACTIVE' },
    expected: { ...NOTHING, accountType: 'AFFILIATE', affiliate: true, sellerBlocked: true },
  },
  {
    name: 'an affiliate holding a settlement permission and a suspended shop (kept as Affiliate by an admin)',
    user: { roles: ['CUSTOMER', 'AFFILIATE'], permissions: [...AFFILIATE_PERMS, 'settlement:read:own'] },
    isSeller: true,
    affiliateRecord: { status: 'ACTIVE' },
    expected: { ...NOTHING, accountType: 'AFFILIATE', affiliate: true, seller: false, sellerEarnings: false, sellerBlocked: true },
  },
  {
    name: 'a customer',
    user: { roles: ['CUSTOMER'], permissions: SHOP },
    expected: { ...NOTHING, accountType: 'CUSTOMER' },
  },
  {
    name: 'a customer whose affiliate application is PENDING',
    user: { roles: ['CUSTOMER'], permissions: SHOP },
    affiliateRecord: { status: 'PENDING' },
    expected: { ...NOTHING, accountType: 'CUSTOMER', affiliateApplication: 'PENDING', sellerBlocked: true },
  },
  {
    name: 'a customer whose affiliate application was REJECTED (the server lets them sell)',
    user: { roles: ['CUSTOMER'], permissions: SHOP },
    affiliateRecord: { status: 'REJECTED' },
    expected: { ...NOTHING, accountType: 'CUSTOMER', affiliateApplication: 'REJECTED', sellerBlocked: false },
  },
  {
    name: 'a customer whose affiliate account is CLOSED (the server lets them sell)',
    user: { roles: ['CUSTOMER'], permissions: SHOP },
    affiliateRecord: 'CLOSED',
    expected: { ...NOTHING, accountType: 'CUSTOMER', affiliateApplication: 'CLOSED', sellerBlocked: false },
  },
  {
    name: 'a seller applicant with a profile and no VENDOR role yet',
    user: { roles: ['CUSTOMER'], permissions: SHOP },
    isSeller: true,
    expected: { ...NOTHING, accountType: 'CUSTOMER', seller: true, affiliateBlocked: 'SELLER_CANNOT_AFFILIATE' },
  },
  {
    name: 'a business buyer',
    user: { roles: ['CUSTOMER', 'B2B_BUYER'], permissions: B2B_PERMS },
    expected: { ...NOTHING, accountType: 'B2B_BUYER', procurement: true },
  },
  {
    name: 'a business buyer with a pending affiliate application: still Procurement only, status row in Account',
    user: { roles: ['CUSTOMER', 'B2B_BUYER'], permissions: B2B_PERMS },
    affiliateRecord: { status: 'PENDING' },
    expected: { ...NOTHING, accountType: 'B2B_BUYER', procurement: true, affiliateApplication: 'PENDING', sellerBlocked: true },
  },
  {
    name: 'an administrator (unchanged)',
    user: { roles: ['ADMIN'], permissions: ADMIN_PERMS },
    expected: { ...NOTHING, accountType: 'ADMIN', seller: true, procurement: true },
  },
  {
    name: 'an administrator with a shop and an affiliate record (unchanged)',
    user: { roles: ['ADMIN'], permissions: ADMIN_PERMS },
    isSeller: true,
    affiliateRecord: { status: 'PENDING' },
    expected: { ...NOTHING, accountType: 'ADMIN', seller: true, sellerEarnings: true, affiliate: true, procurement: true },
  },
];

const IMPLEMENTATIONS: [string, typeof app.workspaceAccess][] = [
  ['the app', app.workspaceAccess],
  ['the website', web.workspaceAccess],
];

describe.each(IMPLEMENTATIONS)('%s: workspaceAccess', (_name, workspaceAccess) => {
  it.each(FIXTURES.map((fixture) => [fixture.name, fixture] as const))('%s', (_label, fixture) => {
    const access = workspaceAccess(fixture.user, { isSeller: fixture.isSeller, affiliateRecord: fixture.affiliateRecord ?? null });
    expect(access).toMatchObject(fixture.expected);
  });

  it('a Vendor is never offered Affiliate, whatever affiliate record it has', () => {
    for (const record of [null, 'PENDING', 'ACTIVE', 'SUSPENDED', 'REJECTED', 'CLOSED']) {
      for (const isSeller of [true, false]) {
        const access = workspaceAccess({ roles: ['CUSTOMER', 'VENDOR'], permissions: SELLER_PERMS }, { isSeller, affiliateRecord: record });
        expect(access.affiliate).toBe(false);
        expect(access.affiliateApplication).toBeNull();
        expect(access.affiliateBlocked).not.toBeNull();
      }
    }
  });

  it('an Affiliate is never offered Seller or seller Earnings', () => {
    for (const isSeller of [true, false]) {
      const access = workspaceAccess(
        { roles: ['CUSTOMER', 'AFFILIATE'], permissions: [...AFFILIATE_PERMS, 'settlement:read:own', 'seller:profile:manage'] },
        { isSeller, affiliateRecord: 'ACTIVE' },
      );
      expect(access.seller).toBe(false);
      expect(access.sellerEarnings).toBe(false);
      expect(access.sellerBlocked).toBe(true);
    }
  });

  it('a Customer is offered no workspace at all — no Seller, Affiliate, Earnings or Procurement', () => {
    for (const record of [null, 'PENDING', 'REJECTED', 'CLOSED']) {
      const access = workspaceAccess({ roles: ['CUSTOMER'], permissions: SHOP }, { isSeller: false, affiliateRecord: record });
      expect([access.seller, access.affiliate, access.sellerEarnings, access.procurement]).toEqual([false, false, false, false]);
    }
  });

  it('a Business buyer is offered Procurement and nothing else', () => {
    const access = workspaceAccess({ roles: ['CUSTOMER', 'B2B_BUYER'], permissions: B2B_PERMS }, {});
    expect([access.procurement, access.seller, access.affiliate, access.sellerEarnings]).toEqual([true, false, false, false]);
  });

  it('works with no user and no lookups', () => {
    expect(workspaceAccess(null)).toMatchObject({ ...NOTHING, accountType: 'CUSTOMER', roleConflict: false });
  });
});

describe('the app and the website agree', () => {
  it.each(FIXTURES.map((fixture) => [fixture.name, fixture] as const))('same answer for %s', (_label, fixture) => {
    const options = { isSeller: fixture.isSeller, affiliateRecord: fixture.affiliateRecord ?? null };
    expect(app.workspaceAccess(fixture.user, options)).toEqual(web.workspaceAccess(fixture.user, options));
  });

  it('say the same refusals and the same notice', () => {
    expect(app.WORKSPACE_GUARD_MESSAGES).toEqual(web.WORKSPACE_GUARD_MESSAGES);
    expect([...app.AFFILIATE_BLOCKING_STATUSES]).toEqual([...web.AFFILIATE_BLOCKING_STATUSES]);
  });

  it("the two refusals are the server's own words", () => {
    const server = fs.readFileSync(path.join(repo, 'server/src/constants/roles.js'), 'utf8');
    const said = (key: string) => {
      const match = new RegExp(`${key}:\\s*\\n?\\s*"([^"]+)"`).exec(server);
      if (!match) throw new Error(`${key} not found in server/src/constants/roles.js`);
      return match[1];
    };
    expect(app.WORKSPACE_GUARD_MESSAGES.AFFILIATE_CANNOT_SELL).toBe(said('AFFILIATE_CANNOT_SELL'));
    expect(app.WORKSPACE_GUARD_MESSAGES.SELLER_CANNOT_AFFILIATE).toBe(said('SELLER_CANNOT_AFFILIATE'));
  });

  it("the statuses that block selling are the server's", () => {
    const server = fs.readFileSync(path.join(repo, 'server/src/services/seller.service.js'), 'utf8');
    const block = /AFFILIATE_BLOCKING_STATUSES = Object\.freeze\(\[([^\]]*)\]/.exec(server);
    expect(block).not.toBeNull();
    const statuses = [...(block as RegExpExecArray)[1].matchAll(/AFFILIATE_STATUS\.([A-Z_]+)/g)].map((match) => match[1]);
    expect(statuses).toEqual([...app.AFFILIATE_BLOCKING_STATUSES]);
  });

  it('the legacy notice keeps the owner’s promise about commission', () => {
    expect(app.WORKSPACE_GUARD_MESSAGES.ROLE_CONFLICT).toBe(
      'This account is both a seller and an affiliate. An administrator will review it and keep one. Your affiliate commission history and any unpaid earnings are kept.',
    );
  });
});
