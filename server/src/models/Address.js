import mongoose from 'mongoose';

/**
 * A customer's delivery address.
 *
 * Owned by Person 1 (demand side). Single-audience: only the account that owns
 * an address ever reads or writes it, so this needs no core service contract —
 * the module owns its own service. See docs/MODULE_OWNERSHIP.md.
 *
 * Why addresses are their own collection rather than an array on User
 * -------------------------------------------------------------------
 * A shipped order must record the address AS IT WAS at the time of shipping.
 * Editing a saved address must never rewrite the delivery address of an order
 * placed last month. Keeping addresses addressable by id lets an order snapshot
 * the values it used (order modules copy, they do not reference), and lets a
 * customer keep a realistic book of them without growing the User document
 * without bound.
 *
 * Soft delete
 * -----------
 * `deletedAt` rather than a hard delete: an address referenced by a historical
 * order must remain resolvable for support and dispute handling (§48). Every
 * query in the service filters it out, so a deleted address is invisible to the
 * customer while the record survives.
 */

const { Schema } = mongoose;

export const ADDRESS_TYPES = Object.freeze(['HOME', 'WORK', 'OTHER']);

/**
 * India Post PIN: six digits, first digit 1-9. Kept deliberately loose beyond
 * that — validating against a live PIN directory belongs in a service, not a
 * regex, and a wrong regex blocks real customers.
 */
const PINCODE_PATTERN = /^[1-9][0-9]{5}$/;

/** E.164-ish, tolerant of the +91 and spacing customers actually type. */
const PHONE_PATTERN = /^\+?[0-9][0-9\s-]{7,18}[0-9]$/;

const addressSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },

    /** What the customer calls it: "Home", "Mum's place", "Warehouse 2". */
    label: { type: String, trim: true, maxlength: 60, default: null },
    type: { type: String, enum: ADDRESS_TYPES, default: 'HOME' },

    // Who receives the parcel — not necessarily the account holder.
    recipientName: { type: String, required: true, trim: true, maxlength: 120 },
    recipientPhone: {
      type: String,
      required: true,
      trim: true,
      maxlength: 20,
      validate: {
        validator: (value) => PHONE_PATTERN.test(value),
        message: 'Enter a valid contact number for the recipient',
      },
    },

    line1: { type: String, required: true, trim: true, maxlength: 200 },
    line2: { type: String, trim: true, maxlength: 200, default: null },
    landmark: { type: String, trim: true, maxlength: 120, default: null },
    city: { type: String, required: true, trim: true, maxlength: 100 },
    state: { type: String, required: true, trim: true, maxlength: 100 },
    country: { type: String, trim: true, maxlength: 100, default: 'India' },
    pincode: {
      type: String,
      required: true,
      trim: true,
      validate: {
        validator: (value) => PINCODE_PATTERN.test(value),
        message: 'Enter a valid 6-digit PIN code',
      },
      index: true,
    },

    /**
     * Where the customer was when they pressed "Use current location" on the
     * form, if they did and kept it. Optional and never required: a typed
     * address has none. Stored only through the ordinary save, never on its
     * own. Not copied onto orders (order.service snapshots named fields).
     */
    location: {
      type: new Schema(
        {
          latitude: { type: Number, required: true, min: -90, max: 90 },
          longitude: { type: Number, required: true, min: -180, max: 180 },
        },
        { _id: false },
      ),
      default: null,
    },

    /**
     * Exactly one default per user is an invariant the service enforces inside
     * a transaction. A partial unique index cannot express it on its own,
     * because "zero defaults" is also legal (a user with no addresses).
     */
    isDefault: { type: Boolean, default: false },

    deletedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

// The address book query: a user's live addresses, default first, newest next.
addressSchema.index({ user: 1, deletedAt: 1, isDefault: -1, createdAt: -1 });

/**
 * At most one default per user, enforced by the database as well as by the
 * service. Partial so it constrains only live defaults — deleted addresses and
 * non-default addresses are exempt, which is what makes "zero defaults" legal.
 */
addressSchema.index(
  { user: 1 },
  {
    unique: true,
    partialFilterExpression: { isDefault: true, deletedAt: null },
    name: 'one_default_address_per_user',
  },
);

addressSchema.virtual('isDeleted').get(function isDeleted() {
  return this.deletedAt !== null;
});

/** Single-line rendering, for order summaries and address pickers. */
addressSchema.methods.toSingleLine = function toSingleLine() {
  return [this.line1, this.line2, this.landmark, this.city, this.state, this.pincode]
    .filter(Boolean)
    .join(', ');
};

/** The shape sent to clients. Safe by construction — no user id leaks out. */
addressSchema.methods.toPublicJSON = function toPublicJSON() {
  return {
    id: this._id.toString(),
    label: this.label,
    type: this.type,
    recipientName: this.recipientName,
    recipientPhone: this.recipientPhone,
    line1: this.line1,
    line2: this.line2,
    landmark: this.landmark,
    city: this.city,
    state: this.state,
    country: this.country,
    pincode: this.pincode,
    isDefault: this.isDefault,
    location: this.location
      ? { latitude: this.location.latitude, longitude: this.location.longitude }
      : null,
    singleLine: this.toSingleLine(),
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

// Guarded registration: the test runner re-evaluates modules per spec file.
const Address = mongoose.models.Address ?? mongoose.model('Address', addressSchema);

export default Address;
