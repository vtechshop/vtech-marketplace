import { z } from 'zod';

/**
 * Banner fields arrive as JSON (edits) or as multipart text (a new banner, with
 * its image), so booleans, numbers, dates and an empty "no product" are read
 * from either form.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

const booleanField = z.preprocess(
  (value) => (value === 'true' ? true : value === 'false' ? false : value),
  z.boolean(),
);

/** An ISO date, or "" / null for "no date". */
const optionalDate = z.preprocess(
  (value) => (value === '' || value === null ? null : value),
  z.coerce.date().nullable(),
);

/** A product id, or "" / null to link no product. */
const optionalProduct = z.preprocess((value) => (value === '' ? null : value), objectId.nullable());

const fields = {
  name: z.string().trim().min(1, 'Give the banner a name').max(120),
  altText: z.string().trim().min(1, 'Describe the image for people who cannot see it').max(250),
  productId: optionalProduct.optional(),
  isActive: booleanField.optional(),
  position: z.coerce.number().int().min(0).max(9999).optional(),
  startAt: optionalDate.optional(),
  endAt: optionalDate.optional(),
};

export const createBannerSchema = z.object(fields);

export const updateBannerSchema = z
  .object({
    name: fields.name.optional(),
    altText: fields.altText.optional(),
    productId: fields.productId,
    isActive: fields.isActive,
    position: fields.position,
    startAt: fields.startAt,
    endAt: fields.endAt,
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), {
    message: 'Nothing to change',
  });

export const bannerIdSchema = z.object({ bannerId: objectId });

export const bannerActiveSchema = z.object({ isActive: booleanField });

export const bannerOrderSchema = z.object({
  bannerIds: z.array(objectId).min(1).max(200),
});
