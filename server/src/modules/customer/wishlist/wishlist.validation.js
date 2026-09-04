import { z } from 'zod';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const addToWishlistSchema = z.object({
  productId: objectId,
  note: z.string().trim().max(300).optional(),
});

export const productIdParamSchema = z.object({
  productId: objectId,
});

export const moveToCartSchema = z.object({
  quantity: z.coerce.number().int().min(1).max(99).default(1),
});
