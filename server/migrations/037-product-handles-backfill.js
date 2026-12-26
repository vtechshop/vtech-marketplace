/**
 * SaaS S4b — a store handle for every existing product.
 *
 * OWNER-GATED (scripts/lib/migrationGates.js). Run only after the owner has
 * read the dry run and approved it:
 *
 *   node scripts/product-handles-dry-run.js
 *   npm run migrate -- --allow=037-product-handles-backfill
 *
 * Writes ONLY the `producthandles` collection (one row per product that has
 * no handle). No product, order or any other document is changed. Needs 036
 * first. Idempotent; safe to re-run, e.g. just before switching `stores` on.
 */

export const name = '037-product-handles-backfill';

export async function up({ logger }) {
  const { applyProductHandles } = await import('../src/services/productHandleMigration.service.js');
  await applyProductHandles({ logger });
}
