import crypto from 'node:crypto';
import mongoose from 'mongoose';
import AffiliateProfile from '../models/AffiliateProfile.js';
import Referral from '../models/Referral.js';
import Commission from '../models/Commission.js';
import User from '../models/User.js';
import SellerProfile from '../models/SellerProfile.js';
import ApiError from '../utils/ApiError.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import env from '../config/env.js';
import { createStateMachine } from '../utils/stateMachine.js';
import { withTransaction } from '../utils/withTransaction.js';
import { addMoney } from '../utils/money.js';
import { ROLES, ACCOUNT_TYPE_MESSAGES } from '../constants/roles.js';
import {
  AFFILIATE_STATUS,
  COMMISSION_STATUS,
  REFERRAL_STATUS,
  SELLER_STATUS,
} from '../constants/status.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';

/**
 * ==========================================================================
 *  AFFILIATE CORE SERVICE — Person 2 (docs/MODULE_OWNERSHIP.md)
 * ==========================================================================
 *
 * Owns the affiliate account, the referral code and attribution. Commission
 * arithmetic lives next door in `commission.service.js`, because "who promoted
 * this sale" and "what is that worth" are different questions and mixing them
 * produced the sprawl this file avoids.
 *
 * -------------------------------------------------------------------------
 * THE ATTRIBUTION RULE: LAST VALID REFERRAL WINS
 * -------------------------------------------------------------------------
 * A customer who follows two affiliates' links is attributed to the SECOND.
 * The window restarts from that moment, and the earlier referral is marked
 * SUPERSEDED rather than deleted.
 *
 * Chosen over first-touch because it is the one rule a customer's own behaviour
 * can be reconciled against: the last link they clicked is the one they can
 * point at. Enforced by a partial unique index — at most one ACTIVE referral
 * per customer — so two concurrent clicks cannot both win.
 *
 * -------------------------------------------------------------------------
 * THE SELF-REFERRAL RULE
 * -------------------------------------------------------------------------
 * An affiliate cannot attribute or earn from an order placed by their OWN user
 * account. Checked twice on purpose: once at attribution, where the message can
 * explain itself, and again at commission time, because an account could in
 * principle become an affiliate after being attributed.
 *
 * It is deliberately narrow. Blocking a household, a shared office or a
 * business that legitimately buys through its own promoter would need identity
 * data this system does not have and should not collect, and a rule that
 * pretends to more certainty than it has is worse than a clear narrow one.
 *
 * -------------------------------------------------------------------------
 * NOTHING HERE IS TRUSTED FROM A CLIENT
 * -------------------------------------------------------------------------
 * The affiliate is resolved from a referral CODE, and the customer from
 * `req.auth.userId`. No endpoint accepts an affiliate id, a commission amount
 * or a rate. The rate is read from the profile or the platform default.
 */

/* ========================================================================== *
 * State machine
 * ========================================================================== */

export const affiliateStateMachine = createStateMachine('Affiliate', {
  [AFFILIATE_STATUS.PENDING]: [
    AFFILIATE_STATUS.ACTIVE,
    AFFILIATE_STATUS.REJECTED,
    AFFILIATE_STATUS.CLOSED,
  ],
  [AFFILIATE_STATUS.ACTIVE]: [AFFILIATE_STATUS.SUSPENDED, AFFILIATE_STATUS.CLOSED],
  [AFFILIATE_STATUS.SUSPENDED]: [AFFILIATE_STATUS.ACTIVE, AFFILIATE_STATUS.CLOSED],
  // Terminal. A rejected applicant reapplies; they are not un-rejected.
  [AFFILIATE_STATUS.REJECTED]: [],
  [AFFILIATE_STATUS.CLOSED]: [],
});

/* ========================================================================== *
 * Referral codes
 * ========================================================================== */

/**
 * A restricted alphabet: no 0/O, no 1/I/L.
 *
 * Referral codes get read aloud, printed on cards and typed from memory. A
 * character set where O and 0 are distinguishable is worth more than the eight
 * extra codes per position it costs.
 */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

function randomCode() {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

/**
 * Generate a code that is free.
 *
 * The pre-check is an optimisation, not the guarantee — the unique index on
 * `referralCode` is. A collision that slips through the check is caught by the
 * insert, and the caller retries. With 31^8 (~8.5e11) possibilities a collision
 * is vanishingly unlikely, which is exactly why relying on the check alone
 * would be a bug nobody ever sees until it costs somebody their commissions.
 */
async function generateUniqueCode({ attempts = 5 } = {}) {
  for (let i = 0; i < attempts; i += 1) {
    const code = randomCode();
    // eslint-disable-next-line no-await-in-loop
    const taken = await AffiliateProfile.exists({ referralCode: code });
    if (!taken) return code;
  }
  throw ApiError.internal('Could not generate a unique referral code');
}

/**
 * The origin this request arrived on.
 *
 * Behind Render the scheme comes from the proxy, which is why `app.js` sets
 * `trust proxy` in production; off it, this is simply the host that was asked.
 * Either way it is the one origin known to reach this server, without a new
 * environment variable to forget to set.
 */
function originOf(req) {
  const host = req?.get?.('host');
  return host ? `${req.protocol}://${host}` : null;
}

/**
 * The link an affiliate publishes.
 *
 * IT USED TO BE NULL, ALWAYS.
 * ---------------------------
 * It answered only when AFFILIATE_REFERRAL_BASE_URL was set, and nothing set
 * it — not `.env`, not the Render blueprint. So every affiliate was shown an
 * empty link and had nothing to promote, which is the whole programme.
 *
 * IT POINTS AT THE API, NOT AT THE STOREFRONT.
 * --------------------------------------------
 * `/r/:code` is a route on THIS server (`routes/v1/index.js`): it records the
 * click and then redirects the visitor to the storefront carrying `?ref=CODE`,
 * where `ReferralCapture` claims it. A link built on the frontend origin would
 * land on a page that records nothing, so the click — and the attribution, and
 * the commission — would be lost.
 *
 * That is why `followReferral` resolves its base differently and correctly: it
 * needs the REDIRECT TARGET, which genuinely is the storefront. Two different
 * questions about two different hosts, not one fact answered twice.
 *
 * With no configuration at all the link is built from the request's own origin,
 * so the programme works out of the box in every environment. Setting
 * AFFILIATE_REFERRAL_BASE_URL overrides it for the deployment that publishes on
 * a short domain proxying /r — that host serves the bare path, which is the
 * shape this variable always meant, so its behaviour is unchanged wherever it
 * was already set.
 */
export function referralUrlFor(profile, { req } = {}) {
  // Only an approved, active affiliate has a link to share: a pending,
  // suspended, rejected or closed one would hand out a link that tracks nothing.
  if (profile?.status !== AFFILIATE_STATUS.ACTIVE) return null;

  if (env.AFFILIATE_REFERRAL_BASE_URL) {
    const base = env.AFFILIATE_REFERRAL_BASE_URL.replace(/\/$/, '');
    return `${base}/r/${profile.referralCode}`;
  }

  const origin = originOf(req);
  if (!origin) return null;

  return `${origin}${env.API_PREFIX}/v1/r/${profile.referralCode}`;
}

/* ========================================================================== *
 * Registration and lifecycle
 * ========================================================================== */

function move(profile, next, { by, note } = {}) {
  affiliateStateMachine.assertTransition(profile.status, next);
  profile.status = next;
  profile.statusHistory.push({ status: next, at: new Date(), by: by ?? null, note: note ?? null });
}

/**
 * The AFFILIATE role follows the profile's standing, and nothing else.
 *
 *   PENDING    no role   an application is not an affiliate
 *   ACTIVE     role      approved: dashboard, referral link, earning
 *   SUSPENDED  role      READ-ONLY: past earnings and payouts stay visible;
 *                        nothing new is earned (attribution, commission and
 *                        payout requests all require ACTIVE, and the write
 *                        routes are closed to it in affiliate.routes.js)
 *   REJECTED   no role   never approved
 *   CLOSED     no role   ended; history is kept, never deleted
 *
 * `$addToSet` / `$pull`, so running either twice changes nothing.
 * `tokenVersion` is not bumped: `middleware/authenticate.js` re-reads the
 * roles on every request, so the change applies to the very next call.
 */
const ROLE_HOLDING = new Set([AFFILIATE_STATUS.ACTIVE, AFFILIATE_STATUS.SUSPENDED]);

/**
 * ONE ACCOUNT TYPE (docs/RBAC.md): the AFFILIATE role is never added to an
 * account that holds VENDOR. The `$ne` is in the update FILTER, so the rule
 * holds even against a seller registration racing this write.
 *
 * On a legacy account that already holds both, a status change that keeps the
 * role (ACTIVE -> SUSPENDED) simply matches nothing and leaves the role as it
 * is, and one that drops it (CLOSED, REJECTED) still pulls it — suspending and
 * closing keep working there. `strict` turns a refused grant into a 409; only
 * activation asks for it, because only activation is meant to grant the role.
 */
async function syncRole(profile, { session, strict = false } = {}) {
  if (!ROLE_HOLDING.has(profile.status)) {
    await User.updateOne(
      { _id: profile.user },
      { $pull: { roles: ROLES.AFFILIATE } },
      { session },
    );
    return;
  }

  const result = await User.updateOne(
    { _id: profile.user, roles: { $ne: ROLES.VENDOR } },
    { $addToSet: { roles: ROLES.AFFILIATE } },
    { session },
  );
  if (strict && result.matchedCount === 0) {
    throw ApiError.conflict(ACCOUNT_TYPE_MESSAGES.SELLER_CANNOT_AFFILIATE);
  }
}

/** Save a status change and the role that goes with it, together. */
async function saveWithRole(profile, label, { strict = false } = {}) {
  await withTransaction(
    async (session) => {
      await profile.save({ session });
      await syncRole(profile, { session, strict });
    },
    { label },
  );
}

/**
 * Refuse, with 409, when the account is a seller account: it holds VENDOR, or
 * it owns a live (APPROVED) shop.
 *
 * Every seller registration grants VENDOR at once, so the role is what decides
 * in practice. The profile check covers a live shop whose role was removed by
 * hand. Other profile statuses without the role are what an administrator
 * leaves behind on purpose — a seller SUSPENDED by "keep Affiliate"
 * (`POST /admin/users/:userId/account-type`) or an application nobody pursues
 * — and blocking on them would make that affiliate impossible to reinstate.
 * The seller side refuses to approve or reinstate such a shop instead
 * (seller.service `assertOwnerNotAffiliate`).
 */
export async function assertNotSellerAccount(userId) {
  const [user, liveShop] = await Promise.all([
    User.findById(userId).select('roles'),
    SellerProfile.exists({ user: userId, status: SELLER_STATUS.APPROVED }),
  ]);
  if (user?.roles?.includes(ROLES.VENDOR) || liveShop) {
    throw ApiError.conflict(ACCOUNT_TYPE_MESSAGES.SELLER_CANNOT_AFFILIATE);
  }
}

/**
 * Open an affiliate APPLICATION for an account that is being created.
 *
 * Called only by `POST /auth/register` (auth.service.js), inside the same
 * transaction that creates the account: the Create Account page is the one
 * place an affiliate application is made, and an account with a half-made
 * application cannot exist.
 *
 * The profile starts PENDING and the account gets NO affiliate role. The role
 * arrives with an administrator's approval (`activate`). Until then the
 * applicant can see the status of the application and nothing else.
 *
 * Emits nothing: the caller emits `AFFILIATE_APPLIED` after its commit.
 */
export async function createApplication(userId, input, { session } = {}) {
  const existing = await AffiliateProfile.findOne({ user: userId }).session(session ?? null);
  if (existing) {
    throw ApiError.conflict('This account already has an affiliate application.');
  }

  const referralCode = await generateUniqueCode();
  const [created] = await AffiliateProfile.create(
    [
      {
        user: userId,
        displayName: input.displayName,
        website: input.website ?? null,
        promotionMethod: input.promotionMethod ?? null,
        referralCode,
        status: AFFILIATE_STATUS.PENDING,
        statusHistory: [
          { status: AFFILIATE_STATUS.PENDING, at: new Date(), by: userId, note: 'Applied' },
        ],
      },
    ],
    { session },
  );
  return created;
}

/**
 * Administrative approval. Idempotent. Grants the AFFILIATE role, in the same
 * transaction as the status change.
 */
export async function activate(affiliateId, { actorId, note, req } = {}) {
  const profile = await loadById(affiliateId);

  if (profile.status === AFFILIATE_STATUS.ACTIVE) {
    // Already approved: make sure the role is there too, and stop.
    await syncRole(profile);
    return profile;
  }

  // Captured before the move: it is what distinguishes a first approval from a
  // reinstatement, and both are this same transition.
  const previousStatus = profile.status;

  // One account type: a seller account cannot become an affiliate. Checked
  // before the move so the refusal changes nothing; `strict` below closes the
  // race with a seller registration landing in between.
  affiliateStateMachine.assertTransition(profile.status, AFFILIATE_STATUS.ACTIVE);
  await assertNotSellerAccount(profile.user);

  move(profile, AFFILIATE_STATUS.ACTIVE, { by: actorId, note: note ?? 'Approved' });
  profile.approvedAt = profile.approvedAt ?? new Date();
  profile.suspendedAt = null;
  profile.suspensionReason = null;
  await saveWithRole(profile, 'affiliate.activate', { strict: true });

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.AFFILIATE_ACTIVATED,
    resourceType: 'AffiliateProfile',
    resourceId: profile._id,
    message: `Affiliate ${profile.referralCode} activated`,
  }).catch(() => {});

  /**
   * After the commit. Reactivation and first approval are the same database
   * transition, so the event is chosen from what the account was BEFORE.
   */
  await emit(
    previousStatus === AFFILIATE_STATUS.SUSPENDED
      ? DOMAIN_EVENTS.AFFILIATE_REACTIVATED
      : DOMAIN_EVENTS.AFFILIATE_APPROVED,
    { affiliateId: profile._id },
  );

  return profile;
}

/**
 * Administrative suspension.
 *
 * Stops future attribution and future commission. Deliberately does NOT touch
 * commissions already earned: whether past earnings survive a suspension is a
 * commercial decision with legal consequences, and silently voiding them here
 * would take that decision away from whoever is entitled to make it. Reversing
 * a specific commission is a separate, auditable act.
 *
 * The role is KEPT, so the affiliate can still read what they earned and were
 * paid. Every route that earns or moves money requires ACTIVE.
 */
export async function suspend(affiliateId, { actorId, reason, req } = {}) {
  const profile = await loadById(affiliateId);

  if (profile.status === AFFILIATE_STATUS.SUSPENDED) return profile;

  move(profile, AFFILIATE_STATUS.SUSPENDED, { by: actorId, note: reason ?? 'Suspended' });
  profile.suspendedAt = new Date();
  profile.suspensionReason = reason ?? null;
  await saveWithRole(profile, 'affiliate.suspend');

  // Live attributions stop earning immediately.
  await Referral.updateMany(
    { affiliate: profile._id, status: REFERRAL_STATUS.ACTIVE },
    { $set: { status: REFERRAL_STATUS.EXPIRED } },
  );

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.AFFILIATE_SUSPENDED,
    resourceType: 'AffiliateProfile',
    resourceId: profile._id,
    message: `Affiliate ${profile.referralCode} suspended`,
    after: { reason: reason ?? null },
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.AFFILIATE_SUSPENDED, { affiliateId: profile._id, reason });

  return profile;
}

/**
 * Refuse an application. Terminal. A reason is required: it is what the
 * applicant is told.
 */
export async function reject(affiliateId, { actorId, reason, req } = {}) {
  const note = typeof reason === 'string' ? reason.trim() : '';
  if (!note) throw ApiError.badRequest('Give a reason for the rejection. The applicant is told it.');

  const profile = await loadById(affiliateId);
  if (profile.status === AFFILIATE_STATUS.REJECTED) return profile;

  move(profile, AFFILIATE_STATUS.REJECTED, { by: actorId, note });
  await saveWithRole(profile, 'affiliate.reject');

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.AFFILIATE_REJECTED,
    resourceType: 'AffiliateProfile',
    resourceId: profile._id,
    message: `Affiliate application ${profile.referralCode} rejected`,
    after: { reason: note },
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.AFFILIATE_REJECTED, { affiliateId: profile._id, reason: note });

  return profile;
}

/**
 * Close an affiliate account. Terminal. The role goes; every referral,
 * commission and payout record stays exactly as it is.
 */
export async function close(affiliateId, { actorId, reason, req } = {}) {
  const profile = await loadById(affiliateId);
  if (profile.status === AFFILIATE_STATUS.CLOSED) return profile;

  move(profile, AFFILIATE_STATUS.CLOSED, { by: actorId, note: reason ?? 'Closed' });
  await saveWithRole(profile, 'affiliate.close');

  // A closed account introduces nobody new.
  await Referral.updateMany(
    { affiliate: profile._id, status: REFERRAL_STATUS.ACTIVE },
    { $set: { status: REFERRAL_STATUS.EXPIRED } },
  );

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.AFFILIATE_CLOSED,
    resourceType: 'AffiliateProfile',
    resourceId: profile._id,
    message: `Affiliate ${profile.referralCode} closed`,
    after: { reason: reason ?? null },
  }).catch(() => {});

  return profile;
}

/**
 * The affiliate's own settings.
 *
 * A closed field list, not a merge: `displayName`, `website` and
 * `promotionMethod` and nothing else. An affiliate must never be able to set
 * their own commission rate, their status, their eligible channels or their
 * referral code, and the way to guarantee that is to never look at those keys.
 */
export async function updateOwnProfile(userId, patch, { req } = {}) {
  const profile = await getByUser(userId);
  // The route already requires ACTIVE; this is the backstop for other callers.
  if (profile.status !== AFFILIATE_STATUS.ACTIVE) {
    throw ApiError.forbidden('Only an active affiliate account can change its profile.');
  }

  if (patch.displayName !== undefined) profile.displayName = patch.displayName;
  if (patch.website !== undefined) profile.website = patch.website;
  if (patch.promotionMethod !== undefined) profile.promotionMethod = patch.promotionMethod;

  await profile.save();

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.AFFILIATE_REGISTERED,
    resourceType: 'AffiliateProfile',
    resourceId: profile._id,
  }).catch(() => {});

  return profile;
}

/**
 * Administrative rate and channel configuration.
 *
 * Separate from `updateOwnProfile` because these are the fields that decide how
 * much money leaves the business. Guarded by AFFILIATE_MANAGE.
 */
export async function configure(affiliateId, patch, { actorId, req } = {}) {
  const profile = await loadById(affiliateId);

  if (patch.commissionRateBasisPoints !== undefined) {
    profile.commissionRateBasisPoints = patch.commissionRateBasisPoints;
  }
  if (patch.b2bCommissionRateBasisPoints !== undefined) {
    profile.b2bCommissionRateBasisPoints = patch.b2bCommissionRateBasisPoints;
  }
  if (patch.eligibleChannels !== undefined) profile.eligibleChannels = patch.eligibleChannels;
  if (patch.attributionWindowDays !== undefined) {
    profile.attributionWindowDays = patch.attributionWindowDays;
  }

  await profile.save();

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.ADMIN_ACTION,
    resourceType: 'AffiliateProfile',
    resourceId: profile._id,
    message: `Affiliate ${profile.referralCode} configuration changed`,
    after: {
      rate: profile.commissionRateBasisPoints,
      b2bRate: profile.b2bCommissionRateBasisPoints,
      channels: [...profile.eligibleChannels],
    },
  }).catch(() => {});

  return profile;
}

/* ========================================================================== *
 * Referral tracking and attribution
 * ========================================================================== */

/**
 * Resolve a referral code to a live affiliate.
 *
 * Returns null rather than throwing for anything that is not a usable code —
 * unknown, suspended, pending. The public endpoint above it treats every one of
 * those identically, so a probe cannot tell an unknown code from a suspended
 * affiliate's, which is what stops the endpoint being a code-enumeration
 * oracle.
 */
export async function resolveCode(code) {
  if (typeof code !== 'string') return null;
  const normalised = code.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,16}$/.test(normalised)) return null;

  const profile = await AffiliateProfile.findOne({
    referralCode: normalised,
    status: AFFILIATE_STATUS.ACTIVE,
  });

  return profile ?? null;
}

/**
 * Record an anonymous click.
 *
 * A COUNTER on the profile, not a row per visit. Recording every click
 * individually would be the high-volume analytics infrastructure this phase was
 * told not to build, and would mean keeping a visit trail for people who never
 * became customers. This answers "is the link working?" and stores nothing
 * about anybody.
 */
export async function recordClick(affiliateId) {
  await AffiliateProfile.updateOne({ _id: affiliateId }, { $inc: { clickCount: 1 } });
}

/**
 * Attribute a signed-in customer to an affiliate.
 *
 * LAST VALID REFERRAL WINS: any existing active referral is superseded and the
 * window restarts. Both writes happen in ONE transaction, because a superseded
 * row with no replacement — or two active rows — is worse than either alone.
 *
 * IDEMPOTENT in the way that matters: re-following the SAME affiliate's link
 * refreshes the existing referral's window rather than churning rows. Following
 * a different affiliate's link is a genuine change and does create one.
 */
export async function attribute(code, customerId, { source, landingPath, req } = {}) {
  const profile = await resolveCode(code);
  if (!profile) {
    // Deliberately vague and deliberately not a 404 on the code itself.
    throw ApiError.badRequest('That referral link is not valid.');
  }

  // SELF-REFERRAL. Checked here so the message can explain itself.
  if (profile.user.toString() === customerId.toString()) {
    throw ApiError.badRequest('You cannot use your own referral link.');
  }

  const windowDays =
    profile.attributionWindowDays ?? env.AFFILIATE_ATTRIBUTION_WINDOW_DAYS;
  const expiresAt = new Date(Date.now() + windowDays * 24 * 60 * 60 * 1000);

  const existing = await Referral.findOne({
    customer: customerId,
    status: REFERRAL_STATUS.ACTIVE,
  });

  // Same affiliate: refresh the window rather than churn rows.
  if (existing && existing.affiliate.toString() === profile._id.toString()) {
    existing.expiresAt = expiresAt;
    existing.attributedAt = new Date();
    if (source) existing.source = source;
    if (landingPath) existing.landingPath = landingPath;
    await existing.save();
    return existing;
  }

  const referral = await withTransaction(async (session) => {
    // Supersede first, so the partial unique index is free when we insert.
    if (existing) {
      await Referral.updateOne(
        { _id: existing._id, status: REFERRAL_STATUS.ACTIVE },
        { $set: { status: REFERRAL_STATUS.SUPERSEDED } },
        { session },
      );
    }

    const [created] = await Referral.create(
      [
        {
          affiliate: profile._id,
          code: profile.referralCode,
          customer: customerId,
          status: REFERRAL_STATUS.ACTIVE,
          source: source ?? null,
          landingPath: landingPath ?? null,
          attributedAt: new Date(),
          expiresAt,
        },
      ],
      { session },
    );

    if (existing) {
      await Referral.updateOne(
        { _id: existing._id },
        { $set: { supersededBy: created._id } },
        { session },
      );
    }

    return created;
  }, { label: 'affiliate.attribute' });

  // The code is now in circulation and can no longer be rotated.
  await AffiliateProfile.updateOne(
    { _id: profile._id, codeLockedAt: null },
    { $set: { codeLockedAt: new Date() } },
  );

  await recordAudit({
    req,
    actor: customerId,
    action: AUDIT_ACTIONS.REFERRAL_ATTRIBUTED,
    resourceType: 'Referral',
    resourceId: referral._id,
    message: `Customer attributed to affiliate ${profile.referralCode}`,
    // The affiliate and the code, never the customer's details.
    after: { affiliateId: profile._id.toString(), code: profile.referralCode },
  }).catch(() => {});

  return referral;
}

/**
 * The live attribution for a customer, or null.
 *
 * Re-checks the window at read time rather than trusting the status alone: a
 * referral whose `expiresAt` has passed but which the sweep has not reached yet
 * must not attribute an order. The sweep is housekeeping; this is the rule.
 */
export async function activeReferralFor(customerId) {
  const referral = await Referral.findOne({
    customer: customerId,
    status: REFERRAL_STATUS.ACTIVE,
    expiresAt: { $gt: new Date() },
  });

  if (!referral) return null;

  // The affiliate must still be live. A suspension between attribution and
  // order is exactly the case a status check at read time exists for.
  const profile = await AffiliateProfile.findById(referral.affiliate);
  if (!profile || profile.status !== AFFILIATE_STATUS.ACTIVE) return null;

  return { referral, profile };
}

/** Retire referrals whose window has closed. Housekeeping, not the rule. */
export async function expireLapsedReferrals({ limit = 200, now = new Date() } = {}) {
  /**
   * BOUNDED. `updateMany` has no `limit` option — it used to be passed one,
   * which Mongoose ignores, so a backlog would be retired in one unbounded
   * write. The batch is chosen first, then updated only where each row is
   * still ACTIVE and still lapsed, so a referral renewed in between is left
   * alone and two overlapping runs retire each row once.
   *
   * Housekeeping only: `activeReferralFor` already ignores an expired window
   * at read time, so a run that never happens costs a label, not a commission.
   */
  const lapsed = { status: REFERRAL_STATUS.ACTIVE, expiresAt: { $lt: now } };
  const ids = (await Referral.find(lapsed).sort({ expiresAt: 1 }).limit(limit).select('_id').lean()).map(
    (row) => row._id,
  );
  if (ids.length === 0) return { expired: 0, examined: 0 };

  const result = await Referral.updateMany(
    { _id: { $in: ids }, ...lapsed },
    { $set: { status: REFERRAL_STATUS.EXPIRED } },
  );
  return { expired: result.modifiedCount ?? 0, examined: ids.length };
}

/* ========================================================================== *
 * Stats
 * ========================================================================== */

/**
 * Rebuild the dashboard roll-up from the Commission collection.
 *
 * The commissions are the record; `profile.stats` is a cache. Recomputing from
 * scratch rather than incrementing means a missed increment self-heals, and it
 * is cheap: one aggregation over one affiliate's rows.
 */
export async function recomputeStats(affiliateId) {
  const [byStatus, referralCounts] = await Promise.all([
    Commission.aggregate([
      { $match: { affiliate: new mongoose.Types.ObjectId(String(affiliateId)) } },
      {
        $group: {
          _id: '$status',
          net: { $sum: { $subtract: ['$amount', '$reversedAmount'] } },
          gross: { $sum: '$amount' },
          reversed: { $sum: '$reversedAmount' },
          count: { $sum: 1 },
        },
      },
    ]),
    Referral.aggregate([
      { $match: { affiliate: new mongoose.Types.ObjectId(String(affiliateId)) } },
      {
        $group: {
          _id: null,
          referrals: { $sum: 1 },
          conversions: { $sum: { $cond: [{ $ne: ['$convertedOrder', null] }, 1, 0] } },
        },
      },
    ]),
  ]);

  const bucket = (status) => byStatus.find((row) => row._id === status) ?? { net: 0, gross: 0, reversed: 0 };

  const stats = {
    referrals: referralCounts[0]?.referrals ?? 0,
    conversions: referralCounts[0]?.conversions ?? 0,
    pendingAmount: bucket(COMMISSION_STATUS.PENDING).net,
    approvedAmount: bucket(COMMISSION_STATUS.APPROVED).net,
    payableAmount: bucket(COMMISSION_STATUS.PAYABLE).net,
    paidAmount: bucket(COMMISSION_STATUS.PAID).net,
    reversedAmount: addMoney(...byStatus.map((row) => row.reversed), 0),
    lifetimeEarned: addMoney(
      ...[COMMISSION_STATUS.APPROVED, COMMISSION_STATUS.PAYABLE, COMMISSION_STATUS.PAID].map(
        (status) => bucket(status).net,
      ),
      0,
    ),
    recomputedAt: new Date(),
  };

  await AffiliateProfile.updateOne({ _id: affiliateId }, { $set: { stats } });
  return stats;
}

/* ========================================================================== *
 * Scoped reads — no function here takes an affiliate id from a request
 * ========================================================================== */

export async function getByUser(userId) {
  const profile = await AffiliateProfile.findOne({ user: userId });
  if (!profile) throw ApiError.notFound('You are not registered as an affiliate.');
  return profile;
}

export async function findByUser(userId) {
  return AffiliateProfile.findOne({ user: userId });
}

/** Administrative load. Never reachable from an affiliate-facing route. */
export async function loadById(affiliateId) {
  if (!mongoose.isValidObjectId(affiliateId)) throw ApiError.notFound('Affiliate not found');
  const profile = await AffiliateProfile.findById(affiliateId);
  if (!profile) throw ApiError.notFound('Affiliate not found');
  return profile;
}

export async function listReferrals(affiliateId, { page = 1, limit = 20, status } = {}) {
  const filter = { affiliate: affiliateId };
  if (status) filter.status = status;

  const [items, total] = await Promise.all([
    Referral.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Referral.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

export async function listForAdmin({ page = 1, limit = 20, status } = {}) {
  const filter = {};
  if (status) filter.status = status;

  const [items, total] = await Promise.all([
    AffiliateProfile.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    AffiliateProfile.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

export const affiliateService = Object.freeze({
  affiliateStateMachine,
  assertNotSellerAccount,
  createApplication,
  activate,
  suspend,
  reject,
  close,
  updateOwnProfile,
  configure,
  resolveCode,
  recordClick,
  attribute,
  activeReferralFor,
  expireLapsedReferrals,
  recomputeStats,
  referralUrlFor,
  getByUser,
  findByUser,
  loadById,
  listReferrals,
  listForAdmin,
});

export default affiliateService;
