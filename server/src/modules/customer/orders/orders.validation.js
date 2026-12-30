import { z } from 'zod';
import { pageParam } from '../../shared/pagination.validation.js';
import { ORDER_STATUS_VALUES } from '../../../constants/status.js';

/**
 * Checkout and order request validation.
 *
 * Note what is NOT here: no price, no total, no quantity, no line items.
 *
 * A place-order request carries an address choice and a note. Everything
 * commercial is derived server-side from the cart and the live catalogue, so
 * there is no field through which a client could propose a price (rule 11).
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const placeOrderSchema = z.object({
  shippingAddressId: objectId,
  billingAddressId: objectId.optional(),
  note: z.string().trim().max(1000).optional(),
  /**
   * The client can pay for a multi-seller checkout (one payment, an order per
   * seller). Without it a mixed cart is refused as before, so an app built
   * before this existed is never handed orders it would pay for only one of.
   */
  splitBySeller: z.boolean().optional(),
});

export const orderIdSchema = z.object({
  orderId: objectId,
});

export const listOrdersSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(50).default(10),
  status: z.enum(ORDER_STATUS_VALUES).optional(),
});

export const cancelOrderSchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
});
