/**
 * ONE ACCOUNT, ONE ACCOUNT TYPE — the rule, and the website's copy of it.
 *
 * `src/lib/accountType.ts` is the app's copy of `client/src/lib/accountType.js`.
 * This reads the website's file and fails if the precedence or the labels
 * differ, so one cannot change without the other; then it runs the app's copy
 * through the cases the rule names.
 */
import {
  ACCOUNT_TYPE_LABELS,
  ACCOUNT_TYPE_PRECEDENCE,
  ROLE_CONFLICT_LABEL,
  accountTypeLabel,
  accountTypeOf,
  hasRoleConflict,
} from '../src/lib/accountType';

/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs') as typeof import('fs');
const path = require('path') as typeof import('path');
/* eslint-enable @typescript-eslint/no-require-imports */

const repo = path.join(__dirname, '..', '..');
const web = fs.readFileSync(path.join(repo, 'client/src/lib/accountType.js'), 'utf8');

/** The body of one `export const NAME = Object.freeze(...)`. */
function frozen(name: string): string {
  const start = web.indexOf(`export const ${name} = Object.freeze(`);
  expect(start).toBeGreaterThanOrEqual(0);
  return web.slice(start, web.indexOf(');', start));
}

describe("the website's copy", () => {
  it('ranks the account types in the same order', () => {
    const order = [...frozen('ACCOUNT_TYPE_PRECEDENCE').matchAll(/'([A-Z0-9_]+)'/g)].map((match) => match[1]);
    expect(order).toEqual([...ACCOUNT_TYPE_PRECEDENCE]);
    expect(order).toEqual(['ADMIN', 'VENDOR', 'AFFILIATE', 'B2B_BUYER', 'CUSTOMER']);
  });

  it('calls each one the same thing', () => {
    const labels = Object.fromEntries(
      [...frozen('ACCOUNT_TYPE_LABELS').matchAll(/(\w+):\s*'([^']*)'/g)].map((match) => [match[1], match[2]]),
    );
    expect(labels).toEqual({ ...ACCOUNT_TYPE_LABELS });
  });

  it('flags a conflict in the same words', () => {
    expect(web).toContain(`export const ROLE_CONFLICT_LABEL = '${ROLE_CONFLICT_LABEL}';`);
    expect(ROLE_CONFLICT_LABEL).toBe('Needs review: Vendor + Affiliate');
  });
});

describe('accountTypeOf', () => {
  it.each([
    [['CUSTOMER'], 'CUSTOMER', 'Customer'],
    [['CUSTOMER', 'B2B_BUYER'], 'B2B_BUYER', 'Business buyer'],
    [['CUSTOMER', 'VENDOR'], 'VENDOR', 'Vendor'],
    [['CUSTOMER', 'AFFILIATE'], 'AFFILIATE', 'Affiliate'],
    [['CUSTOMER', 'AFFILIATE', 'VENDOR'], 'VENDOR', 'Vendor'],
    [['CUSTOMER', 'B2B_BUYER', 'ADMIN'], 'ADMIN', 'Admin'],
    [['VENDOR'], 'VENDOR', 'Vendor'],
    [['AFFILIATE'], 'AFFILIATE', 'Affiliate'],
  ])('%j is one type: %s', (roles, type, label) => {
    expect(accountTypeOf({ roles })).toBe(type);
    expect(accountTypeLabel({ roles })).toBe(label);
  });

  it("takes the server's answer when it sends one", () => {
    expect(accountTypeOf({ roles: ['CUSTOMER', 'VENDOR'], accountType: 'AFFILIATE' })).toBe('AFFILIATE');
  });

  it("works it out from the roles when the server's answer is missing or unknown", () => {
    expect(accountTypeOf({ roles: ['CUSTOMER', 'VENDOR'], accountType: 'SOMETHING_NEW' })).toBe('VENDOR');
    expect(accountTypeOf({ roles: ['CUSTOMER', 'VENDOR'], accountType: null })).toBe('VENDOR');
  });

  it('is a customer when nothing is known', () => {
    expect(accountTypeOf(null)).toBe('CUSTOMER');
    expect(accountTypeOf({ roles: [] })).toBe('CUSTOMER');
  });
});

describe('hasRoleConflict', () => {
  it('is Vendor and Affiliate together', () => {
    expect(hasRoleConflict({ roles: ['CUSTOMER', 'AFFILIATE', 'VENDOR'] })).toBe(true);
    expect(hasRoleConflict({ roles: ['CUSTOMER', 'VENDOR'] })).toBe(false);
    expect(hasRoleConflict({ roles: ['CUSTOMER', 'AFFILIATE'] })).toBe(false);
    expect(hasRoleConflict(undefined)).toBe(false);
  });

  it("takes the server's flag when it sends one", () => {
    expect(hasRoleConflict({ roles: ['CUSTOMER', 'VENDOR'], roleConflict: true })).toBe(true);
    expect(hasRoleConflict({ roles: ['VENDOR', 'AFFILIATE'], roleConflict: false })).toBe(false);
  });
});
