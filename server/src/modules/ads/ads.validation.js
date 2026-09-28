import { z } from 'zod';
import { pageParam } from '../shared/pagination.validation.js';
import {
  AD_EVENT_TYPE_VALUES,
  CAMPAIGN_STATUS_VALUES,
  CAMPAIGN_TARGET,
  CAMPAIGN_TARGET_VALUES,
  CHARGEABLE_AD_PRICING_MODELS,
} from '../../constants/status.js';

/**
 * Sponsored ads request schemas.
 *
 * WHAT IS ABSENT IS THE SECURITY PROPERTY
 * ---------------------------------------
 * There is no `sellerId`, no `spend`, no `remainingBudget` and no `status` on
 * any schema below. The seller comes from `req.sellerId`, resolved by
 * `requireSellerContext` from the authenticated account; spend is only ever
 * moved by an atomic charge; and status is only ever moved by the state
 * machine. A vendor cannot set a campaign ACTIVE because there is nowhere to
 * put the word.
 *
 * MONEY IS INTEGER PAISE, AND THE SCHEMA SAYS SO
 * ----------------------------------------------
 * `budget` and `bidAmount` are `z.number().int()`. A decimal rupee amount is
 * rejected at the boundary rather than silently floored somewhere downstream,
 * where the loss would be invisible.
 *
 * THE PLACEMENT TOKEN IS ACCEPTED VERBATIM
 * ----------------------------------------
 * `placement` comes straight back from a served ad. It is attacker-controlled
 * data, and it is verified as a SIGNATURE rather than trusted as a claim — the
 * service checks the HMAC before reading a single field for meaning.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

/** Integer minor units. Never a float, never a formatted string. */
const minor = z.number().int().min(1);

export const campaignIdSchema = z.object({ campaignId: objectId });

/* -------------------------------------------------------------------------- *
 * Campaign
 * -------------------------------------------------------------------------- */

const campaignBody = {
  name: z.string().trim().min(2).max(120),
  targetType: z.enum(CAMPAIGN_TARGET_VALUES),
  productId: objectId.optional(),
  categoryId: objectId.optional(),
  budget: minor,
  bidAmount: minor,
  /**
   * SUPPORTED models, not the whole vocabulary. CPM is declared in
   * `constants/status.js` and cannot be charged for yet, so it is refused here
   * rather than accepted and served free. See CHARGEABLE_AD_PRICING_MODELS.
   */
  pricingModel: z.enum(CHARGEABLE_AD_PRICING_MODELS).optional(),
  startAt: z.coerce.date(),
  endAt: z.coerce.date(),
};

/**
 * The target must match the target TYPE.
 *
 * Checked here rather than only in the service so the error names the field a
 * vendor can actually fix, and so a request carrying both a product and a
 * category cannot leave the intent ambiguous.
 */
const targetMatchesType = (data) =>
  data.targetType === CAMPAIGN_TARGET.PRODUCT
    ? Boolean(data.productId)
    : Boolean(data.categoryId);

export const createCampaignSchema = z.object(campaignBody).refine(targetMatchesType, {
  message: 'Choose the product or the category you are advertising',
  path: ['productId'],
});

/**
 * A draft edit. Every field optional, but a supplied target type still has to
 * come with its target.
 */
export const updateCampaignSchema = z
  .object({
    name: campaignBody.name.optional(),
    targetType: campaignBody.targetType.optional(),
    productId: objectId.optional(),
    categoryId: objectId.optional(),
    budget: minor.optional(),
    bidAmount: minor.optional(),
    /**
     * Declared so that asking for an unsupported model is REFUSED rather than
     * dropped in silence. The field was absent before, which meant a request
     * asking to switch to CPM was answered 200 and simply ignored — the client
     * could not tell a no from a yes.
     *
     * `updateCampaign` does not apply it: with one supported model there is
     * nothing to switch between, and it must never quietly rewrite the pricing
     * of a campaign that is already CPM.
     */
    pricingModel: z.enum(CHARGEABLE_AD_PRICING_MODELS).optional(),
    startAt: z.coerce.date().optional(),
    endAt: z.coerce.date().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to change',
  })
  .refine((data) => (data.targetType ? targetMatchesType(data) : true), {
    message: 'Changing the target type needs the new target',
    path: ['productId'],
  });

export const pauseCampaignSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const rejectCampaignSchema = z.object({
  reason: z.string().trim().min(1).max(500),
});

export const approveCampaignSchema = z.object({
  note: z.string().trim().max(500).optional(),
});

export const listCampaignsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(CAMPAIGN_STATUS_VALUES).optional(),
});

export const listAdminCampaignsSchema = listCampaignsSchema.extend({
  sellerId: objectId.optional(),
});

/* -------------------------------------------------------------------------- *
 * Serving and events
 * -------------------------------------------------------------------------- */

export const sponsoredQuerySchema = z.object({
  categoryId: objectId.optional(),
  limit: z.coerce.number().int().min(1).max(10).optional(),
});

/**
 * An event report.
 *
 * The token is echoed back exactly as it was served. Note what the client does
 * NOT send: no campaign id of its own choosing, no event id, no charge. All
 * three come out of the verified token, which is what stops a visitor
 * reporting clicks against a competitor's campaign.
 */
export const adEventSchema = z.object({
  type: z.enum(AD_EVENT_TYPE_VALUES),
  placement: z.object({
    campaignId: objectId,
    productId: objectId,
    placementId: z.string().trim().min(8).max(64),
    expiresAt: z.number().int().positive(),
    signature: z.string().trim().length(64),
    slot: z.union([z.number().int(), z.string().trim().max(8), z.null()]).optional(),
  }),
});
