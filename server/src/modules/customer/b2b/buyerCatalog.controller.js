import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import * as buyerCatalog from './buyerCatalog.service.js';

/**
 * The wholesale catalogue, buyer side. Read only — see buyerCatalog.service.js
 * for what a buyer may see and why it is not a second product system.
 */

export const listProducts = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await buyerCatalog.listProducts(req.validated.query);

  return sendPaginated(res, {
    items,
    page,
    limit,
    total,
    message: 'Wholesale products fetched',
  });
});

export const getProduct = asyncHandler(async (req, res) => {
  const product = await buyerCatalog.getProduct(req.validated.params.productId);

  return sendSuccess(res, {
    message: 'Wholesale product fetched',
    data: { product },
  });
});
