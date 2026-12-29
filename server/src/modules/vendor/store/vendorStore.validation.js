import { z } from 'zod';
import { field, optionalFields, rules } from '../../shared/fields.validation.js';
import { STORE_LIMITS, STORE_MEDIA_KINDS } from '../../../constants/stores.js';
import {
  STORE_COLLECTION_KIND_VALUES,
  STORE_COLLECTION_LIMITS,
} from '../../../constants/storeSections.js';
import {
  HEX_COLOR_PATTERN,
  STORE_HEADING_FONTS,
  STORE_RADIUS_NAMES,
  STORE_THEME_PRESET_NAMES,
} from '../../../constants/storeThemes.js';

/**
 * SaaS S3. What a seller may change about their store's draft. Strict: a
 * field not named here is refused, so status, seller, slug and pictures can
 * only change through their own routes.
 */
export const updateStoreSchema = z
  .object({
    name: field(rules.checkBusinessName, {
      label: 'Store name',
      min: STORE_LIMITS.nameMin,
      max: STORE_LIMITS.nameMax,
    }).optional(),
    // Blank (or null) clears it.
    description: z
      .union([z.null(), z.string()])
      .transform((raw, ctx) => {
        const { value, error } = rules.checkText(raw ?? '', {
          label: 'Description',
          max: STORE_LIMITS.descriptionMax,
          required: false,
          multiline: true,
        });
        if (error) {
          ctx.addIssue({ code: 'custom', message: error });
          return z.NEVER;
        }
        return value ?? '';
      })
      .optional(),
    contact: z
      .object({
        email: optionalFields.email('Store email'),
        phone: optionalFields.phone('Store phone'),
        addressLine: optionalFields.addressLine('Address'),
        city: optionalFields.city(),
        state: optionalFields.state(),
        pincode: optionalFields.pincode(),
        showAddress: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** The address, checked again on the server whatever the screen said. */
export const setSlugSchema = z.object({ slug: z.string().trim().min(1).max(80) }).strict();

/** S5. Ask to change a live store's address, with an optional note for the administrator. */
export const slugRequestSchema = z
  .object({
    slug: z.string().trim().min(1).max(80),
    note: z.string().trim().max(STORE_LIMITS.slugRequestNoteMax).optional(),
  })
  .strict();

export const checkSlugQuerySchema = z.object({ slug: z.string().trim().min(1).max(80) }).strict();

export const mediaKindParamsSchema = z.object({ kind: z.enum(STORE_MEDIA_KINDS) }).strict();

/** Sent with a banner upload (multipart field). */
export const mediaBodySchema = z
  .object({ alt: z.string().trim().max(STORE_LIMITS.bannerAltMax).optional() })
  .strict();

/**
 * S6a. The draft theme. Every field but the preset is optional: left out or
 * null means the preset's own. Colours are `#rrggbb` only; readability is
 * checked by the service, which answers 422 THEME_NOT_READABLE.
 */
const hexColor = z
  .string()
  .trim()
  .regex(HEX_COLOR_PATTERN, 'Use a colour like #1a7f5a')
  .transform((value) => value.toLowerCase());

export const themeBodySchema = z
  .object({
    preset: z.enum(STORE_THEME_PRESET_NAMES),
    brand: hexColor.nullable().optional(),
    accent: hexColor.nullable().optional(),
    headingFont: z.enum(STORE_HEADING_FONTS).nullable().optional(),
    radius: z.enum(STORE_RADIUS_NAMES).nullable().optional(),
  })
  .strict();

export const revisionParamsSchema = z
  .object({ version: z.coerce.number().int().min(1).max(1_000_000) })
  .strict();

/** S6b. The home page's sections: the schema lives with the section rules. */
export { sectionsBodySchema } from '../../../services/storeSections.js';

/** S6c. The header and footer menus, and the About page: with the section rules too. */
export { navigationBodySchema, pagesBodySchema } from '../../../services/storeSections.js';

const objectId = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, 'Invalid id')
  .transform((value) => value.toLowerCase());

const collectionText = (label, { max, min = 1, required, multiline = false }) =>
  z.union([z.string(), z.null()]).transform((raw, ctx) => {
    const { value, error } = rules.checkText(raw ?? '', { label, min, max, required, multiline });
    if (error) {
      ctx.addIssue({ code: 'custom', message: error });
      return z.NEVER;
    }
    return value ?? '';
  });

const collectionFields = {
  title: collectionText('Collection name', {
    min: STORE_COLLECTION_LIMITS.titleMin,
    max: STORE_COLLECTION_LIMITS.titleMax,
    required: true,
  }),
  description: collectionText('Description', {
    max: STORE_COLLECTION_LIMITS.descriptionMax,
    required: false,
    multiline: true,
  }),
  productIds: z
    .array(objectId)
    .max(
      STORE_COLLECTION_LIMITS.productsMax,
      `A collection holds at most ${STORE_COLLECTION_LIMITS.productsMax} products`,
    ),
  // S6c. The web address; the service checks its form and that no other collection has it.
  handle: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, 'Enter a web address')
    .max(STORE_COLLECTION_LIMITS.handleMax),
  kind: z.enum(STORE_COLLECTION_KIND_VALUES),
  categoryId: objectId,
  visible: z.boolean(),
};

/** A category collection follows its category: it takes no picked products. */
const noPickedProductsForCategory = (value, ctx) => {
  if (value.kind === 'CATEGORY' && value.productIds?.length) {
    ctx.addIssue({
      code: 'custom',
      path: ['productIds'],
      message: 'A category collection shows the category, not picked products',
    });
  }
};

/**
 * S6b. A new collection. The products are checked to be the seller's own.
 * S6c. Or a category collection (`kind: CATEGORY` with a `categoryId`), a
 * chosen handle, and hidden from the start (`visible: false`).
 */
export const createCollectionSchema = z
  .object({
    title: collectionFields.title,
    description: collectionFields.description.optional(),
    productIds: collectionFields.productIds.default([]),
    handle: collectionFields.handle.optional(),
    kind: collectionFields.kind.optional(),
    categoryId: collectionFields.categoryId.optional(),
    visible: collectionFields.visible.optional(),
  })
  .strict()
  .superRefine(noPickedProductsForCategory);

export const updateCollectionSchema = z
  .object({
    title: collectionFields.title.optional(),
    description: collectionFields.description.optional(),
    productIds: collectionFields.productIds.optional(),
    handle: collectionFields.handle.optional(),
    kind: collectionFields.kind.optional(),
    categoryId: collectionFields.categoryId.optional(),
    visible: collectionFields.visible.optional(),
  })
  .strict()
  .superRefine(noPickedProductsForCategory);

export const collectionParamsSchema = z.object({ id: objectId }).strict();
