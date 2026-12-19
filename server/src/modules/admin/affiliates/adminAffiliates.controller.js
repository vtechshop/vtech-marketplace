import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import affiliateService from '../../../services/affiliate.service.js';
import Commission from '../../../models/Commission.js';

/**
 * Administrative affiliate management. Person 2.
 *
 * WHAT AN ADMINISTRATOR CAN DO HERE
 * ---------------------------------
 * Approve, reject, suspend and close accounts, and set the commission rate and
 * eligible channels. All of it audited.
 *
 * WHAT THEY CANNOT DO HERE
 * ------------------------
 * Set a commission AMOUNT, mark a commission paid, or reverse one by hand.
 * Amounts are computed from orders that already happened; payment is Phase K.
 * An endpoint that let an administrator type a figure into somebody's balance
 * would make the audit trail decorative.
 *
 * Suspension deliberately does not void commissions already earned — see the
 * note on `affiliateService.suspend`. Whether past earnings survive a
 * suspension is a commercial decision with legal consequences, and quietly
 * making it in code would take it away from whoever is entitled to make it.
 */

export const listAffiliates = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await affiliateService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    items: items.map((profile) => profile.toAdminJSON()),
    page,
    limit,
    total,
    message: 'Affiliates fetched',
  });
});

export const getAffiliate = asyncHandler(async (req, res) => {
  const profile = await affiliateService.loadById(req.validated.params.affiliateId);

  // Recomputed from the commission rows, so an administrator looking at a
  // disputed balance sees the derived truth rather than a stale cache.
  const stats = await affiliateService.recomputeStats(profile._id);

  return sendSuccess(res, {
    message: 'Affiliate fetched',
    data: { affiliate: { ...profile.toAdminJSON(), stats } },
  });
});

/**
 * The one decision endpoint.
 *
 * A single route with a `decision` rather than four verbs, because every one of
 * them is the same act — an administrator changing an account's standing — and
 * they must all be audited identically. The service asserts the transition, so
 * an invalid decision for the current status is refused by the state machine
 * rather than by a chain of ifs here.
 */
export const reviewAffiliate = asyncHandler(async (req, res) => {
  const { affiliateId } = req.validated.params;
  const { decision, reason } = req.validated.body;
  const context = { actorId: req.auth.userId, note: reason, reason, req };

  let profile;
  switch (decision) {
    case 'ACTIVATE':
      profile = await affiliateService.activate(affiliateId, context);
      break;
    case 'SUSPEND':
      profile = await affiliateService.suspend(affiliateId, context);
      break;
    case 'REJECT':
      // Its own transition, audit action and email; never logged as a suspension.
      profile = await affiliateService.reject(affiliateId, context);
      break;
    default:
      profile = await affiliateService.close(affiliateId, context);
  }

  const PAST = { ACTIVATE: 'activated', SUSPEND: 'suspended', REJECT: 'rejected', CLOSE: 'closed' };
  return sendSuccess(res, {
    message: `Affiliate ${PAST[decision]}`,
    data: { affiliate: profile.toAdminJSON() },
  });
});

/** Commission rate, channel eligibility and attribution window. Audited. */
export const configureAffiliate = asyncHandler(async (req, res) => {
  const profile = await affiliateService.configure(
    req.validated.params.affiliateId,
    req.validated.body,
    { actorId: req.auth.userId, req },
  );

  return sendSuccess(res, {
    message: 'Affiliate configuration updated',
    data: { affiliate: profile.toAdminJSON() },
  });
});

/** One affiliate's commissions, for reviewing a balance or a complaint. */
export const listCommissions = asyncHandler(async (req, res) => {
  const { page, limit, status } = req.validated.query;
  const filter = { affiliate: req.validated.params.affiliateId };
  if (status) filter.status = status;

  const [items, total] = await Promise.all([
    Commission.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Commission.countDocuments(filter),
  ]);

  return sendPaginated(res, {
    items: items.map((commission) => commission.toAdminJSON()),
    page,
    limit,
    total,
    message: 'Commissions fetched',
  });
});
