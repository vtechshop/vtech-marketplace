import { Router } from 'express';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { requireSellerContext } from '../../../middleware/sellerContext.js';
import { refuseFeeLapsedWrites } from '../../../middleware/platformFeeAccess.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import { FEATURES } from '../../../constants/featureSwitches.js';
import { requireFeature } from '../../../services/featureSwitches.service.js';
import * as controller from './vendorAds.controller.js';
import {
  campaignIdSchema,
  listCampaignsSchema,
  createCampaignSchema,
  updateCampaignSchema,
  pauseCampaignSchema,
} from '../../ads/ads.validation.js';

/**
 * /api/v1/vendor/ads — the seller's advertising desk. Person 2.
 *
 * `requireSellerContext` guards the whole router, and it is the right gate:
 * buying placement is acting as a live business, so an unapproved seller must
 * not reach it. It also populates `req.sellerId`, which every handler passes to
 * the service — no route reads a seller id from a request.
 *
 * `SPONSORSHIP_MANAGE` is a permission the VENDOR bundle already carried before
 * this phase. There is no SPONSOR role and no sponsor login: a campaign belongs
 * to a SellerProfile, and an authorised vendor user manages it. Adding a role
 * would have meant a second identity for the same business.
 *
 * `SPONSORSHIP_MODERATE` — approve, reject, moderate — appears only in the
 * ADMIN row and is deliberately absent from every route here.
 */

const router = Router();

router.use(requireSellerContext, authorize(PERMISSIONS.SPONSORSHIP_MANAGE));
// An unpaid annual platform fee (past grace) pauses new advertising.
router.use(refuseFeeLapsedWrites);

router
  .route('/campaigns')
  .get(validate({ query: listCampaignsSchema }), controller.listCampaigns)
  // SaaS S2: no NEW campaign while Sponsor Ads is switched off. Reading,
  // editing, pausing and ending existing ones stay open.
  .post(
    requireFeature(FEATURES.SPONSOR_ADS),
    validate({ body: createCampaignSchema }),
    controller.createCampaign,
  );

router
  .route('/campaigns/:campaignId')
  .get(validate({ params: campaignIdSchema }), controller.getCampaign)
  .patch(
    validate({ params: campaignIdSchema, body: updateCampaignSchema }),
    controller.updateCampaign,
  );

router.post(
  '/campaigns/:campaignId/submit',
  requireFeature(FEATURES.SPONSOR_ADS),
  validate({ params: campaignIdSchema }),
  controller.submitCampaign,
);

router.post(
  '/campaigns/:campaignId/pause',
  validate({ params: campaignIdSchema, body: pauseCampaignSchema }),
  controller.pauseCampaign,
);

router.post(
  '/campaigns/:campaignId/resume',
  validate({ params: campaignIdSchema }),
  controller.resumeCampaign,
);

router.post(
  '/campaigns/:campaignId/end',
  validate({ params: campaignIdSchema }),
  controller.endCampaign,
);

router.post(
  '/campaigns/:campaignId/reopen',
  validate({ params: campaignIdSchema }),
  controller.reopenDraft,
);

router.get(
  '/campaigns/:campaignId/report',
  validate({ params: campaignIdSchema }),
  controller.getReport,
);

export default router;
