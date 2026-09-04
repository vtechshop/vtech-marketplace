/**
 * Phase A, Person 1 — the customer address book.
 *
 * A NEW migration rather than an edit to 001: once a migration has run against
 * a database its ledger entry stops it running again, so appending a model to
 * an applied migration silently never builds that model's indexes. The runner
 * flags the edit as `[FILE CHANGED SINCE IT RAN]` precisely to catch that.
 * Applied migrations are immutable; new work gets a new file.
 *
 * The index that matters here is `one_default_address_per_user` — a PARTIAL
 * unique index over { user } filtered to { isDefault: true, deletedAt: null }.
 * It is the database-level backstop for the invariant the service enforces in a
 * transaction: at most one default address per customer, while still allowing
 * zero (a new account) and any number of non-default or deleted rows.
 */

export const name = '002-address-indexes';

export async function up({ logger }) {
  const { default: Address } = await import('../src/models/Address.js');

  const dropped = await Address.syncIndexes();
  logger.info('Indexes synced: Address', {
    dropped: Array.isArray(dropped) ? dropped.length : 0,
  });

  const built = await Address.collection.indexes();
  logger.info('Address indexes now present', { names: built.map((i) => i.name) });
}
