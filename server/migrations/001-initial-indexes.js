/**
 * Build every index declared on the models that exist today.
 *
 * `syncIndexes()` creates what is declared and drops what is not, so this stays
 * correct as schemas evolve — re-running after a schema change reconciles the
 * database to the code.
 *
 * Add new models to the list below as each phase lands. This migration is
 * deliberately re-runnable; the runner's ledger stops it repeating, but if it
 * did repeat it would be a no-op.
 */

export const name = '001-initial-indexes';

export async function up({ logger }) {
  // Imported inside `up` so loading the migration file does not register models
  // as a side effect of a --status listing.
  const { default: User } = await import('../src/models/User.js');
  const { default: RefreshToken } = await import('../src/models/RefreshToken.js');
  const { default: SellerProfile } = await import('../src/models/SellerProfile.js');
  const { default: Product } = await import('../src/models/Product.js');
  const { default: AuditLog } = await import('../src/models/AuditLog.js');

  const models = [
    ['User', User],
    ['RefreshToken', RefreshToken],
    ['SellerProfile', SellerProfile],
    ['Product', Product],
    ['AuditLog', AuditLog],
  ];

  for (const [label, Model] of models) {
    const result = await Model.syncIndexes();
    logger.info(`Indexes synced: ${label}`, {
      dropped: Array.isArray(result) ? result.length : 0,
    });
  }
}
