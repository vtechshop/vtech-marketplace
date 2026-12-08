import mongoose from 'mongoose';
import SponsoredCampaign from '../models/SponsoredCampaign.js';
import AdEvent from '../models/AdEvent.js';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import SellerProfile from '../models/SellerProfile.js';
import ApiError from '../utils/ApiError.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import productService from './product.service.js';
import { createStateMachine } from '../utils/stateMachine.js';
import { assertMinor } from '../utils/money.js';
import {
  AD_PRICING_MODEL,
  isChargeablePricingModel,
  CAMPAIGN_END_REASON,
  CAMPAIGN_STATUS,
  CAMPAIGN_TARGET,
  CHANNELS,
  SELLER_STATUS,
  CHARGEABLE_AD_PRICING_MODELS,
} from '../constants/status.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';

/**
 * ==========================================================================
 *  SPONSORSHIP CORE SERVICE — Person 2 (docs/MODULE_OWNERSHIP.md)
 * ==========================================================================
 *
 * Owns the campaign: creation, moderation, pause, resume, expiry. Selection
 * and spend live next door in `adServing.service.js`, because "may this
 * campaign exist?" and "which ad goes in slot two?" are different questions
 * asked on different code paths — one from a vendor dashboard, one from every
 * catalogue page load.
 *
 * -------------------------------------------------------------------------
 * SPONSORSHIP CANNOT MAKE AN INELIGIBLE PRODUCT PUBLIC
 * -------------------------------------------------------------------------
 * Eligibility is checked at THREE points, and that is not belt-and-braces —
 * each one catches a different failure:
 *
 *   at creation    the seller cannot target somebody else's product, or an
 *                  unpublished one
 *   at approval    the product may have been unpublished while the campaign
 *                  sat in the moderation queue
 *   at serve time  the product may be unpublished, or the seller suspended,
 *                  RIGHT NOW — and a campaign approved last week knows
 *                  nothing about that
 *
 * The last one is the one that matters. A campaign is a pointer, and the thing
 * it points at can change underneath it at any moment.
 *
 * -------------------------------------------------------------------------
 * NOTHING HERE IS TRUSTED FROM A CLIENT
 * -------------------------------------------------------------------------
 * The seller comes from `req.sellerId`, resolved by `requireSellerContext` from
 * the authenticated account. `spend`, `remainingBudget` and `status` are never
 * read from a request — the schemas have no field for them. A vendor cannot set
 * a campaign ACTIVE; only an administrator's approval plus the schedule does
 * that.
 */

/* ========================================================================== *
 * State machine
 * ========================================================================== */

/**
 * A REJECTED campaign returns to DRAFT so the seller can fix what was wrong and
 * resubmit. That is deliberate: the alternative is making them rebuild a
 * campaign from scratch over a typo in the name, and the rejection reason stays
 * on the record either way.
 *
 * ENDED is terminal in every direction, including from PAUSED. A campaign that
 * ran out of money or out of calendar is finished; restarting it is a new
 * campaign with a new budget, not a resurrection with the old one's history.
 */
export const campaignStateMachine = createStateMachine('SponsoredCampaign', {
  [CAMPAIGN_STATUS.DRAFT]: [CAMPAIGN_STATUS.SUBMITTED, CAMPAIGN_STATUS.ENDED],
  [CAMPAIGN_STATUS.SUBMITTED]: [
    CAMPAIGN_STATUS.APPROVED,
    CAMPAIGN_STATUS.REJECTED,
    CAMPAIGN_STATUS.ENDED,
  ],
  [CAMPAIGN_STATUS.APPROVED]: [
    CAMPAIGN_STATUS.ACTIVE,
    CAMPAIGN_STATUS.PAUSED,
    CAMPAIGN_STATUS.ENDED,
  ],
  [CAMPAIGN_STATUS.ACTIVE]: [CAMPAIGN_STATUS.PAUSED, CAMPAIGN_STATUS.ENDED],
  [CAMPAIGN_STATUS.PAUSED]: [CAMPAIGN_STATUS.ACTIVE, CAMPAIGN_STATUS.ENDED],
  [CAMPAIGN_STATUS.REJECTED]: [CAMPAIGN_STATUS.DRAFT],
  [CAMPAIGN_STATUS.ENDED]: [],
});

/* ========================================================================== *
 * Eligibility
 * ========================================================================== */

/**
 * May this seller sponsor this target, right now?
 *
 * Returns `{ eligible, reason }` rather than throwing, so the serving path can
 * skip a campaign silently while the creation path turns the same answer into a
 * message a vendor can act on. One implementation, two audiences — a second
 * copy for the serving path is how the two would drift into disagreeing about
 * what is sponsorable.
 */
export async function checkEligibility({ sellerId, targetType, productId, categoryId, channel }) {
  const seller = await SellerProfile.findById(sellerId).select('status');
  if (!seller) return { eligible: false, reason: 'SELLER_NOT_FOUND' };
  if (seller.status !== SELLER_STATUS.APPROVED) {
    return { eligible: false, reason: 'SELLER_NOT_APPROVED' };
  }

  // B2C only in this phase. A wholesale placement would have to expose a
  // wholesale price to be worth buying, and the public catalogue must never
  // carry one — so this is refused rather than half-built.
  if (channel && channel !== CHANNELS.B2C) {
    return { eligible: false, reason: 'CHANNEL_NOT_SUPPORTED' };
  }

  if (targetType === CAMPAIGN_TARGET.PRODUCT) {
    if (!mongoose.isValidObjectId(productId)) return { eligible: false, reason: 'PRODUCT_INVALID' };

    const product = await Product.findById(productId);
    if (!product) return { eligible: false, reason: 'PRODUCT_NOT_FOUND' };

    // OWNERSHIP. A seller cannot sponsor a competitor's listing — which would
    // otherwise be a way to spend money driving traffic to somebody else, or,
    // more usefully to an attacker, to associate their brand with it.
    if (product.seller.toString() !== sellerId.toString()) {
      return { eligible: false, reason: 'PRODUCT_NOT_YOURS' };
    }

    // Through the product service, so "sellable" means exactly what it means
    // everywhere else. Sponsorship does not get its own definition of published.
    if (!productService.isSellable(product)) {
      return { eligible: false, reason: 'PRODUCT_NOT_PUBLISHED' };
    }
    if (!productService.isInChannel(product, CHANNELS.B2C)) {
      return { eligible: false, reason: 'PRODUCT_NOT_IN_CHANNEL' };
    }

    return { eligible: true, product };
  }

  if (targetType === CAMPAIGN_TARGET.CATEGORY) {
    if (!mongoose.isValidObjectId(categoryId)) {
      return { eligible: false, reason: 'CATEGORY_INVALID' };
    }

    const category = await Category.findById(categoryId);
    if (!category) return { eligible: false, reason: 'CATEGORY_NOT_FOUND' };

    // The seller must actually have something sellable in it, or the campaign
    // is a budget with nothing to spend it on.
    const hasProduct = await Product.exists({
      ...productService.buildVisibilityFilter({ channel: CHANNELS.B2C, sellerId }),
      category: category._id,
    });
    if (!hasProduct) return { eligible: false, reason: 'NO_ELIGIBLE_PRODUCT_IN_CATEGORY' };

    return { eligible: true, category };
  }

  return { eligible: false, reason: 'TARGET_INVALID' };
}

/** Turns an eligibility result into a message a vendor can act on. */
const ELIGIBILITY_MESSAGES = Object.freeze({
  SELLER_NOT_FOUND: 'Your seller account could not be found.',
  SELLER_NOT_APPROVED: 'Your seller account must be approved before you can advertise.',
  CHANNEL_NOT_SUPPORTED: 'Sponsored placement is available on the retail storefront only.',
  PRODUCT_INVALID: 'That product could not be found.',
  PRODUCT_NOT_FOUND: 'That product could not be found.',
  PRODUCT_NOT_YOURS: 'You can only advertise your own products.',
  PRODUCT_NOT_PUBLISHED: 'Only a published product can be advertised.',
  PRODUCT_NOT_IN_CHANNEL: 'That product is not listed on the retail storefront.',
  CATEGORY_INVALID: 'That category could not be found.',
  CATEGORY_NOT_FOUND: 'That category could not be found.',
  NO_ELIGIBLE_PRODUCT_IN_CATEGORY: 'You have no published products in that category.',
  TARGET_INVALID: 'Choose a product or a category to advertise.',
});

function assertEligible(result) {
  if (!result.eligible) {
    throw ApiError.badRequest(ELIGIBILITY_MESSAGES[result.reason] ?? 'This campaign is not eligible.');
  }
  return result;
}

/**
 * A campaign may only move toward serving if its pricing can be charged for.
 *
 * Request validation stops a CPM campaign being CREATED, but validation only
 * guards the boundary it sits on. A row that predates that rule — or one
 * written by a script, a seed or a migration — still has to be stopped, and the
 * place to stop it is every gate into a servable state: submit, approve,
 * resume. Serving is what costs money, so that is what this refuses.
 *
 * It does not alter the campaign. A CPM draft stays a CPM draft, readable and
 * endable by its owner; it simply cannot be approved. Rewriting it to CPC would
 * be changing the terms an advertiser chose, silently, on their behalf.
 */
function assertChargeablePricingModel(campaign) {
  if (!CHARGEABLE_AD_PRICING_MODELS.includes(campaign.pricingModel)) {
    throw ApiError.conflict(
      `${campaign.pricingModel} pricing is not available yet, so this campaign cannot be served. `
        + 'Create a CPC campaign instead.',
      { errors: [{ field: 'pricingModel', message: 'PRICING_MODEL_NOT_SUPPORTED' }] },
    );
  }
  return campaign;
}

/* ========================================================================== *
 * Helpers
 * ========================================================================== */

function move(campaign, next, { by, byType = 'SYSTEM', note } = {}) {
  campaignStateMachine.assertTransition(campaign.status, next);
  campaign.status = next;
  campaign.statusHistory.push({
    status: next,
    at: new Date(),
    by: by ?? null,
    byType,
    note: note ?? null,
  });
}

/** Schedule sanity. Checked here so a campaign cannot be created already dead. */
function assertSchedule({ startAt, endAt }) {
  if (!(startAt instanceof Date) || !(endAt instanceof Date)) {
    throw ApiError.badRequest('A campaign needs a start and an end date.');
  }
  if (endAt <= startAt) {
    throw ApiError.badRequest('A campaign must end after it starts.');
  }
  if (endAt <= new Date()) {
    throw ApiError.badRequest('A campaign cannot end in the past.');
  }
}

/**
 * A campaign must be one we can actually take money for.
 *
 * The pricing vocabulary is deliberately wider than the billing code: CPM
 * exists as a value so the field never has to be widened later. But accepting a
 * campaign in a model `chargeFor` cannot price means serving advertising and
 * billing nothing for it — the budget never falls, so the campaign never
 * exhausts, so it runs free until its end date. Refused at the door instead,
 * which is what the vocabulary has always claimed happens.
 */
function assertChargeable(pricingModel) {
  const model = pricingModel ?? AD_PRICING_MODEL.CPC;
  if (!isChargeablePricingModel(model)) {
    throw ApiError.badRequest(
      `${model} pricing cannot be billed yet, so a campaign cannot run on it. Use ${AD_PRICING_MODEL.CPC}.`,
    );
  }
}

/** Money sanity. Integer paise, positive, and a bid the budget can pay at least once. */
function assertBudget({ budget, bidAmount }) {
  assertMinor(budget, 'budget');
  assertMinor(bidAmount, 'bid');

  if (budget <= 0) throw ApiError.badRequest('A campaign needs a budget above zero.');
  if (bidAmount <= 0) throw ApiError.badRequest('A bid must be above zero.');
  if (bidAmount > budget) {
    throw ApiError.badRequest('The bid cannot be larger than the whole budget.');
  }
}

/* ========================================================================== *
 * I2, I4 — creation and editing
 * ========================================================================== */

export async function createCampaign(sellerId, input, { actorId, req } = {}) {
  assertSchedule({ startAt: input.startAt, endAt: input.endAt });
  assertChargeable(input.pricingModel);
  assertBudget({ budget: input.budget, bidAmount: input.bidAmount });

  assertEligible(
    await checkEligibility({
      sellerId,
      targetType: input.targetType,
      productId: input.productId,
      categoryId: input.categoryId,
      channel: CHANNELS.B2C,
    }),
  );

  const campaign = await SponsoredCampaign.create({
    seller: sellerId,
    createdBy: actorId,
    name: input.name,
    status: CAMPAIGN_STATUS.DRAFT,
    statusHistory: [
      { status: CAMPAIGN_STATUS.DRAFT, at: new Date(), by: actorId, byType: 'SELLER', note: 'Created' },
    ],
    targetType: input.targetType,
    product: input.targetType === CAMPAIGN_TARGET.PRODUCT ? input.productId : null,
    category: input.targetType === CAMPAIGN_TARGET.CATEGORY ? input.categoryId : null,
    channel: CHANNELS.B2C,
    budget: input.budget,
    spend: 0,
    // The invariant starts satisfied: budget = spend + remainingBudget.
    remainingBudget: input.budget,
    pricingModel: input.pricingModel ?? AD_PRICING_MODEL.CPC,
    bidAmount: input.bidAmount,
    startAt: input.startAt,
    endAt: input.endAt,
  });

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.CAMPAIGN_CREATED,
    resourceType: 'SponsoredCampaign',
    resourceId: campaign._id,
    message: `Campaign "${campaign.name}" created`,
    after: { budget: campaign.budget, bidAmount: campaign.bidAmount, targetType: campaign.targetType },
  }).catch(() => {});

  return campaign;
}

/**
 * Edit a DRAFT.
 *
 * Only a draft, and only these fields. A campaign under review or already
 * serving cannot have its terms changed underneath the decision that was made
 * about it — an approved £100 campaign that could be edited to £10,000 would
 * make moderation meaningless.
 *
 * Raising the budget of a draft raises `remainingBudget` with it, keeping the
 * invariant true; `spend` is zero on a draft by construction.
 */
export async function updateCampaign(campaignId, sellerId, patch, { actorId, req } = {}) {
  const campaign = await getForSeller(campaignId, sellerId);

  if (!SponsoredCampaign.EDITABLE.includes(campaign.status)) {
    throw ApiError.conflict(
      `A campaign that is ${campaign.status.toLowerCase()} can no longer be edited. ` +
        'Create a new one, or pause this and end it.',
    );
  }

  const next = {
    name: patch.name ?? campaign.name,
    budget: patch.budget ?? campaign.budget,
    bidAmount: patch.bidAmount ?? campaign.bidAmount,
    startAt: patch.startAt ?? campaign.startAt,
    endAt: patch.endAt ?? campaign.endAt,
    targetType: patch.targetType ?? campaign.targetType,
    productId: patch.productId ?? campaign.product,
    categoryId: patch.categoryId ?? campaign.category,
  };

  assertSchedule({ startAt: next.startAt, endAt: next.endAt });
  /**
   * Only when the patch actually names a model.
   *
   * This used to fall back to the STORED model, which froze a legacy CPM
   * record: renaming it re-ran the guard against its own pricing and refused
   * an edit that changed no pricing at all. The promise is that a campaign
   * cannot be switched ONTO an unbillable model — the edit schema carries no
   * `pricingModel`, so that is enforced before the service is reached, and
   * this is the belt to that braces.
   */
  if (patch.pricingModel) assertChargeable(patch.pricingModel);
  assertBudget({ budget: next.budget, bidAmount: next.bidAmount });

  assertEligible(
    await checkEligibility({
      sellerId,
      targetType: next.targetType,
      productId: next.productId,
      categoryId: next.categoryId,
      channel: CHANNELS.B2C,
    }),
  );

  campaign.name = next.name;
  campaign.budget = next.budget;
  campaign.remainingBudget = next.budget - campaign.spend;
  campaign.bidAmount = next.bidAmount;
  campaign.startAt = next.startAt;
  campaign.endAt = next.endAt;
  campaign.targetType = next.targetType;
  campaign.product = next.targetType === CAMPAIGN_TARGET.PRODUCT ? next.productId : null;
  campaign.category = next.targetType === CAMPAIGN_TARGET.CATEGORY ? next.categoryId : null;

  await campaign.save();

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.CAMPAIGN_CREATED,
    resourceType: 'SponsoredCampaign',
    resourceId: campaign._id,
    message: `Campaign "${campaign.name}" draft updated`,
  }).catch(() => {});

  return campaign;
}

/* ========================================================================== *
 * I3 — lifecycle
 * ========================================================================== */

/** Send a draft for moderation. Idempotent. */
export async function submitCampaign(campaignId, sellerId, { actorId, req } = {}) {
  const campaign = await getForSeller(campaignId, sellerId);

  if (campaign.status === CAMPAIGN_STATUS.SUBMITTED) return campaign;

  if (campaign.status !== CAMPAIGN_STATUS.DRAFT) {
    throw ApiError.conflict(`A campaign that is ${campaign.status} cannot be submitted.`);
  }

  assertChargeablePricingModel(campaign);
  assertSchedule({ startAt: campaign.startAt, endAt: campaign.endAt });
  assertEligible(
    await checkEligibility({
      sellerId,
      targetType: campaign.targetType,
      productId: campaign.product,
      categoryId: campaign.category,
      channel: campaign.channel,
    }),
  );

  // Conditional claim: two submissions cannot both append a history entry.
  const claim = await SponsoredCampaign.updateOne(
    { _id: campaign._id, status: CAMPAIGN_STATUS.DRAFT },
    {
      $set: { status: CAMPAIGN_STATUS.SUBMITTED, submittedAt: new Date() },
      $push: {
        statusHistory: {
          status: CAMPAIGN_STATUS.SUBMITTED,
          at: new Date(),
          by: actorId,
          byType: 'SELLER',
          note: 'Submitted for review',
        },
      },
    },
  );

  const fresh = await SponsoredCampaign.findById(campaign._id);
  if (claim.matchedCount === 0) return fresh;

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.CAMPAIGN_SUBMITTED,
    resourceType: 'SponsoredCampaign',
    resourceId: fresh._id,
    message: `Campaign "${fresh.name}" submitted for review`,
  }).catch(() => {});

  // After the commit. Puts the campaign on the moderators' queue.
  await emit(DOMAIN_EVENTS.CAMPAIGN_SUBMITTED, { campaignId: fresh._id });

  return fresh;
}

/**
 * Administrative approval.
 *
 * RE-CHECKS ELIGIBILITY. The campaign may have sat in the queue while the
 * seller unpublished the product — approving it then would create a campaign
 * that can never legitimately serve, and the failure would surface as "why is
 * my approved ad not showing" rather than as the rejection it should have been.
 *
 * Moves straight to ACTIVE when the start date has already passed, and to
 * APPROVED when it has not. Both are correct; APPROVED is not a lesser state.
 */
export async function approveCampaign(campaignId, { actorId, note, req } = {}) {
  const campaign = await loadById(campaignId);

  if ([CAMPAIGN_STATUS.APPROVED, CAMPAIGN_STATUS.ACTIVE].includes(campaign.status)) {
    return campaign;
  }
  if (campaign.status !== CAMPAIGN_STATUS.SUBMITTED) {
    throw ApiError.conflict(`A campaign that is ${campaign.status} cannot be approved.`);
  }

  assertChargeablePricingModel(campaign);

  const eligibility = await checkEligibility({
    sellerId: campaign.seller,
    targetType: campaign.targetType,
    productId: campaign.product,
    categoryId: campaign.category,
    channel: campaign.channel,
  });

  if (!eligibility.eligible) {
    throw ApiError.conflict(
      `This campaign is no longer eligible: ${ELIGIBILITY_MESSAGES[eligibility.reason] ?? eligibility.reason}`,
    );
  }

  if (campaign.endAt <= new Date()) {
    throw ApiError.conflict('This campaign has already elapsed and cannot be approved.');
  }

  const now = new Date();
  const target = campaign.startAt <= now ? CAMPAIGN_STATUS.ACTIVE : CAMPAIGN_STATUS.APPROVED;

  // The walk is explicit when it goes all the way to ACTIVE, so the history
  // records the approval rather than only the activation.
  const path = target === CAMPAIGN_STATUS.ACTIVE
    ? [CAMPAIGN_STATUS.APPROVED, CAMPAIGN_STATUS.ACTIVE]
    : [CAMPAIGN_STATUS.APPROVED];

  const events = [];
  let cursor = campaign.status;
  for (const step of path) {
    campaignStateMachine.assertTransition(cursor, step);
    cursor = step;
    events.push({
      status: step,
      at: now,
      by: actorId,
      byType: 'ADMIN',
      note: step === CAMPAIGN_STATUS.APPROVED ? note ?? 'Approved' : 'Schedule has started',
    });
  }

  // Conditional on SUBMITTED — two approvals cannot both apply.
  const claim = await SponsoredCampaign.updateOne(
    { _id: campaign._id, status: CAMPAIGN_STATUS.SUBMITTED },
    {
      $set: { status: target, approvedAt: now, approvedBy: actorId, rejectionReason: null },
      $push: { statusHistory: { $each: events } },
    },
  );

  const fresh = await SponsoredCampaign.findById(campaign._id);
  if (claim.matchedCount === 0) return fresh;

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.CAMPAIGN_APPROVED,
    resourceType: 'SponsoredCampaign',
    resourceId: fresh._id,
    message: `Campaign "${fresh.name}" approved`,
    after: { status: target, sellerId: fresh.seller.toString() },
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.CAMPAIGN_APPROVED, { campaignId: fresh._id });

  return fresh;
}

/** Administrative rejection. The campaign returns to DRAFT so it can be fixed. */
export async function rejectCampaign(campaignId, { actorId, reason, req } = {}) {
  const campaign = await loadById(campaignId);

  if (campaign.status === CAMPAIGN_STATUS.REJECTED) return campaign;
  if (campaign.status !== CAMPAIGN_STATUS.SUBMITTED) {
    throw ApiError.conflict(`A campaign that is ${campaign.status} cannot be rejected.`);
  }

  move(campaign, CAMPAIGN_STATUS.REJECTED, {
    by: actorId,
    byType: 'ADMIN',
    note: reason ?? 'Rejected',
  });
  campaign.rejectedAt = new Date();
  campaign.rejectionReason = reason ?? null;
  await campaign.save();

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.CAMPAIGN_REJECTED,
    resourceType: 'SponsoredCampaign',
    resourceId: campaign._id,
    message: `Campaign "${campaign.name}" rejected`,
    after: { reason: reason ?? null },
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.CAMPAIGN_REJECTED, { campaignId: campaign._id, reason });

  return campaign;
}

/** Back to the drawing board. A rejected campaign the seller wants to fix. */
export async function reopenDraft(campaignId, sellerId, { actorId } = {}) {
  const campaign = await getForSeller(campaignId, sellerId);

  if (campaign.status === CAMPAIGN_STATUS.DRAFT) return campaign;
  if (campaign.status !== CAMPAIGN_STATUS.REJECTED) {
    throw ApiError.conflict('Only a rejected campaign can be reopened as a draft.');
  }

  move(campaign, CAMPAIGN_STATUS.DRAFT, { by: actorId, byType: 'SELLER', note: 'Reopened' });
  await campaign.save();
  return campaign;
}

/** Stop serving. Spends nothing while paused, and stays readable for reporting. */
export async function pauseCampaign(campaignId, { sellerId, actorId, byType = 'SELLER', reason, req } = {}) {
  const campaign = await campaignFor(campaignId, { sellerId, byType });

  if (campaign.status === CAMPAIGN_STATUS.PAUSED) return campaign;
  if (![CAMPAIGN_STATUS.ACTIVE, CAMPAIGN_STATUS.APPROVED].includes(campaign.status)) {
    throw ApiError.conflict(`A campaign that is ${campaign.status} cannot be paused.`);
  }

  const now = new Date();
  const claim = await SponsoredCampaign.updateOne(
    { _id: campaign._id, status: { $in: [CAMPAIGN_STATUS.ACTIVE, CAMPAIGN_STATUS.APPROVED] } },
    {
      $set: { status: CAMPAIGN_STATUS.PAUSED, pausedAt: now, pauseReason: reason ?? null },
      $push: {
        statusHistory: {
          status: CAMPAIGN_STATUS.PAUSED,
          at: now,
          by: actorId,
          byType,
          note: reason ?? 'Paused',
        },
      },
    },
  );

  const fresh = await SponsoredCampaign.findById(campaign._id);
  if (claim.matchedCount === 0) return fresh;

  await recordAudit({
    req,
    actor: actorId,
    seller: fresh.seller,
    action: AUDIT_ACTIONS.CAMPAIGN_PAUSED,
    resourceType: 'SponsoredCampaign',
    resourceId: fresh._id,
    message: `Campaign "${fresh.name}" paused`,
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.CAMPAIGN_PAUSED, { campaignId: fresh._id, reason });

  return fresh;
}

/**
 * WHO PAUSED IT — because that decides who may lift it.
 *
 * Read from the history rather than stored on the campaign: `statusHistory`
 * already records `byType` for every transition, so the fact is there, and a
 * second field holding the same truth is a second field that can disagree with
 * it. The LAST pause is the current one — a campaign can only reach PAUSED
 * again by going through ACTIVE or APPROVED first.
 *
 * A pause from before `byType` was recorded reads as SYSTEM, not ADMIN, so
 * legacy rows keep their old behaviour rather than locking sellers out of
 * campaigns nobody moderated.
 */
function pausedByAdmin(campaign) {
  const lastPause = [...(campaign.statusHistory ?? [])]
    .reverse()
    .find((entry) => entry.status === CAMPAIGN_STATUS.PAUSED);

  return lastPause?.byType === 'ADMIN';
}

/**
 * Resume.
 *
 * A MODERATION PAUSE IS NOT THE SELLER'S TO UNDO.
 * -----------------------------------------------
 * An administrator pausing a campaign and the seller pausing their own are the
 * same transition and the same row, but they are not the same act. Until this
 * guard existed, the seller could simply press Resume on a hold placed against
 * them — which made the moderation pause advisory against precisely the party
 * it is aimed at, and left `end` (terminal, irreversible) as a moderator's only
 * effective remedy.
 *
 * Enforced HERE, in the service, not in the console that hides the button: a
 * hidden button stops nobody holding a token.
 *
 * RE-CHECKS EVERYTHING (I16): dates, budget, product eligibility and seller
 * status. A campaign paused in March and resumed in June may be pointing at a
 * product that has since been unpublished, or belong to a seller who has since
 * been suspended — resuming without checking would put an ad for an
 * unavailable product back on the storefront.
 */
export async function resumeCampaign(campaignId, { sellerId, actorId, byType = 'SELLER', req } = {}) {
  const campaign = await campaignFor(campaignId, { sellerId, byType });

  if (campaign.status === CAMPAIGN_STATUS.ACTIVE) return campaign;
  if (campaign.status !== CAMPAIGN_STATUS.PAUSED) {
    throw ApiError.conflict(`A campaign that is ${campaign.status} cannot be resumed.`);
  }

  // Checked before eligibility and the clock: a seller must be told they cannot
  // lift this hold, not handed a different reason that implies they otherwise
  // could.
  if (byType !== 'ADMIN' && pausedByAdmin(campaign)) {
    throw ApiError.conflict(
      'This campaign was paused by the marketplace and can only be resumed by an administrator.',
      { errors: [{ field: 'status', message: 'PAUSED_BY_ADMIN' }] },
    );
  }

  assertChargeablePricingModel(campaign);

  const now = new Date();
  if (campaign.endAt <= now) {
    throw ApiError.conflict('This campaign has elapsed and cannot be resumed.');
  }
  if (campaign.remainingBudget <= 0) {
    throw ApiError.conflict('This campaign has no budget left.');
  }

  assertEligible(
    await checkEligibility({
      sellerId: campaign.seller,
      targetType: campaign.targetType,
      productId: campaign.product,
      categoryId: campaign.category,
      channel: campaign.channel,
    }),
  );

  const target = campaign.startAt <= now ? CAMPAIGN_STATUS.ACTIVE : CAMPAIGN_STATUS.APPROVED;
  campaignStateMachine.assertTransition(CAMPAIGN_STATUS.PAUSED, target);

  const claim = await SponsoredCampaign.updateOne(
    { _id: campaign._id, status: CAMPAIGN_STATUS.PAUSED },
    {
      $set: { status: target, pausedAt: null, pauseReason: null },
      $push: {
        statusHistory: {
          status: target,
          at: now,
          by: actorId,
          byType,
          note: 'Resumed',
        },
      },
    },
  );

  const fresh = await SponsoredCampaign.findById(campaign._id);
  if (claim.matchedCount === 0) return fresh;

  await recordAudit({
    req,
    actor: actorId,
    seller: fresh.seller,
    action: AUDIT_ACTIONS.CAMPAIGN_RESUMED,
    resourceType: 'SponsoredCampaign',
    resourceId: fresh._id,
    message: `Campaign "${fresh.name}" resumed`,
  }).catch(() => {});

  return fresh;
}

/**
 * End a campaign. Terminal, and idempotent.
 *
 * Called by a seller, by an administrator, by the budget guard when money runs
 * out, and by the expiry sweep. One function so "ended" always means the same
 * thing and always writes the same history.
 */
export async function endCampaign(campaignId, { sellerId, actorId, byType = 'SELLER', reason, req } = {}) {
  const campaign = await campaignFor(campaignId, { sellerId, byType });

  if (campaign.status === CAMPAIGN_STATUS.ENDED) return campaign;
  if (!campaignStateMachine.can(campaign.status, CAMPAIGN_STATUS.ENDED)) {
    throw ApiError.conflict(`A campaign that is ${campaign.status} cannot be ended.`);
  }

  const now = new Date();
  const claim = await SponsoredCampaign.updateOne(
    { _id: campaign._id, status: { $ne: CAMPAIGN_STATUS.ENDED } },
    {
      $set: {
        status: CAMPAIGN_STATUS.ENDED,
        endedAt: now,
        endReason: reason ?? CAMPAIGN_END_REASON.SELLER_ENDED,
      },
      $push: {
        statusHistory: {
          status: CAMPAIGN_STATUS.ENDED,
          at: now,
          by: actorId,
          byType,
          note: reason ?? 'Ended',
        },
      },
    },
  );

  const fresh = await SponsoredCampaign.findById(campaign._id);
  if (claim.matchedCount === 0) return fresh;

  await recordAudit({
    req,
    actor: actorId,
    seller: fresh.seller,
    action:
      reason === CAMPAIGN_END_REASON.BUDGET_EXHAUSTED
        ? AUDIT_ACTIONS.CAMPAIGN_BUDGET_EXHAUSTED
        : AUDIT_ACTIONS.CAMPAIGN_ENDED,
    resourceType: 'SponsoredCampaign',
    resourceId: fresh._id,
    message: `Campaign "${fresh.name}" ended`,
    after: { reason: fresh.endReason, spend: fresh.spend },
  }).catch(() => {});

  /**
   * Running out of budget is a different message from being ended by hand, and
   * it is the one a seller actually wants — it means "top up to keep running".
   */
  await emit(
    reason === CAMPAIGN_END_REASON.BUDGET_EXHAUSTED
      ? DOMAIN_EVENTS.CAMPAIGN_BUDGET_EXHAUSTED
      : DOMAIN_EVENTS.CAMPAIGN_ENDED,
    { campaignId: fresh._id, reason: fresh.endReason },
  );

  return fresh;
}

/* ========================================================================== *
 * I17 — expiry
 * ========================================================================== */

/**
 * Retire campaigns whose schedule has elapsed.
 *
 * HOUSEKEEPING, NOT THE RULE. `isServable()` re-checks the clock on every
 * selection, so a campaign past `endAt` stops serving the moment it passes
 * whether or not this has run. This exists to keep the status honest for
 * reporting, not to prevent serving — relying on a sweep for that would mean
 * serving expired ads for however long the interval is.
 */
export async function expireElapsed({ limit = 200 } = {}) {
  const elapsed = await SponsoredCampaign.find({
    status: { $in: [CAMPAIGN_STATUS.ACTIVE, CAMPAIGN_STATUS.APPROVED, CAMPAIGN_STATUS.PAUSED] },
    endAt: { $lt: new Date() },
  })
    .select('_id')
    .limit(limit);

  let ended = 0;
  for (const { _id } of elapsed) {
    // eslint-disable-next-line no-await-in-loop
    const result = await endCampaign(_id, {
      byType: 'SYSTEM',
      reason: CAMPAIGN_END_REASON.SCHEDULE_ELAPSED,
    }).catch(() => null);
    if (result?.status === CAMPAIGN_STATUS.ENDED) ended += 1;
  }

  return { ended, examined: elapsed.length };
}

/**
 * Promote APPROVED campaigns whose start date has arrived.
 *
 * Also housekeeping. The serving path treats an APPROVED campaign whose start
 * has passed as servable anyway, so this only keeps the reported status
 * accurate.
 */
export async function activateDue({ limit = 200 } = {}) {
  const now = new Date();
  const due = await SponsoredCampaign.find({
    status: CAMPAIGN_STATUS.APPROVED,
    startAt: { $lte: now },
    endAt: { $gt: now },
    remainingBudget: { $gt: 0 },
  })
    .select('_id')
    .limit(limit);

  let activated = 0;
  for (const { _id } of due) {
    // eslint-disable-next-line no-await-in-loop
    const claim = await SponsoredCampaign.updateOne(
      { _id, status: CAMPAIGN_STATUS.APPROVED },
      {
        $set: { status: CAMPAIGN_STATUS.ACTIVE },
        $push: {
          statusHistory: {
            status: CAMPAIGN_STATUS.ACTIVE,
            at: now,
            byType: 'SYSTEM',
            note: 'Schedule has started',
          },
        },
      },
    );
    if (claim.modifiedCount > 0) activated += 1;
  }

  return { activated, examined: due.length };
}

/* ========================================================================== *
 * Scoped reads — no function here takes a campaign id alone from a request
 * ========================================================================== */

/**
 * The seller's own campaign.
 *
 * Scoped on `seller` in the QUERY, so a competitor's campaign is not found
 * rather than found-and-refused. 404, never 403 — a 403 confirms the id exists,
 * and knowing that a competitor is running a campaign at all is worth
 * something.
 */
export async function getForSeller(campaignId, sellerId) {
  if (!sellerId || !mongoose.isValidObjectId(campaignId)) throw ApiError.notFound('Campaign not found');
  const campaign = await SponsoredCampaign.findOne({ _id: campaignId, seller: sellerId });
  if (!campaign) throw ApiError.notFound('Campaign not found');
  return campaign;
}

/**
 * The campaign a pause, resume or end applies to (Security Fix 4).
 *
 * A seller acts on their own campaign, found scoped to them. Only the platform
 * — an administrator, or the system's own budget and schedule sweeps — reads a
 * campaign by id alone. A SELLER call with no seller id used to fall through to
 * that unscoped read; now it is not found.
 */
async function campaignFor(campaignId, { sellerId, byType }) {
  if (sellerId) return getForSeller(campaignId, sellerId);
  if (byType === 'ADMIN' || byType === 'SYSTEM') return loadById(campaignId);
  throw ApiError.notFound('Campaign not found');
}

/** Administrative load. Never reachable from a vendor-facing route. */
export async function loadById(campaignId) {
  if (!mongoose.isValidObjectId(campaignId)) throw ApiError.notFound('Campaign not found');
  const campaign = await SponsoredCampaign.findById(campaignId);
  if (!campaign) throw ApiError.notFound('Campaign not found');
  return campaign;
}

export async function listForSeller(sellerId, { page = 1, limit = 20, status } = {}) {
  const filter = { seller: sellerId };
  if (status) filter.status = status;
  return paginate(filter, { page, limit });
}

export async function listForAdmin({ page = 1, limit = 20, status, sellerId } = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (sellerId && mongoose.isValidObjectId(sellerId)) filter.seller = sellerId;
  return paginate(filter, { page, limit });
}

async function paginate(filter, { page, limit }) {
  const [items, total] = await Promise.all([
    SponsoredCampaign.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    SponsoredCampaign.countDocuments(filter),
  ]);
  return { items, total, page, limit };
}

/* ========================================================================== *
 * I20 — reporting
 * ========================================================================== */

/**
 * One campaign's performance.
 *
 * The counters on the campaign are maintained by the same atomic update that
 * charges, so they cannot drift from the spend. The event breakdown is read
 * from `AdEvent`, which is the record — if the two ever disagreed, the events
 * would be right.
 *
 * CTR is DERIVED here in integer basis points and never stored. A stored ratio
 * is a number that can disagree with its own inputs.
 */
export async function reportFor(campaign) {
  const [breakdown] = await AdEvent.aggregate([
    { $match: { campaign: new mongoose.Types.ObjectId(String(campaign._id)) } },
    {
      $group: {
        _id: null,
        impressions: { $sum: { $cond: [{ $eq: ['$type', 'IMPRESSION'] }, 1, 0] } },
        clicks: { $sum: { $cond: [{ $eq: ['$type', 'CLICK'] }, 1, 0] } },
        chargedEvents: { $sum: { $cond: ['$charged', 1, 0] } },
        totalCharged: { $sum: '$charge' },
      },
    },
  ]);

  const impressions = breakdown?.impressions ?? 0;
  const clicks = breakdown?.clicks ?? 0;

  return {
    campaignId: campaign._id.toString(),
    status: campaign.status,
    budget: campaign.budget,
    spend: campaign.spend,
    remainingBudget: campaign.remainingBudget,
    bidAmount: campaign.bidAmount,
    pricingModel: campaign.pricingModel,
    impressions,
    clicks,
    chargedEvents: breakdown?.chargedEvents ?? 0,
    // Cross-check: the events say this much was charged. It must equal `spend`.
    totalChargedFromEvents: breakdown?.totalCharged ?? 0,
    // Integer basis points. 250 = 2.5%.
    ctrBasisPoints: impressions === 0 ? 0 : Math.round((clicks * 10_000) / impressions),
    startAt: campaign.startAt,
    endAt: campaign.endAt,
    isServable: campaign.isServable(),
  };
}

export const sponsorshipService = Object.freeze({
  campaignStateMachine,
  checkEligibility,
  createCampaign,
  updateCampaign,
  submitCampaign,
  approveCampaign,
  rejectCampaign,
  reopenDraft,
  pauseCampaign,
  resumeCampaign,
  endCampaign,
  expireElapsed,
  activateDue,
  getForSeller,
  loadById,
  listForSeller,
  listForAdmin,
  reportFor,
});

export default sponsorshipService;
