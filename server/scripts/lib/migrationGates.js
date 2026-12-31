/**
 * Owner-gated migrations.
 *
 * `npm run migrate` applies every pending migration. Some migrations change
 * accounts or business data and must only ever run with the owner's
 * go-ahead. Those are listed here; the runner keeps them PENDING and HELD
 * until the run names them explicitly:
 *
 *   npm run migrate -- --allow=031-b2b-buyers-to-verification
 *
 * The gate lives in the runner, not in the migration file, on purpose: a
 * migration file is never edited once written (its checksum is recorded when
 * it runs), and a gate that depends on the file remembering to declare itself
 * is a gate that can be forgotten.
 *
 * Holding a migration does not stop the ones after it. Each gated migration
 * here is independent of the later ones (031 moves accounts; 032 builds
 * indexes), so a held migration simply stays pending.
 */

export const OWNER_GATED_MIGRATIONS = Object.freeze({
  '031-b2b-buyers-to-verification':
    'Moves existing business buyers into verification (changes account roles). ' +
    "Run only with the owner's go-ahead, after the dry run: node scripts/b2b-migration-031-dry-run.js",
  '034-store-indexes':
    'SaaS S3: builds the new stores collection indexes (writes no data). ' +
    "Run with the owner's go-ahead, before the stores feature switch is turned on.",
  '037-product-handles-backfill':
    'SaaS S4b: creates a store handle for every existing product (writes only producthandles). ' +
    'Run only after the owner approves the dry run: node scripts/product-handles-dry-run.js',
  '038-store-revision-indexes':
    'SaaS S6a: builds the new storerevisions collection index (writes no data). ' +
    "Run with the owner's go-ahead, before the storeBuilder feature switch is turned on.",
  '039-store-sections-indexes':
    'SaaS S6b: builds the new storecollections and storeimages indexes (writes no data). ' +
    "Run with the owner's go-ahead, after 038, before the storeBuilder feature switch is turned on.",
  '040-store-collection-handles':
    'SaaS S6c: gives collections made before S6c a handle (writes only storecollections.handle) ' +
    "and builds its unique index. Run with the owner's go-ahead, after 039, before the " +
    'storeBuilder feature switch is turned on.',
  '041-checkout-group-indexes':
    'Multi-seller checkout: builds the checkoutgroups and paymentgroups indexes and one partial ' +
    "orders index (writes no data). Run with the owner's go-ahead, before the multiSellerCheckout " +
    'feature switch is turned on.',
  '042-vendor-platform-fee':
    'Annual vendor platform fee: builds the vendorplatformfees and platformfeepayments indexes and ' +
    'creates an empty fee account (no due date, nobody lapsed) for each approved seller. Run with ' +
    "the owner's go-ahead, before the vendorPlatformFee feature switch is turned on.",
});

/** `--allow=a,b --allow=c` → Set {a, b, c}. Anything else is ignored. */
export function parseAllowList(args = []) {
  const allowed = new Set();
  for (const arg of args) {
    if (typeof arg !== 'string' || !arg.startsWith('--allow=')) continue;
    for (const name of arg.slice('--allow='.length).split(',')) {
      const trimmed = name.trim();
      if (trimmed) allowed.add(trimmed);
    }
  }
  return allowed;
}

/**
 * Splits pending migrations into the ones this run may apply and the ones it
 * must hold. Order is preserved in both lists.
 */
export function partitionPending(
  pending = [],
  allowed = new Set(),
  gated = OWNER_GATED_MIGRATIONS,
) {
  const runnable = [];
  const held = [];
  for (const migration of pending) {
    if (Object.hasOwn(gated, migration.name) && !allowed.has(migration.name)) {
      held.push({ ...migration, reason: gated[migration.name] });
    } else {
      runnable.push(migration);
    }
  }
  return { runnable, held };
}

/** Names passed to --allow that are not gated: almost certainly a typo. */
export function unknownAllowed(allowed = new Set(), gated = OWNER_GATED_MIGRATIONS) {
  return [...allowed].filter((name) => !Object.hasOwn(gated, name));
}
