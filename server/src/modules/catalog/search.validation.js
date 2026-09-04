import { z } from 'zod';

/**
 * Search request schemas.
 *
 * -------------------------------------------------------------------------
 * EVERY FILTER IS A NAMED, TYPED PARAMETER
 * -------------------------------------------------------------------------
 * No schema here accepts an object, so `?q[$ne]=` cannot arrive as a Mongo
 * operator — the coercion refuses it before the sanitiser is even reached, and
 * the sanitiser strips it before that. Two layers, failing differently, which
 * is what the security specs check.
 *
 * `sort` is an ENUM of named orderings, never a field name. A caller-supplied
 * sort field is a way to make the database sort on an unindexed column on
 * demand, and to discover which fields exist by watching which are accepted.
 *
 * Money is INTEGER PAISE on the wire, as everywhere else in this system. No
 * boundary here speaks rupees and none accepts a decimal.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

/**
 * A search term.
 *
 * Bounded at 120 characters. The length cap matters independently of escaping:
 * a very long term becomes a very long regex, and the cost of matching it is
 * paid on every document the filter reaches.
 *
 * NOT `.min(1)` — an empty string is a browse, not an error, and the service
 * normalises it to null. Rejecting it would make "clear the search box" a 422.
 */
const searchTerm = z.string().trim().max(120).optional();

/** Paise. A non-negative integer; a decimal is a client bug worth reporting. */
const priceMinor = z.coerce
  .number()
  .int('Price must be a whole number of paise')
  .min(0, 'Price cannot be negative')
  .max(Number.MAX_SAFE_INTEGER);

const boolish = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');

export const SEARCH_SORTS = Object.freeze([
  'relevance',
  'newest',
  'price_asc',
  'price_desc',
  'name_asc',
  'discount',
]);

export const searchProductsSchema = z
  .object({
    q: searchTerm,
    category: objectId.optional(),
    brand: z.string().trim().min(1).max(120).optional(),
    sellerId: objectId.optional(),

    minPrice: priceMinor.optional(),
    maxPrice: priceMinor.optional(),
    inStockOnly: boolish.default(false),

    sort: z.enum(SEARCH_SORTS).default('relevance'),

    page: z.coerce.number().int().min(1).max(500).default(1),
    /**
     * Capped at 60, and the page number at 500.
     *
     * Both caps matter. An uncapped `limit` is a denial of service handed to any
     * anonymous visitor; an uncapped `page` is the same attack wearing a
     * different hat, because a deep `$skip` makes the database walk every
     * preceding document. 500 × 60 is far beyond any real browsing session.
     */
    limit: z.coerce.number().int().min(1).max(60).default(24),
  })
  .refine(
    (data) =>
      data.minPrice === undefined || data.maxPrice === undefined || data.minPrice <= data.maxPrice,
    { message: 'Minimum price cannot be greater than maximum price', path: ['minPrice'] },
  );

export const searchFacetsSchema = z.object({
  q: searchTerm,
  category: objectId.optional(),
  brand: z.string().trim().min(1).max(120).optional(),
  sellerId: objectId.optional(),
});

export const categoryTreeSchema = z.object({
  parent: objectId.optional(),
  withCounts: boolish.default(true),
});

export const relatedSchema = z.object({
  limit: z.coerce.number().int().min(1).max(20).default(8),
});

export const suggestionsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(20).default(8),
});

/* -------------------------------------------------------------------------- *
 * Vendor pickers
 * -------------------------------------------------------------------------- */

/**
 * The vendor's own product picker.
 *
 * NOTE what is absent: `sellerId`. The seller comes from the authenticated
 * context and never from the request, so there is no shape of query that lists
 * another vendor's catalogue. The picker is a convenience; the server decides
 * whose products it is.
 */
export const vendorProductPickerSchema = z.object({
  q: searchTerm,
  /** Narrow to products eligible for one channel — an ads or RFQ picker does. */
  channel: z.enum(['B2C', 'B2B']).optional(),
  /** Only products that could actually be used, e.g. published for a campaign. */
  sellableOnly: boolish.default(false),
  limit: z.coerce.number().int().min(1).max(25).default(10),
});

export const categoryPickerSchema = z.object({
  q: searchTerm,
  limit: z.coerce.number().int().min(1).max(25).default(10),
});
