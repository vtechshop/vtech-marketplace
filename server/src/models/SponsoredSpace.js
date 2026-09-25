import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import { SPACE_PLACEMENT, SPACE_PLACEMENT_VALUES } from '../constants/status.js';

/**
 * ==========================================================================
 *  SPONSORED SPACE — a fixed advertising position the platform sells.
 * ==========================================================================
 *
 * THIS IS INVENTORY, NOT A CAMPAIGN
 * ---------------------------------
 * A space is a LOCATION: "the banner above the product grid on the Power Tools
 * page". It is created by an administrator, it exists whether or not anybody
 * has bought it, and it holds nothing about who bought it. A vendor, a product,
 * a month and a price all belong to the auction and the booking that will
 * reference this row — never to the row itself.
 *
 * That separation is the whole point. A space that carried its current
 * advertiser would have to be rewritten every month, and the history of who
 * held it would live nowhere.
 *
 * THE KEY IS THE ADDRESS, AND IT DOES NOT MOVE
 * --------------------------------------------
 * `key` is how the storefront asks for a placement, and how a future auction
 * names what it is selling. Changing it after creation would silently detach
 * every reference to it, so it is immutable after insert — enforced on the
 * document, on the query helpers, and by simply not existing on the update
 * schema. The same defence in depth `SettlementLedgerEntry` uses for the fields
 * that carry money.
 *
 * ONE SLOT, IN THIS VERSION
 * -------------------------
 * `slotCount` is pinned to 1. The agreed rule is one winning vendor per space
 * per month, and a space holding several winners would need the uniqueness
 * guarantee to be per-position rather than per-space. A carousel with three
 * positions is therefore three spaces today, not one space with three slots.
 * The field exists so that widening it later is a migration rather than a
 * schema redesign.
 *
 * MONEY
 * -----
 * `reservePrice` is integer paise, like every other amount in this codebase.
 * Zero is a real value and means "no floor".
 */

const { Schema } = mongoose;

/**
 * What a winner has to supply for this space.
 *
 * Declared per space because a text banner and a product carousel do not ask
 * for the same things, and hard-coding one shape would mean a new field on this
 * model every time a designer adds a placement.
 */
const contentSpecSchema = new Schema(
  {
    /** Does the placement show a product from the catalogue? */
    requiresProduct: { type: Boolean, default: true },
    /** Does it need creative artwork uploaded? */
    requiresImage: { type: Boolean, default: false },
    /** Pixel guidance shown to the vendor. Advisory, not enforced here. */
    imageWidth: { type: Number, min: 1, max: 10_000, default: null },
    imageHeight: { type: Number, min: 1, max: 10_000, default: null },
    /** 0 means the space shows no headline at all. */
    headlineMaxLength: { type: Number, min: 0, max: 200, default: 80 },
  },
  { _id: false },
);

const sponsoredSpaceSchema = new Schema(
  {
    /**
     * Stable, uppercase, addressable. `HOME_MAIN_CAROUSEL`,
     * `CATEGORY_TOP_BANNER_POWER_TOOLS`. Immutable after creation.
     */
    key: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },

    name: { type: String, required: true, trim: true, maxlength: 120 },

    placement: { type: String, enum: SPACE_PLACEMENT_VALUES, required: true },

    /**
     * Required for CATEGORY, forbidden for HOME — asserted below rather than
     * left to the caller, so a row that reached the database is always coherent
     * however it got there.
     */
    category: { type: Schema.Types.ObjectId, ref: 'Category', default: null },

    /** Pinned to 1 in this version. See the header. */
    slotCount: { type: Number, default: 1, min: 1, max: 1 },

    contentSpec: { type: contentSpecSchema, default: () => ({}) },

    /** Integer paise. Zero means no floor. */
    reservePrice: moneyField({ required: true, default: 0 }),

    /**
     * An inactive space serves nothing and, once auctions exist, generates no
     * new ones. It is NOT a delete: a space that has been sold has history
     * hanging off it, and removing the row would orphan all of it.
     */
    isActive: { type: Boolean, default: true },

    description: { type: String, trim: true, maxlength: 500, default: null },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

/* ========================================================================== *
 * Coherence
 * ========================================================================== */

/**
 * The placement/category pairing, enforced on the document itself.
 *
 * The request schema checks this too, and that is deliberate duplication of a
 * different kind: the schema gives the administrator an error naming the field
 * they can fix, and this stops any other path — a script, a seed, a future
 * service — writing a HOME space that claims a category.
 */
function assertPlacementCoherence(doc) {
  if (doc.placement === SPACE_PLACEMENT.CATEGORY && !doc.category) {
    throw new Error('A CATEGORY sponsored space must name the category it sits on.');
  }
  if (doc.placement === SPACE_PLACEMENT.HOME && doc.category) {
    throw new Error('A HOME sponsored space cannot be scoped to a category.');
  }
}

sponsoredSpaceSchema.pre('validate', function coherence() {
  assertPlacementCoherence(this);
});

/** The address never moves. See the header. */
sponsoredSpaceSchema.pre('save', function preventKeyChange() {
  if (this.isNew) return;
  if (this.isModified('key')) {
    throw new Error(
      'A sponsored space key is immutable. Create a new space rather than renaming this one.',
    );
  }
});

for (const hook of ['updateOne', 'updateMany', 'findOneAndUpdate']) {
  sponsoredSpaceSchema.pre(hook, function preventKeyUpdate() {
    const update = this.getUpdate() ?? {};
    const touched = ['$set', '$setOnInsert', '$unset', '$rename']
      .map((operator) => update[operator])
      .filter(Boolean)
      .some((payload) => Object.keys(payload).includes('key'));

    // A replacement document (no operator) carrying a key counts too.
    const bare = Object.keys(update).includes('key');

    if (touched || bare) {
      throw new Error(
        'A sponsored space key is immutable. Create a new space rather than renaming this one.',
      );
    }
  });
}

/* ========================================================================== *
 * Indexes
 * ========================================================================== */

/** THE address. Two spaces answering to one key is an ambiguous placement. */
sponsoredSpaceSchema.index({ key: 1 }, { unique: true, name: 'unique_space_key' });

/**
 * "Which space serves this page?" — the storefront's question, once serving
 * exists. Equalities only, in the order the query supplies them.
 */
sponsoredSpaceSchema.index({ placement: 1, category: 1, isActive: 1 }, { name: 'space_by_placement' });

/** The admin console's default list. */
sponsoredSpaceSchema.index({ isActive: 1, createdAt: -1 });

/* ========================================================================== *
 * DTOs
 * ========================================================================== */

/**
 * The administrator's view.
 *
 * There is no separate public view yet, and deliberately so: nothing serves
 * from this model until the auction and booking steps exist, so exposing a
 * space publicly now would be publishing inventory nobody can buy.
 */
sponsoredSpaceSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    id: this._id.toString(),
    key: this.key,
    name: this.name,
    placement: this.placement,
    categoryId: this.category?.toString() ?? null,
    slotCount: this.slotCount,
    contentSpec: {
      requiresProduct: this.contentSpec?.requiresProduct ?? true,
      requiresImage: this.contentSpec?.requiresImage ?? false,
      imageWidth: this.contentSpec?.imageWidth ?? null,
      imageHeight: this.contentSpec?.imageHeight ?? null,
      headlineMaxLength: this.contentSpec?.headlineMaxLength ?? 80,
    },
    reservePrice: this.reservePrice,
    isActive: this.isActive,
    description: this.description,
    createdBy: this.createdBy?.toString?.() ?? null,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

const SponsoredSpace =
  mongoose.models.SponsoredSpace ?? mongoose.model('SponsoredSpace', sponsoredSpaceSchema);

export default SponsoredSpace;
