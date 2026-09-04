import { describe, it, expect } from 'vitest';
import {
  PERMISSIONS,
  PERMISSION_VALUES,
  ROLE_PERMISSIONS,
  resolvePermissions,
  hasPermission,
} from '../../src/constants/permissions.js';
import { ROLES, ROLE_VALUES, SELF_ASSIGNABLE_ROLES } from '../../src/constants/roles.js';

describe('permission catalogue integrity', () => {
  it('has no duplicate permission strings', () => {
    expect(new Set(PERMISSION_VALUES).size).toBe(PERMISSION_VALUES.length);
  });

  it('gives every role an entry in the matrix', () => {
    for (const role of ROLE_VALUES) {
      expect(Array.isArray(ROLE_PERMISSIONS[role])).toBe(true);
    }
  });

  it('grants every permission to ADMIN, including ones added later', () => {
    for (const permission of PERMISSION_VALUES) {
      expect(ROLE_PERMISSIONS[ROLES.ADMIN]).toContain(permission);
    }
  });

  it('only grants permissions that exist in the catalogue', () => {
    const known = new Set(PERMISSION_VALUES);
    for (const [role, granted] of Object.entries(ROLE_PERMISSIONS)) {
      for (const permission of granted) {
        expect(known.has(permission), `${role} grants unknown '${permission}'`).toBe(true);
      }
    }
  });
});

describe('one seller account (§1, §68.1-4)', () => {
  it('has exactly one seller role', () => {
    // ADMIN holds every permission by design, so it is not a seller role -
    // it is the platform operator. Excluded deliberately, not incidentally.
    const sellerish = ROLE_VALUES.filter(
      (role) => role !== ROLES.ADMIN && hasPermission([role], PERMISSIONS.CATALOG_MANAGE),
    );
    expect(sellerish).toEqual([ROLES.VENDOR]);
  });

  it('gives the one VENDOR role both retail and wholesale capability', () => {
    const vendor = [ROLES.VENDOR];
    // Retail
    expect(hasPermission(vendor, PERMISSIONS.ORDER_MANAGE)).toBe(true);
    expect(hasPermission(vendor, PERMISSIONS.RETURN_MANAGE)).toBe(true);
    // Wholesale — same role, no second account
    expect(hasPermission(vendor, PERMISSIONS.B2B_RFQ_RESPOND)).toBe(true);
    expect(hasPermission(vendor, PERMISSIONS.B2B_QUOTE_MANAGE)).toBe(true);
    expect(hasPermission(vendor, PERMISSIONS.B2B_NEGOTIATION_MANAGE)).toBe(true);
    expect(hasPermission(vendor, PERMISSIONS.B2B_PO_MANAGE)).toBe(true);
    // Chat
    expect(hasPermission(vendor, PERMISSIONS.CHAT_SEND)).toBe(true);
  });

  it('keeps ADMIN out of self-service signup', () => {
    expect(SELF_ASSIGNABLE_ROLES).not.toContain(ROLES.ADMIN);
  });
});

describe('sellers cannot touch their own money figures (§45, §68.26-32)', () => {
  const vendor = [ROLES.VENDOR];

  it('grants read access to money', () => {
    expect(hasPermission(vendor, PERMISSIONS.COMMISSION_READ_OWN)).toBe(true);
    expect(hasPermission(vendor, PERMISSIONS.SETTLEMENT_READ_OWN)).toBe(true);
    expect(hasPermission(vendor, PERMISSIONS.PAYOUT_READ_OWN)).toBe(true);
  });

  it('withholds every write capability over money', () => {
    expect(hasPermission(vendor, PERMISSIONS.COMMISSION_MANAGE)).toBe(false);
    expect(hasPermission(vendor, PERMISSIONS.PAYOUT_MANAGE)).toBe(false);
  });

  it('reserves commission and payout management for ADMIN', () => {
    expect(hasPermission([ROLES.ADMIN], PERMISSIONS.COMMISSION_MANAGE)).toBe(true);
    expect(hasPermission([ROLES.ADMIN], PERMISSIONS.PAYOUT_MANAGE)).toBe(true);
  });
});

describe('privilege boundaries (§33, §58)', () => {
  it('withholds admin capability from every non-admin role', () => {
    for (const role of ROLE_VALUES.filter((r) => r !== ROLES.ADMIN)) {
      expect(hasPermission([role], PERMISSIONS.USER_READ_ANY)).toBe(false);
      expect(hasPermission([role], PERMISSIONS.ADMIN_PANEL_ACCESS)).toBe(false);
      expect(hasPermission([role], PERMISSIONS.SELLER_APPROVE)).toBe(false);
      expect(hasPermission([role], PERMISSIONS.PRODUCT_APPROVE)).toBe(false);
      expect(hasPermission([role], PERMISSIONS.CHAT_MODERATE)).toBe(false);
      expect(hasPermission([role], PERMISSIONS.AUDIT_LOG_READ)).toBe(false);
    }
  });

  it('keeps a seller from approving their own products (§4, §68.16)', () => {
    expect(hasPermission([ROLES.VENDOR], PERMISSIONS.CATALOG_MANAGE)).toBe(true);
    expect(hasPermission([ROLES.VENDOR], PERMISSIONS.PRODUCT_APPROVE)).toBe(false);
  });

  it('keeps buyers out of seller capability', () => {
    for (const role of [ROLES.CUSTOMER, ROLES.B2B_BUYER]) {
      expect(hasPermission([role], PERMISSIONS.CATALOG_MANAGE)).toBe(false);
      expect(hasPermission([role], PERMISSIONS.INVENTORY_MANAGE)).toBe(false);
      expect(hasPermission([role], PERMISSIONS.B2B_QUOTE_MANAGE)).toBe(false);
      expect(hasPermission([role], PERMISSIONS.SHIPMENT_MANAGE)).toBe(false);
    }
  });

  it('lets a B2B buyer request quotes and chat, but not answer them', () => {
    const buyer = [ROLES.B2B_BUYER];
    expect(hasPermission(buyer, PERMISSIONS.B2B_QUOTE_REQUEST)).toBe(true);
    expect(hasPermission(buyer, PERMISSIONS.CHAT_SEND)).toBe(true);
    expect(hasPermission(buyer, PERMISSIONS.B2B_RFQ_RESPOND)).toBe(false);
  });
});

describe('resolvePermissions', () => {
  it('unions multiple roles without duplicates — one account, many hats (§1)', () => {
    const both = resolvePermissions([ROLES.CUSTOMER, ROLES.AFFILIATE]);
    expect(new Set(both).size).toBe(both.length);
    expect(both).toContain(PERMISSIONS.ORDER_READ_OWN);
    expect(both).toContain(PERMISSIONS.AFFILIATE_DASHBOARD_READ);
  });

  it('returns nothing for no roles or an unknown role', () => {
    expect(resolvePermissions([])).toEqual([]);
    expect(resolvePermissions(['NOT_A_ROLE'])).toEqual([]);
  });
});
