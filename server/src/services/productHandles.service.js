import mongoose from 'mongoose';
import Product from '../models/Product.js';
import ProductHandle from '../models/ProductHandle.js';
import { firstFree, handleBase, isHandle } from './productHandle.js';
import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  PRODUCT HANDLES (SaaS S4b): lookups and the one-at-a-time assignment
 * ==========================================================================
 *
 * Reads products read-only (name, slug, seller); writes only ProductHandle.
 * See models/ProductHandle.js for why handles live apart from products.
 */

const isDuplicate = (error) => error?.code === 11000;

/** This seller's handles, as a Set. */
async function takenFor(sellerId) {
  const rows = await ProductHandle.find({ seller: sellerId }).select('handle').lean();
  return new Set(rows.map((row) => row.handle));
}

/**
 * Give a product its handle if it has none. Safe to call any number of times
 * and from two places at once: the unique indexes decide, and the loser
 * retries with the next free handle. Returns the handle, or null if the
 * product does not exist.
 */
export async function ensureHandle(productId) {
  if (!mongoose.isValidObjectId(productId)) return null;
  const existing = await ProductHandle.findOne({ product: productId }).select('handle').lean();
  if (existing) return existing.handle;

  const product = await Product.findById(productId).select('seller name slug').lean();
  if (!product) return null;

  const base = handleBase(product);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const handle = firstFree(base, await takenFor(product.seller));
    try {
      await ProductHandle.create({ seller: product.seller, product: product._id, handle });
      return handle;
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      // Someone else gave THIS product a handle meanwhile: use theirs.
      const winner = await ProductHandle.findOne({ product: productId }).select('handle').lean();
      if (winner) return winner.handle;
      // Otherwise that handle was just taken by another product: try the next.
    }
  }
  logger.warn('Could not give a product a handle', { productId: String(productId) });
  return null;
}

/** productId (string) -> handle, for the products that have one. */
export async function handlesFor(productIds) {
  const ids = productIds.filter((id) => mongoose.isValidObjectId(id));
  if (ids.length === 0) return {};
  const rows = await ProductHandle.find({ product: { $in: ids } })
    .select('product handle')
    .lean();
  return Object.fromEntries(rows.map((row) => [String(row.product), row.handle]));
}

/**
 * The product id a store link names: by this seller's handle first, else the
 * text itself if it is a product id. Says nothing about visibility — the
 * caller checks that the product is the seller's and on sale.
 */
export async function resolveProductRef(sellerId, ref) {
  const text = String(ref ?? '')
    .trim()
    .toLowerCase();
  if (isHandle(text)) {
    const row = await ProductHandle.findOne({ seller: sellerId, handle: text })
      .select('product')
      .lean();
    if (row) return String(row.product);
  }
  return mongoose.isValidObjectId(ref) ? String(ref) : null;
}

export const productHandlesService = Object.freeze({ ensureHandle, handlesFor, resolveProductRef });
export default productHandlesService;
