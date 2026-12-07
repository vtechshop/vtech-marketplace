import { z } from 'zod';
import { pageParam } from '../shared/pagination.validation.js';
import { SELLER_TYPES } from '../../models/SellerProfile.js';
import { DOCUMENT_TYPES } from '../../models/SellerDocument.js';
import { CHANNEL_VALUES, SELLER_STATUS_VALUES } from '../../constants/status.js';

/**
 * Vendor request validation.
 *
 * Note what a seller can never send: `status`, `approvedAt`, `statusReason`.
 * Those are decided by an admin through the review endpoints, so they are
 * absent from every schema here — a seller cannot approve themselves by
 * PATCHing a field, because there is no field to patch.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

const trimmed = (max) => z.string().trim().max(max);
const required = (label, max) => trimmed(max).min(1, `${label} is required`);
const optional = (max) =>
  trimmed(max)
    .optional()
    .transform((value) => (value === '' ? null : value))
    .nullable();

const addressSchema = z.object({
  line1: optional(200),
  line2: optional(200),
  city: optional(100),
  state: optional(100),
  country: trimmed(100).default('India'),
  pincode: optional(20),
});

/**
 * An optional field that, when actually given, has a FORMAT to meet.
 *
 * Blank means "not given" — exactly as `optional()` above treats plain text.
 * `.optional()` on its own accepts a missing key but still runs the format check
 * on the empty string a form sends for a field the person left empty, so a
 * customer who skipped the optional business email could not become a seller at
 * all: "Enter a valid business email", for an email nobody typed. Anything that
 * WAS typed is still validated.
 */
const optionalFormatted = (schema) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
    schema.nullable().optional(),
  );

/** GSTIN: 15 chars, state code + PAN + entity + Z + checksum. */
const gstNumber = optionalFormatted(
  trimmed(20).regex(
    /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/i,
    'Enter a valid 15-character GSTIN',
  ),
);

/**
 * PAN: five letters, four digits, one letter — AAAAA9999A.
 *
 * `optionalFormatted` for the same reason `gstNumber` uses it: the field is
 * optional at REGISTRATION, and becomes mandatory only at submission, where
 * `seller.service.js` checks the whole checklist at once. A seller filling in
 * their profile over several visits should not be refused for an empty field
 * they have not reached yet; one asking to be reviewed should.
 */
const panNumber = optionalFormatted(
  trimmed(10).regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/i, 'Enter a valid 10-character PAN'),
);

export const registerSellerSchema = z.object({
  businessName: required('Business name', 200),
  sellerType: z.enum(SELLER_TYPES),
  businessType: optional(120),
  about: optional(5000),
  contactPerson: optional(120),
  businessEmail: optionalFormatted(z.string().trim().email('Enter a valid business email').max(254)),
  businessPhone: optionalFormatted(
    trimmed(20).regex(/^\+?[0-9][0-9\s-]{7,18}[0-9]$/, 'Enter a valid phone number'),
  ),
  gstNumber,
  panNumber,
  businessRegistrationNumber: optional(60),
  address: addressSchema.optional(),
  yearsInBusiness: z.coerce.number().int().min(0).max(200).optional(),
  productionCapacity: optional(300),
  certifications: z.array(trimmed(200)).max(20).optional(),
  sellingChannels: z.array(z.enum(CHANNEL_VALUES)).max(2).optional(),
});

export const updateSellerSchema = registerSellerSchema
  .partial()
  .omit({ sellingChannels: true })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update',
  });

export const setChannelsSchema = z.object({
  sellingChannels: z
    .array(z.enum(CHANNEL_VALUES))
    .min(1, 'Choose at least one selling channel')
    .max(2),
});

export const uploadDocumentSchema = z.object({
  type: z.enum(DOCUMENT_TYPES),
  label: optional(120),
});

/**
 * Submitting for review is where a seller accepts the Seller Terms
 * (`/seller-terms`). The box has to be ticked — `true`, not merely present — and
 * the server records which version was accepted.
 */
export const submitVerificationSchema = z.object({
  note: trimmed(2000).optional(),
  acceptSellerTerms: z.literal(true, {
    message: 'Accept the Seller Terms to submit your application for review',
  }),
});

export const documentIdSchema = z.object({ documentId: objectId });
export const sellerIdSchema = z.object({ sellerId: objectId });
export const verificationIdSchema = z.object({ verificationId: objectId });

export const reviewVerificationSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED', 'CHANGES_REQUIRED']),
  reviewNote: trimmed(2000).optional(),
  changesRequested: z.array(trimmed(300)).max(20).optional(),
});

export const suspendSellerSchema = z.object({
  suspended: z.boolean(),
  reason: trimmed(500).optional(),
});

export const listSellersSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(SELLER_STATUS_VALUES).optional(),
  search: trimmed(120).optional(),
});

export const listQueueSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

/* -------------------------------------------------------------------------- *
 * Category curation (admin) and product review
 * -------------------------------------------------------------------------- */

/**
 * What a SELLER may send when adding a category: a name.
 *
 * Separate from `createCategorySchema` below, which is the administrator's
 * and also accepts `parentId`, `position` and `defaultTaxRateBasisPoints`.
 * Reusing that schema here would mean the narrow permission guarded a wide
 * payload — a seller could place a category anywhere in the tree and set its
 * tax rate. Declaring the fields a seller may send is what actually makes
 * the capability narrow; the permission only says who may call it.
 *
 * Anything else in the body is dropped by `validate()`, so a crafted request
 * cannot smuggle a parent or a tax rate through.
 */
export const createVendorCategorySchema = z.object({
  name: required('Category name', 120),
});

export const createCategorySchema = z.object({
  name: required('Category name', 120),
  parentId: objectId.nullable().optional(),
  description: optional(2000),
  position: z.coerce.number().int().min(0).max(9999).optional(),
  defaultTaxRateBasisPoints: z.coerce.number().int().min(0).max(10000).optional(),
});

export const updateCategorySchema = z
  .object({
    name: trimmed(120).min(1).optional(),
    parentId: objectId.nullable().optional(),
    description: optional(2000),
    position: z.coerce.number().int().min(0).max(9999).optional(),
    isActive: z.boolean().optional(),
    defaultTaxRateBasisPoints: z.coerce.number().int().min(0).max(10000).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update',
  });

export const categoryIdSchema = z.object({ categoryId: objectId });
export const productIdParamSchema = z.object({ productId: objectId });

export const reviewProductSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED', 'CHANGES_REQUIRED']),
  reviewNote: trimmed(2000).optional(),
});

export const listPendingProductsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
