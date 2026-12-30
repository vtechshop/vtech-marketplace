import { z } from 'zod';
import { SEARCH_SORTS } from '../catalog/search.validation.js';
import { STORE_COLLECTION_SORTS, STORE_PAGE_KEYS } from '../../constants/storeSections.js';

/** SaaS S4a. Public store reads. */

export const storeSlugParamsSchema = z.object({ slug: z.string().trim().min(1).max(80) }).strict();

/** SaaS S4b. The store directory. */
export const storeDirectoryQuerySchema = z
  .object({
    q: z.string().trim().max(80).optional(),
    sort: z.enum(['newest', 'name']).default('newest'),
    page: z.coerce.number().int().min(1).max(200).default(1),
    limit: z.coerce.number().int().min(1).max(48).default(24),
  })
  .strict();

/** A product handle, or a product id as the fallback. */
export const storeProductParamsSchema = z
  .object({
    slug: z.string().trim().min(1).max(80),
    ref: z.string().trim().min(1).max(80),
  })
  .strict();

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

/**
 * A store's own catalogue. No `sellerId`: the seller is fixed on the server
 * from the address, and an unknown field is refused, so a client cannot widen
 * the list to another seller. Caps as on /catalog/search.
 */
export const storeProductsQuerySchema = z
  .object({
    q: z.string().trim().max(120).optional(),
    category: objectId.optional(),
    sort: z.enum(SEARCH_SORTS).default('newest'),
    page: z.coerce.number().int().min(1).max(500).default(1),
    limit: z.coerce.number().int().min(1).max(60).default(24),
  })
  .strict();

/** SaaS S6c. A collection's page: its handle, or its id as the fallback. */
export const storeCollectionParamsSchema = z
  .object({
    slug: z.string().trim().min(1).max(80),
    ref: z.string().trim().min(1).max(80),
  })
  .strict();

/** No default sort: a hand-picked collection opens in the seller's order, a category one newest first. */
export const storeCollectionQuerySchema = z
  .object({
    sort: z.enum(STORE_COLLECTION_SORTS).optional(),
    page: z.coerce.number().int().min(1).max(500).default(1),
    limit: z.coerce.number().int().min(1).max(60).default(24),
  })
  .strict();

/** SaaS S6c. A store page: About or Contact. */
export const storePageParamsSchema = z
  .object({
    slug: z.string().trim().min(1).max(80),
    page: z.enum(STORE_PAGE_KEYS),
  })
  .strict();
