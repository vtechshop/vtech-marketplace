import mongoose from 'mongoose';
import { SELLER_STATUS, SELLER_STATUS_VALUES, CHANNEL_VALUES } from '../constants/status.js';

/**
 * The seller's business identity (§1, §3, §51).
 *
 * ==========================================================================
 *  FROZEN SCHEMA — Phase 0 contract. Owned by Person 2 (vendor lifecycle);
 *  Person 1 reads it for supplier discovery.
 * ==========================================================================
 *
 * ONE SELLER ACCOUNT (§1, §68.1-5)
 * --------------------------------
 * This is a 1:1 profile hanging off a User that holds ROLES.VENDOR. It is NOT
 * a second identity and NOT a second credential store — decision 3. The seller
 * signs in through the same auth stack as everyone else, on a different route
 * with a different UI. There is exactly one `seller` document per user, one
 * seller id, one dashboard.
 *
 * B2C vs B2B is `sellingChannels` on this document — a capability of the one
 * account, never a second account (§5, §7).
 *
 * Why the personal identity stays on User
 * ---------------------------------------
 * User owns name, email, password, sessions. This document owns the BUSINESS:
 * trade name, GST, registration, address, capacity, verification state. Keeping
 * them apart is what lets one person be a customer and a seller without two
 * logins, exactly as the existing roles-array design intends.
 *
 * NOT in Phase 0: registration flow, verification upload, admin review, routes.
 * This is the schema and the ownership anchor only.
 */

const { Schema } = mongoose;

export const SELLER_TYPES = Object.freeze([
  'MANUFACTURER',
  'SUPPLIER',
  'WHOLESALER',
  'DISTRIBUTOR',
  'RETAILER',
  'BRAND',
  'BUSINESS_SELLER',
  'OTHER',
]);

const addressSchema = new Schema(
  {
    line1: { type: String, trim: true, maxlength: 200 },
    line2: { type: String, trim: true, maxlength: 200 },
    city: { type: String, trim: true, maxlength: 100 },
    state: { type: String, trim: true, maxlength: 100 },
    country: { type: String, trim: true, maxlength: 100, default: 'India' },
    pincode: { type: String, trim: true, maxlength: 20 },
  },
  { _id: false },
);

/** A stored invoice image: a storage handle. A private one keeps no URL at all. */
const billingImageSchema = new Schema(
  {
    publicId: { type: String, required: true },
    url: { type: String, default: null },
    width: { type: Number, default: null },
    height: { type: Number, default: null },
    format: { type: String, default: null },
    bytes: { type: Number, default: null },
  },
  { _id: false },
);

/**
 * What the seller wants on their invoices — kept apart from the registration
 * above, which serves onboarding and verification and is not changed by it.
 *
 * There is deliberately no GSTIN or PAN here. An invoice carries the GSTIN the
 * seller registered (`gstNumber`), so a tax number can only change through the
 * profile and its verification, never by editing invoice details.
 *
 * The signature is PRIVATE storage (`sellers/signatures`) and has no URL here;
 * the logo is public. Each invoice takes its own copy of these at issue, so a
 * later edit never changes an invoice already issued.
 */
const billingDetailsSchema = new Schema(
  {
    legalBusinessName: { type: String, trim: true, maxlength: 200 },
    address: { type: addressSchema, default: undefined },
    invoiceEmail: { type: String, trim: true, lowercase: true, maxlength: 254 },
    invoicePhone: { type: String, trim: true, maxlength: 20 },
    authorizedSignatoryName: { type: String, trim: true, maxlength: 120, default: null },
    logo: { type: billingImageSchema, default: null },
    signature: { type: billingImageSchema, default: null },
    updatedAt: { type: Date, default: null },
    /**
     * Written by the invoice-issuing transaction whenever an invoice takes a
     * copy of the logo or signature — the value means nothing; the WRITE is the
     * point. It makes that transaction collide with a concurrent image change,
     * so the change either waits for the invoice to commit (and then sees it
     * refers to the old file, and keeps it) or forces the transaction to retry
     * and copy the new image. See `invoice.service.js` `issueForSeller`. Never
     * shown to anyone.
     */
    invoiceImageUses: { type: Number, default: 0 },
  },
  { _id: false },
);

const sellerProfileSchema = new Schema(
  {
    /**
     * The link to the single identity. Unique: one seller profile per user,
     * enforced by the database, not by application convention.
     */
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
      index: true,
    },

    // Business identity
    businessName: { type: String, required: true, trim: true, maxlength: 200 },
    slug: { type: String, trim: true, lowercase: true, unique: true, sparse: true },
    sellerType: { type: String, enum: SELLER_TYPES, required: true },
    businessType: { type: String, trim: true, maxlength: 120 },
    about: { type: String, trim: true, maxlength: 5000 },

    contactPerson: { type: String, trim: true, maxlength: 120 },
    businessEmail: { type: String, trim: true, lowercase: true, maxlength: 254 },
    businessPhone: { type: String, trim: true, maxlength: 20 },

    // Registration — values are validated on submission, not here, because
    // requirements differ by country and seller type.
    gstNumber: { type: String, trim: true, uppercase: true, maxlength: 20 },
    /**
     * PAN. The only field added here for mandatory verification, because
     * nothing already stored it — name, email, phone and GST were all
     * present (`contactPerson`, `businessEmail`, `businessPhone`,
     * `gstNumber`) and are reused as they are.
     *
     * The NUMBER lives here; the PAN CARD does not. That scan is a
     * SellerDocument of type `PAN_CARD`, which stores a storage handle and
     * no URL, exactly as the GST certificate does — see the note at the top
     * of `SellerDocument.js`. Keeping the image out of this document is what
     * stops it reaching any response that serialises a seller profile.
     *
     * Format is asserted by `vendor.validation.js`, not here, for the same
     * reason as `gstNumber` above: requirements differ by country and seller
     * type, and the schema is shared by seed data and migrations.
     *
     * `observability/redact.js` matches secret key FRAGMENTS, so `panNumber`
     * contains `pan` and is already redacted from every log line.
     */
    panNumber: { type: String, trim: true, uppercase: true, maxlength: 10 },
    businessRegistrationNumber: { type: String, trim: true, maxlength: 60 },

    address: { type: addressSchema, default: () => ({}) },

    /** Invoice details — see `billingDetailsSchema`. Absent until the seller saves them. */
    billingDetails: { type: billingDetailsSchema, default: null },

    productCategories: [{ type: Schema.Types.ObjectId, ref: 'Category' }],
    yearsInBusiness: { type: Number, min: 0, max: 200 },
    productionCapacity: { type: String, trim: true, maxlength: 300 },
    certifications: [{ type: String, trim: true, maxlength: 200 }],

    /**
     * Account-level channel capability (§5). Distinct from a PRODUCT's
     * channels: a seller enabled for BOTH may still list a given product to
     * one channel only. Admin can enable or disable either (§57).
     */
    sellingChannels: {
      type: [{ type: String, enum: CHANNEL_VALUES }],
      default: [],
    },

    /**
     * Seller approval status (§67). Deliberately SEPARATE from product
     * approval (§4, §68.16) — approving a seller must never publish a product.
     */
    status: {
      type: String,
      enum: SELLER_STATUS_VALUES,
      default: SELLER_STATUS.PENDING,
      index: true,
    },
    statusReason: { type: String, trim: true, maxlength: 2000 },
    approvedAt: { type: Date, default: null },
    suspendedAt: { type: Date, default: null },

    /**
     * The Seller Terms this seller accepted, and when — set each time they
     * submit their application for review (`seller.service.submitVerification`),
     * so a resubmission after the terms change records the new version.
     * `version` is `constants/sellerTerms.js` SELLER_TERMS_VERSION at the time.
     * Null for a seller who has not submitted since acceptance was introduced.
     */
    sellerTermsAcceptance: {
      type: new Schema(
        {
          version: { type: String, required: true, trim: true, maxlength: 40 },
          acceptedAt: { type: Date, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

sellerProfileSchema.index({ status: 1, createdAt: -1 });

/** Can this seller transact at all? Used by requireSellerContext. */
sellerProfileSchema.methods.isOperational = function isOperational() {
  return this.status === SELLER_STATUS.APPROVED;
};

sellerProfileSchema.methods.hasChannel = function hasChannel(channel) {
  return this.sellingChannels.includes(channel);
};

// Guarded registration: a module registry that re-evaluates this file (the
// test runner isolates modules per spec file) must reuse the compiled model
// rather than throw OverwriteModelError.
const SellerProfile =
  mongoose.models.SellerProfile ?? mongoose.model('SellerProfile', sellerProfileSchema);

export default SellerProfile;
