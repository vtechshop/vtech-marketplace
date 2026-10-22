import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/ApiResponse.js';
import sellerBilling from '../../services/sellerBilling.service.js';

/**
 * /api/v1/vendor/billing — the signed-in seller's Billing & Invoice Details.
 *
 * The seller is always `req.auth.userId`'s own profile; no route here takes a
 * seller id. See `sellerBilling.service.js`.
 */

export const getBilling = asyncHandler(async (req, res) => {
  const billing = await sellerBilling.getForOwner(req.auth.userId);
  return sendSuccess(res, { data: billing });
});

export const updateBilling = asyncHandler(async (req, res) => {
  const billing = await sellerBilling.updateDetails(req.auth.userId, req.validated.body, { req });
  return sendSuccess(res, { message: 'Billing details saved', data: billing });
});

const replace = (kind) =>
  asyncHandler(async (req, res) => {
    const billing = await sellerBilling.replaceImage(req.auth.userId, kind, req.file, { req });
    return sendSuccess(res, { message: `${sellerBilling.BILLING_IMAGES[kind].label} saved`, data: billing });
  });

const remove = (kind) =>
  asyncHandler(async (req, res) => {
    const billing = await sellerBilling.removeImage(req.auth.userId, kind, { req });
    return sendSuccess(res, { message: `${sellerBilling.BILLING_IMAGES[kind].label} removed`, data: billing });
  });

export const replaceLogo = replace('logo');
export const removeLogo = remove('logo');
export const replaceSignature = replace('signature');
export const removeSignature = remove('signature');
