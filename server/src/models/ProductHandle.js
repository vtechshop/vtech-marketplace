import mongoose from 'mongoose';
import { HANDLE_MAX } from '../services/productHandle.js';

const { Schema } = mongoose;

/**
 * ==========================================================================
 *  PRODUCT HANDLE (SaaS S4b) — a product's readable name in store links
 * ==========================================================================
 *
 *   /store/<store-slug>/products/<handle>
 *
 * Kept in its OWN collection on purpose: Product.js is a frozen Person 1 /
 * Person 2 contract (docs/PRODUCT_SERVICE_CONTRACT.md), and handles are a
 * store concern. Nothing here changes a product or its DTO.
 *
 * One handle per product, unique within its seller. Set once, then kept:
 * renaming a product does not change its links. The product id keeps working
 * everywhere, as a fallback in store links too.
 */
const productHandleSchema = new Schema(
  {
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    handle: { type: String, required: true, trim: true, lowercase: true, maxlength: HANDLE_MAX },
  },
  { timestamps: true, strict: 'throw' },
);

productHandleSchema.index(
  { seller: 1, handle: 1 },
  { unique: true, name: 'product_handle_seller_unique' },
);
productHandleSchema.index({ product: 1 }, { unique: true, name: 'product_handle_product_unique' });

const ProductHandle =
  mongoose.models.ProductHandle || mongoose.model('ProductHandle', productHandleSchema);
export default ProductHandle;
