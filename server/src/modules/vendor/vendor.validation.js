import { z } from 'zod';
import { pageParam } from '../shared/pagination.validation.js';
import { SELLER_TYPES } from '../../models/SellerProfile.js';
import { DOCUMENT_TYPES } from '../../models/SellerDocument.js';
import { CHANNEL_VALUES, PRODUCT_STATUS_VALUES, SELLER_STATUS_VALUES } from '../../constants/status.js';
import { fields, optionalFields } from '../shared/fields.validation.js';
import {
  INDIAN_MOBILE_MESSAGE,
  INDIAN_MOBILE_PATTERN,
  normaliseIndianMobile,
} from '../../utils/phone.js';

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

/**
 * The seller's registered address. Every part is optional while the profile is
 * being filled in over several visits; whatever IS typed has to be valid.
 */
const addressSchema = z.object({
  line1: optionalFields.addressLine('Address line 1'),
  line2: optionalFields.addressLine('Address line 2'),
  city: optionalFields.city(),
  state: optionalFields.state(),
  country: trimmed(100).default('India'),
  pincode: optionalFields.pincode(),
});

/**
 * GSTIN and PAN are optional at REGISTRATION and become mandatory only at
 * submission, where `seller.service.js` checks the whole checklist at once (and
 * that the GSTIN is the one issued on the PAN). A seller filling in their
 * profile over several visits is not refused for an empty field they have not
 * reached yet; anything they DO type is checked, the GSTIN down to its check
 * character. Blank means "not given", never "invalid".
 */
const gstNumber = optionalFields.gstin();
const panNumber = optionalFields.pan();

/**
 * An optional field that, when actually given, has a FORMAT to meet. Blank
 * means "not given" — a form sends an empty string for a field left empty.
 */
const optionalFormatted = (schema) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
    schema.nullable().optional(),
  );

/**
 * Phone: an Indian mobile, exactly 10 digits (`utils/phone.js`). Optional at
 * registration like GST and PAN; mandatory at submission, where the checklist
 * counts it only when it meets this same rule. Stored as the bare 10 digits.
 */
const businessPhone = optionalFormatted(
  trimmed(20)
    .transform(normaliseIndianMobile)
    .pipe(z.string().regex(INDIAN_MOBILE_PATTERN, INDIAN_MOBILE_MESSAGE)),
);

export const registerSellerSchema = z.object({
  businessName: fields.businessName(),
  sellerType: z.enum(SELLER_TYPES),
  businessType: optional(120),
  about: optional(5000),
  contactPerson: optionalFields.personName('Contact person'),
  businessEmail: optionalFields.email('Business email'),
  // A mobile, stored as the bare 10 digits — the submission checklist counts it
  // only by this same rule (utils/phone.js).
  businessPhone,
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

/**
 * Billing & invoice details.
 *
 * Every field an invoice needs is required when they are saved. GSTIN and PAN
 * are NOT accepted: an invoice carries the registered GSTIN, which changes
 * only through the profile and its verification. They are refused by name,
 * with that reason, rather than ignored — a client that sent one would
 * otherwise believe it had changed. Any other unknown field is refused too.
 */
const REGISTRATION_ONLY =
  'GSTIN and PAN come from your seller registration. Change them in your business details, not here.';
const INDIA = /^india$/i;

/** Required text that says WHICH field is missing, even when it was not sent at all. */
const requiredText = (label, max) =>
  z.string({ error: `${label} is required` }).trim().max(max).min(1, `${label} is required`);

const billingAddressSchema = z
  .object(
    {
      line1: fields.addressLine('Address line 1'),
      line2: optionalFields.addressLine('Address line 2'),
      city: fields.city(),
      state: fields.state(),
      country: trimmed(100).default('India'),
      pincode: requiredText('Pincode', 20),
    },
    { error: 'Billing address is required' },
  )
  .strict()
  .superRefine((address, ctx) => {
    if (INDIA.test(address.country || 'India') && !/^[1-9][0-9]{5}$/.test(address.pincode)) {
      ctx.addIssue({ code: 'custom', path: ['pincode'], message: 'Enter a valid 6-digit pincode' });
    }
  });

export const billingDetailsSchema = z
  .object({
    legalBusinessName: fields.businessName('Legal business name'),
    address: billingAddressSchema,
    invoiceEmail: fields.email('Invoice email'),
    invoicePhone: fields.phone('Invoice phone'),
    authorizedSignatoryName: optionalFields.personName('Authorised signatory'),
    gstNumber: z.never({ message: REGISTRATION_ONLY }).optional(),
    panNumber: z.never({ message: REGISTRATION_ONLY }).optional(),
    gstin: z.never({ message: REGISTRATION_ONLY }).optional(),
  })
  .strict();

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

/** An administrator refusing a seller's category request: the seller is told why. */
export const rejectCategorySchema = z.object({
  reason: required('Reason', 500).refine((value) => value.trim().length >= 3, {
    message: 'Say briefly why, so the seller knows',
  }),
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

/** Every listing, for the platform team: search by name, SKU, brand or seller name. */
export const listAdminProductsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  q: trimmed(100).optional(),
  status: z.enum(PRODUCT_STATUS_VALUES).optional(),
  channel: z.enum(CHANNEL_VALUES).optional(),
  sellerId: objectId.optional(),
});

/**
 * Taking ONE listing down. The reason is required and is what the seller is
 * told, so it has to say something: at least ten characters.
 */
export const suspendProductSchema = z.object({
  reason: z
    .string({ error: 'Give the reason the seller will see' })
    .trim()
    .min(10, 'Give the reason the seller will see, in at least 10 characters')
    .max(1000),
});

/** Putting it back. An optional note, kept with the audit record. */
export const reinstateProductSchema = z.object({
  note: trimmed(1000).optional(),
});
