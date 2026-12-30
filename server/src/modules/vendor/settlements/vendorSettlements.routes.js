import { Router } from 'express';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { requireSellerContext } from '../../../middleware/sellerContext.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import * as controller from './vendorSettlements.controller.js';
import {
  listGatewaySettlementsSchema,
  listSettlementsSchema,
  listPayoutsSchema,
  payoutIdSchema,
  requestPayoutSchema,
  upsertPayoutProfileSchema,
  easySplitSubmitSchema,
} from '../../shared/settlement.validation.js';
import { easySplitLimiter } from '../../../middleware/rateLimiter.js';

/**
 * /api/v1/vendor/settlements and /api/v1/vendor/payouts
 *
 * `requireSellerContext` on EVERY route, without exception. It resolves the
 * seller profile from the token and refuses anything but an approved account —
 * so a pending applicant cannot reach a balance, and no route here has to think
 * about which seller it is serving.
 *
 * THREE PERMISSIONS, NOT ONE
 * --------------------------
 *   SETTLEMENT_READ_OWN   see what you have earned
 *   PAYOUT_READ_OWN       see your payouts and where they are going
 *   PAYOUT_REQUEST_OWN    ask for the money
 *
 * The split exists because they are genuinely different capabilities. A
 * finance-desk account at a large seller might reasonably read balances without
 * being able to move money; today they all resolve to the VENDOR role, and the
 * separation is what makes that distinction possible later without reopening
 * this file.
 *
 * Changing the payout DESTINATION sits behind `PAYOUT_REQUEST_OWN` rather than
 * a read permission, because repointing the bank account is the most valuable
 * write on this router — it is the account-takeover payoff.
 */

const router = Router();

/**
 * SCOPED TO THE TWO PREFIXES THIS ROUTER ACTUALLY SERVES.
 *
 * This router carries routes under two prefixes, so the parent mounts it at
 * `/` (vendor.routes.js). A bare `router.use(requireSellerContext)` therefore
 * ran for EVERY request that reached this layer — including paths this file
 * defines no route for, and including siblings mounted after it.
 *
 * `/vendor/notifications` is mounted below, deliberately with
 * `attachSellerContext` rather than `requireSellerContext`, so that a PENDING
 * or REJECTED seller can read the notification that tells them why. The
 * unscoped middleware here reached it first and answered 403, which stranded
 * exactly the sellers that design exists for — the same trap
 * `attachSellerContext` was written to close for `GET /vendor/me`.
 *
 * Naming the prefixes fixes it at the source rather than by mount ordering:
 * whatever else is mounted after this router, and in whatever order, only
 * settlement and payout paths are gated here. Every route below keeps its own
 * permission check unchanged; nothing about who may reach a settlement or a
 * payout has moved.
 */
router.use(['/settlements', '/payouts'], requireSellerContext);

/* -------------------------------------------------------------------------- *
 * Settlement — read only. There is no seller write against the ledger.
 * -------------------------------------------------------------------------- */

router.get('/settlements/balance', authorize(PERMISSIONS.SETTLEMENT_READ_OWN), controller.getBalance);

router.get(
  '/settlements',
  authorize(PERMISSIONS.SETTLEMENT_READ_OWN),
  validate({ query: listSettlementsSchema }),
  controller.listSettlements,
);

/*
 * Sales Cashfree Easy Split settled straight to the seller's bank account.
 * Kept apart from the ledger statement above: none of it is in the payout
 * balance (models/GatewaySettlement.js).
 */
router.get(
  '/settlements/gateway',
  authorize(PERMISSIONS.SETTLEMENT_READ_OWN),
  validate({ query: listGatewaySettlementsSchema }),
  controller.listGatewaySettlements,
);

// `history` as an alias of the statement, because that is what the seller-facing
// language calls it and a second name costs nothing.
router.get(
  '/settlements/history',
  authorize(PERMISSIONS.SETTLEMENT_READ_OWN),
  validate({ query: listSettlementsSchema }),
  controller.listSettlements,
);

/* -------------------------------------------------------------------------- *
 * Payout destination
 *
 * Declared BEFORE `/payouts/:payoutId`, or Express would match `destination`
 * as a payout id and answer 404 for a route that exists.
 * -------------------------------------------------------------------------- */

router
  .route('/payouts/destination')
  .get(authorize(PERMISSIONS.PAYOUT_READ_OWN), controller.getDestination)
  .put(
    authorize(PERMISSIONS.PAYOUT_REQUEST_OWN),
    validate({ body: upsertPayoutProfileSchema }),
    controller.setDestination,
  );

/*
 * Cashfree Easy Split vendor onboarding. Declared before `/payouts/:payoutId`
 * so "easy-split" is never read as a payout id. Approved sellers only
 * (requireSellerContext above).
 */
router
  .route('/payouts/easy-split')
  .get(authorize(PERMISSIONS.PAYOUT_READ_OWN), controller.getEasySplit)
  .post(
    authorize(PERMISSIONS.PAYOUT_REQUEST_OWN),
    easySplitLimiter,
    validate({ body: easySplitSubmitSchema }),
    controller.submitEasySplit,
  );

router.post(
  '/payouts/easy-split/refresh',
  authorize(PERMISSIONS.PAYOUT_REQUEST_OWN),
  easySplitLimiter,
  controller.refreshEasySplit,
);

/* -------------------------------------------------------------------------- *
 * Payouts
 * -------------------------------------------------------------------------- */

router
  .route('/payouts')
  .get(
    authorize(PERMISSIONS.PAYOUT_READ_OWN),
    validate({ query: listPayoutsSchema }),
    controller.listPayouts,
  )
  .post(
    authorize(PERMISSIONS.PAYOUT_REQUEST_OWN),
    validate({ body: requestPayoutSchema }),
    controller.requestPayout,
  );

router.get(
  '/payouts/:payoutId',
  authorize(PERMISSIONS.PAYOUT_READ_OWN),
  validate({ params: payoutIdSchema }),
  controller.getPayout,
);

/**
 * THERE IS NO PATCH, PUT OR DELETE ON A PAYOUT HERE.
 *
 * A seller cannot mark their own payout PAID, cannot change its amount, cannot
 * retry it and cannot cancel it. Retry and cancel are operator actions with
 * real money on the other side of getting them wrong, and they live under
 * /admin behind PAYOUT_MANAGE.
 */

export default router;
