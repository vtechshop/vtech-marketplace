import asyncHandler from '../../utils/asyncHandler.js';
import { sendCreated, sendPaginated, sendSuccess } from '../../utils/ApiResponse.js';
import replacementService, { ACTOR } from '../../services/replacement.service.js';

/**
 * Retail replacement requests — HTTP layer for all three audiences.
 *
 * Every owner id comes from the TOKEN (`req.auth.userId`) or from the seller
 * context resolved from it (`req.seller`), never from the request. The service
 * scopes each read by that owner, so another party's request is a 404.
 *
 * The contract is docs/REPLACEMENTS_API.md.
 */

const paged = (res, result, audience, message) =>
  sendPaginated(res, {
    items: result.items.map((request) => replacementService.toView(request, audience)),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message,
  });

/* ========================================================================== *
 * Customer
 * ========================================================================== */

/** POST /customer/replacements/evidence — multipart `photos`, 1 to 5 images. */
export const uploadEvidence = asyncHandler(async (req, res) => {
  const evidence = await replacementService.uploadEvidence(req.auth.userId, req.files ?? []);
  return sendCreated(res, { message: 'Photos uploaded', data: { evidence } });
});

/** POST /customer/orders/:orderId/replacements */
export const createForOrder = asyncHandler(async (req, res) => {
  const request = await replacementService.create(
    req.validated.params.orderId,
    req.auth.userId,
    req.validated.body,
    { req },
  );
  return sendCreated(res, {
    message: 'Replacement requested',
    data: { replacement: replacementService.toView(request, ACTOR.CUSTOMER) },
  });
});

/** GET /customer/orders/:orderId/replacements */
export const listForOrder = asyncHandler(async (req, res) => {
  const requests = await replacementService.listForOrder(
    req.validated.params.orderId,
    req.auth.userId,
  );
  return sendSuccess(res, {
    message: 'Replacement requests fetched',
    data: {
      replacements: requests.map((request) => replacementService.toView(request, ACTOR.CUSTOMER)),
    },
  });
});

/** GET /customer/replacements */
export const listMine = asyncHandler(async (req, res) => {
  const result = await replacementService.listForBuyer(req.auth.userId, req.validated.query);
  return paged(res, result, ACTOR.CUSTOMER, 'Replacement requests fetched');
});

/** GET /customer/replacements/:id — with short-lived signed photo URLs. */
export const getMine = asyncHandler(async (req, res) => {
  const request = await replacementService.getForBuyer(req.validated.params.id, req.auth.userId);
  return sendSuccess(res, {
    message: 'Replacement request fetched',
    data: { replacement: replacementService.toView(request, ACTOR.CUSTOMER, { withUrls: true }) },
  });
});

/* ========================================================================== *
 * Seller
 * ========================================================================== */

/** GET /vendor/replacements */
export const listForSeller = asyncHandler(async (req, res) => {
  const result = await replacementService.listForSeller(req.seller._id, req.validated.query);
  return paged(res, result, ACTOR.SELLER, 'Replacement requests fetched');
});

/** GET /vendor/replacements/:id */
export const getForSeller = asyncHandler(async (req, res) => {
  const request = await replacementService.getForSeller(req.validated.params.id, req.seller._id);
  return sendSuccess(res, {
    message: 'Replacement request fetched',
    data: { replacement: replacementService.toView(request, ACTOR.SELLER, { withUrls: true }) },
  });
});

/** POST /vendor/replacements/:id/status */
export const changeStatusAsSeller = asyncHandler(async (req, res) => {
  const request = await replacementService.getForSeller(req.validated.params.id, req.seller._id);
  const updated = await replacementService.changeStatus(request, {
    actorType: ACTOR.SELLER,
    actorId: req.auth.userId,
    status: req.validated.body.status,
    reason: req.validated.body.reason,
    note: req.validated.body.note,
    req,
  });
  return sendSuccess(res, {
    message: 'Replacement request updated',
    data: { replacement: replacementService.toView(updated, ACTOR.SELLER) },
  });
});

/* ========================================================================== *
 * Administrator
 * ========================================================================== */

/** GET /admin/replacements */
export const listForAdmin = asyncHandler(async (req, res) => {
  const result = await replacementService.listForAdmin(req.validated.query);
  return paged(res, result, ACTOR.ADMIN, 'Replacement requests fetched');
});

/** GET /admin/replacements/:id */
export const getForAdmin = asyncHandler(async (req, res) => {
  const request = await replacementService.loadForAdmin(req.validated.params.id);
  return sendSuccess(res, {
    message: 'Replacement request fetched',
    data: { replacement: replacementService.toView(request, ACTOR.ADMIN, { withUrls: true }) },
  });
});

/** POST /admin/replacements/:id/status */
export const changeStatusAsAdmin = asyncHandler(async (req, res) => {
  const request = await replacementService.loadForAdmin(req.validated.params.id);
  const updated = await replacementService.changeStatus(request, {
    actorType: ACTOR.ADMIN,
    actorId: req.auth.userId,
    status: req.validated.body.status,
    reason: req.validated.body.reason,
    note: req.validated.body.note,
    req,
  });
  return sendSuccess(res, {
    message: 'Replacement request updated',
    data: { replacement: replacementService.toView(updated, ACTOR.ADMIN) },
  });
});
