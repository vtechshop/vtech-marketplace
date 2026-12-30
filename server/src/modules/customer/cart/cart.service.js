import mongoose from 'mongoose';
import Cart from '../../../models/Cart.js';
import Product from '../../../models/Product.js';
import ApiError from '../../../utils/ApiError.js';
import productService from '../../../services/product.service.js';
import { availabilityById } from '../../../services/storefrontAvailability.service.js';
import { addMoney } from '../../../utils/money.js';
import { CHANNELS } from '../../../constants/status.js';
import { withTransaction } from '../../../utils/withTransaction.js';
import { recordAudit } from '../../../services/auditLog.service.js';
import { AUDIT_ACTIONS } from '../../../models/AuditLog.js';

/**
 * Cart business logic. B2C only.
 *
 * ==========================================================================
 *  THE TWO RULES THIS FILE EXISTS TO ENFORCE
 * ==========================================================================
 *
 * 1. NOTHING THE CLIENT SENDS ABOUT A PRODUCT IS TRUSTED (rule 11, §58).
 *    A request carries a product id and a quantity. Price, availability,
 *    minimum quantity and whether the product may be sold to this audience at
 *    all are re-derived server-side from the live product, every time — on
 *    write AND on read.
 *
 * 2. WHOLESALE RULES NEVER TOUCH A RETAIL CART (§68.9-10).
 *    The minimum quantity for a retail line is `b2c.minimumOrderQuantity`,
 *    which is usually 1. `b2b.moq` — often 50 or 500 — is a wholesale term and
 *    is never read here. Products are loaded through `getForBuyer(..., B2C)`,
 *    which returns a channel-scoped DTO with `b2b: null`, so the wholesale
 *    configuration is not merely ignored: it is not present to be misread.
 */

const CHANNEL = CHANNELS.B2C;

/** Distinct products in one cart. Bounds the embedded array. */
const MAX_CART_LINES = 50;

/** Per-line ceiling, so a typo cannot become a 90,000-unit retail order. */
const MAX_QUANTITY_PER_LINE = 99;

/** Why a line cannot currently be bought. */
export const LINE_STATUS = Object.freeze({
  AVAILABLE: 'AVAILABLE',
  UNAVAILABLE: 'UNAVAILABLE',
  BELOW_MINIMUM: 'BELOW_MINIMUM',
});

/** Find or create this user's cart. */
async function getOrCreateCart(userId, session) {
  const existing = await Cart.findOne({ user: userId, channel: CHANNEL }).session(session ?? null);
  if (existing) return existing;

  const [created] = await Cart.create([{ user: userId, channel: CHANNEL, items: [] }], {
    session: session ?? undefined,
  });
  return created;
}

/**
 * Load the products a cart references, as channel-scoped DTOs.
 *
 * Deliberately tolerant: a product that was unpublished, archived or switched
 * to wholesale-only after it was added simply does not come back, and its line
 * is marked UNAVAILABLE rather than the whole cart failing to load. A cart that
 * 500s because one seller archived one product is a cart the customer cannot
 * empty.
 */
async function loadCartProducts(items) {
  if (items.length === 0) return new Map();

  const ids = items.map((item) => item.product);
  const filter = {
    ...productService.buildVisibilityFilter({ channel: CHANNEL }),
    _id: { $in: ids },
  };

  const docs = await Product.find(filter);
  return new Map(
    docs.map((doc) => [doc._id.toString(), productService.toContractShape(doc, { channel: CHANNEL })]),
  );
}

/**
 * Turn a stored cart into the shape the client renders.
 *
 * Every price here is computed now, from the live product, via the contract's
 * own `resolveUnitPrice`. The client is never asked what anything costs.
 */
export function buildCartView(cart, productsById, availabilityByProduct = new Map()) {
  /**
   * Which seller each line belongs to, as a NUMBER (1, 2, …) in the order the
   * sellers first appear — the same numbering the checkout summary uses — so
   * the cart can show which items will become which order. Never the seller's
   * identity, which the storefront does not show.
   */
  const sellerNumbers = new Map();
  const sellerGroupOf = (product) => {
    const key = String(product.seller ?? '');
    if (!key) return null;
    if (!sellerNumbers.has(key)) sellerNumbers.set(key, sellerNumbers.size + 1);
    return sellerNumbers.get(key);
  };

  const lines = cart.items.map((item) => {
    const product = productsById.get(item.product.toString()) ?? null;

    if (!product) {
      return {
        id: item._id.toString(),
        productId: item.product.toString(),
        quantity: item.quantity,
        status: LINE_STATUS.UNAVAILABLE,
        reason: 'This product is no longer available',
        product: null,
        unitPrice: null,
        lineTotal: null,
      };
    }

    // Retail minimum. NOT b2b.moq — that is a wholesale term (§68.9-10).
    const minimum = product.b2c?.minimumOrderQuantity ?? 1;
    const belowMinimum = item.quantity < minimum;

    const quote = productService.resolveUnitPrice(product, {
      channel: CHANNEL,
      quantity: item.quantity,
    });

    return {
      id: item._id.toString(),
      productId: product.id,
      quantity: item.quantity,
      minimumQuantity: minimum,
      status: belowMinimum ? LINE_STATUS.BELOW_MINIMUM : LINE_STATUS.AVAILABLE,
      reason: belowMinimum ? `This product sells in minimums of ${minimum}` : null,
      /**
       * The stock BAND, for the shopper to see before checkout. Informational
       * only: it deliberately does not change `status` or block anything —
       * reservation at checkout stays the one place stock decides a sale.
       */
      availability: availabilityByProduct.get(product.id) ?? null,
      product: {
        id: product.id,
        name: product.name,
        brand: product.brand,
        sku: product.sku,
        slug: product.slug,
        image: product.media?.find((asset) => asset.kind === 'IMAGE')?.url ?? null,
        mrp: product.b2c?.mrp ?? null,
        unit: product.b2c?.unit ?? null,
        // The product's own warranty, read live like every other line field.
        warranty: product.warranty ?? null,
      },
      unitPrice: quote.unitPrice,
      lineTotal: quote.lineTotal,
      sellerGroup: sellerGroupOf(product),
      addedAt: item.addedAt,
    };
  });

  const buyable = lines.filter((line) => line.status === LINE_STATUS.AVAILABLE);

  return {
    id: cart._id.toString(),
    channel: cart.channel,
    lines,
    summary: {
      // Integer paise throughout. No float touches a total (decision 1).
      itemCount: lines.length,
      totalQuantity: buyable.reduce((sum, line) => sum + line.quantity, 0),
      subtotal: addMoney(...buyable.map((line) => line.lineTotal), 0),
      unavailableCount: lines.filter((line) => line.status !== LINE_STATUS.AVAILABLE).length,
      sellerCount: new Set(buyable.map((line) => line.sellerGroup).filter(Boolean)).size,
    },
    limits: { maxLines: MAX_CART_LINES, maxQuantityPerLine: MAX_QUANTITY_PER_LINE },
    updatedAt: cart.updatedAt,
  };
}

/** The customer's cart, priced live. */
export async function getCart(userId) {
  const cart = await getOrCreateCart(userId);
  const products = await loadCartProducts(cart.items);
  const availability = await availabilityById([...products.keys()], { channel: CHANNEL });
  return buildCartView(cart, products, availability);
}

/**
 * Validate a product for a retail cart line.
 *
 * `getForBuyer` is the gate: it applies visibility and channel scoping, so a
 * draft, an archived listing or a wholesale-only product is indistinguishable
 * from one that never existed — a shopper cannot probe the catalogue by adding
 * ids to their cart.
 */
async function assertAddable(productId, quantity) {
  if (!mongoose.isValidObjectId(productId)) {
    throw ApiError.notFound('Product not found');
  }

  // Throws 404 for anything not sellable to a B2C buyer right now.
  const product = await productService.getForBuyer(productId, { channel: CHANNEL });

  if (!Number.isInteger(quantity) || quantity < 1) {
    throw ApiError.badRequest('Quantity must be a whole number of at least 1');
  }
  if (quantity > MAX_QUANTITY_PER_LINE) {
    throw ApiError.badRequest(`You can order up to ${MAX_QUANTITY_PER_LINE} of an item at a time`);
  }

  const minimum = product.b2c?.minimumOrderQuantity ?? 1;
  if (quantity < minimum) {
    throw ApiError.badRequest(`This product sells in minimums of ${minimum}`, {
      errors: [{ field: 'quantity', message: `Minimum is ${minimum}` }],
    });
  }

  return product;
}

/**
 * Add a product, or increase an existing line.
 *
 * Adding the same product twice increments rather than creating a second line —
 * two lines for one product is a cart a customer cannot reason about, and it
 * would double-count at checkout.
 */
export async function addItem(userId, { productId, quantity = 1 }, { req } = {}) {
  const product = await assertAddable(productId, quantity);

  await withTransaction(async (session) => {
    const cart = await getOrCreateCart(userId, session);
    const existing = cart.items.find((item) => item.product.toString() === productId);

    if (existing) {
      const merged = existing.quantity + quantity;
      if (merged > MAX_QUANTITY_PER_LINE) {
        throw ApiError.badRequest(
          `You can order up to ${MAX_QUANTITY_PER_LINE} of an item at a time`,
        );
      }
      existing.quantity = merged;
    } else {
      if (cart.items.length >= MAX_CART_LINES) {
        throw ApiError.badRequest(
          `Your cart is full at ${MAX_CART_LINES} products. Remove something to add more.`,
        );
      }
      cart.items.push({ product: productId, quantity });
    }

    await cart.save({ session });
  }, { label: 'cart.addItem' });

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.CART_ITEM_ADDED,
    resourceType: 'Cart',
    after: { productId, quantity, sku: product.sku },
  });

  return getCart(userId);
}

/** Set an exact quantity on a line the caller owns. */
export async function updateItem(userId, itemId, quantity, { req } = {}) {
  if (!mongoose.isValidObjectId(itemId)) throw ApiError.notFound('Cart item not found');

  const cart = await getOrCreateCart(userId);
  const line = cart.items.id(itemId);

  // Ownership: the line is looked up INSIDE this user's cart, so an item id
  // belonging to someone else simply is not there.
  if (!line) throw ApiError.notFound('Cart item not found');

  await assertAddable(line.product.toString(), quantity);

  const before = line.quantity;
  line.quantity = quantity;
  await cart.save();

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.CART_ITEM_UPDATED,
    resourceType: 'Cart',
    resourceId: cart._id,
    before: { quantity: before },
    after: { quantity },
  });

  return getCart(userId);
}

/** Remove a line. Works even when the product itself has become unavailable. */
export async function removeItem(userId, itemId, { req } = {}) {
  if (!mongoose.isValidObjectId(itemId)) throw ApiError.notFound('Cart item not found');

  const cart = await getOrCreateCart(userId);
  const line = cart.items.id(itemId);
  if (!line) throw ApiError.notFound('Cart item not found');

  const removed = { productId: line.product.toString(), quantity: line.quantity };
  line.deleteOne();
  await cart.save();

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.CART_ITEM_REMOVED,
    resourceType: 'Cart',
    resourceId: cart._id,
    before: removed,
  });

  return getCart(userId);
}

export async function clearCart(userId, { req } = {}) {
  const cart = await getOrCreateCart(userId);
  const count = cart.items.length;

  cart.items = [];
  await cart.save();

  if (count > 0) {
    await recordAudit({
      req,
      actor: userId,
      action: AUDIT_ACTIONS.CART_CLEARED,
      resourceType: 'Cart',
      resourceId: cart._id,
      before: { itemCount: count },
    });
  }

  return getCart(userId);
}

export const CART_LIMITS = Object.freeze({
  MAX_CART_LINES,
  MAX_QUANTITY_PER_LINE,
});
