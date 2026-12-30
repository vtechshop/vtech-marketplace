import {
  STORE_COLLECTION_HANDLE_PATTERN,
  STORE_COLLECTION_LIMITS,
} from '../constants/storeSections.js';

/**
 * SaaS S6c. A collection's handle: the last part of its web address,
 * /store/<slug>/collections/<handle>. Made from the title, unique within the
 * store. Used by the collections service and by migration 040 (the backfill
 * of collections made before S6c), so both make the same handles.
 */

const MAX = STORE_COLLECTION_LIMITS.handleMax;
const OBJECT_ID = /^[0-9a-f]{24}$/;

/** Letters and digits of the title, joined by single hyphens. */
export function handleFromTitle(title) {
  const base = String(title ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX)
    .replace(/-+$/g, '');
  if (!base) return 'collection';
  // An id-looking handle would be read as an id.
  return OBJECT_ID.test(base) ? `c-${base}`.slice(0, MAX) : base;
}

/** Is this a handle a seller may choose? (Format only; uniqueness is the store's.) */
export function isValidHandle(handle) {
  return (
    typeof handle === 'string' &&
    handle.length <= MAX &&
    STORE_COLLECTION_HANDLE_PATTERN.test(handle) &&
    !OBJECT_ID.test(handle)
  );
}

/**
 * `wanted`, or `wanted-2`, `wanted-3`… — the first one not in `taken`
 * (a Set of the store's other handles).
 */
export function uniqueHandle(wanted, taken) {
  if (!taken.has(wanted)) return wanted;
  for (let n = 2; n < 10_000; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${wanted.slice(0, MAX - suffix.length).replace(/-+$/g, '')}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error('No free collection handle');
}

export default { handleFromTitle, isValidHandle, uniqueHandle };
