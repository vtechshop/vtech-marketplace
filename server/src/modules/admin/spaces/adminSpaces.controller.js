import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated, sendPaginated } from '../../../utils/ApiResponse.js';
import sponsoredSpaceService from '../../../services/sponsoredSpace.service.js';

/**
 * Sponsored SPACE administration. Person 2.
 *
 * Step 1 of the fixed-placement monthly auction system: an administrator
 * defines WHERE advertising can be bought. Nothing here sells anything — there
 * is no bid, no winner, no payment and no serving, because those steps do not
 * exist yet.
 *
 * WHAT AN ADMINISTRATOR CAN DO
 * ----------------------------
 * Create a space, list them, read one, edit its terms, and activate or retire
 * it. All of it audited.
 *
 * WHAT THEY CANNOT DO
 * -------------------
 * Rename a `key` — it is the address every future auction and the storefront
 * will refer to, and it is refused by the update schema, the service and the
 * model. Delete a space — retirement is `isActive: false`, because a space that
 * has been sold has history hanging off it.
 *
 * There is no vendor-facing controller in this step. A vendor has nothing to do
 * with a space until there is an auction to bid in.
 */

export const listSpaces = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await sponsoredSpaceService.listSpaces(req.validated.query);

  return sendPaginated(res, {
    items: items.map((space) => space.toAdminJSON()),
    page,
    limit,
    total,
    message: 'Sponsored spaces',
  });
});

export const getSpace = asyncHandler(async (req, res) => {
  const space = await sponsoredSpaceService.loadById(req.validated.params.spaceId);

  return sendSuccess(res, {
    message: 'Sponsored space fetched',
    data: { space: space.toAdminJSON() },
  });
});

export const createSpace = asyncHandler(async (req, res) => {
  const space = await sponsoredSpaceService.createSpace(req.validated.body, {
    actorId: req.auth.userId,
    req,
  });

  return sendCreated(res, {
    message: 'Sponsored space created',
    data: { space: space.toAdminJSON() },
  });
});

export const updateSpace = asyncHandler(async (req, res) => {
  const space = await sponsoredSpaceService.updateSpace(
    req.validated.params.spaceId,
    req.validated.body,
    { actorId: req.auth.userId, req },
  );

  return sendSuccess(res, {
    message: 'Sponsored space updated',
    data: { space: space.toAdminJSON() },
  });
});

/** Activate or retire. One endpoint carrying the intent, so both are audited alike. */
export const setSpaceActive = asyncHandler(async (req, res) => {
  const space = await sponsoredSpaceService.setActive(
    req.validated.params.spaceId,
    req.validated.body.isActive,
    { actorId: req.auth.userId, req },
  );

  return sendSuccess(res, {
    message: space.isActive ? 'Sponsored space activated' : 'Sponsored space deactivated',
    data: { space: space.toAdminJSON() },
  });
});
