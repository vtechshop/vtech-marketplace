import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated, sendPaginated } from '../../../utils/ApiResponse.js';
import sponsorshipService from '../../../services/sponsorship.service.js';

/**
 * Vendor sponsored-ads HTTP layer. Person 2.
 *
 * OWNERSHIP COMES FROM `req.sellerId`
 * -----------------------------------
 * `requireSellerContext` resolves the seller profile from the authenticated
 * account before any handler runs. Every service call passes `req.sellerId`,
 * and the service scopes its query with it — a competitor's campaign is not
 * found rather than found-and-refused. No route accepts a seller id.
 *
 * `req.auth.userId` travels separately as `actorId`: the SELLER is a business,
 * the ACTOR is the person at that business who created or paused the campaign.
 * Audit needs both, and a team member must be recorded as themselves.
 *
 * Not one line here decides whether a campaign may serve, may be approved, or
 * may be resumed. The state machine and the eligibility check do, in the
 * service.
 */

export const listCampaigns = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await sponsorshipService.listForSeller(
    req.sellerId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((campaign) => campaign.toSellerJSON()),
    page,
    limit,
    total,
    message: 'Campaigns fetched',
  });
});

export const getCampaign = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.getForSeller(
    req.validated.params.campaignId,
    req.sellerId,
  );

  return sendSuccess(res, {
    message: 'Campaign fetched',
    data: { campaign: campaign.toSellerJSON() },
  });
});

export const createCampaign = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.createCampaign(req.sellerId, req.validated.body, {
    actorId: req.auth.userId,
    req,
  });

  return sendCreated(res, {
    message: 'Campaign created as a draft',
    data: { campaign: campaign.toSellerJSON() },
  });
});

/** Drafts only. The service refuses anything that has been submitted. */
export const updateCampaign = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.updateCampaign(
    req.validated.params.campaignId,
    req.sellerId,
    req.validated.body,
    { actorId: req.auth.userId, req },
  );

  return sendSuccess(res, {
    message: 'Draft updated',
    data: { campaign: campaign.toSellerJSON() },
  });
});

export const submitCampaign = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.submitCampaign(
    req.validated.params.campaignId,
    req.sellerId,
    { actorId: req.auth.userId, req },
  );

  return sendSuccess(res, {
    message: 'Campaign submitted for review',
    data: { campaign: campaign.toSellerJSON() },
  });
});

export const pauseCampaign = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.pauseCampaign(req.validated.params.campaignId, {
    sellerId: req.sellerId,
    actorId: req.auth.userId,
    byType: 'SELLER',
    reason: req.validated.body.reason,
    req,
  });

  return sendSuccess(res, {
    message: 'Campaign paused',
    data: { campaign: campaign.toSellerJSON() },
  });
});

/** Re-checks dates, budget, product eligibility and seller status. */
export const resumeCampaign = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.resumeCampaign(req.validated.params.campaignId, {
    sellerId: req.sellerId,
    actorId: req.auth.userId,
    byType: 'SELLER',
    req,
  });

  return sendSuccess(res, {
    message: 'Campaign resumed',
    data: { campaign: campaign.toSellerJSON() },
  });
});

export const endCampaign = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.endCampaign(req.validated.params.campaignId, {
    sellerId: req.sellerId,
    actorId: req.auth.userId,
    byType: 'SELLER',
    req,
  });

  return sendSuccess(res, {
    message: 'Campaign ended',
    data: { campaign: campaign.toSellerJSON() },
  });
});

/** Reopen a rejected campaign so the seller can fix it and resubmit. */
export const reopenDraft = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.reopenDraft(
    req.validated.params.campaignId,
    req.sellerId,
    { actorId: req.auth.userId },
  );

  return sendSuccess(res, {
    message: 'Campaign reopened as a draft',
    data: { campaign: campaign.toSellerJSON() },
  });
});

/**
 * Performance.
 *
 * `totalChargedFromEvents` is returned beside `spend` deliberately: the two are
 * computed from different sources — the campaign counter and the event
 * collection — and a seller looking at a disputed bill should be able to see
 * that they agree.
 */
export const getReport = asyncHandler(async (req, res) => {
  const campaign = await sponsorshipService.getForSeller(
    req.validated.params.campaignId,
    req.sellerId,
  );
  const report = await sponsorshipService.reportFor(campaign);

  return sendSuccess(res, { message: 'Report fetched', data: { report } });
});
