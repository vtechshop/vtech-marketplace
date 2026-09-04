import { z } from 'zod';

/**
 * Cart request validation.
 *
 * This is the OUTER gate only. It checks shape — an integer quantity, a
 * well-formed id — and nothing about the product. Whether the product exists,
 * is visible to a retail shopper, and what its minimum quantity is are all
 * decided by the service against the live product, because those answers
 * change after validation is written (rule 11).
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

const quantity = z.coerce
  .number()
  .int('Quantity must be a whole number')
  .min(1, 'Quantity must be at least 1')
  .max(99, 'Quantity is too large');

export const addItemSchema = z.object({
  productId: objectId,
  quantity: quantity.default(1),
});

export const updateItemSchema = z.object({
  quantity,
});

export const itemIdSchema = z.object({
  itemId: objectId,
});
