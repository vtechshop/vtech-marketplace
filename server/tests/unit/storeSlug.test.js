import { describe, it, expect } from 'vitest';
import {
  checkSlugRules,
  normalizeSlug,
  numberedSlug,
  slugFromName,
  slugKey,
} from '../../src/services/storeSlug.js';
import { SLUG_PROBLEMS, STORE_LIMITS } from '../../src/constants/stores.js';

/**
 * SaaS S3: store addresses (khirana.in/store/<slug>). Pure rules only; the
 * "taken by another store" check is in tests/integration/stores.api.test.js.
 */

describe('slugKey folds look-alike characters', () => {
  it('drops hyphens and makes 0/o, 1/i/l, rn/m, vv/w the same', () => {
    expect(slugKey('Sri-Traders')).toBe('srltraders');
    expect(slugKey('s0ap')).toBe(slugKey('soap'));
    expect(slugKey('vi1la')).toBe(slugKey('villa'));
    expect(slugKey('barn')).toBe(slugKey('bam'));
    expect(slugKey('vvave')).toBe(slugKey('wave'));
    expect(slugKey('a-b-c')).toBe(slugKey('abc'));
  });
});

describe('checkSlugRules', () => {
  it('accepts ordinary addresses and normalises case and spaces', () => {
    expect(checkSlugRules('  Sri-Traders-2 ')).toEqual({ ok: true, slug: 'sri-traders-2' });
    expect(checkSlugRules('abc').ok).toBe(true);
    expect(checkSlugRules('a'.repeat(STORE_LIMITS.slugMax)).ok).toBe(true);
    expect(checkSlugRules('kirana-corner').ok).toBe(true);
  });

  it.each([
    ['ab', 'too short'],
    ['a'.repeat(STORE_LIMITS.slugMax + 1), 'too long'],
    ['-abc', 'leading hyphen'],
    ['abc-', 'trailing hyphen'],
    ['ab--cd', 'double hyphen'],
    ['ab_cd', 'underscore'],
    ['ab cd', 'space'],
    ['ab.cd', 'dot'],
    ['abç', 'accented letter'],
    ['', 'empty'],
    [null, 'null'],
  ])('refuses %j (%s) as FORMAT', (input) => {
    const result = checkSlugRules(input);
    expect(result.ok).toBe(false);
    expect(result.problem).toBe(SLUG_PROBLEMS.FORMAT);
    expect(result.message).toBeTruthy();
  });

  it.each(['admin', 'adm1n', 'ADMIN', 'api', 'store', 'checkout', 'login', 'b2b', 'support'])(
    'refuses the reserved word %j',
    (input) => {
      expect(checkSlugRules(input)).toMatchObject({ ok: false, problem: SLUG_PROBLEMS.RESERVED });
    },
  );

  it('allows a reserved word inside a longer address', () => {
    expect(checkSlugRules('admin-supplies').ok).toBe(true);
    expect(checkSlugRules('cart-wheels').ok).toBe(true);
  });

  it.each([
    'khirana',
    'khirana-mart',
    'kh1rana-deals',
    'my-vtech-shop',
    'official-store',
    'verified-seller',
    'khiranamart',
  ])('refuses %j, which uses a brand word anywhere', (input) => {
    expect(checkSlugRules(input)).toMatchObject({ ok: false, problem: SLUG_PROBLEMS.RESERVED });
  });
});

describe('slugFromName', () => {
  it('makes an address from a business name', () => {
    expect(slugFromName('Sri Traders & Sons')).toBe('sri-traders-sons');
    expect(slugFromName('  Café  Délice ')).toBe('cafe-delice');
  });

  it('stays within the length limit and never ends with a hyphen', () => {
    const slug = slugFromName('Very Long Business Name That Goes On And On Forever Pvt Ltd');
    expect(slug.length).toBeLessThanOrEqual(STORE_LIMITS.slugMax);
    expect(slug.endsWith('-')).toBe(false);
    expect(checkSlugRules(slug).ok).toBe(true);
  });

  it('returns null when nothing usable is left', () => {
    expect(slugFromName('அ')).toBeNull();
    expect(slugFromName('!!')).toBeNull();
    expect(slugFromName('Admin')).toBeNull();
    expect(slugFromName('Khirana Mart Official')).toBeNull();
    expect(slugFromName('')).toBeNull();
  });
});

describe('numberedSlug', () => {
  it('adds the number and keeps the limit', () => {
    expect(numberedSlug('sri-traders', 2)).toBe('sri-traders-2');
    const long = 'a'.repeat(STORE_LIMITS.slugMax);
    const numbered = numberedSlug(long, 12);
    expect(numbered.length).toBe(STORE_LIMITS.slugMax);
    expect(numbered.endsWith('-12')).toBe(true);
    expect(checkSlugRules(numbered).ok).toBe(true);
  });

  it('does not leave a double hyphen when the cut falls on one', () => {
    const base = `${'a'.repeat(STORE_LIMITS.slugMax - 3)}-bb`;
    expect(numberedSlug(base, 2)).not.toContain('--');
  });
});

describe('normalizeSlug', () => {
  it('trims and lowercases', () => {
    expect(normalizeSlug('  AbC ')).toBe('abc');
    expect(normalizeSlug(undefined)).toBe('');
  });
});
