import { describe, it, expect } from 'vitest';
import {
  ROLES,
  ROLE_VALUES,
  ACCOUNT_TYPE_PRECEDENCE,
  accountTypeOf,
  hasRoleConflict,
} from '../../src/constants/roles.js';
import { PERMISSIONS, hasPermission } from '../../src/constants/permissions.js';

/**
 * One account, one account type (docs/RBAC.md "One account type").
 */

describe('accountTypeOf', () => {
  it('follows ADMIN > VENDOR > AFFILIATE > B2B_BUYER > CUSTOMER', () => {
    expect(ACCOUNT_TYPE_PRECEDENCE).toEqual([
      ROLES.ADMIN,
      ROLES.VENDOR,
      ROLES.AFFILIATE,
      ROLES.B2B_BUYER,
      ROLES.CUSTOMER,
    ]);
    expect([...ACCOUNT_TYPE_PRECEDENCE].sort()).toEqual([...ROLE_VALUES].sort());
  });

  it.each([
    [[ROLES.CUSTOMER], ROLES.CUSTOMER],
    [[ROLES.CUSTOMER, ROLES.B2B_BUYER], ROLES.B2B_BUYER],
    [[ROLES.CUSTOMER, ROLES.AFFILIATE], ROLES.AFFILIATE],
    [[ROLES.CUSTOMER, ROLES.VENDOR], ROLES.VENDOR],
    [[ROLES.VENDOR], ROLES.VENDOR],
    [[ROLES.AFFILIATE], ROLES.AFFILIATE],
    [[ROLES.B2B_BUYER, ROLES.VENDOR], ROLES.VENDOR],
    [[ROLES.AFFILIATE, ROLES.VENDOR], ROLES.VENDOR],
    [[ROLES.CUSTOMER, ROLES.ADMIN, ROLES.VENDOR], ROLES.ADMIN],
  ])('%j is %s', (roles, expected) => {
    expect(accountTypeOf(roles)).toBe(expected);
  });

  it('falls back to CUSTOMER for nothing recognisable', () => {
    expect(accountTypeOf([])).toBe(ROLES.CUSTOMER);
    expect(accountTypeOf(undefined)).toBe(ROLES.CUSTOMER);
    expect(accountTypeOf(['NOT_A_ROLE'])).toBe(ROLES.CUSTOMER);
  });
});

describe('hasRoleConflict', () => {
  it('is true only when VENDOR and AFFILIATE are held together', () => {
    expect(hasRoleConflict([ROLES.VENDOR, ROLES.AFFILIATE])).toBe(true);
    expect(hasRoleConflict([ROLES.CUSTOMER, ROLES.AFFILIATE, ROLES.VENDOR])).toBe(true);

    expect(hasRoleConflict([ROLES.VENDOR])).toBe(false);
    expect(hasRoleConflict([ROLES.AFFILIATE])).toBe(false);
    expect(hasRoleConflict([ROLES.CUSTOMER, ROLES.VENDOR, ROLES.B2B_BUYER])).toBe(false);
    expect(hasRoleConflict([ROLES.ADMIN])).toBe(false);
    expect(hasRoleConflict([])).toBe(false);
    expect(hasRoleConflict(undefined)).toBe(false);
  });
});

describe('shopping is a capability of every account', () => {
  it.each(ROLE_VALUES)('%s alone can read its own orders and start a payment', (role) => {
    expect(hasPermission([role], PERMISSIONS.ORDER_READ_OWN)).toBe(true);
    expect(hasPermission([role], PERMISSIONS.PAYMENT_INITIATE)).toBe(true);
    expect(hasPermission([role], PERMISSIONS.PAYMENT_READ_OWN)).toBe(true);
  });

  it('does not make a seller or an affiliate a business buyer', () => {
    for (const role of [ROLES.VENDOR, ROLES.AFFILIATE]) {
      expect(hasPermission([role], PERMISSIONS.B2B_HISTORY_READ_OWN)).toBe(false);
      expect(hasPermission([role], PERMISSIONS.B2B_QUOTE_REQUEST)).toBe(false);
      expect(hasPermission([role], PERMISSIONS.B2B_ORDER_PLACE)).toBe(false);
    }
  });

  it('gives an affiliate nothing of a seller or an administrator', () => {
    const affiliate = [ROLES.AFFILIATE];
    for (const permission of [
      PERMISSIONS.CATALOG_MANAGE,
      PERMISSIONS.ORDER_MANAGE,
      PERMISSIONS.SPONSORSHIP_MANAGE,
      PERMISSIONS.USER_READ_ANY,
      PERMISSIONS.ORDER_READ_ANY,
    ]) {
      expect(hasPermission(affiliate, permission)).toBe(false);
    }
  });
});
