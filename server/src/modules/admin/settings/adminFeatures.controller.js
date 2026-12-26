import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess } from '../../../utils/ApiResponse.js';
import featureSwitchesService from '../../../services/featureSwitches.service.js';

/**
 * Platform feature switches (SaaS S2): Admin -> Platform -> Feature controls.
 *
 * Reading needs PLATFORM_SETTINGS_READ, changing needs PLATFORM_FEATURES_MANAGE
 * (both checked on the route). The service audits every change and refuses to
 * switch on a feature that has not been built yet.
 */

/** GET /admin/features */
export const listFeatures = asyncHandler(async (_req, res) =>
  sendSuccess(res, {
    message: 'Feature switches fetched',
    data: { features: await featureSwitchesService.listFeatures({ fresh: true }) },
  }),
);

/** PATCH /admin/features/:key  { enabled } */
export const setFeature = asyncHandler(async (req, res) => {
  const { changed, features } = await featureSwitchesService.setFeature(
    req.validated.params.key,
    req.validated.body.enabled,
    { actorId: req.auth.userId, req },
  );

  return sendSuccess(res, {
    message: changed ? 'Feature switch updated' : 'Feature switch unchanged',
    data: { changed, features },
  });
});
