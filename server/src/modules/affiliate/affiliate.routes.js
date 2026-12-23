import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { refuseRoleConflict } from '../../middleware/accountType.js';
import { validate } from '../../middleware/validate.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import * as controller from './affiliate.controller.js';
import asyncHandler from '../../utils/asyncHandler.js';
import ApiError from '../../utils/ApiError.js';
import affiliateService from '../../services/affiliate.service.js';
import { AFFILIATE_STATUS } from '../../constants/status.js';
import * as payoutsController from './payouts/affiliatePayouts.controller.js';
import {
  updateAffiliateSchema,
  attributeSchema,
  listReferralsSchema,
  listCommissionsSchema,
  commissionIdSchema,
} from './affiliate.validation.js';
import {
  listPayoutsSchema,
  payoutIdSchema,
  requestPayoutSchema,
  upsertPayoutProfileSchema,
} from '../shared/settlement.validation.js';
import { createNotificationRouter } from '../shared/notification.controller.js';
import { RECIPIENT_TYPE } from '../../constants/notifications.js';

/**
 * /api/v1/affiliate — the affiliate's own surface. Person 2.
 *
 * PERMISSIONS, NOT ROLE NAMES
 * ---------------------------
 * `AFFILIATE_DASHBOARD_READ` guards reading; `AFFILIATE_PROFILE_MANAGE` guards
 * changing the profile; `COMMISSION_READ_OWN` guards the money. Nothing checks
 * `roles.includes('AFFILIATE')` — an account can hold several roles, and an
 * affiliate who also sells must not reach seller endpoints from here or these
 * endpoints from there.
 *
 * NOBODY JOINS FROM HERE
 * ----------------------
 * An affiliate account is created only on the Create Account page
 * (`POST /auth/register` with an `affiliateApplication`), which opens a
 * PENDING application without the affiliate role. `POST /register` survives
 * only to refuse, with directions, so an old app version gets an answer it can
 * show rather than a bare 404.
 *
 * READ-ONLY WHEN SUSPENDED
 * ------------------------
 * A suspended affiliate keeps the role, so their earnings, referrals and
 * payout history stay readable. `requireActiveAffiliate` closes every route
 * that CHANGES something (profile, payout destination, payout request) to
 * anything but an ACTIVE account. Earning itself (attribution, commission)
 * already requires ACTIVE in the services.
 *
 * A ROUTE THAT IS DELIBERATELY NOT BEHIND AN AFFILIATE PERMISSION:
 *
 *   POST /attribute   the caller is a CUSTOMER attaching themselves to
 *                     somebody else's referral. Requiring an affiliate
 *                     permission here would mean only affiliates could be
 *                     referred, which is the opposite of the point.
 *
 * Both still require `authenticate`, and neither accepts an identity in its
 * body — the actor is always `req.auth.userId`.
 */

const router = Router();

/** Only an ACTIVE affiliate may change anything. See the header. */
const requireActiveAffiliate = asyncHandler(async (req, res, next) => {
  const profile = await affiliateService.findByUser(req.auth.userId);
  if (profile?.status !== AFFILIATE_STATUS.ACTIVE) {
    throw ApiError.forbidden(
      'Only an active affiliate account can do this. Your earnings and payout history remain available to view.',
    );
  }
  next();
});

router.use(authenticate);

/**
 * `refuseRoleConflict` (middleware/accountType.js) sits on every affiliate
 * WORKSPACE route below: the profile edit, dashboard, referrals, commissions
 * and payouts. A legacy account holding both VENDOR and AFFILIATE is refused
 * there until an administrator keeps one role; its commissions and balances
 * are untouched. Open to it on purpose: /register and /attribute (shopping
 * paths), GET /me (the apps read the affiliate status from it to show the
 * "needs review" notice) and the notification inbox.
 */

/* --- Joining, and being referred ------------------------------------------ */

router.post('/register', (req, res, next) =>
  next(
    ApiError.forbidden(
      'Affiliate accounts are created on the Create Account page. Sign up there and choose Affiliate.',
    ),
  ),
);

router.post(
  '/attribute',
  validate({ body: attributeSchema }),
  controller.attribute,
);

/* --- The affiliate's own account ------------------------------------------ */

/**
 * `GET /me` answers for a non-affiliate too, with `isRegistered: false`, so the
 * frontend can decide between "join the programme" and "your dashboard" in one
 * call rather than treating a 404 as a state.
 */
router.get('/me', controller.getMyProfile);

router.patch(
  '/me',
  authorize(PERMISSIONS.AFFILIATE_PROFILE_MANAGE),
  refuseRoleConflict,
  requireActiveAffiliate,
  validate({ body: updateAffiliateSchema }),
  controller.updateMyProfile,
);

router.get(
  '/dashboard',
  authorize(PERMISSIONS.AFFILIATE_DASHBOARD_READ),
  refuseRoleConflict,
  controller.getDashboard,
);

router.get(
  '/referrals',
  authorize(PERMISSIONS.AFFILIATE_DASHBOARD_READ),
  refuseRoleConflict,
  validate({ query: listReferralsSchema }),
  controller.listReferrals,
);

/* --- Money. Read-only, and only ever the caller's own. -------------------- */

router.get(
  '/commissions',
  authorize(PERMISSIONS.COMMISSION_READ_OWN),
  refuseRoleConflict,
  validate({ query: listCommissionsSchema }),
  controller.listCommissions,
);

router.get(
  '/commissions/:commissionId',
  authorize(PERMISSIONS.COMMISSION_READ_OWN),
  refuseRoleConflict,
  validate({ params: commissionIdSchema }),
  controller.getCommission,
);

/* --- Payouts (Phase K) ----------------------------------------------------
 *
 * The ONE place an affiliate's commission lifecycle gains a write. Everything
 * else on this router is read-only, and this is only a request — the amount,
 * the selection of commissions and the outcome are all the server's.
 *
 * `PAYOUT_READ_OWN` and `PAYOUT_REQUEST_OWN` are separate permissions for the
 * same reason they are on the vendor router: seeing money and moving it are
 * different capabilities, even when the same role currently holds both.
 *
 * `/destination` is declared BEFORE `/:payoutId`, or Express would match the
 * word "destination" as a payout id.
 * ------------------------------------------------------------------------- */

router.get(
  '/payouts/balance',
  authorize(PERMISSIONS.PAYOUT_READ_OWN),
  refuseRoleConflict,
  payoutsController.getBalance,
);

router
  .route('/payouts/destination')
  .get(
    authorize(PERMISSIONS.PAYOUT_READ_OWN),
    refuseRoleConflict,
    payoutsController.getDestination,
  )
  .put(
    authorize(PERMISSIONS.PAYOUT_REQUEST_OWN),
    refuseRoleConflict,
    requireActiveAffiliate,
    validate({ body: upsertPayoutProfileSchema }),
    payoutsController.setDestination,
  );

router
  .route('/payouts')
  .get(
    authorize(PERMISSIONS.PAYOUT_READ_OWN),
    refuseRoleConflict,
    validate({ query: listPayoutsSchema }),
    payoutsController.listPayouts,
  )
  .post(
    authorize(PERMISSIONS.PAYOUT_REQUEST_OWN),
    refuseRoleConflict,
    requireActiveAffiliate,
    validate({ body: requestPayoutSchema }),
    payoutsController.requestPayout,
  );

// The affiliate's paid history, by the name the UI uses for it.
router.get(
  '/payouts/history',
  authorize(PERMISSIONS.PAYOUT_READ_OWN),
  refuseRoleConflict,
  validate({ query: listPayoutsSchema }),
  payoutsController.listPayouts,
);

router.get(
  '/payouts/:payoutId',
  authorize(PERMISSIONS.PAYOUT_READ_OWN),
  refuseRoleConflict,
  validate({ params: payoutIdSchema }),
  payoutsController.getPayout,
);

/**
 * Phase L. No affiliate permission guard: a rejected applicant has to be able
 * to read the notification saying so, and they hold no affiliate permission by
 * definition. Ownership is the query scope, as everywhere else.
 */
router.use('/notifications', createNotificationRouter({ recipientType: RECIPIENT_TYPE.AFFILIATE }));

export default router;
