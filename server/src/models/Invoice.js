import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';

/**
 * ==========================================================================
 *  INVOICE — one seller's bill for their part of one order
 * ==========================================================================
 *
 * A retail order can hold lines from several sellers, and each seller is the
 * supplier of only its own lines. So an invoice is per (order, seller): Seller
 * A's invoice lists Seller A's lines and names Seller A, and never anyone
 * else's. The unique index on that pair is what makes issuing idempotent —
 * however often, and however concurrently, an invoice is asked for, there is
 * exactly one.
 *
 * EVERYTHING ON IT IS A SNAPSHOT, taken when it is issued:
 *   - the seller as they were then (a later edit to their name, address or
 *     GSTIN does not rewrite a bill already given to a customer);
 *   - the bill-to and ship-to addresses, from the order's own snapshots;
 *   - the lines and money, from the order's frozen lines — never from today's
 *     product, price or tax configuration.
 *
 * WHAT IS DELIBERATELY NOT HERE: HSN codes, a CGST/SGST/IGST split, place of
 * supply, reverse charge and a buyer GSTIN. The platform does not record any
 * of them (order.service.js `priceLines`, "risk R10"), and an invoice that
 * invented them would be worse than one without them. That is also why the
 * document is titled "INVOICE", not "TAX INVOICE".
 */

const { Schema } = mongoose;

/** A money column that may be absent: null means 'not this seller's to bill', not zero. */
const nullableMoney = () => ({
  type: Number,
  default: null,
  min: 0,
  validate: {
    validator: (value) => value === null || Number.isInteger(value),
    message: '{PATH} must be null or an integer number of minor units (paise)',
  },
});

const addressSchema = new Schema(
  {
    name: { type: String, default: null },
    line1: { type: String, default: null },
    line2: { type: String, default: null },
    landmark: { type: String, default: null },
    city: { type: String, default: null },
    state: { type: String, default: null },
    country: { type: String, default: null },
    pincode: { type: String, default: null },
  },
  { _id: false },
);

const lineSchema = new Schema(
  {
    name: { type: String, required: true },
    sku: { type: String, required: true },
    unit: { type: String, default: null },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: moneyField({ required: true }),
    lineSubtotal: moneyField({ required: true }),
    taxRateBasisPoints: { type: Number, required: true, min: 0, max: 10_000 },
    taxAmount: moneyField({ required: true }),
    lineTotal: moneyField({ required: true }),
  },
  { _id: false },
);

const invoiceImageSchema = new Schema(
  {
    publicId: { type: String, required: true },
    width: { type: Number, default: null },
    height: { type: Number, default: null },
    format: { type: String, default: null },
  },
  { _id: false },
);

const invoiceSchema = new Schema(
  {
    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
    orderNumber: { type: String, required: true },
    orderPlacedAt: { type: Date, default: null },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    channel: { type: String, enum: ['B2C', 'B2B'], required: true },

    /** INV/25-26/000123 — per seller, per Indian financial year (April–March). */
    invoiceNumber: { type: String, required: true },
    financialYear: { type: String, required: true },
    sequence: { type: Number, required: true, min: 1 },
    issuedAt: { type: Date, required: true },

    /** The seller as they were when this invoice was issued. Null means "not on record". */
    sellerSnapshot: {
      businessName: { type: String, required: true },
      gstNumber: { type: String, default: null },
      businessEmail: { type: String, default: null },
      businessPhone: { type: String, default: null },
      address: { type: addressSchema, default: null },
      /**
       * From the seller's Billing & Invoice Details, when they had saved them —
       * all optional, so an invoice issued before them (or for a seller without
       * them) is exactly as it was. The images are storage handles, copied at
       * issue: the file stays as it was even after the seller changes theirs.
       * The signature has no URL; it is read privately to draw the PDF.
       */
      legalBusinessName: { type: String, default: null },
      logo: { type: invoiceImageSchema, default: null },
      signatoryName: { type: String, default: null },
      signature: { type: invoiceImageSchema, default: null },
    },

    billTo: { type: addressSchema, required: true },
    shipTo: { type: addressSchema, required: true },

    lines: {
      type: [lineSchema],
      required: true,
      validate: {
        validator: (lines) => Array.isArray(lines) && lines.length > 0,
        message: 'An invoice must list at least one line',
      },
    },

    /**
     * This seller's money. `deliveryTotal` and `discountTotal` are null when the
     * order is shared with other sellers: the order keeps one delivery figure
     * for all of them, and it is not this seller's to bill. `orderLevel` then
     * carries the whole order's figures, shown for reference only.
     */
    totals: {
      subtotal: moneyField({ required: true }),
      taxTotal: moneyField({ required: true }),
      deliveryTotal: nullableMoney(),
      discountTotal: nullableMoney(),
      grandTotal: moneyField({ required: true }),
    },
    sharedOrder: { type: Boolean, required: true, default: false },
    orderLevel: {
      type: new Schema(
        {
          deliveryTotal: moneyField({ required: true }),
          discountTotal: moneyField({ required: true }),
          grandTotal: moneyField({ required: true }),
        },
        { _id: false },
      ),
      default: null,
    },
    currency: { type: String, default: 'INR' },

    /** The payment as recorded on the order when the invoice was issued. */
    payment: {
      method: { type: String, default: null },
      status: { type: String, default: null },
    },
  },
  { timestamps: true },
);

// One invoice per seller per order — the idempotency guarantee.
invoiceSchema.index({ order: 1, seller: 1 }, { unique: true });
// An invoice number is never reused within a seller's series.
invoiceSchema.index({ seller: 1, invoiceNumber: 1 }, { unique: true });
// A seller's invoices, newest first.
invoiceSchema.index({ seller: 1, issuedAt: -1 });

/** What a customer, the invoice's seller or an administrator is shown. */
invoiceSchema.methods.toJSONSafe = function toJSONSafe() {
  return {
    id: String(this._id),
    invoiceNumber: this.invoiceNumber,
    financialYear: this.financialYear,
    issuedAt: this.issuedAt,
    orderNumber: this.orderNumber,
    orderPlacedAt: this.orderPlacedAt,
    channel: this.channel,
    seller: {
      businessName: this.sellerSnapshot.businessName,
      gstNumber: this.sellerSnapshot.gstNumber ?? null,
    },
    lineCount: this.lines.length,
    totals: {
      subtotal: this.totals.subtotal,
      taxTotal: this.totals.taxTotal,
      deliveryTotal: this.totals.deliveryTotal ?? null,
      discountTotal: this.totals.discountTotal ?? null,
      grandTotal: this.totals.grandTotal,
    },
    sharedOrder: this.sharedOrder,
    currency: this.currency,
  };
};

const Invoice = mongoose.models.Invoice || mongoose.model('Invoice', invoiceSchema);

export default Invoice;
