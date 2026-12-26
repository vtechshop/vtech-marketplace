/**
 * ==========================================================================
 *  PRODUCT HANDLES (SaaS S4b): pure rules, no database
 * ==========================================================================
 *
 * A handle is a product's readable name in its store's links:
 *
 *   /store/<store-slug>/products/<handle>
 *
 * Lowercase letters, digits and single hyphens, at most 80 characters, and
 * unique within ONE seller (a partial unique index on { seller, handle },
 * migration 036). Two sellers may both have "fresh-tomato".
 *
 * A handle is set once and then kept: renaming a product does not change its
 * links. The product's id keeps working everywhere (/products/:id, and as a
 * fallback in store links).
 */

export const HANDLE_MAX = 80;
export const HANDLE_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FALLBACK = 'product';

/** Lowercase, accents dropped, everything else becomes single hyphens. */
export function toHandle(text, max = HANDLE_MAX) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}

/** The handle a product would like: from its slug if it has one, else its name. */
export function handleBase(product) {
  return toHandle(product?.slug) || toHandle(product?.name) || FALLBACK;
}

/** `base` with a number on the end, still inside the limit. */
export function numberedHandle(base, number) {
  const suffix = `-${number}`;
  return `${toHandle(base, HANDLE_MAX - suffix.length) || FALLBACK}${suffix}`;
}

export const isHandle = (value) =>
  typeof value === 'string' && value.length <= HANDLE_MAX && HANDLE_PATTERN.test(value);

/**
 * The first free handle for `base` among `taken` (a Set of this seller's
 * handles): base, base-2, base-3, … Adds the chosen one to `taken`.
 */
export function firstFree(base, taken) {
  let handle = base;
  for (let number = 2; taken.has(handle); number += 1) handle = numberedHandle(base, number);
  taken.add(handle);
  return handle;
}
