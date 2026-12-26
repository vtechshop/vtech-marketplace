import {
  BRAND_WORDS,
  RESERVED_SLUGS,
  SLUG_PATTERN,
  SLUG_PROBLEMS,
  STORE_LIMITS,
} from '../constants/stores.js';

/**
 * ==========================================================================
 *  STORE ADDRESSES (SaaS S3): pure rules, no database
 * ==========================================================================
 *
 * `slugKey` folds an address to the shape a person would read: no hyphens,
 * and characters that look alike made the same (0 and o, 1, i and l, rn and
 * m, vv and w). Two stores whose keys match would be easy to confuse, so the
 * KEY is what must be unique (a unique index on Store.slugKey), and reserved
 * and brand words are compared by key too: "adm1n" is "admin", "kh1rana" is
 * "khirana".
 */

export function normalizeSlug(input) {
  return String(input ?? '')
    .trim()
    .toLowerCase();
}

export function slugKey(slug) {
  return normalizeSlug(slug)
    .replace(/-/g, '')
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w')
    .replace(/0/g, 'o')
    .replace(/[1i]/g, 'l');
}

const RESERVED_KEYS = new Set(RESERVED_SLUGS.map(slugKey));
const BRAND_KEYS = BRAND_WORDS.map(slugKey);

/**
 * Is this address allowed at all (format and words)? Says nothing about
 * whether another store has it.
 *
 * @returns {{ ok: true, slug: string } | { ok: false, slug: string, problem: string, message: string }}
 */
export function checkSlugRules(input) {
  const slug = normalizeSlug(input);

  if (!SLUG_PATTERN.test(slug) || slug.includes('--')) {
    return {
      ok: false,
      slug,
      problem: SLUG_PROBLEMS.FORMAT,
      message: `Use ${STORE_LIMITS.slugMin} to ${STORE_LIMITS.slugMax} lowercase letters, numbers and single hyphens, starting and ending with a letter or number.`,
    };
  }

  const key = slugKey(slug);
  if (RESERVED_KEYS.has(key) || BRAND_KEYS.some((brand) => key.includes(brand))) {
    return {
      ok: false,
      slug,
      problem: SLUG_PROBLEMS.RESERVED,
      message: 'That address is reserved. Please choose another.',
    };
  }

  return { ok: true, slug };
}

/**
 * A first address made from a name: "Sri Traders & Sons" -> "sri-traders-sons".
 * Returns null when nothing usable is left (the caller then uses a fallback).
 */
export function slugFromName(name) {
  const base = normalizeSlug(name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, STORE_LIMITS.slugMax)
    .replace(/-+$/g, '');

  if (base.length < STORE_LIMITS.slugMin) return null;
  return checkSlugRules(base).ok ? base : null;
}

/** `base` with a number on the end, still inside the length limit. */
export function numberedSlug(base, number) {
  const suffix = `-${number}`;
  return `${base.slice(0, STORE_LIMITS.slugMax - suffix.length).replace(/-+$/g, '')}${suffix}`;
}
