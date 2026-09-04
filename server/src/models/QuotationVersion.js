import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import {
  QUOTE_AUTHOR,
  QUOTE_AUTHOR_VALUES,
  QUOTE_VERSION_KIND,
  QUOTE_VERSION_KIND_VALUES,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  QUOTATION VERSION — one immutable set of commercial terms.
 * ==========================================================================
 *
 * THIS IS ALSO THE NEGOTIATION RECORD, AND THAT IS DELIBERATE
 * -----------------------------------------------------------
 * A seller's revision and a buyer's counter-offer are the same object: a set of
 * prices, quantities and terms proposed by someone at a point in time. Phase F
 * was specified with a separate "Negotiation" domain; building one would have
 * produced a second collection with the same fields, the same immutability
 * requirement and the same acceptance semantics as this one.
 *
 * Two chains cannot be kept consistent. If a buyer's counter lives in
 * `negotiations` and a seller's revision lives in `quotation_versions`, then
 * "what are the current terms?" has two candidate answers, and the ORDER is
 * built from whichever the conversion code happens to read. That is not a
 * theoretical risk — it is the single most expensive bug this domain can have.
 *
 * So there is ONE chain. `authorType` says who moved, `kind` says what kind of
 * move it was, and `previousVersion` links it to what it answers. A negotiation
 * IS the walk from version 1 to version N.
 *
 * IMMUTABILITY IS ENFORCED, NOT REQUESTED
 * ---------------------------------------
 * A version is written once and never updated. The pre-hooks below refuse any
 * update or delete outright — the same pattern `AuditLog.js` uses. Revising
 * terms means appending a new version, which is what preserves the history the
 * spec requires and what makes an accepted quotation genuinely immutable rather
 * than immutable-by-convention.
 *
 * MONEY
 * -----
 * Integer paise throughout. `unitPrice` here is the NEGOTIATED price and, once
 * accepted, is authoritative over `productService.resolveUnitPrice` — that
 * function's own docblock says so. Nothing re-derives a price after acceptance.
 */

const { Schema } = mongoose;

const versionLineSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    /** Which RFQ line this answers, when it answers one. */
    rfqLine: { type: Schema.Types.ObjectId, default: null },

    /** Display snapshot, so a version reads correctly after a rename. */
    name: { type: String, required: true, trim: true },
    sku: { type: String, required: true, trim: true },
    image: { type: String, default: null },
    unit: { type: String, default: null, trim: true },

    quantity: { type: Number, required: true, min: 1 },

    /** THE negotiated unit price. Integer paise. */
    unitPrice: moneyField({ required: true }),
    lineSubtotal: moneyField({ required: true }),
    taxRateBasisPoints: { type: Number, required: true, min: 0, max: 10_000 },
    taxAmount: moneyField({ required: true }),
    lineTotal: moneyField({ required: true }),

    notes: { type: String, trim: true, maxlength: 1000, default: null },
  },
  { _id: true },
);

const quotationVersionSchema = new Schema(
  {
    quotation: { type: Schema.Types.ObjectId, ref: 'Quotation', required: true, index: true },
    /** 1-based, contiguous, unique within a quotation. */
    version: { type: Number, required: true, min: 1 },
    previousVersion: { type: Schema.Types.ObjectId, ref: 'QuotationVersion', default: null },

    author: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    authorType: { type: String, enum: QUOTE_AUTHOR_VALUES, required: true },
    kind: { type: String, enum: QUOTE_VERSION_KIND_VALUES, default: QUOTE_VERSION_KIND.QUOTE },

    lines: {
      type: [versionLineSchema],
      required: true,
      validate: {
        validator: (lines) => Array.isArray(lines) && lines.length > 0,
        message: 'A quotation version needs at least one line',
      },
    },

    totals: {
      subtotal: moneyField({ required: true }),
      taxTotal: moneyField({ required: true }),
      deliveryTotal: moneyField({ required: true, default: 0 }),
      discountTotal: moneyField({ required: true, default: 0 }),
      grandTotal: moneyField({ required: true }),
    },
    currency: { type: String, default: 'INR', uppercase: true, trim: true },

    /** Commercial terms proposed with these prices. */
    terms: {
      validUntil: { type: Date, default: null },
      deliveryTerms: { type: String, trim: true, maxlength: 2000, default: null },
      deliveryDays: { type: Number, min: 0, default: null },
      paymentTerms: { type: String, trim: true, maxlength: 2000, default: null },
      advancePercentBasisPoints: { type: Number, min: 0, max: 10_000, default: 0 },
      packaging: { type: String, trim: true, maxlength: 2000, default: null },
      warranty: { type: String, trim: true, maxlength: 2000, default: null },
      notes: { type: String, trim: true, maxlength: 2000, default: null },
    },

    /** Message the author attached to this move. */
    message: { type: String, trim: true, maxlength: 2000, default: null },

    createdAt: { type: Date, default: Date.now },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

/**
 * One version number per quotation. The unique index is what makes appending a
 * version safe under concurrency: two simultaneous counters both computing
 * "next = 3" cannot both be written, so one is rejected by the database rather
 * than silently overwriting the other's terms.
 */
quotationVersionSchema.index(
  { quotation: 1, version: 1 },
  { unique: true, name: 'one_version_number_per_quotation' },
);
quotationVersionSchema.index({ quotation: 1, createdAt: 1 });

/* ------------------------------------------------------------------------ *
 * Append-only enforcement
 * ------------------------------------------------------------------------ */

/**
 * Mongoose 9 passes NO `next` callback to pre-hooks — not to async ones and not
 * to sync ones. A hook that declares `next` receives `undefined` and calling it
 * throws "next is not a function". Throwing is the way to reject.
 */
function refuseMutation() {
  throw new Error(
    'QuotationVersion is append-only. Revising terms means appending a new version, ' +
      'never editing an existing one — the history is the evidence of what was agreed.',
  );
}

for (const hook of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne']) {
  quotationVersionSchema.pre(hook, refuseMutation);
}
for (const hook of ['deleteOne', 'deleteMany', 'findOneAndDelete']) {
  quotationVersionSchema.pre(hook, refuseMutation);
}

quotationVersionSchema.pre('save', function refuseResave() {
  if (!this.isNew) refuseMutation();
});

quotationVersionSchema.methods.toJSONShape = function toJSONShape() {
  return {
    id: this._id.toString(),
    quotationId: this.quotation.toString(),
    version: this.version,
    previousVersionId: this.previousVersion?.toString() ?? null,
    authorType: this.authorType,
    kind: this.kind,
    lines: this.lines.map((line) => ({
      id: line._id.toString(),
      productId: line.product.toString(),
      name: line.name,
      sku: line.sku,
      image: line.image,
      unit: line.unit,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      lineSubtotal: line.lineSubtotal,
      taxRateBasisPoints: line.taxRateBasisPoints,
      taxAmount: line.taxAmount,
      lineTotal: line.lineTotal,
      notes: line.notes,
    })),
    totals: {
      subtotal: this.totals.subtotal,
      taxTotal: this.totals.taxTotal,
      deliveryTotal: this.totals.deliveryTotal,
      discountTotal: this.totals.discountTotal,
      grandTotal: this.totals.grandTotal,
    },
    currency: this.currency,
    terms: {
      validUntil: this.terms?.validUntil ?? null,
      deliveryTerms: this.terms?.deliveryTerms ?? null,
      deliveryDays: this.terms?.deliveryDays ?? null,
      paymentTerms: this.terms?.paymentTerms ?? null,
      advancePercentBasisPoints: this.terms?.advancePercentBasisPoints ?? 0,
      packaging: this.terms?.packaging ?? null,
      warranty: this.terms?.warranty ?? null,
      notes: this.terms?.notes ?? null,
    },
    message: this.message,
    createdAt: this.createdAt,
  };
};

const QuotationVersion =
  mongoose.models.QuotationVersion ??
  mongoose.model('QuotationVersion', quotationVersionSchema);

export default QuotationVersion;
export { QUOTE_AUTHOR, QUOTE_VERSION_KIND };
