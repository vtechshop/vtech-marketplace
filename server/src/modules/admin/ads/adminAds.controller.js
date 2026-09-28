import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import sponsorshipService from '../../../services/sponsorship.service.js';
import productService from '../../../services/product.service.js';
import Product from '../../../models/Product.js';
import SellerProfile from '../../../models/SellerProfile.js';
import { CAMPAIGN_END_REASON, CAMPAIGN_TARGET, CHANNELS } from '../../../constants/status.js';

/**
 * Administrative campaign moderation. Person 2.
 *
 * WHAT A MODERATOR CAN DO
 * -----------------------
 * List, inspect, approve, reject, pause, resume and end. All of it audited.
 *
 * WHAT THEY CANNOT DO
 * -------------------
 * Change a budget, a bid, or a spend. There is no endpoint for it and no field
 * on any schema. Approval is a decision about whether a campaign may run, not
 * an opportunity to rewrite its terms — and an administrator who could edit the
 * budget they were reviewing would make the review meaningless.
 *
 * Approval RE-CHECKS eligibility in the service, because a campaign can sit in
 * the queue while the seller unpublishes the product it points at.
 *
 * This is the Phase J foundation, not the Phase J console.
 */

export const listCampaigns = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await sponsorshipService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    items: items.map((campaign) => campaign.toAdminJSON()),
    page,
    limit,
    total,
    message: 'Campaigns fetched',
  });
});

/**
 * One campaign with the context a moderator needs to decide.
 *
 * The product is rendered through the ordinary PUBLIC DTO — channel-scoped, so
 * `b2b` is null. A moderator is judging whether an ad may run on the retail
 * storefront; showing them the wholesale terms would be exposing a seller's
 * private pricing to answer a question that does not need it.
 */
export const getCampaign = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.loadById(req.validated.params.campaignId);

  const [seller, product] = await Promise.all([
    SellerProfile.findById(campaign.seller).select('businessName slug status'),
    campaign.targetType === CAMPAIGN_TARGET.PRODUCT && campaign.product
      ? Product.findById(campaign.product)
      : null,
  ]);

  // The live answer, not the one recorded at submission — the moderator needs
  // to know whether this is eligible NOW.
  const eligibility = await sponsorshipService.checkEligibility({
    sellerId: campaign.seller,
    targetType: campaign.targetType,
    productId: campaign.product,
    categoryId: campaign.category,
    channel: campaign.channel,
  });

  const report = await sponsorshipService.reportFor(campaign);

  return sendSuccess(res, {
    message: 'Campaign fetched',
    data: {
      campaign: campaign.toAdminJSON(),
      seller: seller
        ? {
            id: seller._id.toString(),
            businessName: seller.businessName,
            slug: seller.slug,
            status: seller.status,
          }
        : null,
      product: product
        ? productService.toContractShape(product, { channel: CHANNELS.B2C })
        : null,
      eligibility: { eligible: eligibility.eligible, reason: eligibility.reason ?? null },
      report,
    },
  });
});

export const approveCampaign = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.approveCampaign(req.validated.params.campaignId, {
    actorId: req.auth.userId,
    note: req.validated.body?.note,
    req,
  });

  return sendSuccess(res, {
    message: 'Campaign approved',
    data: { campaign: campaign.toAdminJSON() },
  });
});

export const rejectCampaign = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.rejectCampaign(req.validated.params.campaignId, {
    actorId: req.auth.userId,
    reason: req.validated.body.reason,
    req,
  });

  return sendSuccess(res, {
    message: 'Campaign rejected',
    data: { campaign: campaign.toAdminJSON() },
  });
});

/** Moderation pause: stops a live campaign without ending it. */
export const pauseCampaign = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.pauseCampaign(req.validated.params.campaignId, {
    actorId: req.auth.userId,
    byType: 'ADMIN',
    reason: req.validated.body.reason,
    req,
  });

  return sendSuccess(res, {
    message: 'Campaign paused',
    data: { campaign: campaign.toAdminJSON() },
  });
});

/**
 * Lift a moderation pause.
 *
 * The counterpart to `pauseCampaign`, and the reason the seller's own resume
 * refuses an admin hold: without this, a moderator could stop a campaign and
 * then had no way to start it again short of ending it outright.
 *
 * The same service call the seller's resume makes, so the dates, budget,
 * product eligibility and seller-status re-checks apply identically — a
 * moderator lifting a hold does not get to skip the checks that decide whether
 * the campaign may serve at all.
 */
export const resumeCampaign = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.resumeCampaign(req.validated.params.campaignId, {
    actorId: req.auth.userId,
    byType: 'ADMIN',
    req,
  });

  return sendSuccess(res, {
    message: 'Campaign resumed',
    data: { campaign: campaign.toAdminJSON() },
  });
});

export const endCampaign = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.endCampaign(req.validated.params.campaignId, {
    actorId: req.auth.userId,
    byType: 'ADMIN',
    reason: CAMPAIGN_END_REASON.ADMIN_ENDED,
    req,
  });

  return sendSuccess(res, {
    message: 'Campaign ended',
    data: { campaign: campaign.toAdminJSON() },
  });
});
