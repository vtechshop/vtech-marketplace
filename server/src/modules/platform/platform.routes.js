import { Router } from 'express';
import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/ApiResponse.js';
import featureSwitchesService from '../../services/featureSwitches.service.js';

/**
 * /api/v1/platform — public facts about the platform the apps need to draw
 * themselves. SaaS S3.
 *
 * GET /features answers which feature switches are on, as `{ key: boolean }`
 * and nothing else (no descriptions, no who-changed-what), so the website and
 * the app can hide a screen whose feature is off. It is a courtesy: every
 * feature is still enforced on the server, whatever a client shows.
 */

const router = Router();

router.get(
  '/features',
  asyncHandler(async (_req, res) => {
    const features = await featureSwitchesService.listFeatures();
    return sendSuccess(res, {
      message: 'Platform features fetched',
      data: { features: Object.fromEntries(features.map((entry) => [entry.key, entry.enabled])) },
    });
  }),
);

export default router;
