import { z } from 'zod';
import { pageParam } from '../shared/pagination.validation.js';

/**
 * Query validation for the public catalog.
 *
 * Everything here is a QUERY STRING, so every value arrives as text and is
 * coerced. The coercion is the point: an un-coerced `page` reaches Mongo as the
 * string "2" and `.skip("2" - 1)` is NaN.
 *
 * Money is INTEGER MINOR UNITS (paise) on the wire, exactly as it is in the
 * database and in the DTO. The client converts for display via
 * `client/src/lib/money.js`; no boundary in this system speaks rupees.
 */

/** Sort keys the storefront offers. Closed set — an unknown key is rejected. */
export const SORT_OPTIONS = Object.freeze({
  NEWEST: 'newest',
  PRICE_ASC: 'price_asc',
  PRICE_DESC: 'price_desc',
  NAME_ASC: 'name_asc',
  DISCOUNT: 'discount',
});

export const SORT_VALUES = Object.freeze(Object.values(SORT_OPTIONS));

const objectId = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

/** Price in paise. Non-negative integer; a decimal is a client bug. */
const priceMinor = z.coerce
  .number()
  .int('Price must be a whole number of paise')
  .min(0, 'Price cannot be negative');

export const listProductsSchema = z
  .object({
    page: pageParam(),
    // Capped: an uncapped limit is a denial-of-service handed to any visitor.
    limit: z.coerce.number().int().min(1).max(60).default(24),
    sort: z.enum(SORT_VALUES).default(SORT_OPTIONS.NEWEST),

    q: z.string().trim().min(1).max(120).optional(),
    category: objectId.optional(),
    brand: z.string().trim().min(1).max(120).optional(),

    minPrice: priceMinor.optional(),
    maxPrice: priceMinor.optional(),
  })
  .refine(
    (data) => data.minPrice === undefined || data.maxPrice === undefined || data.minPrice <= data.maxPrice,
    { message: 'Minimum price cannot be greater than maximum price', path: ['minPrice'] },
  );

export const productIdSchema = z.object({
  productId: objectId,
});

export const facetsSchema = z.object({
  category: objectId.optional(),
  q: z.string().trim().min(1).max(120).optional(),
});

export const homeSchema = z.object({
  limit: z.coerce.number().int().min(1).max(20).default(8),
});
