import mongoose from 'mongoose';
import Product from '../models/Product.js';
import ProductHandle from '../models/ProductHandle.js';
import { firstFree, handleBase, isHandle } from './productHandle.js';

/**
 * ==========================================================================
 *  HANDLES FOR EXISTING PRODUCTS (SaaS S4b, migration 037)
 * ==========================================================================
 *
 *   planProductHandles()   read-only; what 037 WOULD do. The dry run
 *                          (scripts/product-handles-dry-run.js) prints it.
 *   applyProductHandles()  what 037 does: one ProductHandle row for each
 *                          product that has none.
 *
 * NO PRODUCT IS WRITTEN. Products are only read (seller, name, slug); the
 * handles go to their own collection (models/ProductHandle.js).
 *
 * Deterministic: per seller, products are taken oldest first (createdAt,
 * then _id), so the dry run and the real run choose the same handles. A
 * product that already has a handle keeps it, and its handle is never given
 * to another. Idempotent: a second run finds nothing to do.
 */

async function existingHandles() {
  const rows = await ProductHandle.find({}).select('seller product handle').lean();
  const taken = new Map();
  const handled = new Set();
  for (const row of rows) {
    const key = String(row.seller);
    if (!taken.has(key)) taken.set(key, new Set());
    taken.get(key).add(row.handle);
    handled.add(String(row.product));
  }
  return { taken, handled };
}

export async function planProductHandles() {
  const { taken, handled } = await existingHandles();
  const products = await Product.find({})
    .select('seller name slug createdAt')
    .sort({ seller: 1, createdAt: 1, _id: 1 })
    .lean();

  const assignments = [];
  for (const product of products) {
    if (handled.has(String(product._id))) continue;
    const key = String(product.seller);
    if (!taken.has(key)) taken.set(key, new Set());
    const base = handleBase(product);
    const handle = firstFree(base, taken.get(key));
    assignments.push({
      productId: String(product._id),
      seller: key,
      name: product.name,
      handle,
      numbered: handle !== base,
    });
  }

  return {
    generatedAt: new Date(),
    summary: {
      products: products.length,
      alreadyHandled: handled.size,
      toCreate: assignments.length,
      sellers: new Set(assignments.map((entry) => entry.seller)).size,
      numbered: assignments.filter((entry) => entry.numbered).length,
      invalid: assignments.filter((entry) => !isHandle(entry.handle)).length,
    },
    assignments,
  };
}

/**
 * Create the planned handles. A product given a handle meanwhile (a new
 * approval, or a second run) is skipped by the unique indexes, never doubled.
 */
export async function applyProductHandles({ logger, batchSize = 500 } = {}) {
  const plan = await planProductHandles();
  if (plan.summary.invalid > 0) {
    throw new Error(`Refusing to run: ${plan.summary.invalid} planned handle(s) are not valid`);
  }

  let created = 0;
  for (let start = 0; start < plan.assignments.length; start += batchSize) {
    const batch = plan.assignments.slice(start, start + batchSize).map((entry) => ({
      seller: new mongoose.Types.ObjectId(entry.seller),
      product: new mongoose.Types.ObjectId(entry.productId),
      handle: entry.handle,
    }));
    try {
      const result = await ProductHandle.insertMany(batch, { ordered: false });
      created += result.length;
    } catch (error) {
      // Duplicates (taken meanwhile) are skipped; anything else stops the run.
      const duplicatesOnly = (error?.writeErrors ?? []).every(
        (entry) => (entry.code ?? entry.err?.code) === 11000,
      );
      if (!error?.writeErrors || !duplicatesOnly) throw error;
      created += error.insertedDocs?.length ?? error.result?.insertedCount ?? 0;
    }
  }

  const skipped = plan.assignments.length - created;
  logger?.info?.('Product handles created', { created, skipped, planned: plan.assignments.length });
  return { created, skipped, planned: plan.assignments.length };
}

export const productHandleMigrationService = Object.freeze({
  planProductHandles,
  applyProductHandles,
});
export default productHandleMigrationService;
