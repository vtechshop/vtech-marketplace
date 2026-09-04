import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated } from '../../../utils/ApiResponse.js';
import * as cartService from './cart.service.js';

/**
 * Cart HTTP layer.
 *
 * Every mutation returns the WHOLE recomputed cart, not just the line that
 * changed. Adding an item can merge into an existing line, change the subtotal
 * and change how many lines are unavailable; returning a fragment would leave
 * the client to reconstruct all of that, which is exactly the kind of local
 * recomputation that drifts from the server.
 */

export const getCart = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Cart fetched',
    data: { cart: await cartService.getCart(req.auth.userId) },
  }),
);

export const addItem = asyncHandler(async (req, res) =>
  sendCreated(res, {
    message: 'Added to cart',
    data: { cart: await cartService.addItem(req.auth.userId, req.validated.body, { req }) },
  }),
);

export const updateItem = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Cart updated',
    data: {
      cart: await cartService.updateItem(
        req.auth.userId,
        req.validated.params.itemId,
        req.validated.body.quantity,
        { req },
      ),
    },
  }),
);

export const removeItem = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Removed from cart',
    data: {
      cart: await cartService.removeItem(req.auth.userId, req.validated.params.itemId, { req }),
    },
  }),
);

export const clearCart = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Cart cleared',
    data: { cart: await cartService.clearCart(req.auth.userId, { req }) },
  }),
);
