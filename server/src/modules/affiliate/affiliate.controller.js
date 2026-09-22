import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess, sendCreated, sendPaginated } from '../../utils/ApiResponse.js';
import affiliateService from '../../services/affiliate.service.js';
import commissionService from '../../services/commission.service.js';
import env from '../../config/env.js';

/**
 * Affiliate HTTP layer. Person 2.
 *
 * OWNERSHIP IS STRUCTURAL
 * -----------------------
 * Not one handler below reads an affiliate id from the request. The profile is
 * resolved from `req.auth.userId` and every list and detail read is scoped with
 * the resulting `_id`, so another affiliate's referrals or commissions are not
 * found rather than found-and-refused. 404, never 403 — a 403 confirms the id
 * exists, and in a programme where affiliates compete for the same audience,
 * confirming that a commission id is real is itself worth something.
 *
 * The dashboard recomputes the roll-up before it is read. The commissions are
 * the record and `profile.stats` is a cache, so recomputing on the read that
 * displays it means a missed increment self-heals rather than showing an
 * affiliate a number that is quietly wrong.
 */

/* -------------------------------------------------------------------------- *
 * Account
 * -------------------------------------------------------------------------- */

export const register = asyncHandler(async (req, res) => {
  const profile = await affiliateService.register(req.auth.userId, req.validated.body, { req });

  return sendCreated(res, {
    message: 'Your affiliate application has been received',
    data: {
      affiliate: profile.toOwnerJSON({ referralUrl: affiliateService.referralUrlFor(profile, { req }) }),
    },
  });
});

/** The affiliate's own profile. `null` rather than 404 for a non-affiliate. */
export const getMyProfile = asyncHandler(async (req, res) => {
  const profile = await affiliateService.findByUser(req.auth.userId);

  return sendSuccess(res, {
    message: profile ? 'Affiliate profile fetched' : 'Not registered as an affiliate',
    data: {
      affiliate: profile
        ? profile.toOwnerJSON({ referralUrl: affiliateService.referralUrlFor(profile, { req }) })
        : null,
      isRegistered: Boolean(profile),
    },
  });
});

export const updateMyProfile = asyncHandler(async (req, res) => {
  const profile = await affiliateService.updateOwnProfile(req.auth.userId, req.validated.body, {
    req,
  });

  return sendSuccess(res, {
    message: 'Profile updated',
    data: {
      affiliate: profile.toOwnerJSON({ referralUrl: affiliateService.referralUrlFor(profile, { req }) }),
    },
  });
});

/* -------------------------------------------------------------------------- *
 * Dashboard
 * -------------------------------------------------------------------------- */

/**
 * Everything the affiliate's own screen needs, in one call.
 *
 * Carries no customer identity anywhere: the recent referrals are rendered
 * through `toAffiliateJSON`, which exposes a six-character opaque suffix rather
 * than a customer. An affiliate is told a referral converted and what it
 * earned; who bought is the marketplace's relationship, not theirs.
 */
export const getDashboard = asyncHandler(async (req, res) => {
  const profile = await affiliateService.getByUser(req.auth.userId);

  // The commissions are the record; stats are a cache. Recomputing on the read
  // that shows them means a missed increment cannot leave a wrong number up.
  const stats = await affiliateService.recomputeStats(profile._id);

  const [{ items: referrals }, { items: commissions }] = await Promise.all([
    affiliateService.listReferrals(profile._id, { page: 1, limit: 5 }),
    commissionService.listForAffiliate(profile._id, { page: 1, limit: 5 }),
  ]);

  return sendSuccess(res, {
    message: 'Dashboard fetched',
    data: {
      affiliate: {
        ...profile.toOwnerJSON({ referralUrl: affiliateService.referralUrlFor(profile, { req }) }),
        stats,
      },
      // The rate that will actually be applied, so the dashboard does not have
      // to know about the platform default fallback.
      effectiveRateBasisPoints:
        profile.commissionRateBasisPoints ?? env.AFFILIATE_DEFAULT_RATE_BASIS_POINTS,
      holdDays: env.AFFILIATE_HOLD_DAYS,
      attributionWindowDays:
        profile.attributionWindowDays ?? env.AFFILIATE_ATTRIBUTION_WINDOW_DAYS,
      recentReferrals: referrals.map((referral) => referral.toAffiliateJSON()),
      recentCommissions: commissions.map((commission) => commission.toAffiliateJSON()),
    },
  });
});

/* -------------------------------------------------------------------------- *
 * Referrals and commissions
 * -------------------------------------------------------------------------- */

export const listReferrals = asyncHandler(async (req, res) => {
  const profile = await affiliateService.getByUser(req.auth.userId);
  const { items, total, page, limit } = await affiliateService.listReferrals(
    profile._id,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((referral) => referral.toAffiliateJSON()),
    page,
    limit,
    total,
    message: 'Referrals fetched',
  });
});

export const listCommissions = asyncHandler(async (req, res) => {
  const profile = await affiliateService.getByUser(req.auth.userId);
  const { items, total, page, limit } = await commissionService.listForAffiliate(
    profile._id,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((commission) => commission.toAffiliateJSON()),
    page,
    limit,
    total,
    message: 'Commissions fetched',
  });
});

export const getCommission = asyncHandler(async (req, res) => {
  const profile = await affiliateService.getByUser(req.auth.userId);
  const commission = await commissionService.getForAffiliate(
    req.validated.params.commissionId,
    profile._id,
  );

  return sendSuccess(res, {
    message: 'Commission fetched',
    data: { commission: commission.toAffiliateJSON() },
  });
});

/* -------------------------------------------------------------------------- *
 * Attribution
 * -------------------------------------------------------------------------- */

/**
 * Attach the signed-in customer to a referral code.
 *
 * The customer is `req.auth.userId`. There is no field through which a caller
 * could attribute somebody else, and a caller using their own affiliate code is
 * refused by the self-referral rule.
 *
 * LAST VALID REFERRAL WINS: this replaces any existing attribution and restarts
 * the window.
 */
export const attribute = asyncHandler(async (req, res) => {
  const referral = await affiliateService.attribute(
    req.validated.body.code,
    req.auth.userId,
    { ...req.validated.body, req },
  );

  return sendSuccess(res, {
    message: 'Referral recorded',
    // Deliberately thin. A customer confirming that a referral registered has
    // no business seeing the affiliate's identity, their code's history, or
    // anything else about the programme.
    data: { attributed: true, expiresAt: referral.expiresAt },
  });
});

/* -------------------------------------------------------------------------- *
 * Public referral entry
 * -------------------------------------------------------------------------- */

/**
 * GET /api/v1/r/:code — the link an affiliate publishes.
 *
 * UNAUTHENTICATED, and deliberately almost inert. It records an anonymous click
 * against a counter and redirects. It creates no attribution, because there is
 * nobody to attribute yet — attribution binds to an authenticated account, not
 * to a cookie somebody can copy into their own checkout.
 *
 * ENUMERATION: a valid code and an invalid one produce the SAME response — a
 * redirect to the storefront. No 404, no error body, no timing difference worth
 * measuring. A probe cannot tell a real code from a made-up one, so the
 * endpoint cannot be used to harvest the code space.
 *
 * It exposes nothing: no affiliate name, no id, no commission data, no
 * customer. The only observable effect is a redirect.
 */
export const followReferral = asyncHandler(async (req, res) => {
  const profile = await affiliateService.resolveCode(req.validated.params.code);

  if (profile) {
    await affiliateService.recordClick(profile._id).catch(() => {});
  }

  // The STOREFRONT, deliberately — not the base the referral link uses.
  // This is where the visitor is being sent, not where the link lived.
  const base = env.AFFILIATE_REFERRAL_BASE_URL ?? env.CORS_ORIGINS[0] ?? '/';
  // The code travels on so the frontend can offer to attach it once the
  // visitor signs in — the attribution itself still happens server-side,
  // against an authenticated account.
  const target = profile
    ? `${base.replace(/\/$/, '')}/?ref=${encodeURIComponent(profile.referralCode)}`
    : `${base.replace(/\/$/, '')}/`;

  return res.redirect(302, target);
});
