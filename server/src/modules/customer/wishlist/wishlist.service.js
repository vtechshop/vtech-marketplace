import mongoose from 'mongoose';
import WishlistItem from '../../../models/WishlistItem.js';
import Product from '../../../models/Product.js';
import ApiError from '../../../utils/ApiError.js';
import productService from '../../../services/product.service.js';
import { CHANNELS } from '../../../constants/status.js';
import { recordAudit } from '../../../services/auditLog.service.js';
import { AUDIT_ACTIONS } from '../../../models/AuditLog.js';
import * as cartService from '../cart/cart.service.js';

/**
 * Wishlist business logic. B2C only.
 *
 * Ownership is structural rather than checked after the fact: every query is
 * scoped by `user` in its filter, so there is no code path that loads someone
 * else's saved item and then decides whether to allow it. A wrong id returns
 * nothing rather than returning something that must then be rejected.
 *
 * Saved items keep their row when a product is unpublished. A shopper who saved
 * something out of stock wants to see "currently unavailable", not silently
 * lose it — so the list marks such lines instead of hiding them.
 */

const CHANNEL = CHANNELS.B2C;

/** A wishlist can be long, but not unbounded. */
const MAX_WISHLIST_ITEMS = 200;

export async function listWishlist(userId) {
  const saved = await WishlistItem.find({ user: userId }).sort({ createdAt: -1 });

  if (saved.length === 0) {
    return { items: [], total: 0, limits: { maxItems: MAX_WISHLIST_ITEMS } };
  }

  const filter = {
    ...productService.buildVisibilityFilter({ channel: CHANNEL }),
    _id: { $in: saved.map((item) => item.product) },
  };
  const docs = await Product.find(filter);
  const byId = new Map(
    docs.map((doc) => [doc._id.toString(), productService.toContractShape(doc, { channel: CHANNEL })]),
  );

  const items = saved.map((entry) => {
    const product = byId.get(entry.product.toString()) ?? null;

    return {
      id: entry._id.toString(),
      productId: entry.product.toString(),
      note: entry.note,
      savedAt: entry.createdAt,
      available: product !== null,
      // Live price, never a snapshot — a saved item shows today's price.
      product: product
        ? {
            id: product.id,
            name: product.name,
            brand: product.brand,
            sku: product.sku,
            image: product.media?.find((asset) => asset.kind === 'IMAGE')?.url ?? null,
            price: product.b2c?.offerPrice ?? product.b2c?.retailPrice ?? null,
            mrp: product.b2c?.mrp ?? null,
            minimumQuantity: product.b2c?.minimumOrderQuantity ?? 1,
          }
        : null,
    };
  });

  return { items, total: items.length, limits: { maxItems: MAX_WISHLIST_ITEMS } };
}

/**
 * Save a product.
 *
 * Idempotent: saving something already saved returns the existing entry rather
 * than erroring, because a double-tap on a heart icon is a normal thing for a
 * person to do and should not produce a failure. The unique index is what makes
 * that safe under a genuine race — the duplicate-key error is caught and
 * resolved to the winning row.
 */
export async function addToWishlist(userId, { productId, note = null }, { req } = {}) {
  if (!mongoose.isValidObjectId(productId)) throw ApiError.notFound('Product not found');

  // Must be a product this audience may actually see (§14).
  const product = await productService.getForBuyer(productId, { channel: CHANNEL });

  const existing = await WishlistItem.findOne({ user: userId, product: productId });
  if (existing) return { entry: existing, created: false };

  const count = await WishlistItem.countDocuments({ user: userId });
  if (count >= MAX_WISHLIST_ITEMS) {
    throw ApiError.badRequest(
      `Your wishlist is full at ${MAX_WISHLIST_ITEMS} items. Remove something to save more.`,
    );
  }

  try {
    const entry = await WishlistItem.create({ user: userId, product: productId, note });

    await recordAudit({
      req,
      actor: userId,
      action: AUDIT_ACTIONS.WISHLIST_ITEM_ADDED,
      resourceType: 'WishlistItem',
      resourceId: entry._id,
      after: { productId, sku: product.sku },
    });

    return { entry, created: true };
  } catch (error) {
    // Two concurrent saves: the index rejected the loser. That is success.
    if (error?.code === 11000) {
      return { entry: await WishlistItem.findOne({ user: userId, product: productId }), created: false };
    }
    throw error;
  }
}

/** Remove by PRODUCT id — the id the product page already has in hand. */
export async function removeFromWishlist(userId, productId, { req } = {}) {
  if (!mongoose.isValidObjectId(productId)) throw ApiError.notFound('Product not found');

  // Scoped by user in the filter: another customer's entry is simply not found.
  const removed = await WishlistItem.findOneAndDelete({ user: userId, product: productId });
  if (!removed) throw ApiError.notFound('This product is not in your wishlist');

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.WISHLIST_ITEM_REMOVED,
    resourceType: 'WishlistItem',
    resourceId: removed._id,
    before: { productId },
  });

  return { removedProductId: productId };
}

/** Is this product saved? One indexed lookup, for the product page heart. */
export async function isSaved(userId, productId) {
  if (!mongoose.isValidObjectId(productId)) return false;
  return Boolean(await WishlistItem.exists({ user: userId, product: productId }));
}

/**
 * Move a saved product into the cart.
 *
 * The cart service re-validates the product from scratch — availability,
 * channel, minimum quantity — so a wishlist entry saved months ago cannot
 * bypass a rule that has changed since. If the add fails, the item stays
 * saved rather than vanishing into a failed move.
 */
export async function moveToCart(userId, productId, { quantity = 1, req } = {}) {
  const cart = await cartService.addItem(userId, { productId, quantity }, { req });
  await removeFromWishlist(userId, productId, { req });
  return cart;
}

export const WISHLIST_LIMITS = Object.freeze({ MAX_WISHLIST_ITEMS });
