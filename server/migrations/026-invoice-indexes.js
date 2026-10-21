/**
 * Invoices and their per-seller numbering.
 *
 * Two new collections, so nothing existing is touched. `createIndexes` (not
 * `syncIndexes`) is used on purpose: it only ever adds the indexes the models
 * declare and never drops one, so running this cannot remove anything.
 *
 *   invoices         { order, seller } unique   — one invoice per seller per order
 *                    { seller, invoiceNumber } unique — no number reused
 *                    { seller, issuedAt }        — a seller's invoices, newest first
 *   invoicecounters  { seller, financialYear } unique — one series per seller per year
 *
 * Production runs with `autoIndex` off, so without this the unique indexes the
 * idempotency guarantee depends on would not exist there.
 */

export const name = '026-invoice-indexes';

export async function up({ logger }) {
  const { default: Invoice } = await import('../src/models/Invoice.js');
  const { default: InvoiceCounter } = await import('../src/models/InvoiceCounter.js');

  for (const Model of [Invoice, InvoiceCounter]) {
    await Model.createIndexes();
    const built = await Model.collection.indexes();
    logger.info(`Indexes ensured: ${Model.modelName}`, { names: built.map((index) => index.name) });
  }
}
