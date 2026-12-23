import mongoose from 'mongoose';
import User from '../models/User.js';
import SellerProfile from '../models/SellerProfile.js';
import SellerVerification, {
  VERIFICATION_DECISION,
  statusForDecision,
} from '../models/SellerVerification.js';
import SellerDocument, { DOCUMENT_STATUS } from '../models/SellerDocument.js';
import AffiliateProfile from '../models/AffiliateProfile.js';
import ApiError from '../utils/ApiError.js';
import { isIndianMobile } from '../utils/phone.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import sellerVisibilityService from './sellerVisibility.service.js';
import { createStateMachine } from '../utils/stateMachine.js';
import { withTransaction } from '../utils/withTransaction.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { ROLES, ACCOUNT_TYPE_MESSAGES } from '../constants/roles.js';
import {
  SELLER_STATUS,
  CHANNELS,
  CHANNEL_VALUES,
  AFFILIATE_STATUS,
} from '../constants/status.js';
import { SELLER_TERMS_VERSION } from '../constants/sellerTerms.js';
import { checkGstinMatchesPan } from '../modules/shared/fieldRules.js';
import platformSettingsService from './platformSettings.service.js';

/** Shown when Admin → Settings has seller registration switched off. */
export const SELLER_REGISTRATION_CLOSED =
  'New seller registrations are closed at the moment. Please check back later.';

/**
 * ==========================================================================
 *  SELLER CORE SERVICE — Person 2 (supply side)
 *
 *  Owns the vendor lifecycle: registration, profile, channels, verification
 *  and the approval decisions taken on them. Person 1 reads SellerProfile for
 *  supplier discovery through the read helpers at the bottom, and never writes
 *  to it. docs/MODULE_OWNERSHIP.md
 * ==========================================================================
 *
 * ONE ACCOUNT, ONE IDENTITY (§1, §68.1-5)
 * ---------------------------------------
 * Registering as a seller does NOT create a second account. It creates a
 * SellerProfile against the user who is already signed in and adds the VENDOR
 * role to their existing roles array. A person who shops and also sells has one
 * email, one password and one session — and the unique index on
 * SellerProfile.user makes a second seller identity impossible at the database
 * level rather than by convention.
 */

/* ========================================================================== *
 * Lifecycle
 * ========================================================================== */

/**
 * Seller status transitions (§67).
 *
 * Note what is absent: there is no PENDING -> APPROVED edge. A seller reaches
 * APPROVED only through UNDER_REVIEW, which means only through a submitted
 * verification an admin actually decided on. Approving a seller who never
 * submitted documents is not a shortcut this table permits.
 */
export const sellerStateMachine = createStateMachine('Seller', {
  [SELLER_STATUS.PENDING]: [SELLER_STATUS.UNDER_REVIEW],
  [SELLER_STATUS.UNDER_REVIEW]: [
    SELLER_STATUS.APPROVED,
    SELLER_STATUS.REJECTED,
    SELLER_STATUS.CHANGES_REQUIRED,
  ],
  [SELLER_STATUS.CHANGES_REQUIRED]: [SELLER_STATUS.UNDER_REVIEW],
  [SELLER_STATUS.REJECTED]: [SELLER_STATUS.UNDER_REVIEW],
  [SELLER_STATUS.APPROVED]: [SELLER_STATUS.SUSPENDED],
  [SELLER_STATUS.SUSPENDED]: [SELLER_STATUS.APPROVED],
});

/** Statuses from which a seller may (re)submit for review. */
const SUBMITTABLE = [
  SELLER_STATUS.PENDING,
  SELLER_STATUS.CHANGES_REQUIRED,
  SELLER_STATUS.REJECTED,
];

/* ========================================================================== *
 * Registration
 * ========================================================================== */

/**
 * Affiliate standings that make an account an affiliate account for the one
 * account type rule (docs/RBAC.md). An application still being decided counts:
 * approving it would otherwise produce VENDOR + AFFILIATE. REJECTED and CLOSED
 * do not — that account is no longer an affiliate.
 */
const AFFILIATE_BLOCKING_STATUSES = Object.freeze([
  AFFILIATE_STATUS.PENDING,
  AFFILIATE_STATUS.ACTIVE,
  AFFILIATE_STATUS.SUSPENDED,
]);

/**
 * Refuse, with 409, when the owner of a seller profile holds AFFILIATE.
 *
 * Guards the two administrative acts that put a shop live — approving a
 * verification and reinstating a suspension. Neither grants VENDOR, but either
 * would leave an affiliate account running a shop it cannot manage. The role
 * alone decides here: a legacy seller with an affiliate APPLICATION still
 * pending is not an affiliate yet, and approving their shop must keep working.
 */
async function assertOwnerNotAffiliate(userId) {
  const owner = await User.findById(userId).select('roles');
  if (owner?.roles?.includes(ROLES.AFFILIATE)) {
    throw ApiError.conflict(ACCOUNT_TYPE_MESSAGES.AFFILIATE_CANNOT_SELL);
  }
}

/**
 * Refuse, with 409, when the account is an affiliate account: it holds the
 * AFFILIATE role, or an affiliate profile that is PENDING, ACTIVE or SUSPENDED.
 */
export async function assertNotAffiliateAccount(userId) {
  const [user, affiliate] = await Promise.all([
    User.findById(userId).select('roles'),
    AffiliateProfile.exists({ user: userId, status: { $in: AFFILIATE_BLOCKING_STATUSES } }),
  ]);
  if (user?.roles?.includes(ROLES.AFFILIATE) || affiliate) {
    throw ApiError.conflict(ACCOUNT_TYPE_MESSAGES.AFFILIATE_CANNOT_SELL);
  }
}

/**
 * Register the signed-in user as a seller.
 *
 * The VENDOR role is added rather than replacing what the user already has —
 * a customer who starts selling stays a customer.
 *
 * `tokenVersion` is deliberately NOT bumped. `middleware/authenticate.js`
 * re-reads the user from the database on every request and resolves permissions
 * from the live roles array, so the new role takes effect on the very next
 * call. Bumping would invalidate the session and force a needless re-login for
 * no security gain.
 */
export async function registerSeller(userId, input, { req } = {}) {
  const existing = await SellerProfile.findOne({ user: userId });
  if (existing) {
    throw ApiError.conflict('This account is already registered as a seller');
  }

  // One account type: an affiliate account cannot also sell. Checked before
  // anything is written, so a refusal leaves no SellerProfile behind.
  await assertNotAffiliateAccount(userId);

  /**
   * Admin → Settings → "Seller registration". The switch was stored and shown
   * but never read, so turning it off changed nothing. Closed now refuses NEW
   * registrations only: existing sellers, and applications already started,
   * carry on exactly as before.
   */
  if (!(await platformSettingsService.sellerRegistrationOpen({ fresh: true }))) {
    throw ApiError.forbidden(SELLER_REGISTRATION_CLOSED, {
      errors: [{ field: 'sellerRegistration', message: 'SELLER_REGISTRATION_CLOSED' }],
    });
  }

  const seller = await withTransaction(async (session) => {
    const [created] = await SellerProfile.create(
      [
        {
          ...input,
          user: userId,
          status: SELLER_STATUS.PENDING,
          // Channels are chosen during onboarding, not at signup.
          sellingChannels: input.sellingChannels ?? [],
        },
      ],
      { session },
    );

    /**
     * Race-safe half of the rule. The check above reads; this write only
     * matches an account that does not hold AFFILIATE at the moment it runs,
     * so an approval landing between the two cannot produce VENDOR +
     * AFFILIATE. No match aborts the transaction, which takes the profile
     * created above with it.
     */
    const granted = await User.updateOne(
      { _id: userId, roles: { $ne: ROLES.AFFILIATE } },
      { $addToSet: { roles: ROLES.VENDOR } },
      { session },
    );
    if (granted.matchedCount === 0) {
      throw ApiError.conflict(ACCOUNT_TYPE_MESSAGES.AFFILIATE_CANNOT_SELL);
    }

    return created;
  }, { label: 'registerSeller' });

  await recordAudit({
    req,
    actor: userId,
    seller: seller._id,
    action: AUDIT_ACTIONS.SELLER_REGISTERED,
    resourceType: 'SellerProfile',
    resourceId: seller._id,
    after: { businessName: seller.businessName, sellerType: seller.sellerType },
  });

  return seller;
}

/* ========================================================================== *
 * Profile and channels
 * ========================================================================== */

export async function getByUser(userId) {
  return SellerProfile.findOne({ user: userId });
}

export async function requireByUser(userId) {
  const seller = await getByUser(userId);
  if (!seller) throw ApiError.forbidden('This account is not registered as a seller');
  return seller;
}

/**
 * Update the business profile.
 *
 * Status, approval timestamps and the user link are not patchable here — a
 * seller must never be able to approve themselves by PATCHing their own
 * status, which is why the whitelist below is explicit rather than a blanket
 * Object.assign.
 */
const SELLER_EDITABLE_FIELDS = Object.freeze([
  'businessName',
  'sellerType',
  'businessType',
  'about',
  'contactPerson',
  'businessEmail',
  'businessPhone',
  'gstNumber',
  'panNumber',
  'businessRegistrationNumber',
  'address',
  'yearsInBusiness',
  'productionCapacity',
  'certifications',
]);

export async function updateProfile(userId, patch, { req } = {}) {
  const seller = await requireByUser(userId);
  const before = seller.toObject();

  for (const field of SELLER_EDITABLE_FIELDS) {
    if (patch[field] !== undefined) seller[field] = patch[field];
  }

  await seller.save();

  await recordAudit({
    req,
    actor: userId,
    seller: seller._id,
    action: AUDIT_ACTIONS.SELLER_UPDATED,
    resourceType: 'SellerProfile',
    resourceId: seller._id,
    before,
    after: seller.toObject(),
  });

  return seller;
}

/**
 * Set which channels this seller operates.
 *
 * B2C, B2B or BOTH on ONE account (§5, §7). Choosing BOTH never creates a
 * second seller, a second login or a duplicated catalogue — it is a capability
 * flag on this single identity.
 *
 * Removing a channel is allowed here; the products still listed in it are
 * handled by the catalog module in Phase C, which is where that consequence
 * belongs.
 */
export async function setChannels(userId, channels, { req } = {}) {
  const seller = await requireByUser(userId);

  const unique = [...new Set(channels)];
  for (const channel of unique) {
    if (!CHANNEL_VALUES.includes(channel)) {
      throw ApiError.badRequest(`Unknown selling channel: ${channel}`);
    }
  }
  if (unique.length === 0) {
    throw ApiError.badRequest('Choose at least one selling channel');
  }

  const before = [...seller.sellingChannels];
  seller.sellingChannels = unique;
  await seller.save();

  await recordAudit({
    req,
    actor: userId,
    seller: seller._id,
    action: AUDIT_ACTIONS.SELLER_CHANNEL_CHANGED,
    resourceType: 'SellerProfile',
    resourceId: seller._id,
    before: { sellingChannels: before },
    after: { sellingChannels: unique },
  });

  return seller;
}

/* ========================================================================== *
 * Verification
 * ========================================================================== */

/* ========================================================================== *
 * What verification requires — the ONE definition
 * ========================================================================== */

/**
 * ==========================================================================
 *  THE FIVE MANDATORY ITEMS
 * ==========================================================================
 *
 * Full name, email, phone, GST (number + certificate) and PAN (number + card).
 * The last two are each one item to a seller and two things to check, so the
 * list below has seven entries: a seller who has typed their GST number but not
 * attached the certificate has to be told which half is missing, and "GST" on
 * its own does not tell them.
 *
 * WHY THIS IS A TABLE AND NOT A RUN OF `if`s
 * ------------------------------------------
 * Three callers need the same answer: the submit gate refuses without it, the
 * seller's own page draws a checklist from it, and the admin review surface
 * shows what was captured. Written three times it would be three rules, and the
 * UI would eventually enable a button the server refuses — the failure mode that
 * makes a seller think the application is broken rather than incomplete.
 *
 * So the server owns it and hands the evaluated list to the client. Nothing in
 * `client/` decides what is mandatory.
 *
 * `field` is where the value lives on SellerProfile; `document` is the
 * SellerDocument type that satisfies it. Exactly one of the two per row.
 */
export const VERIFICATION_REQUIREMENTS = Object.freeze([
  { key: 'contactPerson', label: 'Full name', field: 'contactPerson' },
  { key: 'businessEmail', label: 'Email address', field: 'businessEmail' },
  // `valid`: present is not enough. A phone saved before the 10-digit rule
  // (`utils/phone.js`) must be corrected before it counts as supplied.
  { key: 'businessPhone', label: 'Phone number', field: 'businessPhone', valid: isIndianMobile },
  { key: 'gstNumber', label: 'GST number', field: 'gstNumber' },
  { key: 'gstCertificate', label: 'GST certificate', document: 'GST_CERTIFICATE' },
  { key: 'panNumber', label: 'PAN number', field: 'panNumber' },
  { key: 'panCard', label: 'PAN card', document: 'PAN_CARD' },
]);

/**
 * Whether a document of this type counts as supplied.
 *
 * A REJECTED document does NOT. The reviewer has already said that file will
 * not do, and treating it as satisfied would let a seller resubmit the same
 * round unchanged and wait for the same refusal. PENDING and ACCEPTED both
 * count, so a seller is never asked to re-upload a file that is merely still
 * being looked at.
 *
 * Soft-deleted documents are excluded by the CALLER's query (`deletedAt: null`)
 * rather than here, because the submit path already loads exactly that set
 * inside its transaction and re-filtering would hide which set was judged.
 */
function documentSatisfied(documents, type) {
  return documents.some(
    (document) => document.type === type && document.status !== DOCUMENT_STATUS.REJECTED,
  );
}

/** A typed detail counts when it is non-blank and, if the row has a format rule, meets it. */
function fieldSatisfied(value, valid) {
  const text = String(value ?? '').trim();
  if (!text) return false;
  return valid ? valid(text) : true;
}

/**
 * The checklist, evaluated. Safe to serialise: it names what is required and
 * whether it is present, never the value itself — no PAN or GST number travels
 * in it, so it can be rendered anywhere the seller's own page can be.
 */
export function verificationChecklist(seller, documents = []) {
  return VERIFICATION_REQUIREMENTS.map((requirement) => ({
    key: requirement.key,
    label: requirement.label,
    kind: requirement.document ? 'DOCUMENT' : 'FIELD',
    documentType: requirement.document ?? null,
    satisfied: requirement.document
      ? documentSatisfied(documents, requirement.document)
      : fieldSatisfied(seller?.[requirement.field], requirement.valid),
  }));
}

/** Just the unmet ones, in the order the seller is asked for them. */
export function missingVerificationRequirements(seller, documents = []) {
  return verificationChecklist(seller, documents).filter((item) => !item.satisfied);
}

/**
 * Submit (or resubmit) for review.
 *
 * Opens a new round rather than editing the last, so a rejection and the
 * evidence behind it stay readable. Moving the seller to UNDER_REVIEW goes
 * through the state machine, so a seller who is already APPROVED or SUSPENDED
 * cannot re-enter the queue by calling this.
 */
export async function submitVerification(userId, { note, acceptSellerTerms } = {}, { req } = {}) {
  /**
   * The Seller Terms are accepted HERE, on every submission. The route's schema
   * already requires it; this is the backstop for a caller that is not the route.
   */
  if (acceptSellerTerms !== true) {
    throw ApiError.badRequest('Accept the Seller Terms to submit your application for review');
  }

  const preflight = await requireByUser(userId);

  /**
   * A friendly early refusal, NOT the authority.
   *
   * This read happens outside the transaction, so it can be stale by the time
   * the transaction runs. It stays because it produces a message a seller can
   * act on — "your account is APPROVED and cannot be submitted" — where the
   * state machine inside can only say a transition was not allowed. The
   * decision that counts is made below, against a fresh read.
   */
  if (!SUBMITTABLE.includes(preflight.status)) {
    throw ApiError.badRequest(
      `Your account is ${preflight.status} and cannot be submitted for review right now.`,
    );
  }

  /**
   * ==========================================================================
   *  EVERY DOCUMENT THIS CALLBACK USES IS LOADED INSIDE IT, THROUGH THE SESSION
   * ==========================================================================
   *
   * `withTransaction` runs this callback ONE TO FOUR TIMES for a single
   * logical operation — MongoDB's own `session.withTransaction` retries it on a
   * transient error, and the outer loop in `utils/withTransaction.js` retries
   * up to three times more.
   *
   * The previous version loaded the seller OUTSIDE and mutated that same
   * in-memory object inside. When an attempt aborted, the database write rolled
   * back and the in-memory mutation did not — so the retry ran
   * `assertTransition(UNDER_REVIEW, UNDER_REVIEW)` against a state the previous
   * attempt had invented, and threw a 400 describing an impossible transition.
   * Observed under load in a full-suite run; a seller submitting for
   * verification during any database contention hit it.
   *
   * Loading inside the session is what makes a retry start from the database
   * rather than from the wreckage of the attempt before it. The state machine
   * is unchanged and still runs on every attempt — this makes it see the truth,
   * not less of it.
   *
   * `round` and the document list are read inside for the same reason: both are
   * derived from rows another request may have written between the attempts.
   */
  const outcome = await withTransaction(async (session) => {
    const seller = await SellerProfile.findById(preflight._id).session(session);
    if (!seller) throw ApiError.notFound('Seller not found');

    const documents = await SellerDocument.find({
      seller: seller._id,
      deletedAt: null,
    }).session(session);

    /**
     * THE GATE. Checked inside the transaction, against rows read through the
     * session, so it is the same evidence the submission is recorded from.
     *
     * This replaces the old "upload at least one document" check and is
     * strictly stricter than it: a GST certificate and a PAN card are both
     * required, so no submission can now carry fewer than two documents. The
     * client draws the same checklist from `verificationChecklist`, so this
     * should be unreachable through the UI — it is here because the UI is not
     * the authority, and a direct API call has to meet the same bar.
     */
    const missing = missingVerificationRequirements(seller, documents);
    if (missing.length > 0) {
      throw ApiError.badRequest(
        `Verification needs all of these before you can submit: ${missing
          .map((item) => item.label)
          .join(', ')}.`,
      );
    }

    /**
     * The GSTIN must be the one issued on this PAN (characters 3-12 of a GSTIN
     * ARE the PAN). Checked here rather than in the request schema because the
     * two are often saved on different visits; only at submission are both
     * known together.
     */
    const mismatch = checkGstinMatchesPan(
      String(seller.gstNumber ?? '').toUpperCase(),
      String(seller.panNumber ?? '').toUpperCase(),
    );
    if (mismatch) throw ApiError.badRequest(`${mismatch}. Correct one of them before you submit.`);

    const lastRound = await SellerVerification.findOne({ seller: seller._id })
      .sort({ round: -1 })
      .session(session);
    const round = (lastRound?.round ?? 0) + 1;

    const [created] = await SellerVerification.create(
      [
        {
          seller: seller._id,
          round,
          submittedBy: userId,
          documents: documents.map((document) => document._id),
          /**
           * Everything the reviewer has to see, as it stood at submission.
           * Read from `seller`, which was loaded inside this session, so a
           * retried attempt snapshots the database rather than the attempt
           * before it.
           */
          submittedSnapshot: {
            businessName: seller.businessName,
            sellerType: seller.sellerType,
            gstNumber: seller.gstNumber,
            panNumber: seller.panNumber,
            businessRegistrationNumber: seller.businessRegistrationNumber,
            contactPerson: seller.contactPerson,
            businessEmail: seller.businessEmail,
            businessPhone: seller.businessPhone,
          },
          reviewNote: note ?? null,
        },
      ],
      { session },
    );

    sellerStateMachine.assertTransition(seller.status, SELLER_STATUS.UNDER_REVIEW);
    seller.status = SELLER_STATUS.UNDER_REVIEW;
    seller.statusReason = null;
    seller.sellerTermsAcceptance = { version: SELLER_TERMS_VERSION, acceptedAt: new Date() };
    await seller.save({ session });

    return { submission: created, seller, round, documentCount: documents.length };
  }, { label: 'submitVerification' });

  const { submission, seller, round, documentCount } = outcome;

  /**
   * Phase N10. UNDER_REVIEW is NOT a sellable status, so this transition takes
   * the seller off the storefront — and the storefront's exclusion cache has to
   * be told, or it keeps serving their listings for up to fifteen seconds.
   *
   * Invalidated AFTER the commit, never inside it. A cache dropped inside a
   * transaction that then aborts leaves the cache reflecting a state the
   * database never reached — and the next request would repopulate it from the
   * rolled-back read, which is worse than being stale.
   */
  sellerVisibilityService.invalidate();

  await recordAudit({
    req,
    actor: userId,
    seller: seller._id,
    action: AUDIT_ACTIONS.SELLER_VERIFICATION_SUBMITTED,
    resourceType: 'SellerVerification',
    resourceId: submission._id,
    after: { round, documentCount, sellerTermsVersion: SELLER_TERMS_VERSION },
  });

  // After the commit. Tells the seller we have their documents, and puts the
  // application on the administrators' queue.
  await emit(DOMAIN_EVENTS.SELLER_SUBMITTED, { sellerId: seller._id });

  return { seller, submission };
}

export async function listVerifications(sellerId) {
  return SellerVerification.find({ seller: sellerId }).sort({ round: -1 });
}

/* ========================================================================== *
 * Admin decisions — Person 2, ADMIN permission required at the route
 * ========================================================================== */

/**
 * Decide a pending verification.
 *
 * The decision is recorded on the round AND the seller's status is moved
 * through the state machine, in one transaction. Splitting them would allow a
 * seller marked APPROVED whose latest round still reads PENDING, which is the
 * state that makes an audit unanswerable.
 *
 * SELLER APPROVAL PUBLISHES NOTHING (§4, §68.16). Approving a seller lets them
 * list products; each product still needs its own approval. That separation is
 * enforced in the catalog module, not weakened here.
 */
export async function reviewVerification(
  verificationId,
  { decision, reviewNote, changesRequested = [] },
  adminUserId,
  { req } = {},
) {
  if (!mongoose.isValidObjectId(verificationId)) {
    throw ApiError.notFound('Verification not found');
  }
  if (!Object.values(VERIFICATION_DECISION).includes(decision) ||
      decision === VERIFICATION_DECISION.PENDING) {
    throw ApiError.badRequest('Decision must be APPROVED, REJECTED or CHANGES_REQUIRED');
  }

  /**
   * An early refusal with a message an administrator can act on. Not the
   * authority — this read is outside the transaction and can be stale. The
   * decision that counts is made below, against a fresh read.
   */
  const preflight = await SellerVerification.findById(verificationId);
  if (!preflight) throw ApiError.notFound('Verification not found');

  if (preflight.decision !== VERIFICATION_DECISION.PENDING) {
    throw ApiError.badRequest(`This submission was already decided (${preflight.decision})`);
  }

  const nextStatus = statusForDecision(decision);

  if (nextStatus === SELLER_STATUS.APPROVED) {
    const owner = await SellerProfile.findById(preflight.seller).select('user');
    if (owner) await assertOwnerNotAffiliate(owner.user);
  }

  /**
   * Loaded inside the transaction, through the session — see the note on
   * `submitVerification`.
   *
   * This callback mutated two documents it had loaded outside itself, and both
   * mutations survived an aborted attempt. A retry then re-ran
   * `assertTransition(APPROVED, APPROVED)` on a seller the previous attempt had
   * already moved in memory, and refused the approval with a 400 about a
   * transition nobody asked for. The submission's own `decision` guard had the
   * same problem in the other direction: the retry would have seen its own
   * write and reported "already decided".
   */
  const { seller, submission, previousStatus } = await withTransaction(async (session) => {
    const current = await SellerVerification.findById(verificationId).session(session);
    if (!current) throw ApiError.notFound('Verification not found');

    if (current.decision !== VERIFICATION_DECISION.PENDING) {
      throw ApiError.badRequest(`This submission was already decided (${current.decision})`);
    }

    const sellerProfile = await SellerProfile.findById(current.seller).session(session);
    if (!sellerProfile) throw ApiError.notFound('Seller not found');

    const statusBefore = sellerProfile.status;

    sellerStateMachine.assertTransition(sellerProfile.status, nextStatus);

    current.decision = decision;
    current.reviewedBy = adminUserId;
    current.reviewedAt = new Date();
    current.reviewNote = reviewNote ?? null;
    current.changesRequested = changesRequested;
    await current.save({ session });

    sellerProfile.status = nextStatus;
    sellerProfile.statusReason = reviewNote ?? null;
    if (nextStatus === SELLER_STATUS.APPROVED) sellerProfile.approvedAt = new Date();
    await sellerProfile.save({ session });

    return { seller: sellerProfile, submission: current, previousStatus: statusBefore };
  }, { label: 'reviewVerification' });

  /**
   * Phase N10. Every outcome of a review crosses the sellable boundary in one
   * direction or the other:
   *
   *   APPROVED          -> sellable    listings must appear
   *   REJECTED          -> NOT sellable  listings must disappear
   *   CHANGES_REQUIRED  -> NOT sellable  listings must disappear
   *
   * Only `setSuspension` used to invalidate the cache. A seller REJECTED at
   * review therefore kept selling for up to fifteen seconds — the same leak
   * Phase M closed for suspension, through a door nobody had checked. Fifteen
   * seconds is a much smaller window than "forever", but it is the same bug.
   *
   * The reverse direction matters too, if less urgently: without this, a seller
   * who has just been approved is told they are live while their storefront is
   * still empty.
   */
  sellerVisibilityService.invalidate();

  const action =
    decision === VERIFICATION_DECISION.APPROVED
      ? AUDIT_ACTIONS.SELLER_APPROVED
      : decision === VERIFICATION_DECISION.REJECTED
        ? AUDIT_ACTIONS.SELLER_REJECTED
        : AUDIT_ACTIONS.SELLER_CHANGES_REQUESTED;

  await recordAudit({
    req,
    actor: adminUserId,
    seller: seller._id,
    action,
    resourceType: 'SellerProfile',
    resourceId: seller._id,
    before: { status: previousStatus },
    after: { status: nextStatus },
    message: reviewNote ?? undefined,
  });

  /**
   * After the commit. The decision is already final; this only tells the
   * seller about it, and a notification failure cannot undo an approval.
   */
  await emit(
    decision === VERIFICATION_DECISION.APPROVED
      ? DOMAIN_EVENTS.SELLER_APPROVED
      : decision === VERIFICATION_DECISION.REJECTED
        ? DOMAIN_EVENTS.SELLER_REJECTED
        : DOMAIN_EVENTS.SELLER_CHANGES_REQUESTED,
    { sellerId: seller._id, reason: reviewNote },
  );

  return { seller, submission };
}

/** Suspend an approved seller, or reinstate a suspended one. */
export async function setSuspension(sellerId, suspended, { reason, adminUserId, req } = {}) {
  if (!mongoose.isValidObjectId(sellerId)) throw ApiError.notFound('Seller not found');

  const seller = await SellerProfile.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');

  const nextStatus = suspended ? SELLER_STATUS.SUSPENDED : SELLER_STATUS.APPROVED;
  const previousStatus = seller.status;

  sellerStateMachine.assertTransition(seller.status, nextStatus);

  // Reinstating puts a shop back on sale; not on an account that is now an
  // affiliate account (`POST /admin/users/:userId/account-type`, keep AFFILIATE).
  if (!suspended) await assertOwnerNotAffiliate(seller.user);

  seller.status = nextStatus;
  seller.statusReason = reason ?? null;
  seller.suspendedAt = suspended ? new Date() : null;
  await seller.save();

  await recordAudit({
    req,
    actor: adminUserId,
    seller: seller._id,
    action: suspended ? AUDIT_ACTIONS.SELLER_SUSPENDED : AUDIT_ACTIONS.SELLER_APPROVED,
    resourceType: 'SellerProfile',
    resourceId: seller._id,
    before: { status: previousStatus },
    after: { status: nextStatus },
    message: reason ?? undefined,
  });

  /**
   * Drop the storefront's cached exclusion set immediately, so a suspension
   * takes the shop down on the next request rather than up to fifteen seconds
   * later. An operator suspending a fraudulent seller expects it to be gone.
   */
  sellerVisibilityService.invalidate();

  await emit(
    suspended ? DOMAIN_EVENTS.SELLER_SUSPENDED : DOMAIN_EVENTS.SELLER_REACTIVATED,
    { sellerId: seller._id, reason },
  );

  return seller;
}

/** The admin review queue. */
/**
 * THE definition of "a seller application awaiting verification review".
 *
 * A submission the admin has not yet decided on. Note what it is NOT: a seller
 * whose PROFILE is PENDING. That seller registered and has not sent any
 * documents, so there is nothing for a reviewer to look at and the next move is
 * theirs, not the platform's. Submitting is what creates the row this matches,
 * and it is what moves the profile PENDING -> UNDER_REVIEW.
 *
 * The admin dashboard used to count profiles in PENDING or UNDER_REVIEW for its
 * "Seller applications — awaiting verification review" card, which counted the
 * first group as though it were the second: the card read 8 while the queue it
 * links to held 0, because all eight had registered and never submitted. One
 * definition, used by the count and by the list, is what stops that recurring.
 */
export const AWAITING_VERIFICATION_REVIEW = Object.freeze({
  decision: VERIFICATION_DECISION.PENDING,
});

/** How many applications are waiting for a reviewer — the same set `listPendingVerifications` pages through. */
export async function countAwaitingVerificationReview() {
  return SellerVerification.countDocuments({ ...AWAITING_VERIFICATION_REVIEW });
}

export async function listPendingVerifications({ page = 1, limit = 20 } = {}) {
  const filter = { ...AWAITING_VERIFICATION_REVIEW };

  const [items, total] = await Promise.all([
    SellerVerification.find(filter)
      .sort({ submittedAt: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('seller', 'businessName sellerType status gstNumber createdAt'),
    SellerVerification.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

export async function listSellers({ page = 1, limit = 20, status, search } = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (search) {
    const safe = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.businessName = { $regex: safe, $options: 'i' };
  }

  const [items, total] = await Promise.all([
    SellerProfile.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
    SellerProfile.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/* ========================================================================== *
 * Read helpers — the surface Person 1 consumes for supplier discovery
 * ========================================================================== */

/** Public storefront shape. Carries no GST, bank or contact detail. */
export function toPublicProfile(seller) {
  if (!seller) return null;
  return Object.freeze({
    id: seller._id.toString(),
    businessName: seller.businessName,
    slug: seller.slug,
    sellerType: seller.sellerType,
    about: seller.about,
    city: seller.address?.city ?? null,
    state: seller.address?.state ?? null,
    country: seller.address?.country ?? null,
    yearsInBusiness: seller.yearsInBusiness,
    certifications: [...(seller.certifications ?? [])],
    sellingChannels: [...(seller.sellingChannels ?? [])],
    isVerified: seller.status === SELLER_STATUS.APPROVED,
    memberSince: seller.createdAt,
  });
}

/** The seller's own dashboard shape. Includes what they submitted. */
export function toOwnerProfile(seller) {
  if (!seller) return null;
  return {
    id: seller._id.toString(),
    businessName: seller.businessName,
    slug: seller.slug,
    sellerType: seller.sellerType,
    businessType: seller.businessType,
    about: seller.about,
    contactPerson: seller.contactPerson,
    businessEmail: seller.businessEmail,
    businessPhone: seller.businessPhone,
    gstNumber: seller.gstNumber,
    /**
     * The seller's own profile and the ADMIN review surface, both of which call
     * this. Never the public one: `toPublicProfile` above is an independent
     * allowlist that carries no registration or contact detail, so adding a
     * field here cannot reach the storefront.
     */
    panNumber: seller.panNumber,
    businessRegistrationNumber: seller.businessRegistrationNumber,
    address: seller.address,
    yearsInBusiness: seller.yearsInBusiness,
    productionCapacity: seller.productionCapacity,
    certifications: [...(seller.certifications ?? [])],
    sellingChannels: [...(seller.sellingChannels ?? [])],
    status: seller.status,
    statusReason: seller.statusReason,
    approvedAt: seller.approvedAt,
    suspendedAt: seller.suspendedAt,
    canSell: seller.status === SELLER_STATUS.APPROVED,
    createdAt: seller.createdAt,
  };
}

/** Approved sellers only, for Person 1's supplier discovery. */
export async function findPublicSellers({ page = 1, limit = 20, channel, search } = {}) {
  const filter = { status: SELLER_STATUS.APPROVED };
  if (channel) filter.sellingChannels = channel;
  if (search) {
    const safe = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.businessName = { $regex: safe, $options: 'i' };
  }

  const [items, total] = await Promise.all([
    SellerProfile.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
    SellerProfile.countDocuments(filter),
  ]);

  return { items: items.map(toPublicProfile), total, page, limit };
}

export const sellerService = Object.freeze({
  sellerStateMachine,
  registerSeller,
  assertNotAffiliateAccount,
  getByUser,
  requireByUser,
  updateProfile,
  setChannels,
  submitVerification,
  listVerifications,
  reviewVerification,
  setSuspension,
  listPendingVerifications,
  countAwaitingVerificationReview,
  AWAITING_VERIFICATION_REVIEW,
  listSellers,
  toPublicProfile,
  toOwnerProfile,
  VERIFICATION_REQUIREMENTS,
  verificationChecklist,
  missingVerificationRequirements,
  findPublicSellers,
  CHANNELS,
});

export default sellerService;
