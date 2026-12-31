import crypto from 'node:crypto';
import mongoose from 'mongoose';
import SponsoredCampaign from '../models/SponsoredCampaign.js';
import AdEvent from '../models/AdEvent.js';
import Product from '../models/Product.js';
import SellerProfile from '../models/SellerProfile.js';
import ApiError from '../utils/ApiError.js';
import env from '../config/env.js';
import logger from '../config/logger.js';
import productService from './product.service.js';
import sellerVisibilityService from './sellerVisibility.service.js';
import searchService from './search.service.js';
import sponsorshipService from './sponsorship.service.js';
import settlementService from './settlement.service.js';
import { isFeatureEnabled } from './featureSwitches.service.js';
import { FEATURES } from '../constants/featureSwitches.js';
import {
  AD_EVENT_TYPE,
  AD_PRICING_MODEL,
  isChargeablePricingModel,
  CAMPAIGN_END_REASON,
  CAMPAIGN_STATUS,
  CAMPAIGN_TARGET,
  CHANNELS,
  SELLER_STATUS,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  AD SERVING — selection, signed placements, and atomic spend.
 * ==========================================================================
 *
 * -------------------------------------------------------------------------
 * THE PLACEMENT TOKEN, AND WHY IT EXISTS
 * -------------------------------------------------------------------------
 * The obvious design is `POST /ads/click { campaignId }`. That is a button on
 * a public page that lets any visitor spend a competitor's advertising budget,
 * as fast as they can send requests. It is not a subtle flaw; it is the whole
 * attack.
 *
 * So every served ad carries a TOKEN: an HMAC over
 * `campaignId|productId|placementId|expiry`, signed with a server secret. To
 * report an event you return the token. The server verifies the signature,
 * checks the expiry, and derives the event id from the placement id inside it.
 *
 * Three consequences, all of them the point:
 *   - you cannot report an event for a placement you were never served
 *   - you cannot choose the event id, so you cannot forge a fresh one to
 *     bypass the replay guard
 *   - a captured token expires, so it is not a standing licence to spend
 *
 * -------------------------------------------------------------------------
 * SPEND IS ATOMIC, EXACTLY AS INVENTORY IS
 * -------------------------------------------------------------------------
 *      updateOne({ _id, status: ACTIVE, remainingBudget: { $gte: charge } },
 *                { $inc: { spend: +charge, remainingBudget: -charge } })
 *
 * One conditional operation. `matchedCount === 0` means the budget could not
 * cover it — somebody else's click got there first. There is no read, no
 * arithmetic in application code, and no window between deciding and writing.
 *
 * This is the same guard `inventory.service.js` uses on `available`, and for
 * the same reason: ten concurrent clicks against a budget that can pay for
 * three must charge exactly three times.
 *
 * -------------------------------------------------------------------------
 * ORGANIC RESULTS ARE NEVER TOUCHED
 * -------------------------------------------------------------------------
 * `selectForListing` returns sponsored results in their own array. It does not
 * reorder, reweight or filter the organic listing, and the catalogue service is
 * unchanged. A sponsored placement that quietly demoted an organic result would
 * be the thing I11 forbids, and it would be invisible in review.
 */

/* ========================================================================== *
 * Placement tokens
 * ========================================================================== */

let cachedSecret = null;

/**
 * The signing secret.
 *
 * Production must supply one. Development generates a random per-process value
 * rather than falling back to a constant, because a hard-coded default is a
 * credential that eventually ships — and this one authorises spending.
 */
function placementSecret() {
  if (cachedSecret) return cachedSecret;

  if (env.ADS_PLACEMENT_SECRET) {
    cachedSecret = env.ADS_PLACEMENT_SECRET;
    return cachedSecret;
  }

  if (env.isProduction) {
    throw ApiError.internal('ADS_PLACEMENT_SECRET is required in production');
  }

  cachedSecret = crypto.randomBytes(32).toString('hex');
  logger.warn(
    'ADS_PLACEMENT_SECRET is not set; an ephemeral one was generated for this process only',
  );
  return cachedSecret;
}

/** Reset between tests that deliberately change the configured secret. */
export function __resetPlacementSecret() {
  cachedSecret = null;
}

function hmac(message) {
  return crypto.createHmac('sha256', placementSecret()).update(message).digest('hex');
}

/**
 * Constant-time comparison.
 *
 * `a === b` on a signature leaks how many leading bytes were right through
 * timing. Lengths are compared first because `timingSafeEqual` throws on a
 * mismatch, and a length difference is public anyway.
 */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

/** The exact bytes that get signed. Order is fixed; do not reorder. */
function canonical({ campaignId, productId, placementId, expiresAt }) {
  return [campaignId, productId, placementId, String(expiresAt)].join('|');
}

/**
 * Mint a token for one served placement.
 *
 * `placementId` is random per impression, which is what makes the derived event
 * id unguessable and unique — two servings of the same ad on the same page get
 * different tokens and therefore charge separately, as they should.
 */
export function signPlacement({ campaignId, productId, slot }) {
  const placementId = crypto.randomBytes(12).toString('hex');
  const expiresAt = Date.now() + env.ADS_PLACEMENT_TTL_SECONDS * 1000;

  const payload = {
    campaignId: String(campaignId),
    productId: String(productId),
    placementId,
    expiresAt,
  };

  return {
    ...payload,
    slot: slot ?? null,
    signature: hmac(canonical(payload)),
  };
}

/**
 * Verify a token returned with an event report.
 *
 * Returns `{ valid, reason, payload }` rather than throwing so the caller can
 * decide how loud to be. A forged token is a 401 at the route; an expired one
 * is ordinary and gets a quiet 200.
 */
export function verifyPlacement(token = {}) {
  const { campaignId, productId, placementId, expiresAt, signature } = token;

  if (!campaignId || !productId || !placementId || !expiresAt || !signature) {
    return { valid: false, reason: 'MALFORMED' };
  }
  if (!mongoose.isValidObjectId(campaignId) || !mongoose.isValidObjectId(productId)) {
    return { valid: false, reason: 'MALFORMED' };
  }

  const expected = hmac(
    canonical({
      campaignId: String(campaignId),
      productId: String(productId),
      placementId: String(placementId),
      expiresAt: Number(expiresAt),
    }),
  );

  if (!safeEqual(String(signature), expected)) {
    return { valid: false, reason: 'SIGNATURE_MISMATCH' };
  }

  if (Number(expiresAt) < Date.now()) {
    return { valid: false, reason: 'EXPIRED' };
  }

  return { valid: true, payload: { campaignId, productId, placementId } };
}

/* ========================================================================== *
 * I10 — selection
 * ========================================================================== */

/**
 * Choose sponsored placements for a listing page.
 *
 * DETERMINISTIC. Candidates are ordered by bid (descending), then by creation
 * time (ascending) as the tie-break. The same request against the same data
 * returns the same ads in the same order — no randomisation, no rotation, no
 * hidden weighting. That is a smaller product than a real ad server and a far
 * easier one to review, and it is what I6 asked for.
 *
 * ELIGIBILITY IS RE-CHECKED HERE, AGAINST LIVE DATA. A campaign approved last
 * week knows nothing about a product unpublished this morning or a seller
 * suspended an hour ago. The database query narrows by campaign state; the
 * product and seller checks below are what stop an ad for an unavailable
 * listing reaching the storefront.
 *
 * ONE CAMPAIGN PER PRODUCT, and at most one placement per seller — otherwise a
 * single well-funded advertiser fills every slot and the page stops being a
 * catalogue.
 *
 * @returns {Promise<Array>} sponsored entries, each carrying a signed placement
 */
export async function selectForListing({ categoryId, limit = env.ADS_MAX_SLOTS } = {}) {
  const slots = Math.max(0, Math.min(limit, env.ADS_MAX_SLOTS));
  if (slots === 0) return [];

  // SaaS S2. Sponsor Ads switched off: nothing is served. Campaigns, budgets
  // and history are untouched, and serving resumes when it is switched on.
  if (!(await isFeatureEnabled(FEATURES.SPONSOR_ADS))) return [];

  const now = new Date();

  // Campaign-level narrowing. APPROVED is included because a campaign whose
  // start has passed is servable whether or not the activation sweep has run —
  // waiting for housekeeping would mean not serving a campaign somebody paid for.
  const filter = {
    status: { $in: [CAMPAIGN_STATUS.ACTIVE, CAMPAIGN_STATUS.APPROVED] },
    channel: CHANNELS.B2C,
    startAt: { $lte: now },
    endAt: { $gt: now },
    remainingBudget: { $gt: 0 },
  };

  /**
   * The categories a product may be in to count as "on this page".
   *
   * Null on the surfaces that have no category at all — discover, and an
   * unfiltered search — where every campaign is in scope and nothing is
   * constrained.
   *
   * THE SAME SCOPE THE ORGANIC CATALOGUE USES. `resolveCategoryScope` reads the
   * materialised path the Category model already maintains and returns the
   * category plus its descendants, which is exactly what `searchProducts` feeds
   * into `category: { $in: ids }`. Reimplementing the hierarchy here would be a
   * second answer to the same question, free to drift from the listing it sits
   * beside.
   *
   * A category that does not exist or is inactive resolves to nothing, so the
   * page serves no sponsored products — the same answer the organic side gives.
   */
  let categoryScopeIds = null;

  if (categoryId && mongoose.isValidObjectId(categoryId)) {
    const scope = await searchService.resolveCategoryScope(categoryId);
    categoryScopeIds = scope?.ids ?? [categoryId];

    // A category page shows campaigns targeting that category, and product
    // campaigns whose product is in it. The second half cannot be expressed
    // here — a PRODUCT campaign stores no category — so it is enforced on the
    // product query below, which is what makes this `$or` safe.
    filter.$or = [
      { targetType: CAMPAIGN_TARGET.CATEGORY, category: categoryId },
      { targetType: CAMPAIGN_TARGET.PRODUCT },
    ];
  }

  // Fetch more than needed: some will be filtered out by live eligibility, and
  // a second query to top up would be a second round trip for a page that
  // renders in one.
  const candidates = await SponsoredCampaign.find(filter)
    .sort({ bidAmount: -1, createdAt: 1 })
    .limit(slots * 8);

  if (candidates.length === 0) return [];

  // --- Resolve targets, then verify them against LIVE data ------------------

  const productIds = candidates
    .filter((campaign) => campaign.targetType === CAMPAIGN_TARGET.PRODUCT && campaign.product)
    .map((campaign) => campaign.product);

  const categoryCampaigns = candidates.filter(
    (campaign) => campaign.targetType === CAMPAIGN_TARGET.CATEGORY,
  );

  // The visibility filter is the SAME one the organic catalogue uses. A
  // sponsored placement cannot show a product an organic query would hide.
  const visibility = productService.buildVisibilityFilter({ channel: CHANNELS.B2C });

  const [directProducts, categoryProducts, sellers] = await Promise.all([
    /**
     * CONSTRAINED BY THE PAGE'S CATEGORY, and that is the B2 fix.
     *
     * Without this clause the campaign `$or` above admitted EVERY product
     * campaign on a category page, and nothing downstream ever compared the
     * product's category to the one being browsed — so an ad for a listing in
     * Toys served on the Tools page. The advertiser paid per click for traffic
     * from a page their product has nothing to do with.
     *
     * Constraining the query rather than filtering afterwards keeps it one
     * indexed round trip, and leaves every other check — visibility, seller
     * approval, channel, budget, bid order — exactly where it was.
     */
    productIds.length > 0
      ? Product.find({
          ...visibility,
          _id: { $in: productIds },
          ...(categoryScopeIds && { category: { $in: categoryScopeIds } }),
        })
      : [],
    categoryCampaigns.length > 0
      ? Product.find({
          ...visibility,
          $or: categoryCampaigns.map((campaign) => ({
            seller: campaign.seller,
            category: campaign.category,
          })),
        }).sort({ createdAt: -1 })
      : [],
    SellerProfile.find({
      _id: { $in: candidates.map((campaign) => campaign.seller) },
      status: SELLER_STATUS.APPROVED,
    }).select('_id'),
  ]);

  // Minus sellers whose annual platform fee has lapsed past grace: they sell
  // nothing new, so they are not advertised. (Empty while the switch is off.)
  const hiddenSellers = new Set((await sellerVisibilityService.feeLapsedSellerIds()).map(String));
  const approvedSellers = new Set(
    sellers.map((seller) => seller._id.toString()).filter((id) => !hiddenSellers.has(id)),
  );
  const productById = new Map(directProducts.map((product) => [product._id.toString(), product]));

  const selected = [];
  const usedProducts = new Set();
  const usedSellers = new Set();

  for (const campaign of candidates) {
    if (selected.length >= slots) break;

    // SELLER must be approved right now — not when the campaign was approved.
    if (!approvedSellers.has(campaign.seller.toString())) continue;

    // Re-check the clock and the budget on the document itself, so a campaign
    // that changed between the query and here cannot slip through.
    if (!campaign.isServable(now) && campaign.status !== CAMPAIGN_STATUS.APPROVED) continue;
    if (campaign.remainingBudget < campaign.bidAmount) continue;

    /**
     * And that we can bill for it at all.
     *
     * Creation refuses an unchargeable pricing model now, but a campaign stored
     * before that guard existed would otherwise keep serving for nothing —
     * `chargeFor` returns 0, the budget never falls, and the exhaustion check
     * that ends a campaign never fires. Declining to serve is the same
     * judgement the budget check above makes: never run an ad that can never be
     * charged for.
     */
    if (!isChargeablePricingModel(campaign.pricingModel)) continue;

    let product = null;

    if (campaign.targetType === CAMPAIGN_TARGET.PRODUCT) {
      product = productById.get(campaign.product?.toString());
    } else {
      // A category campaign shows the seller's newest eligible product in it.
      product = categoryProducts.find(
        (candidate) =>
          candidate.seller.toString() === campaign.seller.toString() &&
          candidate.category?.toString() === campaign.category?.toString() &&
          !usedProducts.has(candidate._id.toString()),
      );
    }

    // The product was unpublished, suspended, or moved out of the channel. The
    // campaign simply does not serve; nothing is charged and nothing is logged
    // as an error, because this is an ordinary state of affairs.
    if (!product) continue;

    const productKey = product._id.toString();
    const sellerKey = campaign.seller.toString();
    if (usedProducts.has(productKey) || usedSellers.has(sellerKey)) continue;

    usedProducts.add(productKey);
    usedSellers.add(sellerKey);

    selected.push({
      // The PUBLIC product DTO, channel-scoped. B2B configuration is stripped
      // by `toContractShape`, so a sponsored card cannot leak a wholesale price.
      product: productService.toContractShape(product, { channel: CHANNELS.B2C }),
      isSponsored: true,
      placement: signPlacement({
        campaignId: campaign._id,
        productId: product._id,
        slot: selected.length + 1,
      }),
    });
  }

  return selected;
}

/* ========================================================================== *
 * I12, I13, I14 — events and spend
 * ========================================================================== */

/** What this event costs under the campaign's pricing model. */
function chargeFor(campaign, type) {
  // Anything we cannot price is worth nothing here, and `selectForListing`
  // declines to serve it so this branch is never the reason an ad runs free.
  if (!isChargeablePricingModel(campaign.pricingModel)) return 0;

  if (campaign.pricingModel === AD_PRICING_MODEL.CPC) {
    return type === AD_EVENT_TYPE.CLICK ? campaign.bidAmount : 0;
  }
  // CPM is declared in the vocabulary but not chargeable yet: charging per
  // thousand impressions needs an accumulator this phase does not build, and
  // charging per impression instead would silently cost advertisers a thousand
  // times what they agreed.
  return 0;
}

/**
 * Record an impression or a click, and charge for it if it costs anything.
 *
 * ORDER OF OPERATIONS, and none of it is negotiable:
 *
 *   1. verify the signed placement        — is this a real serving?
 *   2. INSERT the AdEvent                 — is this the first report of it?
 *   3. charge atomically                  — can the budget cover it?
 *   4. end the campaign if money ran out
 *
 * Step 2 before step 3 is what makes a replay free: the unique index decides
 * which of two concurrent copies proceeds, and the loser never reaches the
 * charge. Step 3 is a single conditional update, so ten concurrent clicks
 * against a budget for three charge exactly three times.
 *
 * A click that arrives after the money ran out is RECORDED at zero rather than
 * rejected. The advertiser did get the click; they simply did not pay for it,
 * and the record of that is worth keeping.
 */
export async function recordEvent({ token, type, req } = {}) {
  if (!Object.values(AD_EVENT_TYPE).includes(type)) {
    throw ApiError.badRequest('Unknown ad event type');
  }

  // --- 1. Is this a real placement we served? ------------------------------
  const verified = verifyPlacement(token);

  if (!verified.valid) {
    if (verified.reason === 'EXPIRED') {
      // Ordinary: a page left open past the TTL. Not an attack, not an error.
      return { recorded: false, reason: 'EXPIRED' };
    }
    // A forged or malformed token IS an attack, and gets a hard answer with no
    // detail about which part was wrong.
    throw ApiError.unauthorized('Invalid ad placement');
  }

  const { campaignId, productId, placementId } = verified.payload;
  const eventId = `${placementId}:${type}`;

  const campaign = await SponsoredCampaign.findById(campaignId);
  if (!campaign) return { recorded: false, reason: 'CAMPAIGN_NOT_FOUND' };

  // The token proves we served this pairing, but the campaign may have been
  // paused, ended or run dry since. The signature authorises the report; it
  // does not authorise the spend.
  const servable = campaign.isServable() || campaign.status === CAMPAIGN_STATUS.APPROVED;
  const charge = servable ? chargeFor(campaign, type) : 0;

  // --- 2. First report of this placement? ----------------------------------
  let event;
  try {
    event = await AdEvent.create({
      campaign: campaign._id,
      product: productId,
      seller: campaign.seller,
      type,
      eventId,
      charge: 0,
      charged: false,
      placement: token.slot ? String(token.slot) : null,
      at: new Date(),
    });
  } catch (error) {
    if (error?.code === 11000) {
      // A replay. The first report is the real one; this costs nothing.
      return { recorded: false, reason: 'DUPLICATE' };
    }
    throw error;
  }

  // --- 3. Charge, atomically ------------------------------------------------
  let charged = false;

  if (charge > 0) {
    const claim = await SponsoredCampaign.updateOne(
      {
        _id: campaign._id,
        status: { $in: [CAMPAIGN_STATUS.ACTIVE, CAMPAIGN_STATUS.APPROVED] },
        remainingBudget: { $gte: charge },
        endAt: { $gt: new Date() },
      },
      {
        $inc: {
          spend: charge,
          remainingBudget: -charge,
          'stats.clicks': type === AD_EVENT_TYPE.CLICK ? 1 : 0,
          'stats.impressions': type === AD_EVENT_TYPE.IMPRESSION ? 1 : 0,
        },
      },
    );

    charged = claim.matchedCount > 0;

    if (charged) {
      /**
       * THE CHARGE BECOMES MONEY THE SELLER OWES, before it is called charged.
       *
       * Advertising is postpaid: the budget above is a counter, not cash, so
       * until this the spend was recorded and never collectible. The debit goes
       * to the canonical ledger, keyed on this event's own identity, and only
       * once it exists is the event marked charged.
       *
       * IF THE LEDGER REFUSES, THE CHARGE IS GIVEN BACK. Leaving the budget
       * decremented with no debit behind it would be the one state worse than
       * not charging at all: the seller's money spent and the platform unable
       * to collect, with nothing to say so. The `$inc` is reversed, the event
       * stays `charged: false`, and the caller is told plainly.
       */
      try {
        await settlementService.recordAdSpend({
          sellerId: campaign.seller,
          campaignId: campaign._id,
          adEventId: event._id,
          eventId,
          amount: charge,
          req,
        });
      } catch (error) {
        await SponsoredCampaign.updateOne(
          { _id: campaign._id },
          { $inc: { spend: -charge, remainingBudget: charge } },
        ).catch((rollbackError) => {
          // Now the counters and the ledger disagree and only a human can say
          // which is right. Said loudly rather than swallowed.
          logger.error('Ad charge rollback failed; campaign spend is overstated', {
            campaignId: campaign._id.toString(),
            eventId,
            charge,
            message: rollbackError.message,
          });
        });

        logger.error('Ad charge could not be booked to the ledger; charge reversed', {
          campaignId: campaign._id.toString(),
          eventId,
          charge,
          message: error.message,
        });

        return {
          recorded: true,
          charged: false,
          charge: 0,
          reason: 'BILLING_FAILED',
          eventId,
          campaignId: campaign._id.toString(),
        };
      }

      await AdEvent.updateOne({ _id: event._id }, { $set: { charge, charged: true } });
    }
  } else {
    // Free events still move the counter, in the same shape.
    await SponsoredCampaign.updateOne(
      { _id: campaign._id },
      {
        $inc: {
          'stats.clicks': type === AD_EVENT_TYPE.CLICK ? 1 : 0,
          'stats.impressions': type === AD_EVENT_TYPE.IMPRESSION ? 1 : 0,
        },
      },
    );
  }

  // --- 4. Out of money? End it. --------------------------------------------
  if (charged) {
    const fresh = await SponsoredCampaign.findById(campaign._id).select(
      'remainingBudget bidAmount status',
    );

    // Ended when what is left cannot pay for one more event — leaving a
    // campaign ACTIVE with less than a bid in it would mean serving an ad that
    // can never be charged for.
    if (fresh && fresh.remainingBudget < fresh.bidAmount) {
      await sponsorshipService
        .endCampaign(campaign._id, {
          byType: 'SYSTEM',
          reason: CAMPAIGN_END_REASON.BUDGET_EXHAUSTED,
          req,
        })
        .catch(() => {});
    }
  }

  return {
    recorded: true,
    charged,
    charge: charged ? charge : 0,
    eventId,
    campaignId: campaign._id.toString(),
  };
}

export const adServingService = Object.freeze({
  selectForListing,
  recordEvent,
  signPlacement,
  verifyPlacement,
});

export default adServingService;
