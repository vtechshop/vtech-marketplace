import { z } from 'zod';
import { pageParam } from '../../shared/pagination.validation.js';

/**
 * Wholesale catalogue query validation.
 *
 * The bounds mirror the storefront's listing (`catalog.validation.js`): a capped
 * `limit`, a bounded `page`, a trimmed search term. Unknown keys are stripped, so
 * there is no parameter that could ask for unpublished listings or another
 * channel — visibility is decided by the service, never by the request.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const listWholesaleProductsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(60).default(24),
  q: z.string().trim().min(1).max(120).optional(),
  category: objectId.optional(),
  /** Narrows within what is visible — used to keep an RFQ to one supplier. */
  seller: objectId.optional(),
});

export const wholesaleProductIdSchema = z.object({ productId: objectId });
