import { Router } from 'express';
import { optionalAuthenticate } from '../../middleware/authenticate.js';
import { adEventLimiter, searchLimiter } from '../../middleware/rateLimiter.js';
import { validate } from '../../middleware/validate.js';
import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/ApiResponse.js';
import adServingService from '../../services/adServing.service.js';
import { sponsoredQuerySchema, adEventSchema } from './ads.validation.js';

/**
 * /api/v1/ads — the public sponsored surface.
 *
 * PUBLIC, because a shopper browses before signing in — the same reasoning as
 * the catalogue. `optionalAuthenticate` attaches a user when a token happens to
 * be present and never rejects. Nothing here reads the user: an ad is served on
 * the merits of the campaign, not on who is looking, and there is no viewer
 * identity recorded anywhere in this domain.
 *
 * WHAT THIS SURFACE DOES NOT EXPOSE
 * ---------------------------------
 * No budget, no spend, no bid, no targeting rule, no seller status, no campaign
 * document. A served entry carries the ordinary public product DTO,
 * `isSponsored: true`, and a signed placement token. That is the whole payload,
 * and it is why a competitor cannot read anybody's advertising strategy off the
 * storefront.
 *
 * WHY THE EVENT ROUTE IS SAFE TO LEAVE OPEN
 * -----------------------------------------
 * `POST /events` takes a SIGNED placement, not a campaign id. Without the
 * signature there is nothing to report against — which is what stops the
 * endpoint being a button that drains a competitor's budget. See the header of
 * `adServing.service.js`.
 *
 * It is separately rate limited: a report is cheap, and a flood of them is the
 * obvious way to try to brute-force a signature.
 */

const router = Router();

router.use(optionalAuthenticate);

/**
 * GET /ads/sponsored — placements for a listing page.
 *
 * Returned SEPARATELY from organic results. The catalogue endpoints are
 * untouched: nothing here reorders, reweights or filters them, so a sponsored
 * placement cannot quietly demote an organic listing. The client renders the
 * two lists and labels this one.
 */
router.get(
  '/sponsored',
  /**
   * Phase N6. The same one-minute burst ceiling as the catalogue reads.
   *
   * Serving a placement is a campaign query, a product resolution and an HMAC
   * signature per slot — not a cheap read. It is also requested on every
   * listing page, so it belongs in the same bucket as the searches beside it
   * rather than in a bucket of its own that a scraper could drain separately.
   */
  searchLimiter,
  validate({ query: sponsoredQuerySchema }),
  asyncHandler(async (req, res) => {
    const sponsored = await adServingService.selectForListing(req.validated.query);

    return sendSuccess(res, {
      message: 'Sponsored placements fetched',
      data: {
        sponsored,
        // Stated in the payload as well as implied by the field, so a client
        // that renders this list cannot claim it did not know.
        disclosure: 'Sponsored',
      },
    });
  }),
);

/**
 * POST /ads/events — report an impression or a click.
 *
 * Returns 200 for a duplicate and for an expired placement, because both are
 * ordinary: a beacon fires twice, a page sits open past the TTL. A forged
 * signature returns 401 with no detail about which part was wrong.
 */
router.post(
  '/events',
  adEventLimiter,
  validate({ body: adEventSchema }),
  asyncHandler(async (req, res) => {
    const result = await adServingService.recordEvent({
      token: req.validated.body.placement,
      type: req.validated.body.type,
      req,
    });

    return sendSuccess(res, {
      message: result.recorded ? 'Event recorded' : 'Event ignored',
      // `charged` and the reason, never the amount charged or the budget left —
      // a visitor has no business learning what an advertiser is spending.
      data: { recorded: result.recorded, reason: result.reason ?? null },
    });
  }),
);

export default router;
