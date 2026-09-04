import mongoose from 'mongoose';

/**
 * A hold on stock for one order. Person 2 (supply side).
 *
 * One document per reservation, carrying every line it holds — so releasing is
 * a single lookup by `reservationId`, which is exactly what the A4 seam
 * promised Person 1: `releaseReservation({ reservationId, session })`.
 *
 * WHY THERE IS NO TTL INDEX
 * -------------------------
 * A Mongo TTL index would be the obvious way to expire a hold. It is the wrong
 * tool here, and quietly so: TTL deletes the RESERVATION DOCUMENT and nothing
 * else. The `reserved` counters on Inventory would keep their held units with
 * no record explaining why, and that stock would be unsellable forever — the
 * exact leak the expiry was meant to prevent, made permanent and invisible.
 *
 * Expiry is therefore a sweep, not a delete: `expiresAt` is indexed, and
 * `inventoryService.releaseExpired()` walks overdue HELD reservations and
 * releases each one transactionally, restoring the counters before marking the
 * row EXPIRED. The row survives as evidence.
 */

const { Schema } = mongoose;

export const RESERVATION_STATUS = Object.freeze({
  /** Stock is held; the order has not been fulfilled or cancelled. */
  HELD: 'HELD',
  /** Released back to available — cancellation, payment failure or expiry. */
  RELEASED: 'RELEASED',
  /** Consumed: the goods shipped, so onHand came down with reserved. */
  COMMITTED: 'COMMITTED',
  /** Released by the expiry sweep rather than by an explicit action. */
  EXPIRED: 'EXPIRED',
  /**
   * Phase G. A COMMITTED reservation that was put BACK on the shelf because a
   * paid order was cancelled or returned.
   *
   * Distinct from RELEASED on purpose. RELEASED reverses a hold: `reserved`
   * goes down, `available` goes up, `onHand` never moved. RESTOCKED reverses a
   * commit: `onHand` and `available` both go up, because the units had already
   * left. Using one status for both would make the counters unauditable — you
   * could no longer tell, from the reservation alone, which arithmetic was
   * applied.
   */
  RESTOCKED: 'RESTOCKED',
});

export const RESERVATION_STATUS_VALUES = Object.freeze(Object.values(RESERVATION_STATUS));

const reservationLineSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    inventory: { type: Schema.Types.ObjectId, ref: 'Inventory', required: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    /** Which bucket the units came out of: ALL, B2C or B2B. */
    bucket: { type: String, enum: ['ALL', 'B2C', 'B2B'], required: true },
    quantity: { type: Number, required: true, min: 1 },
    /** False when the product is not tracked — nothing was decremented. */
    held: { type: Boolean, default: true },
  },
  { _id: false },
);

const inventoryReservationSchema = new Schema(
  {
    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    channel: { type: String, enum: ['B2C', 'B2B'], default: 'B2C' },

    lines: {
      type: [reservationLineSchema],
      required: true,
      validate: {
        validator: (lines) => Array.isArray(lines) && lines.length > 0,
        message: 'A reservation must hold at least one line',
      },
    },

    status: {
      type: String,
      enum: RESERVATION_STATUS_VALUES,
      default: RESERVATION_STATUS.HELD,
      index: true,
    },

    /** Swept, never TTL-deleted. See the note above. */
    expiresAt: { type: Date, required: true },
    releasedAt: { type: Date, default: null },
    committedAt: { type: Date, default: null },
    releaseReason: { type: String, trim: true, maxlength: 300, default: null },
  },
  { timestamps: true },
);

// One live hold per order. A retry that reaches reserveForOrder twice must not
// double-hold the same stock; this index makes that impossible rather than
// merely unlikely.
inventoryReservationSchema.index(
  { order: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'HELD' },
    name: 'one_active_reservation_per_order',
  },
);

// The expiry sweep: overdue holds, oldest first.
inventoryReservationSchema.index({ status: 1, expiresAt: 1 });

// "What is holding my stock?" from the vendor dashboard.
inventoryReservationSchema.index({ 'lines.inventory': 1, status: 1 });

const InventoryReservation =
  mongoose.models.InventoryReservation ??
  mongoose.model('InventoryReservation', inventoryReservationSchema);

export default InventoryReservation;
