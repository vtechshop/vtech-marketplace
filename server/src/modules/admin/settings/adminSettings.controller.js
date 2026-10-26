import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess } from '../../../utils/ApiResponse.js';
import platformSettingsService from '../../../services/platformSettings.service.js';
import env from '../../../config/env.js';

/**
 * The settings as an administrator sees them, plus one fact the database does
 * not hold: whether this deployment allows AI auto-approval at all
 * (AI_AUTO_APPROVE_ALLOWED). The switch cannot be turned on without it.
 */
function adminView(settings) {
  const json = settings.toAdminJSON();
  return { ...json, aiAutoApprove: { ...json.aiAutoApprove, allowedByDeployment: env.AI_AUTO_APPROVE_ALLOWED } };
}

/**
 * Platform settings. Person 2.
 *
 * WHAT IS NOT HERE, AND WHY
 * -------------------------
 * There is no MongoDB URI, no JWT secret, no payment webhook secret, no
 * Cloudinary secret, no `ADS_PLACEMENT_SECRET` and no API key — none of them is
 * in the schema, so none of them is reachable through this endpoint however the
 * request is shaped.
 *
 * That is not an oversight to be corrected later. A secret in a
 * database-editable settings document is a secret that anybody who reaches an
 * admin session can read and change: it turns one compromised console account
 * into signed payment callbacks, forged ad placements and minted tokens.
 * Infrastructure credentials come from the environment, are held only in
 * process memory, and are rotated by a deploy.
 *
 * What IS here is operational policy an operator legitimately changes without a
 * deploy: the platform's name, the support address, whether registration is
 * open, and the maintenance switch.
 */

/** GET /admin/settings */
export const getSettings = asyncHandler(async (_req, res) => {
  const settings = await platformSettingsService.current({ fresh: true });

  return sendSuccess(res, {
    message: 'Settings fetched',
    data: { settings: adminView(settings) },
  });
});

/**
 * PATCH /admin/settings
 *
 * The service applies a field-by-field allowlist; it never spreads the body.
 * Toggling maintenance is recorded as its own audit action, separately from an
 * ordinary settings change, because it is the one setting whose effect is an
 * outage.
 */
export const updateSettings = asyncHandler(async (req, res) => {
  const settings = await platformSettingsService.update(req.validated.body, {
    actorId: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: 'Settings updated',
    data: { settings: adminView(settings) },
  });
});
