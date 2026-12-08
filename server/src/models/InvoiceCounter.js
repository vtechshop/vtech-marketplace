import mongoose from 'mongoose';

/**
 * A seller's invoice series for one financial year.
 *
 * `sequence` only ever moves by an atomic `$inc`, inside the same transaction
 * that writes the invoice it numbers. Two invoices being issued at once
 * therefore cannot read the same value (there is no read-then-add-one), and an
 * attempt that loses a race rolls its increment back with it, so the series has
 * no gaps from collisions.
 */

const { Schema } = mongoose;

const invoiceCounterSchema = new Schema(
  {
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    financialYear: { type: String, required: true },
    sequence: { type: Number, required: true, default: 0, min: 0 },
  },
  { timestamps: true },
);

invoiceCounterSchema.index({ seller: 1, financialYear: 1 }, { unique: true });

const InvoiceCounter =
  mongoose.models.InvoiceCounter || mongoose.model('InvoiceCounter', invoiceCounterSchema);

export default InvoiceCounter;
