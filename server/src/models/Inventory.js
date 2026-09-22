import mongoose from 'mongoose';
import { INVENTORY_MODE, INVENTORY_MODE_VALUES } from '../constants/status.js';

/**
 * Stock for one product. Person 2 (supply side).
 *
 * INVENTORY OWNS QUANTITIES; PRODUCT DOES NOT
 * -------------------------------------------
 * The frozen Product schema carries `inventoryMode` — a catalog decision about
 * whether the two channels draw from one pool — and nothing else about stock.
 * Counts live here. That separation is why Product could stay frozen through
 * this phase.
 *
 * WHY `available` IS STORED RATHER THAN DERIVED
 * --------------------------------------------
 * The invariant is `onHand = available + reserved`, so `available` is
 * redundant. It is stored anyway because it is the field the reservation
 * guard matches on:
 *
 *   updateOne({ 'buckets.ALL.available': { $gte: qty } },
 *             { $inc: { 'buckets.ALL.available': -qty,
 *                       'buckets.ALL.reserved':  +qty } })
 *
 * That single conditional update is what makes overselling impossible: MongoDB
 * evaluates the filter and applies the increment atomically, so two concurrent
 * buyers competing for the last unit cannot both match. Deriving `available`
 * with `$expr` instead would be unindexable and would reintroduce the
 * read-then-write race the guard exists to close.
 *
 * BUCKETS
 * -------
 * SHARED products use the `ALL` bucket. SPLIT products use `B2C` and `B2B`
 * separately. One document either way — a product that sells both ways does
 * not get two inventory records, and switching mode does not migrate rows.
 */

const { Schema } = mongoose;

const bucketSchema = new Schema(
  {
    /** Physical units the seller holds. */
    onHand: { type: Number, default: 0, min: 0 },
    /** Held against orders that are not yet fulfilled or cancelled. */
    reserved: { type: Number, default: 0, min: 0 },
    /** onHand - reserved. Maintained atomically; never computed on read. */
    available: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
);

const inventorySchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true, unique: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true, index: true },

    /** Mirrors Product.inventoryMode at provisioning; kept in step by the service. */
    mode: {
      type: String,
      enum: INVENTORY_MODE_VALUES,
      default: INVENTORY_MODE.SHARED,
    },

    buckets: {
      ALL: { type: bucketSchema, default: () => ({}) },
      B2C: { type: bucketSchema, default: () => ({}) },
      B2B: { type: bucketSchema, default: () => ({}) },
    },

    /**
     * A seller who does not want stock control — made to order, services,
     * infinite digital goods — turns tracking off and every reservation
     * succeeds without decrementing anything.
     */
    trackInventory: { type: Boolean, default: true },

    /** Below this, the dashboard flags the line. 0 disables the warning. */
    lowStockThreshold: { type: Number, default: 0, min: 0 },

    unit: { type: String, trim: true, default: 'piece' },
    lastAdjustedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// The vendor dashboard: their stock, lowest availability first.
inventorySchema.index({ seller: 1, 'buckets.ALL.available': 1 });
inventorySchema.index({ seller: 1, updatedAt: -1 });

/** Which bucket a channel draws from, given the mode. */
inventorySchema.methods.bucketFor = function bucketFor(channel) {
  return this.mode === INVENTORY_MODE.SHARED ? 'ALL' : channel;
};

/** Availability as a customer-facing answer — never raw internals. */
inventorySchema.methods.availabilityFor = function availabilityFor(channel) {
  if (!this.trackInventory) {
    return { inStock: true, tracked: false, lowStock: false };
  }

  const bucket = this.buckets[this.bucketFor(channel)] ?? { available: 0 };

  return {
    inStock: bucket.available > 0,
    tracked: true,
    lowStock: this.lowStockThreshold > 0 && bucket.available <= this.lowStockThreshold,
    // A coarse band, not the exact figure: a competitor should not be able to
    // read a seller's precise stock position off a public product page.
    availabilityBand:
      bucket.available === 0 ? 'OUT_OF_STOCK' : bucket.available <= 10 ? 'LOW' : 'IN_STOCK',
  };
};

/** The owning seller's view. Exact numbers, because it is their stock. */
inventorySchema.methods.toSellerJSON = function toSellerJSON() {
  const bucketJSON = (name) => ({
    onHand: this.buckets[name]?.onHand ?? 0,
    reserved: this.buckets[name]?.reserved ?? 0,
    available: this.buckets[name]?.available ?? 0,
  });

  const active =
    this.mode === INVENTORY_MODE.SHARED
      ? { ALL: bucketJSON('ALL') }
      : { B2C: bucketJSON('B2C'), B2B: bucketJSON('B2B') };

  const totals = Object.values(active).reduce(
    (sum, bucket) => ({
      onHand: sum.onHand + bucket.onHand,
      reserved: sum.reserved + bucket.reserved,
      available: sum.available + bucket.available,
    }),
    { onHand: 0, reserved: 0, available: 0 },
  );

  return {
    id: this._id.toString(),
    /**
     * The product's id, whether or not `product` was populated.
     *
     * `listForSeller` populates it to show the seller a product name, which
     * makes `this.product` a Document rather than an ObjectId - and
     * `Document.toString()` renders the WHOLE document. This field became a
     * 251-character dump beginning `{ _id: new ObjectId('...')` instead of an
     * id, but only on the list endpoint; the detail endpoint does not populate,
     * so it looked correct everywhere anyone thought to check.
     *
     * The vendor inventory page passes this straight to
     * `GET /vendor/inventory/:productId`, whose 24-hex validator answered 422,
     * leaving the Adjust dialog to read `data.inventory` on an undefined
     * result. The contract always said this is an id; this makes it one in
     * both cases rather than changing what it promises.
     */
    productId: (this.product?._id ?? this.product).toString(),
    mode: this.mode,
    trackInventory: this.trackInventory,
    lowStockThreshold: this.lowStockThreshold,
    unit: this.unit,
    buckets: active,
    totals,
    isLowStock:
      this.trackInventory && this.lowStockThreshold > 0 && totals.available <= this.lowStockThreshold,
    isOutOfStock: this.trackInventory && totals.available === 0,
    lastAdjustedAt: this.lastAdjustedAt,
    updatedAt: this.updatedAt,
  };
};

const Inventory = mongoose.models.Inventory ?? mongoose.model('Inventory', inventorySchema);

export default Inventory;
