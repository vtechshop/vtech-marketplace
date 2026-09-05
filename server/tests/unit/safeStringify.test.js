import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { safeStringify, equalForAudit } from '../../src/utils/safeStringify.js';
import { diff } from '../../src/services/auditLog.service.js';

/**
 * ==========================================================================
 *  SAFE AUDIT SERIALISATION
 * ==========================================================================
 *
 * Three defects in one line — `auditLog.service.js:74`, which was
 * `JSON.stringify(a) === JSON.stringify(b)`. Each is asserted here as the
 * failure it caused, not as an API.
 */

describe('a circular structure cannot break the audit trail', () => {
  /**
   * The original failure. `JSON.stringify` throws on a cycle, the throw escapes
   * `recordAudit`, and the audit entry is LOST — for exactly the changes that
   * carry rich objects. Observed on NOTIFICATION_PREFERENCE_CHANGED.
   */
  it('serialises a self-referencing object instead of throwing', () => {
    const node = { name: 'preferences' };
    node.self = node;

    expect(() => safeStringify(node)).not.toThrow();
    expect(safeStringify(node)).toContain('[circular]');
  });

  it('survives a cycle through an array and through a parent pointer', () => {
    const parent = { id: 'p1', children: [] };
    parent.children.push({ id: 'c1', parent });

    expect(() => safeStringify(parent)).not.toThrow();
    expect(safeStringify(parent)).toContain('[circular]');
  });

  it('lets diff() produce an entry for a circular change rather than losing it', () => {
    const before = { channels: { email: true } };
    before.self = before;

    const after = { channels: { email: false } };
    after.self = after;

    let result;
    expect(() => {
      result = diff(before, after);
    }).not.toThrow();

    expect(result, 'the change was silently dropped').not.toBeNull();
    expect(result.before.channels).toEqual({ email: true });
    expect(result.after.channels).toEqual({ email: false });
  });

  /**
   * A shared reference is NOT a cycle.
   *
   * Tracking `seen` globally rather than per-branch would mark the second
   * sibling `[circular]` — and then two identical values would serialise
   * differently depending on which branch was walked first, reporting a
   * difference that does not exist.
   */
  it('does not mistake a shared sub-object for a cycle', () => {
    const shared = { currency: 'INR' };
    const value = { a: shared, b: shared };

    expect(safeStringify(value)).not.toContain('[circular]');
    expect(equalForAudit(value, { a: { currency: 'INR' }, b: { currency: 'INR' } })).toBe(true);
  });
});

describe('the same value always produces the same string', () => {
  /**
   * The second defect, and the quieter one. `JSON.stringify` is key-order
   * sensitive, and Mongoose does not guarantee an order — `.toObject()` on a
   * freshly constructed document and on one loaded from the database disagree.
   * The result was audit entries recording changes that never happened, which a
   * reviewer cannot tell from real ones.
   */
  it('is insensitive to key order', () => {
    expect(safeStringify({ a: 1, b: 2 })).toBe(safeStringify({ b: 2, a: 1 }));
    expect(equalForAudit({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
  });

  it('is insensitive to key order at every depth', () => {
    const one = { outer: { x: 1, inner: { p: 1, q: 2 } }, top: 'z' };
    const two = { top: 'z', outer: { inner: { q: 2, p: 1 }, x: 1 } };

    expect(equalForAudit(one, two)).toBe(true);
  });

  it('keeps array order significant, because order is data there', () => {
    expect(equalForAudit([1, 2, 3], [3, 2, 1])).toBe(false);
  });

  it('stops diff() inventing a change from a reordered document', () => {
    const before = { name: 'Drill', brand: 'RivalTech', sku: 'RT-1' };
    const after = { sku: 'RT-1', name: 'Drill', brand: 'RivalTech' };

    expect(diff(before, after), 'a reorder was recorded as a change').toBeNull();
  });

  it('still reports a genuine change', () => {
    const result = diff({ status: 'PENDING', note: 'x' }, { note: 'x', status: 'APPROVED' });

    expect(result).toEqual({ before: { status: 'PENDING' }, after: { status: 'APPROVED' } });
  });
});

describe('no secret is ever written to the audit collection', () => {
  /**
   * `AuditLog` is durable and admin-readable. Anything reaching it is there for
   * years, so a `before`/`after` pair carrying a credential is a stored
   * credential.
   *
   * The names below are the ones the brief lists, plus the ones the old
   * six-entry deny list could not catch: it was EXACT match, so `refreshToken`
   * was covered and `refresh_token` was not, and it named no signature, no API
   * key and no bank field at all.
   */
  const SECRETS = [
    'password',
    'passwordHash',
    'token',
    'tokenHash',
    'refreshToken',
    'refresh_token',
    'accessToken',
    'apiKey',
    'api_key',
    'secret',
    'clientSecret',
    'authorization',
    'webhookSignature',
    'x-razorpay-signature',
    'hmac',
    'accountNumber',
    'ifsc',
    'upiId',
    'beneficiaryToken',
  ];

  for (const key of SECRETS) {
    it(`never serialises ${key}`, () => {
      const output = safeStringify({ [key]: 'LEAKED-VALUE-1234', keep: 'visible' });

      expect(output).not.toContain('LEAKED-VALUE-1234');
      expect(output).toContain('[redacted]');
      expect(output).toContain('visible');
    });
  }

  it('redacts nested secrets, including inside arrays', () => {
    const output = safeStringify({
      attempts: [{ authorization: 'Bearer live' }, { authorization: 'Bearer live2' }],
      profile: { bank: { accountNumber: '000123456789', ifsc: 'HDFC0001234' } },
    });

    expect(output).not.toMatch(/Bearer live|000123456789|HDFC0001234/);
  });

  it('keeps a secret out of what diff() returns for storage', () => {
    const result = diff(
      { status: 'ACTIVE', password: 'old-hash', tokenHash: 'aaa' },
      { status: 'SUSPENDED', password: 'new-hash', tokenHash: 'bbb' },
    );

    // The status change is recorded…
    expect(result.before.status).toBe('ACTIVE');
    expect(result.after.status).toBe('SUSPENDED');

    // …and the credential rotation beside it is not, in either direction.
    const serialised = JSON.stringify(result);
    expect(serialised).not.toContain('old-hash');
    expect(serialised).not.toContain('new-hash');
    expect(serialised).not.toContain('aaa');
    expect(serialised).not.toContain('bbb');
  });

  /**
   * A secret whose VALUE changed must not register as a change either — the
   * entry would say "something changed here" while showing `[redacted]` on both
   * sides, which is noise that teaches reviewers to skim.
   */
  it('does not record a change when only a redacted field moved', () => {
    expect(diff({ status: 'A', tokenHash: 'aaa' }, { status: 'A', tokenHash: 'bbb' })).toBeNull();
  });
});

describe('audit usefulness is preserved', () => {
  it('does not truncate long values, so a late edit is still a difference', () => {
    /**
     * The logger truncates at 2,000 characters so one line cannot become a
     * megabyte. Sharing that bound here would make two 5,000-character
     * descriptions differing at character 4,000 serialise identically — and the
     * audit trail would record "nothing changed" about a real edit.
     */
    const long = 'x'.repeat(5_000);
    expect(equalForAudit({ description: `${long}A` }, { description: `${long}B` })).toBe(false);
  });

  it('renders Dates and ObjectIds readably rather than as internals', () => {
    const id = new mongoose.Types.ObjectId('65f0c0ffee0c0ffee0c0ffe1');
    const output = safeStringify({ at: new Date('2026-01-01T00:00:00.000Z'), id });

    expect(output).toContain('2026-01-01T00:00:00.000Z');
    expect(output).toContain('65f0c0ffee0c0ffee0c0ffe1');
    // Not the internal buffer representation.
    expect(output).not.toContain('"buffer"');
  });

  it('compares equal ObjectIds as equal however they were built', () => {
    const a = new mongoose.Types.ObjectId('65f0c0ffee0c0ffee0c0ffe1');
    const b = new mongoose.Types.ObjectId('65f0c0ffee0c0ffee0c0ffe1');

    expect(equalForAudit({ seller: a }, { seller: b })).toBe(true);
  });

  it('ignores __v, which changes on every write and means nothing to a reviewer', () => {
    expect(equalForAudit({ name: 'A', __v: 1 }, { name: 'A', __v: 2 })).toBe(true);
  });

  it('distinguishes null, undefined, and a missing key from each other', () => {
    expect(equalForAudit({ a: null }, { a: undefined })).toBe(false);
    expect(equalForAudit({ a: 0 }, { a: false })).toBe(false);
    expect(equalForAudit({ a: '1' }, { a: 1 })).toBe(false);
  });
});

describe('the serialiser never throws, whatever it is handed', () => {
  it('survives a getter that throws', () => {
    const hostile = {
      get boom() {
        throw new Error('nope');
      },
      keep: 1,
    };

    expect(() => safeStringify(hostile)).not.toThrow();
    expect(safeStringify(hostile)).toContain('unserialisable');
  });

  it('survives primitives, functions and symbols', () => {
    expect(() => safeStringify(undefined)).not.toThrow();
    expect(safeStringify(null)).toBe('null');
    expect(safeStringify(Number.NaN)).toBe('null');
    expect(safeStringify(() => {})).toContain('function');
    expect(safeStringify(10n)).toBe('10n');
  });

  it('bounds a pathologically deep structure', () => {
    let deep = { end: true };
    for (let i = 0; i < 40; i += 1) deep = { nested: deep };

    expect(safeStringify(deep)).toContain('[depth limit]');
  });
});
