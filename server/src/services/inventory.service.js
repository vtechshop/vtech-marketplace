import mongoose from 'mongoose';
import Inventory from '../models/Inventory.js';
import InventoryReservation, { RESERVATION_STATUS } from '../models/InventoryReservation.js';
import Product from '../models/Product.js';
/**
 * The ORDER model, for one narrow conditional write: clearing a stock-hold flag
 * when the hold it names is given back. Imported as a MODEL rather than through
 * `order.service`, which already imports this file — that way round is a cycle.
 */
import Order from '../models/Order.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';
import { FAILURE } from '../constants/observability.js';
import { withTransaction } from '../utils/withTransaction.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { CHANNELS, INVENTORY_MODE } from '../constants/status.js';

/**
 * ==========================================================================
 *  INVENTORY CORE SERVICE — Person 2 (supply side)
 *
 *  Fills the two seams `order.service.js` declared in A4:
 *
 *    reserveForOrder({ orderId, lines, session }) -> { reservationId }
 *    releaseReservation({ reservationId, session })
 *
 *  Person 1's checkout calls them and never touches this collection.
 *  docs/MODULE_OWNERSHIP.md
 * ==========================================================================
 *
 * HOW OVERSELLING IS PREVENTED
 * ----------------------------
 * Not by reading stock and then deciding. That is the read-then-write race, and
 * two buyers hitting it a millisecond apart both read "1 available" and both
 * succeed.
 *
 * Instead every hold is ONE conditional atomic update:
 *
 *   updateOne(
 *     { _id, 'buckets.X.available': { $gte: quantity } },   // guard
 *     { $inc: { 'buckets.X.available': -quantity,
 *               'buckets.X.reserved':  +quantity } },       // effect
 *   )
 *
 * MongoDB matches and increments as one indivisible operation. If
 * `matchedCount === 0` the stock was not there and nothing moved. Two
 * concurrent buyers competing for a single unit cannot both match, and no
 * counter can go negative — the guard is the same expression as the decrement.
 *
 * The transaction on top of that is for MULTI-LINE atomicity: an order holding
 * three products either holds all three or none. Both mechanisms are needed;
 * neither substitutes for the other.
 */

/** How long a hold survives before the sweep reclaims it. */
const RESERVATION_TTL_MINUTES = 30;

/* -------------------------------------------------------------------------- *
 * Provisioning
 * -------------------------------------------------------------------------- */

/**
 * Ensure a product has an inventory record, creating an empty one if not.
 *
 * Called when a product is created and lazily on first access. A product with
 * no record is not "unlimited stock" — it is a seller who has not set stock
 * yet, and it starts at zero so nothing can be sold that does not exist.
 */
export async function ensureFor(productId, { session } = {}) {
  const existing = await Inventory.findOne({ product: productId }).session(session ?? null);
  if (existing) return existing;

  const product = await Product.findById(productId).session(session ?? null);
  if (!product) throw ApiError.notFound('Product not found');

  try {
    const [created] = await Inventory.create(
      [
        {
          product: product._id,
          seller: product.seller,
          mode: product.inventoryMode ?? INVENTORY_MODE.SHARED,
          unit: product.b2c?.unit ?? product.b2b?.moqUnit ?? 'piece',
        },
      ],
      session ? { session } : {},
    );
    return created;
  } catch (error) {
    // Two concurrent first-accesses; the unique index picked a winner.
    if (error?.code === 11000) {
      return Inventory.findOne({ product: productId }).session(session ?? null);
    }
    throw error;
  }
}

/** The seller's own inventory record, ownership asserted. */
/**
 * A seller's own inventory record, created on first access — OWNERSHIP FIRST
 * (Security Fix 4).
 *
 * The record used to be created before ownership was checked, so asking for a
 * competitor's product id wrote an inventory row for it, and the two failures
 * answered differently ("Product not found" for no such product, "Inventory
 * not found" for somebody else's) — which told a seller whether a competitor's
 * id exists. Now the product is read scoped to the seller, nothing is written
 * unless it is theirs, and both cases give the same 404.
 */
export async function ensureForSeller(productId, sellerId) {
  const notFound = () => ApiError.notFound('Inventory not found');
  if (!sellerId || !mongoose.isValidObjectId(productId)) throw notFound();

  const owned = await Product.exists({ _id: productId, seller: sellerId });
  if (!owned) throw notFound();

  await ensureFor(productId);
  return getForSeller(productId, sellerId);
}

export async function getForSeller(productId, sellerId) {
  // No owner, no answer — never an unscoped read.
  if (!sellerId) throw ApiError.notFound('Inventory not found');
  if (!mongoose.isValidObjectId(productId)) throw ApiError.notFound('Inventory not found');

  const inventory = await Inventory.findOne({ product: productId });
  if (!inventory) throw ApiError.notFound('Inventory not found');

  // 404 rather than 403: a vendor must not be able to probe whether a
  // competitor's product id exists (§33).
  if (inventory.seller.toString() !== sellerId.toString()) {
    throw ApiError.notFound('Inventory not found');
  }

  return inventory;
}

/**
 * The low-stock rule, expressed for the DATABASE rather than for JavaScript.
 *
 * It mirrors `isLowStock` in the model exactly, mode included: SHARED stock
 * lives in the ALL bucket, SPLIT stock is the B2C and B2B buckets added. Both
 * definitions have to agree, because a row this filter returns is a row the
 * serialiser will then label `isLowStock: true`.
 *
 * `$expr` compares two fields of the same document, which no plain query
 * operator can do. The `seller` equality in front of it is what stays
 * index-served, and it is the selective half.
 */
const LOW_STOCK_PREDICATE = Object.freeze({
  trackInventory: true,
  lowStockThreshold: { $gt: 0 },
  $expr: {
    $lte: [
      {
        $cond: [
          { $eq: ['$mode', INVENTORY_MODE.SHARED] },
          { $ifNull: ['$buckets.ALL.available', 0] },
          {
            $add: [
              { $ifNull: ['$buckets.B2C.available', 0] },
              { $ifNull: ['$buckets.B2B.available', 0] },
            ],
          },
        ],
      },
      '$lowStockThreshold',
    ],
  },
});

/**
 * One seller's stock, newest movement first.
 *
 * `lowStockOnly` FILTERS IN THE DATABASE. It used to page the seller's whole
 * inventory and then drop non-matching rows from the page in JavaScript, which
 * had two consequences: `total` counted the unfiltered set, so the paginator
 * advertised pages that came back empty; and a low-stock row sitting beyond
 * page one was simply never shown — the larger the catalogue, the more
 * reliably a restock alert was hidden from the person who needed it.
 *
 * Both queries now take the SAME filter, so `items` and `total` describe the
 * same result set.
 */
export async function listForSeller(sellerId, { page = 1, limit = 20, lowStockOnly = false } = {}) {
  const filter = { seller: sellerId, ...(lowStockOnly ? LOW_STOCK_PREDICATE : {}) };

  const [items, total] = await Promise.all([
    Inventory.find(filter)
      .sort({ updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('product', 'name sku status channels media'),
    Inventory.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/* -------------------------------------------------------------------------- *
 * Adjustments — the seller changing physical stock
 * -------------------------------------------------------------------------- */

/**
 * Adjust on-hand stock by a delta, or set it absolutely.
 *
 * `available` moves with `onHand` so the invariant `onHand = available +
 * reserved` holds. Reducing on-hand below what is already reserved is refused:
 * those units are promised to real orders, and letting the number go negative
 * would be a silent oversell recorded as fact.
 */
export async function adjustStock(
  productId,
  sellerId,
  { channel = null, delta, setTo, reason, req } = {},
) {
  const inventory = await getForSeller(productId, sellerId);
  const bucket = inventory.mode === INVENTORY_MODE.SHARED ? 'ALL' : (channel ?? CHANNELS.B2C);

  if (inventory.mode === INVENTORY_MODE.SPLIT && !channel) {
    throw ApiError.badRequest('This product has split stock — say which channel to adjust');
  }

  const current = inventory.buckets[bucket] ?? { onHand: 0, reserved: 0, available: 0 };

  const nextOnHand = setTo !== undefined ? setTo : current.onHand + delta;

  if (!Number.isInteger(nextOnHand)) {
    throw ApiError.badRequest('Stock must be a whole number');
  }
  if (nextOnHand < 0) {
    throw ApiError.badRequest('Stock cannot go below zero');
  }
  if (nextOnHand < current.reserved) {
    throw ApiError.badRequest(
      `${current.reserved} units are reserved against live orders. On-hand cannot be set below that.`,
    );
  }

  const before = inventory.toSellerJSON();

  const updated = await Inventory.findOneAndUpdate(
    { _id: inventory._id },
    {
      $set: {
        [`buckets.${bucket}.onHand`]: nextOnHand,
        [`buckets.${bucket}.available`]: nextOnHand - current.reserved,
        lastAdjustedAt: new Date(),
      },
    },
    { new: true },
  );

  await recordAudit({
    req,
    actor: req?.auth?.userId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STOCK_UPDATED,
    resourceType: 'Inventory',
    resourceId: inventory._id,
    before: { bucket, onHand: current.onHand, available: current.available },
    after: { bucket, onHand: nextOnHand, available: nextOnHand - current.reserved },
    message: reason ?? undefined,
  });

  return { inventory: updated, before };
}

/** Tracking, threshold and unit. Never quantities — those go through adjust. */
export async function updateSettings(productId, sellerId, patch, { req } = {}) {
  const inventory = await getForSeller(productId, sellerId);
  const before = inventory.toSellerJSON();

  if (patch.trackInventory !== undefined) inventory.trackInventory = patch.trackInventory;
  if (patch.lowStockThreshold !== undefined) inventory.lowStockThreshold = patch.lowStockThreshold;
  if (patch.unit !== undefined) inventory.unit = patch.unit;

  await inventory.save();

  await recordAudit({
    req,
    actor: req?.auth?.userId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STOCK_UPDATED,
    resourceType: 'Inventory',
    resourceId: inventory._id,
    before,
    after: inventory.toSellerJSON(),
    message: 'Settings changed',
  });

  return inventory;
}

/* -------------------------------------------------------------------------- *
 * Availability — what a buyer is allowed to know
 * -------------------------------------------------------------------------- */

/**
 * Availability for a buyer.
 *
 * Returns a band, not a number. A shopper needs to know whether they can buy
 * and whether to hurry; a competitor does not need the seller's exact position.
 */
export async function getAvailability(productId, { channel = CHANNELS.B2C } = {}) {
  const inventory = await Inventory.findOne({ product: productId });

  // No record at all means the seller has not set stock up. Not "unlimited".
  if (!inventory) {
    return { inStock: false, tracked: true, lowStock: false, availabilityBand: 'OUT_OF_STOCK' };
  }

  return inventory.availabilityFor(channel);
}

/** Bulk availability for a listing page — one query, not N. */
export async function getAvailabilityMap(productIds, { channel = CHANNELS.B2C } = {}) {
  const records = await Inventory.find({ product: { $in: productIds } });
  const map = new Map();

  for (const record of records) {
    map.set(record.product.toString(), record.availabilityFor(channel));
  }

  for (const id of productIds) {
    const key = id.toString();
    if (!map.has(key)) {
      map.set(key, { inStock: false, tracked: true, lowStock: false, availabilityBand: 'OUT_OF_STOCK' });
    }
  }

  return map;
}

/* -------------------------------------------------------------------------- *
 * THE A4 SEAM — reservation
 * -------------------------------------------------------------------------- */

/**
 * Hold stock for an order.
 *
 * This is the exact interface `order.service.js` declared in A4.
 *
 * @param {object} options
 * @param {string} options.orderId
 * @param {Array<{product: string, seller: string, quantity: number}>} options.lines
 * @param {import('mongoose').ClientSession} options.session  REQUIRED — the
 *        caller's transaction. Every write below joins it, so a failure
 *        anywhere in order placement rolls the holds back with it.
 * @param {'B2C'|'B2B'} [options.channel]
 * @returns {Promise<{reservationId: string}>}
 */
export async function reserveForOrder({ orderId, lines, session, channel = CHANNELS.B2C } = {}) {
  if (!session) {
    // Without the caller's session a partial hold could survive a failed order.
    throw ApiError.internal('reserveForOrder requires the caller transaction session');
  }
  if (!Array.isArray(lines) || lines.length === 0) {
    throw ApiError.badRequest('Nothing to reserve');
  }

  const heldLines = [];

  for (const line of lines) {
    const quantity = line.quantity;
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw ApiError.badRequest('Reservation quantity must be a positive whole number');
    }

    const inventory = await ensureFor(line.product, { session });

    // An untracked product holds nothing but is still recorded, so a later
    // release does not have to guess which lines moved counters.
    if (!inventory.trackInventory) {
      heldLines.push({
        product: inventory.product,
        inventory: inventory._id,
        seller: inventory.seller,
        bucket: inventory.bucketFor(channel),
        quantity,
        held: false,
      });
      continue;
    }

    const bucket = inventory.bucketFor(channel);
    const path = `buckets.${bucket}`;

    // THE GUARD. Match and decrement in one atomic operation.
    const result = await Inventory.updateOne(
      { _id: inventory._id, [`${path}.available`]: { $gte: quantity } },
      { $inc: { [`${path}.available`]: -quantity, [`${path}.reserved`]: quantity } },
      { session },
    );

    if (result.matchedCount === 0) {
      // Someone else took it between our read and our write, or there was
      // never enough. Throwing here rolls back every hold taken above.
      const product = await Product.findById(line.product).select('name').session(session);

      /**
       * Phase 7. Observed, then thrown exactly as before.
       *
       * This is the one failure in the taxonomy that is usually NOT a bug: the
       * last unit sold while a customer was on the checkout page, and refusing
       * is the system working. It is named anyway, because the rate is the
       * signal and a 400 among thousands of 400s has no rate.
       *
       * A steady trickle is a marketplace. A spike is either a stock feed that
       * has stopped updating or a counter that has drifted away from reality —
       * `available` and `reserved` disagreeing with `onHand` — and from inside a
       * single request those two look identical to this one. They separate on a
       * graph, and only if the points are on it.
       *
       * `warn`, not `error`: nothing is broken here that an engineer must fix
       * tonight. It still reaches the tracker; see the FORWARDED set in
       * observability/index.js.
       */
      logger.warn('Inventory reservation refused', {
        failure: FAILURE.INVENTORY_RESERVATION,
        orderId: String(orderId),
        productId: String(line.product),
        channel,
        bucket,
        requested: quantity,
        available: inventory.buckets[bucket]?.available ?? 0,
      });

      throw ApiError.badRequest(
        `${product?.name ?? 'An item'} does not have enough stock. Only ${
          inventory.buckets[bucket]?.available ?? 0
        } left.`,
        { errors: [{ field: 'quantity', message: 'Insufficient stock' }] },
      );
    }

    heldLines.push({
      product: inventory.product,
      inventory: inventory._id,
      seller: inventory.seller,
      bucket,
      quantity,
      held: true,
    });
  }

  const [reservation] = await InventoryReservation.create(
    [
      {
        order: orderId,
        channel,
        lines: heldLines,
        status: RESERVATION_STATUS.HELD,
        expiresAt: new Date(Date.now() + RESERVATION_TTL_MINUTES * 60_000),
      },
    ],
    { session },
  );

  return { reservationId: reservation._id.toString() };
}

/**
 * Give held stock back.
 *
 * The A4 interface. Idempotent: releasing an already-released reservation is a
 * no-op rather than an error, because a cancellation retried after a network
 * blip must not double-credit stock that was already returned.
 */
export async function releaseReservation({ reservationId, session, reason, status } = {}) {
  if (!reservationId) throw ApiError.internal('releaseReservation requires a reservationId');

  const reservation = await InventoryReservation.findById(reservationId).session(session ?? null);
  if (!reservation) throw ApiError.notFound('Reservation not found');

  // Already released or committed — nothing to give back.
  if (reservation.status !== RESERVATION_STATUS.HELD) {
    return { released: false, status: reservation.status };
  }

  for (const line of reservation.lines) {
    if (!line.held) continue;

    const path = `buckets.${line.bucket}`;
    await Inventory.updateOne(
      { _id: line.inventory },
      { $inc: { [`${path}.available`]: line.quantity, [`${path}.reserved`]: -line.quantity } },
      session ? { session } : {},
    );
  }

  reservation.status = status ?? RESERVATION_STATUS.RELEASED;
  reservation.releasedAt = new Date();
  reservation.releaseReason = reason ?? null;
  await reservation.save(session ? { session } : {});

  /**
   * THE ORDER MUST STOP CLAIMING A HOLD THAT NO LONGER EXISTS.
   *
   * Every caller that cancels or fails an order clears these two fields itself.
   * The EXPIRY SWEEP has no such caller — `releaseExpired` gave the units back
   * and marked the reservation EXPIRED, and the order went on saying
   * `stockReserved: true` against a reservation that had been returned to the
   * shelf. Downstream that is not a cosmetic flag: the paid path sees a hold it
   * believes in, skips re-reserving, and commits stock the order no longer
   * holds — an order paid on units somebody else has since bought.
   *
   * MATCHED ON THE RESERVATION ID, not just the order. A release that arrives
   * late — a sweep for an old hold landing after the buyer has already retried
   * and taken a NEW one — must not clear the new hold's flags. The conditional
   * makes the stale release a no-op, which is exactly what it should be.
   *
   * Two stock-hold fields, conditionally, and nothing else about the order:
   * no status, no payment, no totals. The same narrow write
   * `fulfillment.service.js` already makes when it releases a hold.
   */
  if (reservation.order) {
    await Order.updateOne(
      { _id: reservation.order, reservationId: reservation._id },
      { $set: { stockReserved: false, reservationId: null } },
      session ? { session } : {},
    );
  }

  return { released: true, status: reservation.status };
}

/**
 * Consume a reservation once goods actually ship.
 *
 * `reserved` and `onHand` both come down; `available` is untouched because
 * those units were never available after the hold. This is Person 2's
 * fulfilment path calling in, and it is here rather than there so the counters
 * only ever move in one file.
 */
export async function commitReservation({ reservationId, session } = {}) {
  const reservation = await InventoryReservation.findById(reservationId).session(session ?? null);
  if (!reservation) throw ApiError.notFound('Reservation not found');

  if (reservation.status !== RESERVATION_STATUS.HELD) {
    return { committed: false, status: reservation.status };
  }

  for (const line of reservation.lines) {
    if (!line.held) continue;

    const path = `buckets.${line.bucket}`;
    await Inventory.updateOne(
      { _id: line.inventory },
      { $inc: { [`${path}.reserved`]: -line.quantity, [`${path}.onHand`]: -line.quantity } },
      session ? { session } : {},
    );
  }

  reservation.status = RESERVATION_STATUS.COMMITTED;
  reservation.committedAt = new Date();
  await reservation.save(session ? { session } : {});

  return { committed: true, status: RESERVATION_STATUS.COMMITTED };
}

/**
 * Reclaim holds that were never resolved.
 *
 * This is what a TTL index cannot do: restore the counters BEFORE retiring the
 * row. Each reservation is released in its own transaction so one bad record
 * cannot block the rest of the sweep.
 *
 * Called on a schedule (`inventory.releaseExpired` in maintenance/index.js) and,
 * opportunistically, when a retail order is placed. A lapsed hold is safe to
 * release whichever channel it belongs to: paying for the order (and confirming
 * cash on delivery) takes the stock again through the same atomic guard as
 * placement, and a release matched on the reservation id cannot clear a newer
 * hold's flags.
 */
export async function releaseExpired({ limit = 50 } = {}) {
  const overdue = await InventoryReservation.find({
    status: RESERVATION_STATUS.HELD,
    expiresAt: { $lt: new Date() },
  })
    .sort({ expiresAt: 1 })
    .limit(limit)
    .select('_id');

  let released = 0;

  for (const entry of overdue) {
    try {
      const result = await withTransaction(
        async (session) => {
          /**
           * STILL OVERDUE? Asked again, inside the transaction.
           *
           * The list above was read a moment ago, outside any transaction. In
           * between, a payment may have started and extended this hold to
           * cover its attempt (`extendReservation`). Releasing it on the old
           * reading would hand the units to the next buyer while this one is
           * paying for them. If the payment's extension committed first, this
           * read sees it; if it commits while this transaction is open, the
           * two writes conflict and this callback runs again and sees it then.
           */
          const current = await InventoryReservation.findById(entry._id)
            .select('status expiresAt')
            .session(session);
          if (
            !current ||
            current.status !== RESERVATION_STATUS.HELD ||
            current.expiresAt >= new Date()
          ) {
            return { released: false };
          }

          return releaseReservation({
            reservationId: entry._id,
            session,
            reason: 'Reservation expired',
            status: RESERVATION_STATUS.EXPIRED,
          });
        },
        { label: 'releaseExpiredReservation' },
      );
      if (result?.released) released += 1;
    } catch {
      // One stuck record must not stop the sweep.
    }
  }

  return { released, examined: overdue.length };
}

/**
 * Keep a hold alive until at least `until` — never shorten it.
 *
 * A hold is stamped with an expiry when the order is placed. Starting a
 * payment must not let it lapse while the attempt is still live, or the sweep
 * hands the units to the next buyer while this one is paying for them. So the
 * payment extends it to cover the attempt — and no further: once the attempt
 * expires, the payment sweep fails it and releases the stock itself.
 *
 * Only a HELD reservation is extended (a released, expired or committed one is
 * left exactly as it is), and `$max` means a later write can only lengthen it.
 * Returns whether a live hold was found.
 */
export async function extendReservation({ reservationId, until, session } = {}) {
  if (!reservationId || !(until instanceof Date) || Number.isNaN(until.getTime())) return false;

  const result = await InventoryReservation.updateOne(
    { _id: reservationId, status: RESERVATION_STATUS.HELD },
    { $max: { expiresAt: until } },
    session ? { session } : {},
  );
  return result.matchedCount > 0;
}

/**
 * Put the units of a COMMITTED reservation back on the shelf.
 *
 * Phase G. Cancelling or returning a PAID order is not the same operation as
 * cancelling an unpaid one, and the difference is arithmetic:
 *
 *   releaseReservation  reverses a HOLD.    reserved -= q, available += q
 *                                           onHand never moved.
 *   restockForOrder     reverses a COMMIT.  onHand += q, available += q
 *                                           the units had already left.
 *
 * Calling `releaseReservation` on a committed reservation would put units into
 * `available` that `onHand` no longer accounts for — inventing stock out of a
 * refund. It cannot happen by accident, because that function no-ops on
 * anything that is not HELD; this one is its counterpart and no-ops on anything
 * that is not COMMITTED.
 *
 * IDEMPOTENT the same way its siblings are: the status check happens inside the
 * caller's transaction, and the terminal RESTOCKED status means a second call
 * returns `{ restocked: false }` without touching a counter. Two concurrent
 * refunds therefore restock once.
 *
 * @param {object} args
 * @param {string} args.reservationId
 * @param {import('mongoose').ClientSession} [args.session]  the caller's transaction
 * @param {string} [args.reason]
 */
export async function restockForOrder({ reservationId, session, reason } = {}) {
  if (!reservationId) throw ApiError.internal('restockForOrder requires a reservationId');

  const reservation = await InventoryReservation.findById(reservationId).session(session ?? null);
  if (!reservation) throw ApiError.notFound('Reservation not found');

  // Not committed: either still held (release it instead) or already restocked.
  if (reservation.status !== RESERVATION_STATUS.COMMITTED) {
    return { restocked: false, status: reservation.status };
  }

  for (const line of reservation.lines) {
    if (!line.held) continue;

    const path = `buckets.${line.bucket}`;
    // eslint-disable-next-line no-await-in-loop
    await Inventory.updateOne(
      { _id: line.inventory },
      { $inc: { [`${path}.onHand`]: line.quantity, [`${path}.available`]: line.quantity } },
      session ? { session } : {},
    );
  }

  reservation.status = RESERVATION_STATUS.RESTOCKED;
  reservation.releasedAt = new Date();
  reservation.releaseReason = reason ?? 'Restocked after a cancelled or returned order';
  await reservation.save(session ? { session } : {});

  return { restocked: true, status: RESERVATION_STATUS.RESTOCKED };
}

/* -------------------------------------------------------------------------- *
 * Administrative reads (Phase J)
 * -------------------------------------------------------------------------- */

/**
 * Stock across every seller.
 *
 * `lowStockOnly` is evaluated IN THE DATABASE via `$expr`, unlike the seller's
 * own listing which filters a single page in memory. One seller has tens of
 * products and the page is the whole set; the platform has all of them, and
 * filtering a page after fetching it would return a nearly empty page and
 * report the wrong total.
 */
export async function listForAdmin({ page = 1, limit = 20, sellerId, lowStockOnly = false } = {}) {
  const filter = {};
  if (sellerId && mongoose.isValidObjectId(sellerId)) filter.seller = sellerId;

  if (lowStockOnly) {
    filter.trackInventory = true;
    filter.lowStockThreshold = { $gt: 0 };
    filter.$expr = { $lte: ['$buckets.ALL.available', '$lowStockThreshold'] };
  }

  const [items, total] = await Promise.all([
    Inventory.find(filter)
      .sort({ updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('product', 'name sku status channels media'),
    Inventory.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/**
 * One inventory record by product, for an administrator.
 *
 * Returns the record INCLUDING its owning seller, which is what makes an
 * administrative adjustment safe: the caller names a product, and the seller
 * whose stock is touched is read from the record rather than accepted from the
 * request. A client-supplied sellerId here would let an administrator's request
 * be tricked into writing to the wrong seller's books.
 */
export async function getForAdmin(productId) {
  if (!mongoose.isValidObjectId(productId)) throw ApiError.notFound('Inventory not found');
  const inventory = await Inventory.findOne({ product: productId }).populate(
    'product',
    'name sku status channels media',
  );
  if (!inventory) throw ApiError.notFound('Inventory not found');
  return inventory;
}

export const inventoryService = Object.freeze({
  ensureFor,
  ensureForSeller,
  getForSeller,
  listForSeller,
  adjustStock,
  updateSettings,
  getAvailability,
  getAvailabilityMap,
  // The A4 seam
  reserveForOrder,
  releaseReservation,
  commitReservation,
  // Phase G — reverses a commit when a paid order is cancelled or returned.
  restockForOrder,
  releaseExpired,
  // Keeps a hold alive for the length of a live payment attempt.
  extendReservation,
  // Phase J — the platform console.
  listForAdmin,
  getForAdmin,
  RESERVATION_TTL_MINUTES,
});

export default inventoryService;
