import { Router } from 'express';
import { optionalAuthenticate } from '../../middleware/authenticate.js';
import { searchLimiter } from '../../middleware/rateLimiter.js';
import { validate } from '../../middleware/validate.js';
import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/ApiResponse.js';
import spaceServingService from '../../services/spaceServing.service.js';
import { categoryIdParamSchema } from './spaces.validation.js';

/**
 * /api/v1/spaces — the public face of the fixed-placement system.
 *
 * PUBLIC, because a shopper browses before signing in — the same reasoning as
 * the catalogue. `optionalAuthenticate` attaches a user when a token happens to
 * be present and never rejects. Nothing here reads the user: a monthly
 * placement was sold to run for everyone, not targeted at whoever is looking,
 * and no viewer identity is recorded anywhere in this domain.
 *
 * WHAT THIS SURFACE DOES NOT EXPOSE
 * ---------------------------------
 * No seller, no winning amount, no bid, no booking, no period, no approval
 * history. A served entry carries the approved creative, the public product DTO
 * and `isSponsored: true`. A competitor reading this response learns nothing
 * about who bought the space or what they paid for it.
 *
 * AN EMPTY SPACE IS A NORMAL ANSWER
 * ---------------------------------
 * `sponsored: null` means the month did not sell, or what sold is no longer
 * servable. The client hides the area. It must never be filled with another
 * space's booking, which is why every entry carries the space it belongs to.
 *
 * NOTHING IS CHARGED HERE. The placement was paid for in advance, so there is
 * no event to report, no token to sign and no budget to draw down.
 */

const router = Router();

router.use(optionalAuthenticate);

/**
 * The same one-minute burst ceiling as the catalogue reads beside it. Serving a
 * placement is a space lookup, a booking lookup and a product re-check — not
 * free, and requested on every page a shopper lands on.
 */
router.get(
  '/home',
  searchLimiter,
  asyncHandler(async (_req, res) => {
    const spaces = await spaceServingService.serveHome({});

    return sendSuccess(res, {
      message: 'Sponsored placements fetched',
      data: {
        spaces,
        // Stated in the payload as well as implied by the field, so a client
        // that renders this cannot claim it did not know.
        disclosure: 'Sponsored',
      },
    });
  }),
);

router.get(
  '/category/:categoryId',
  searchLimiter,
  validate({ params: categoryIdParamSchema }),
  asyncHandler(async (req, res) => {
    const spaces = await spaceServingService.serveCategory(req.validated.params.categoryId, {});

    return sendSuccess(res, {
      message: 'Sponsored placements fetched',
      data: { spaces, disclosure: 'Sponsored' },
    });
  }),
);

export default router;
