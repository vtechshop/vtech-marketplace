import { z } from 'zod';
import { fields } from '../../shared/fields.validation.js';
import { pageParam } from '../../shared/pagination.validation.js';
import {
  CHANNEL_VALUES,
  INVENTORY_MODE_VALUES,
  PRODUCT_STATUS_VALUES,
  WARRANTY_PROVIDER_VALUES,
} from '../../../constants/status.js';

/**
 * Vendor catalog validation.
 *
 * MONEY IS INTEGER MINOR UNITS ON THE WIRE (decision 1). Every price field
 * below is `.int()`, so a client sending 249.99 is rejected at the boundary
 * rather than reaching a schema validator that would reject it anyway — the
 * error is clearer, and the float never gets near the database.
 *
 * `status`, `publishedAt` and `seller` appear in NO schema here. A vendor
 * cannot propose their own approval because there is no field to propose it in.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

const money = z.number().int('Amount must be a whole number of paise').min(0);
const basisPoints = z.number().int().min(0).max(10_000);
const quantity = z.number().int().min(1);

const trimmed = (max) => z.string().trim().max(max);
const optionalText = (max) =>
  trimmed(max)
    .optional()
    .transform((value) => (value === '' ? null : value))
    .nullable();

/* -------------------------------------------------------------------------- *
 * Channel configurations
 * -------------------------------------------------------------------------- */

export const b2cConfigSchema = z
  .object({
    mrp: money,
    retailPrice: money,
    offerPrice: money.optional(),
    taxRateBasisPoints: basisPoints.optional(),
    minimumOrderQuantity: quantity.default(1),
    unit: trimmed(40).default('piece'),
    deliveryAvailable: z.boolean().default(true),
    deliveryChargeMinor: money.default(0),
    freeDeliveryThresholdMinor: money.optional(),
    estimatedDeliveryDays: z.number().int().min(0).max(365).optional(),
    serviceablePincodes: z.array(trimmed(20)).max(500).optional(),
    packSize: quantity.default(1),
    unitsPerPack: quantity.default(1),
    packagingNotes: optionalText(500),
    returnAvailable: z.boolean().default(false),
    replacementAvailable: z.boolean().default(false),
    refundAvailable: z.boolean().default(false),
    returnWindowDays: z.number().int().min(0).max(365).default(0),
    returnConditions: optionalText(2000),
    support: z
      .object({
        contactName: optionalText(120),
        phone: optionalText(20),
        email: optionalText(254),
        whatsapp: optionalText(20),
        businessHours: optionalText(120),
      })
      .optional(),
  })
  // Checked here as well as in the schema so the seller sees the failure on the
  // right field in their form, not as a generic save error.
  .refine((data) => data.retailPrice <= data.mrp, {
    message: 'Retail price cannot exceed MRP',
    path: ['retailPrice'],
  })
  .refine((data) => data.offerPrice === undefined || data.offerPrice <= data.retailPrice, {
    message: 'Offer price cannot exceed the retail price',
    path: ['offerPrice'],
  });

const tierSchema = z.object({
  minQuantity: quantity,
  maxQuantity: quantity.nullable().optional(),
  unitPrice: money,
});

export const b2bConfigSchema = z
  .object({
    wholesalePrice: money,
    moq: quantity,
    maxOrderQuantity: quantity.nullable().optional(),
    moqUnit: trimmed(40).default('piece'),
    tierPrices: z.array(tierSchema).max(20).default([]),
    taxRateBasisPoints: basisPoints.optional(),
    leadTimeDays: z.number().int().min(0).max(365).optional(),
    readyStock: z.boolean().default(false),
    madeToOrder: z.boolean().default(false),
    productionCapacity: z.number().int().min(0).optional(),
    monthlyCapacity: z.number().int().min(0).optional(),
    wholesalePackaging: optionalText(500),
    packSize: quantity.optional(),
    cartonSize: optionalText(120),
    unitsPerCarton: quantity.optional(),
    customPackagingAvailable: z.boolean().default(false),
    sampleAvailable: z.boolean().default(false),
    samplePriceMinor: money.optional(),
    sampleShippingMinor: money.optional(),
    sampleLeadTimeDays: z.number().int().min(0).max(365).optional(),
    deliveryLocations: z.array(trimmed(120)).max(100).optional(),
    deliveryTimeDays: z.number().int().min(0).max(365).optional(),
    shippingTerms: optionalText(1000),
    minimumShippingQuantity: quantity.optional(),
    advancePaymentRequired: z.boolean().default(false),
    advancePercentBasisPoints: basisPoints.default(0),
    paymentTerms: optionalText(1000),
    creditAvailable: z.boolean().default(false),
    creditTerms: optionalText(1000),
    // RFQ / chat capability gates, as defined by the frozen schema (§12, §21).
    quoteAvailable: z.boolean().default(true),
    bulkInquiryEnabled: z.boolean().default(true),
    rfqEnabled: z.boolean().default(true),
    negotiationEnabled: z.boolean().default(true),
    chatEnabled: z.boolean().default(true),
    contact: z
      .object({
        personName: optionalText(120),
        designation: optionalText(120),
        salesManager: optionalText(120),
        email: optionalText(254),
        phone: optionalText(20),
        whatsapp: optionalText(20),
        procurementContact: optionalText(120),
        businessHours: optionalText(120),
      })
      .optional(),
    terms: z
      .object({
        quality: optionalText(2000),
        delivery: optionalText(2000),
        payment: optionalText(2000),
        packaging: optionalText(2000),
        cancellation: optionalText(2000),
        notes: optionalText(2000),
      })
      .optional(),
  })
  .refine(
    (data) => data.maxOrderQuantity == null || data.maxOrderQuantity >= data.moq,
    { message: 'Maximum order quantity cannot be below the MOQ', path: ['maxOrderQuantity'] },
  )
  .superRefine((data, ctx) => {
    // Overlap and ordering are checked here as well as in the schema, because a
    // seller building a tier table needs to know WHICH band is wrong.
    const tiers = [...data.tierPrices].sort((a, b) => a.minQuantity - b.minQuantity);

    tiers.forEach((tier, index) => {
      if (tier.maxQuantity != null && tier.maxQuantity < tier.minQuantity) {
        ctx.addIssue({
          code: 'custom',
          path: ['tierPrices', index, 'maxQuantity'],
          message: 'This band ends below where it begins',
        });
      }

      const next = tiers[index + 1];
      if (!next) return;

      if (tier.maxQuantity == null) {
        ctx.addIssue({
          code: 'custom',
          path: ['tierPrices', index, 'maxQuantity'],
          message: 'Only the highest band may be open-ended',
        });
      } else if (next.minQuantity <= tier.maxQuantity) {
        ctx.addIssue({
          code: 'custom',
          path: ['tierPrices', index + 1, 'minQuantity'],
          message: `Overlaps the band ending at ${tier.maxQuantity}`,
        });
      }
    });

    if (tiers.length > 0 && tiers[0].minQuantity < data.moq) {
      ctx.addIssue({
        code: 'custom',
        path: ['tierPrices', 0, 'minQuantity'],
        message: `The lowest band cannot start below the MOQ of ${data.moq}`,
      });
    }
  });

/* -------------------------------------------------------------------------- *
 * Product
 * -------------------------------------------------------------------------- */

const specificationSchema = z.object({
  key: trimmed(120).min(1),
  value: trimmed(600).min(1),
  group: optionalText(120),
});

/**
 * A product's warranty. `null` on an update removes it; omitted leaves it as
 * it is.
 */
const warrantySchema = z.object({
  months: z.coerce.number().int('Whole months only').min(1, 'At least 1 month').max(600, 'At most 600 months'),
  provider: z.enum(WARRANTY_PROVIDER_VALUES).default('MANUFACTURER'),
  coverage: optionalText(1000),
});

export const createProductSchema = z
  .object({
    name: fields.productName(),
    sku: trimmed(60).min(1, 'SKU is required').toUpperCase(),
    brand: optionalText(120),
    productCode: optionalText(60),
    category: objectId,
    subcategory: objectId.optional().nullable(),
    description: optionalText(20_000),
    shortDescription: optionalText(500),
    features: z.array(trimmed(300)).max(50).optional(),
    specifications: z.array(specificationSchema).max(100).optional(),
    warranty: warrantySchema.nullable().optional(),
    inventoryMode: z.enum(INVENTORY_MODE_VALUES).default('SHARED'),
    channels: z.array(z.enum(CHANNEL_VALUES)).min(1).max(2).default(['B2C']),
    b2c: b2cConfigSchema.optional(),
    b2b: b2bConfigSchema.optional(),
  })
  .superRefine((data, ctx) => {
    // Mirrors the frozen schema's own cross-check, so the seller gets a field
    // error rather than a save failure.
    if (data.channels.includes('B2C') && !data.b2c) {
      ctx.addIssue({ code: 'custom', path: ['b2c'], message: 'Add retail pricing for the B2C channel' });
    }
    if (data.channels.includes('B2B') && !data.b2b) {
      ctx.addIssue({ code: 'custom', path: ['b2b'], message: 'Add wholesale pricing for the B2B channel' });
    }
    if (!data.channels.includes('B2C') && data.b2c) {
      ctx.addIssue({ code: 'custom', path: ['b2c'], message: 'B2C is not enabled for this product' });
    }
    if (!data.channels.includes('B2B') && data.b2b) {
      ctx.addIssue({ code: 'custom', path: ['b2b'], message: 'B2B is not enabled for this product' });
    }
  });

/** Common data only. Channel configuration goes through its own endpoint. */
export const updateProductSchema = z
  .object({
    name: fields.productName().optional(),
    brand: optionalText(120),
    productCode: optionalText(60),
    category: objectId.optional(),
    subcategory: objectId.nullable().optional(),
    description: optionalText(20_000),
    shortDescription: optionalText(500),
    features: z.array(trimmed(300)).max(50).optional(),
    specifications: z.array(specificationSchema).max(100).optional(),
    warranty: warrantySchema.nullable().optional(),
    inventoryMode: z.enum(INVENTORY_MODE_VALUES).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update',
  });

export const channelParamSchema = z.object({
  productId: objectId,
  channel: z.enum(CHANNEL_VALUES),
});

export const productIdSchema = z.object({ productId: objectId });

export const listVendorProductsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(60).default(20),
  status: z.enum(PRODUCT_STATUS_VALUES).optional(),
  channel: z.enum(CHANNEL_VALUES).optional(),
  search: trimmed(120).optional(),
});

export const transitionSchema = z.object({
  status: z.enum(['DRAFT', 'ARCHIVED']),
});

export const reviewProductSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED', 'CHANGES_REQUIRED']),
  reviewNote: trimmed(2000).optional(),
});

export const mediaSchema = z.object({
  alt: optionalText(300),
  position: z.coerce.number().int().min(0).max(100).default(0),
});

/** Query schema: the Cloudinary public id of the asset to remove. */
export const mediaIdSchema = z.object({
  publicId: z.string().min(1, 'publicId is required'),
});
