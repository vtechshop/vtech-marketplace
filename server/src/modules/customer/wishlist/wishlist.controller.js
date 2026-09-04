import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated } from '../../../utils/ApiResponse.js';
import * as wishlistService from './wishlist.service.js';

export const listWishlist = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Wishlist fetched',
    data: await wishlistService.listWishlist(req.auth.userId),
  }),
);

export const addToWishlist = asyncHandler(async (req, res) => {
  const { created } = await wishlistService.addToWishlist(
    req.auth.userId,
    req.validated.body,
    { req },
  );
  const wishlist = await wishlistService.listWishlist(req.auth.userId);

  // 201 for a new save, 200 when it was already there — saving twice is a
  // normal double-tap, not an error, and the client should not have to care.
  return created
    ? sendCreated(res, { message: 'Saved to wishlist', data: wishlist })
    : sendSuccess(res, { message: 'Already in your wishlist', data: wishlist });
});

export const removeFromWishlist = asyncHandler(async (req, res) => {
  await wishlistService.removeFromWishlist(req.auth.userId, req.validated.params.productId, {
    req,
  });

  return sendSuccess(res, {
    message: 'Removed from wishlist',
    data: await wishlistService.listWishlist(req.auth.userId),
  });
});

export const checkSaved = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Wishlist status fetched',
    data: { saved: await wishlistService.isSaved(req.auth.userId, req.validated.params.productId) },
  }),
);

export const moveToCart = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Moved to cart',
    data: {
      cart: await wishlistService.moveToCart(req.auth.userId, req.validated.params.productId, {
        quantity: req.validated.body.quantity,
        req,
      }),
    },
  }),
);
