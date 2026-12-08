import mongoose from 'mongoose';

/**
 * Product category. Person 2 (supply side / platform).
 *
 * Built in this phase because the FROZEN Product schema declares
 * `category` as a required ObjectId ref to this model — no product can be
 * created without one. It is Person 2's model and Phase C is Person 2's phase,
 * so this is filling in an owned dependency, not crossing a boundary.
 *
 * A TREE, STORED WITH A MATERIALISED PATH
 * ---------------------------------------
 * `parent` gives the edge; `path` and `depth` are derived and denormalised so
 * the two queries a storefront actually runs are single index hits:
 *
 *   - "everything under Electronics, however deep"  ->  path regex prefix
 *   - breadcrumbs for this category                 ->  read `ancestors`
 *
 * Recomputing either by walking parents at read time would mean one query per
 * level on the hottest page in the catalogue. The cost is that a rename or a
 * move has to rewrite descendants, which the service does in a transaction —
 * the right trade when reads outnumber writes by orders of magnitude.
 *
 * Categories are curated by admins. A seller may REQUEST a new one from the
 * product form, but it waits, switched off, until an administrator approves it
 * (`approvalStatus`), and a name like one that already exists is refused — so
 * sellers cannot produce fourteen spellings of "Mobile Accessories" within a
 * month and make faceted browsing useless.
 */

/**
 * Whether a category has been accepted into the tree.
 *
 * APPROVED is every category an administrator created, and every category that
 * existed before requests did (the default). PENDING is a seller's request: it
 * is created with `isActive: false`, so every read that offers categories —
 * the storefront, the seller's picker, product filing — already passes it over.
 * A rejected request is deleted rather than kept, so its name is free again.
 */
export const CATEGORY_APPROVAL = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
});

const { Schema } = mongoose;

const categorySchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 160 },
    description: { type: String, trim: true, maxlength: 2000, default: null },

    parent: { type: Schema.Types.ObjectId, ref: 'Category', default: null, index: true },

    /**
     * Materialised path of slugs, e.g. '/electronics/audio/headphones'.
     * Always starts and ends with '/', so a prefix match cannot pick up a
     * sibling whose slug merely starts with the same letters.
     */
    path: { type: String, required: true, index: true },
    depth: { type: Number, required: true, min: 0, default: 0 },

    /** Ordered root-first, for breadcrumbs without a recursive lookup. */
    ancestors: [
      {
        _id: false,
        category: { type: Schema.Types.ObjectId, ref: 'Category' },
        name: { type: String },
        slug: { type: String },
      },
    ],

    /** Public-only imagery; private storage is never used for a category. */
    image: {
      url: { type: String, default: null },
      publicId: { type: String, default: null },
    },

    isActive: { type: Boolean, default: true, index: true },
    position: { type: Number, default: 0 },

    /**
     * Default tax rate in BASIS POINTS, inherited by new products in this
     * category as a starting value. Integer, never a percentage float.
     */
    defaultTaxRateBasisPoints: { type: Number, min: 0, max: 10_000, default: 0 },

    approvalStatus: {
      type: String,
      enum: Object.values(CATEGORY_APPROVAL),
      default: CATEGORY_APPROVAL.APPROVED,
    },
    /** Who asked for it, when a seller did. Null for an administrator's own. */
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    requestedBySeller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', default: null },
    requestedAt: { type: Date, default: null },
    /** The administrator who approved a seller's request, and when. */
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    approvedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// A slug is unique among its siblings, not globally: 'accessories' may exist
// under both Electronics and Fashion, and forcing global uniqueness would make
// a natural tree impossible to name.
categorySchema.index({ parent: 1, slug: 1 }, { unique: true, name: 'unique_slug_per_parent' });

// The full path IS globally unique, which is what makes it addressable.
categorySchema.index({ path: 1 }, { unique: true, name: 'unique_category_path' });

// Storefront navigation: active children of a node, in curated order.
categorySchema.index({ parent: 1, isActive: 1, position: 1 });

categorySchema.virtual('isRoot').get(function isRoot() {
  return this.parent === null;
});

categorySchema.methods.toPublicJSON = function toPublicJSON() {
  return {
    id: this._id.toString(),
    name: this.name,
    slug: this.slug,
    path: this.path,
    depth: this.depth,
    description: this.description,
    image: this.image?.url ?? null,
    parentId: this.parent ? this.parent.toString() : null,
    ancestors: this.ancestors.map((ancestor) => ({
      id: ancestor.category?.toString() ?? null,
      name: ancestor.name,
      slug: ancestor.slug,
    })),
    isActive: this.isActive,
    position: this.position,
    defaultTaxRateBasisPoints: this.defaultTaxRateBasisPoints,
    approvalStatus: this.approvalStatus ?? CATEGORY_APPROVAL.APPROVED,
  };
};

const Category = mongoose.models.Category ?? mongoose.model('Category', categorySchema);

export default Category;
