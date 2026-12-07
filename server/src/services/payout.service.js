import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Payout from '../models/Payout.js';
import PayoutProfile from '../models/PayoutProfile.js';
import SettlementLedgerEntry from '../models/SettlementLedgerEntry.js';
import SellerBalance from '../models/SellerBalance.js';
import Commission from '../models/Commission.js';
import SellerProfile from '../models/SellerProfile.js';
import AffiliateProfile from '../models/AffiliateProfile.js';
import ApiError from '../utils/ApiError.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import logger from '../config/logger.js';
import { FAILURE } from '../constants/observability.js';
import { withTransaction } from '../utils/withTransaction.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import settlementService from './settlement.service.js';
import platformSettingsService from './platformSettings.service.js';
import { getPayoutProvider } from './payout/providers/index.js';
import { PROVIDER_PAYOUT_STATUS, normaliseProviderResult } from './payout/provider.contract.js';
import {
  AFFILIATE_STATUS,
  COMMISSION_STATUS,
  LEDGER_DIRECTION,
  LEDGER_STATE,
  PAYEE_TYPE,
  PAYOUT_STATUS,
  SELLER_STATUS,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  PAYOUT — the only code in this system that sends money out.
 * ==========================================================================
 *
 * Everything here is arranged around one question: can this pay somebody
 * twice? The answer has to be no under every interleaving, every retry, every
 * crash and every provider timeout, and the four mechanisms below are what
 * make it no.
 *
 * -------------------------------------------------------------------------
 * 1. THE CLAIM IS ATOMIC AND CONDITIONAL
 * -------------------------------------------------------------------------
 * Payable money is claimed with a conditional `updateMany`:
 *
 *     { seller, state: PAYABLE, payout: null }  ->  { state: PROCESSING, payout }
 *
 * Two payout requests racing for the same balance: the first matches the rows
 * and moves them; the second matches NOTHING, because they are no longer
 * PAYABLE. There is no read-then-write window for them to both pass through.
 * `modifiedCount` tells the loser it got nothing, and it is told so honestly
 * rather than being handed an empty payout.
 *
 * -------------------------------------------------------------------------
 * 2. CLAIM FIRST, PAY SECOND — AND NEVER THE OTHER WAY
 * -------------------------------------------------------------------------
 * The claim commits BEFORE the provider is called. That ordering is the
 * opposite of the dispute-refund seam in Phase G, and deliberately so:
 *
 *   - A refund is idempotent at the payment provider, so refunding first is
 *     safe and claiming first would risk recording a refund that never happened.
 *   - A payout is NOT reliably idempotent at the rail unless it carries a key,
 *     and the key is derived from the payout's `_id` — which does not exist
 *     until the payout row is written. Calling the rail first would mean
 *     calling it with no idempotency key at all.
 *
 * So: write the payout, claim the money, then instruct the rail. The worst case
 * is a payout stuck in REQUESTED holding money nobody can spend — visible,
 * recoverable, and fixable by a retry. The alternative worst case is money
 * leaving the building with no record of it.
 *
 * -------------------------------------------------------------------------
 * 3. THE PROVIDER KEY IS DERIVED, NEVER REGENERATED
 * -------------------------------------------------------------------------
 * `payout.providerIdempotencyKey()` is a pure function of `_id`. Every retry
 * computes the same string, so a rail that already accepted the instruction
 * recognises the retry and returns the original transfer instead of sending a
 * second one. There is no code path that generates a fresh key for a retry,
 * because the key is not stored anywhere it could be "refreshed".
 *
 * -------------------------------------------------------------------------
 * 4. UNKNOWN KEEPS ITS CLAIM
 * -------------------------------------------------------------------------
 * A provider timeout means the money may or may not have moved. Releasing the
 * claim would let a second payout send it again; marking it PAID would tell a
 * seller they were paid when they may not have been. So the payout parks in
 * UNKNOWN, the entries STAY in PROCESSING, and reconciliation resolves it by
 * asking the provider. Nobody guesses.
 *
 * -------------------------------------------------------------------------
 * WHAT THIS SERVICE NEVER DOES
 * -------------------------------------------------------------------------
 *   - Accept an amount from a caller. The amount is the claim's net sum.
 *   - Accept a destination from a caller. It reads the verified profile.
 *   - Accept a seller id from a caller. It reads the authenticated context.
 *   - Set a balance. There is no such operation anywhere in this codebase.
 *   - Mark anything PAID without a provider result that says SUCCEEDED.
 */

const DUPLICATE_KEY = 11000;

function isDuplicateKey(error) {
  return error?.code === DUPLICATE_KEY || error?.cause?.code === DUPLICATE_KEY;
}

/** Human-readable and unguessable. `PO-` + time + entropy. */
function generatePayoutNumber() {
  const stamp = Date.now().toString(36).toUpperCase();
  const noise = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `PO-${stamp}-${noise}`;
}

function appendStatus(status, { by = null, note = null } = {}) {
  return { status, at: new Date(), by, note };
}

/* ========================================================================== *
 * K26/K27 — eligibility
 * ========================================================================== */

/**
 * May this payee be paid at all, and where to?
 *
 * Returns the destination profile, or throws with a message that says which
 * requirement failed. Every check is server-side and none of them consults
 * anything the caller sent.
 *
 * SUSPENSION DOES NOT ERASE MONEY. A suspended seller keeps every ledger entry
 * they earned; the only question is whether they may collect it right now, and
 * that is an explicit configured policy rather than an accident of code —
 * `suspendedSellerPayoutsAllowed`, default false. Holding money during an
 * investigation is recoverable; sending it is not.
 */
async function assertPayable({ payeeType, seller, affiliate, config }) {
  if (payeeType === PAYEE_TYPE.SELLER) {
    const profile = await SellerProfile.findById(seller).select('status businessName');
    if (!profile) throw ApiError.notFound('Seller not found');

    if (profile.status === SELLER_STATUS.SUSPENDED && !config.suspendedSellerPayoutsAllowed) {
      throw ApiError.conflict(
        'Payouts are paused while this account is suspended. Earnings are unaffected and remain payable once it is reinstated.',
      );
    }
    if (profile.status !== SELLER_STATUS.APPROVED && profile.status !== SELLER_STATUS.SUSPENDED) {
      throw ApiError.conflict('Only an approved seller can be paid out.');
    }
  } else {
    const profile = await AffiliateProfile.findById(affiliate).select('status');
    if (!profile) throw ApiError.notFound('Affiliate not found');

    // An affiliate must be ACTIVE. Same principle as above: a suspended
    // affiliate keeps their commissions, they just cannot collect today.
    if (profile.status !== AFFILIATE_STATUS.ACTIVE) {
      throw ApiError.conflict(
        `Payouts are paused while this affiliate account is ${profile.status.toLowerCase()}. Earned commission is unaffected.`,
      );
    }
  }

  const destination = await PayoutProfile.findOne(
    payeeType === PAYEE_TYPE.SELLER ? { seller } : { affiliate },
  );

  if (!destination) {
    throw ApiError.badRequest('Add a payout destination before requesting a payout.');
  }
  if (!destination.isPayable()) {
    throw ApiError.badRequest(
      `This payout destination is ${destination.status.toLowerCase()}. It must be verified before money can be sent to it.`,
    );
  }

  /**
   * The account-takeover defence.
   *
   * Compromise a login, repoint the bank details, collect the next payout. A
   * cooling-off period after any destination change means the real owner has a
   * window to notice. Server clock only — a client-supplied timestamp here
   * would be the whole attack.
   */
  const coolingMs = config.destinationChangeCoolingHours * 60 * 60 * 1000;
  const changedAgo = Date.now() - new Date(destination.lastChangedAt).getTime();

  if (coolingMs > 0 && changedAgo < coolingMs) {
    const hours = Math.ceil((coolingMs - changedAgo) / (60 * 60 * 1000));
    throw ApiError.conflict(
      `This payout destination was changed recently. Payouts to it resume in about ${hours} hour(s).`,
    );
  }

  return destination;
}

/* ========================================================================== *
 * K17 — the atomic claim
 * ========================================================================== */

/**
 * Claim a seller's payable ledger entries for one payout.
 *
 * THE CONCURRENCY GUARD. Conditional on `state: PAYABLE, payout: null`, so two
 * requests cannot both take the same rows — see mechanism 1 in the header.
 *
 * DEBITS ARE CLAIMED TOO. A claw-back sitting in PAYABLE is part of the
 * position, and a payout that took only the credits would pay out money the
 * seller owes back. The claim takes everything payable and the net is what
 * gets sent; that is also why `payoutLineSchema.amount` is signed.
 */
async function claimSellerEntries(sellerId, payoutId, session) {
  const claimable = await SettlementLedgerEntry.find({
    seller: sellerId,
    state: LEDGER_STATE.PAYABLE,
    payout: null,
  }).session(session);

  if (claimable.length === 0) return { lines: [], amount: 0 };

  const result = await SettlementLedgerEntry.updateMany(
    {
      _id: { $in: claimable.map((entry) => entry._id) },
      state: LEDGER_STATE.PAYABLE,
      payout: null,
    },
    { $set: { state: LEDGER_STATE.PROCESSING, payout: payoutId } },
    { session },
  );

  // Somebody else claimed them between the read and the update. Take nothing
  // rather than a partial set: a payout for "some of what I saw" is a payout
  // whose amount nobody can explain.
  if (result.modifiedCount !== claimable.length) {
    throw ApiError.conflict('Another payout claimed this balance. Try again.');
  }

  const lines = claimable.map((entry) => ({
    kind: 'LEDGER_ENTRY',
    ledgerEntry: entry._id,
    amount: entry.direction === LEDGER_DIRECTION.CREDIT ? entry.amount : -entry.amount,
    reference: entry.orderNumber ?? entry.type,
  }));

  return { lines, amount: lines.reduce((sum, line) => sum + line.amount, 0) };
}

/**
 * Claim an affiliate's PAYABLE commissions.
 *
 * The same conditional-claim shape, against Phase H's records rather than the
 * ledger. `payout: null` is the guard — Phase H put that field on the model in
 * anticipation of exactly this.
 *
 * PHASE H's ARITHMETIC IS NOT TOUCHED. The amount claimed is `netAmount`
 * (`amount − reversedAmount`), computed by Phase H, read here. This service
 * does not recalculate a commission, does not apply a rate, and does not
 * decide what was earned.
 */
async function claimAffiliateCommissions(affiliateId, payoutId, session) {
  const claimable = await Commission.find({
    affiliate: affiliateId,
    status: COMMISSION_STATUS.PAYABLE,
    payout: null,
  }).session(session);

  const payable = claimable.filter((commission) => commission.amount - commission.reversedAmount > 0);
  if (payable.length === 0) return { lines: [], amount: 0 };

  const result = await Commission.updateMany(
    {
      _id: { $in: payable.map((commission) => commission._id) },
      status: COMMISSION_STATUS.PAYABLE,
      payout: null,
    },
    { $set: { payout: payoutId } },
    { session },
  );

  if (result.modifiedCount !== payable.length) {
    throw ApiError.conflict('Another payout claimed these commissions. Try again.');
  }

  const lines = payable.map((commission) => ({
    kind: 'COMMISSION',
    commission: commission._id,
    amount: commission.amount - commission.reversedAmount,
    reference: commission.orderNumber,
  }));

  return { lines, amount: lines.reduce((sum, line) => sum + line.amount, 0) };
}

/* ========================================================================== *
 * K15/K18 — requesting a payout
 * ========================================================================== */

/**
 * Create a payout and claim the money for it.
 *
 * Does NOT contact the provider — `process()` does that, immediately
 * afterwards. They are separate because the claim must be committed before a
 * network call, so that a request that dies mid-flight leaves a recoverable
 * payout rather than an unattributed transfer.
 *
 * @param {object} args
 * @param {'SELLER'|'AFFILIATE'} args.payeeType
 * @param {string} args.idempotencyKey  caller-supplied; a repeat returns the same payout
 */
export async function requestPayout({
  payeeType,
  seller = null,
  affiliate = null,
  idempotencyKey,
  actorId = null,
  initiatedByAdmin = false,
  req,
} = {}) {
  if (!idempotencyKey || String(idempotencyKey).trim().length < 8) {
    throw ApiError.badRequest('A payout requires an idempotencyKey of at least 8 characters.');
  }
  const key = String(idempotencyKey).trim().slice(0, 128);

  const payeeFilter = payeeType === PAYEE_TYPE.SELLER ? { seller } : { affiliate };

  /**
   * Idempotent replay, checked BEFORE anything is claimed.
   *
   * A retried request returns the payout it already made rather than creating a
   * second one. The unique index below is the real guarantee — this lookup is
   * the fast path, and the index catches the two-callers-at-once case that this
   * read cannot.
   */
  const existing = await Payout.findOne({ payeeType, ...payeeFilter, idempotencyKey: key });
  if (existing) return { payout: existing, duplicate: true, created: false };

  const config = await platformSettingsService.settlementConfig();

  if (payeeType === PAYEE_TYPE.SELLER && !initiatedByAdmin && !config.sellerPayoutRequestsOpen) {
    throw ApiError.conflict('Seller payout requests are currently closed.');
  }

  const destination = await assertPayable({ payeeType, seller, affiliate, config });

  // The provider must exist before money is claimed. Discovering that payouts
  // are unconfigured AFTER locking a seller's balance would strand it.
  const provider = getPayoutProvider();

  /**
   * Release anything whose hold has just elapsed, for THIS payee only.
   *
   * So a seller whose window closed ten seconds ago is not told to come back
   * tomorrow because a scheduled sweep has not fired yet. The sweep is an
   * optimisation; correctness does not depend on it having run (K35).
   */
  if (payeeType === PAYEE_TYPE.SELLER) {
    await settlementService.releaseDueEntries({ sellerId: seller, limit: 1000 });
  }

  const payoutId = new mongoose.Types.ObjectId();

  let created;

  try {
    created = await withTransaction(
      async (session) => {
        const claim =
          payeeType === PAYEE_TYPE.SELLER
            ? await claimSellerEntries(seller, payoutId, session)
            : await claimAffiliateCommissions(affiliate, payoutId, session);

        if (claim.amount <= 0) {
          throw ApiError.badRequest(
            claim.lines.length === 0
              ? 'There is nothing payable to pay out yet.'
              : 'The payable balance is zero or negative once deductions are applied.',
          );
        }

        if (claim.amount < config.minimumPayoutAmount) {
          throw ApiError.badRequest(
            `The minimum payout is ${config.minimumPayoutAmount} paise. The current payable balance is ${claim.amount}.`,
          );
        }

        const [payout] = await Payout.create(
          [
            {
              _id: payoutId,
              payoutNumber: generatePayoutNumber(),
              payeeType,
              seller,
              affiliate,
              amount: claim.amount,
              currency: 'INR',
              status: PAYOUT_STATUS.REQUESTED,
              statusHistory: [appendStatus(PAYOUT_STATUS.REQUESTED, { by: actorId })],
              lines: claim.lines,
              idempotencyKey: key,
              provider: provider.name,
              destination: {
                profile: destination._id,
                accountHolderName: destination.accountHolderName,
                bankName: destination.bankName,
                last4: destination.last4,
                providerBeneficiaryId: destination.providerBeneficiaryId,
              },
              requestedBy: actorId,
              initiatedByAdmin,
            },
          ],
          { session },
        );

        // The seller's cache follows the claim. Affiliates have no cached
        // balance — theirs is derived from Commission rows on demand, which is
        // affordable because there are far fewer of them.
        if (payeeType === PAYEE_TYPE.SELLER) {
          await SellerBalance.updateOne(
            { seller },
            { $inc: { payable: -claim.amount, processing: claim.amount } },
            { session },
          );
        }

        return payout;
      },
      { label: 'payout.request' },
    );
  } catch (error) {
    // Two callers with the same key at the same instant: the index refused the
    // second. Return what the first created — the correct idempotent answer.
    if (isDuplicateKey(error)) {
      const raced = await Payout.findOne({ payeeType, ...payeeFilter, idempotencyKey: key });
      if (raced) return { payout: raced, duplicate: true, created: false };
    }
    throw error;
  }

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.PAYOUT_REQUESTED,
    resourceType: 'Payout',
    resourceId: created._id,
    message: `Payout ${created.payoutNumber} requested for ${created.amount} paise`,
    after: {
      payeeType,
      amount: created.amount,
      lines: created.lines.length,
      initiatedByAdmin,
    },
  }).catch(() => {});

  // After the commit. The payout is already claimed and authoritative; this
  // only tells the payee, and a notification failure cannot unclaim money.
  await emit(DOMAIN_EVENTS.PAYOUT_REQUESTED, { payoutId: created._id });

  return { payout: created, duplicate: false, created: true };
}

/* ========================================================================== *
 * K19/K20/K21 — talking to the rail
 * ========================================================================== */

/**
 * Instruct the provider, and record what it said.
 *
 * The provider call happens OUTSIDE any transaction. It is a network call to a
 * third party and can take seconds; holding a database transaction open across
 * it would lock the seller's ledger rows for the duration and turn a slow rail
 * into a platform-wide stall.
 *
 * A THROW IS UNKNOWN, NOT FAILURE. If the call itself blows up — DNS, socket,
 * anything — we do not know whether the instruction arrived. Treating that as
 * failure would release the claim and let a retry send the money a second time.
 * See mechanism 4 in the header.
 */
export async function processPayout(payoutId, { actorId = null, req } = {}) {
  const payout = await Payout.findById(payoutId);
  if (!payout) throw ApiError.notFound('Payout not found');

  if (payout.status === PAYOUT_STATUS.PAID) {
    return { payout, changed: false, alreadyPaid: true };
  }
  if (![PAYOUT_STATUS.REQUESTED, PAYOUT_STATUS.UNKNOWN].includes(payout.status)) {
    return { payout, changed: false, reason: `Payout is ${payout.status}` };
  }

  const provider = getPayoutProvider(payout.provider);

  /**
   * Claim the ATTEMPT, atomically.
   *
   * Two operators clicking "process" at the same moment, or a retry racing the
   * original: only one gets past this, so the rail is instructed once per
   * attempt. The provider's own idempotency key is the second line of defence,
   * not the first.
   */
  const attemptClaim = await Payout.updateOne(
    { _id: payout._id, status: { $in: [PAYOUT_STATUS.REQUESTED, PAYOUT_STATUS.UNKNOWN] } },
    {
      $set: { status: PAYOUT_STATUS.PROCESSING, processedAt: new Date() },
      $inc: { attempts: 1 },
      $push: { statusHistory: appendStatus(PAYOUT_STATUS.PROCESSING, { by: actorId }) },
    },
  );

  if (attemptClaim.modifiedCount === 0) {
    return { payout: await Payout.findById(payoutId), changed: false, reason: 'ALREADY_PROCESSING' };
  }

  const claimed = await Payout.findById(payoutId);

  let result;
  try {
    result = normaliseProviderResult(
      await provider.transfer({
        payout: claimed,
        beneficiaryId: claimed.destination?.providerBeneficiaryId,
        amount: claimed.amount,
        currency: claimed.currency,
        // DERIVED from _id. Identical on every retry. See mechanism 3.
        idempotencyKey: claimed.providerIdempotencyKey(),
      }),
    );
  } catch (error) {
    // Transport failure. We do not know what happened, so we say so.
    logger.error('Payout provider threw', {
      failure: FAILURE.PAYOUT,
      payoutId: String(payout._id),
      // The message only. Never the payload — it carries a beneficiary token.
      message: error.message,
    });
    result = {
      status: PROVIDER_PAYOUT_STATUS.UNKNOWN,
      providerReference: null,
      providerStatus: 'transport_error',
      failure: 'The payout provider could not be reached.',
    };
  }

  return applyProviderOutcome(claimed, result, { actorId, req });
}

/**
 * Turn a provider result into a settled state.
 *
 * The single place where PAID is written, and it is written only for
 * `SUCCEEDED`. Every other outcome leaves the money either claimed (UNKNOWN,
 * PROCESSING) or returned (FAILED) — never spent-but-unrecorded, and never
 * recorded-but-unspent.
 */
async function applyProviderOutcome(payout, result, { actorId = null, req } = {}) {
  const now = new Date();

  /* --- SUCCESS: the only path to PAID --------------------------------- */
  if (result.status === PROVIDER_PAYOUT_STATUS.SUCCEEDED) {
    await withTransaction(
      async (session) => {
        /**
         * CONDITIONAL on still being PROCESSING, so a duplicate outcome (a
         * retry and a reconciliation landing together) settles the records
         * once. `modifiedCount === 0` means somebody else already did it.
         */
        const settled = await Payout.updateOne(
          { _id: payout._id, status: PAYOUT_STATUS.PROCESSING },
          {
            $set: {
              status: PAYOUT_STATUS.PAID,
              providerReference: result.providerReference,
              providerStatus: result.providerStatus,
              completedAt: now,
              failureReason: null,
            },
            $push: { statusHistory: appendStatus(PAYOUT_STATUS.PAID, { by: actorId }) },
          },
          { session },
        );

        if (settled.modifiedCount === 0) return;

        if (payout.payeeType === PAYEE_TYPE.SELLER) {
          await SettlementLedgerEntry.updateMany(
            { payout: payout._id, state: LEDGER_STATE.PROCESSING },
            { $set: { state: LEDGER_STATE.PAID, paidAt: now } },
            { session },
          );

          await SellerBalance.updateOne(
            { seller: payout.seller },
            { $inc: { processing: -payout.amount, lifetimePaid: payout.amount } },
            { session },
          );
        } else {
          /**
           * PAYABLE -> PAID on the commission, conditional on it still being
           * PAYABLE and still claimed by THIS payout.
           *
           * This is the Phase H lifecycle completion K13 asks for, and it is
           * the only place in the codebase that writes COMMISSION_STATUS.PAID.
           * It happens here, after a provider said SUCCEEDED, and nowhere else
           * — so a PAID commission always has a successful payout behind it.
           */
          await Commission.updateMany(
            { payout: payout._id, status: COMMISSION_STATUS.PAYABLE },
            {
              $set: { status: COMMISSION_STATUS.PAID, paidAt: now },
              $push: {
                statusHistory: {
                  status: COMMISSION_STATUS.PAID,
                  at: now,
                  by: actorId,
                  note: `Paid in ${payout.payoutNumber}`,
                },
              },
            },
            { session },
          );
        }
      },
      { label: 'payout.succeed' },
    );

    await recordAudit({
      req,
      actor: actorId,
      action: AUDIT_ACTIONS.PAYOUT_SUCCEEDED,
      resourceType: 'Payout',
      resourceId: payout._id,
      message: `Payout ${payout.payoutNumber} completed`,
      // The provider REFERENCE is a reconciliation handle, not a secret.
      after: { amount: payout.amount, providerReference: result.providerReference },
    }).catch(() => {});

    await emit(DOMAIN_EVENTS.PAYOUT_PAID, { payoutId: payout._id });

    return { payout: await Payout.findById(payout._id), changed: true, status: PAYOUT_STATUS.PAID };
  }

  /* --- FAILURE: release the claim, money becomes payable again --------- */
  if (result.status === PROVIDER_PAYOUT_STATUS.FAILED) {
    await withTransaction(
      async (session) => {
        const failed = await Payout.updateOne(
          { _id: payout._id, status: PAYOUT_STATUS.PROCESSING },
          {
            $set: {
              status: PAYOUT_STATUS.FAILED,
              providerStatus: result.providerStatus,
              failureReason: result.failure ?? 'The payout provider rejected the transfer.',
              completedAt: now,
            },
            $push: {
              statusHistory: appendStatus(PAYOUT_STATUS.FAILED, { by: actorId, note: result.failure }),
            },
          },
          { session },
        );

        if (failed.modifiedCount === 0) return;

        /**
         * NO MONEY DISAPPEARS.
         *
         * The claimed records go back exactly where they came from, so the
         * balance returns to what it was before the request. The seller can
         * request again; nothing was lost and nothing was double-counted.
         */
        if (payout.payeeType === PAYEE_TYPE.SELLER) {
          await SettlementLedgerEntry.updateMany(
            { payout: payout._id, state: LEDGER_STATE.PROCESSING },
            { $set: { state: LEDGER_STATE.PAYABLE, payout: null } },
            { session },
          );

          await SellerBalance.updateOne(
            { seller: payout.seller },
            { $inc: { processing: -payout.amount, payable: payout.amount } },
            { session },
          );
        } else {
          // Commissions stay PAYABLE throughout — only the claim is released.
          await Commission.updateMany(
            { payout: payout._id, status: COMMISSION_STATUS.PAYABLE },
            { $set: { payout: null } },
            { session },
          );
        }
      },
      { label: 'payout.fail' },
    );

    await recordAudit({
      req,
      actor: actorId,
      action: AUDIT_ACTIONS.PAYOUT_FAILED,
      resourceType: 'Payout',
      resourceId: payout._id,
      message: `Payout ${payout.payoutNumber} failed: ${result.failure ?? 'rejected'}`,
      after: { amount: payout.amount, providerStatus: result.providerStatus },
    }).catch(() => {});

    // Tells the payee, and puts it on the administrators' exception queue.
    await emit(DOMAIN_EVENTS.PAYOUT_FAILED, { payoutId: payout._id });

    return { payout: await Payout.findById(payout._id), changed: true, status: PAYOUT_STATUS.FAILED };
  }

  /* --- UNKNOWN / still PROCESSING: keep the claim ---------------------- */

  const nextStatus =
    result.status === PROVIDER_PAYOUT_STATUS.PROCESSING
      ? PAYOUT_STATUS.PROCESSING
      : PAYOUT_STATUS.UNKNOWN;

  await Payout.updateOne(
    { _id: payout._id, status: PAYOUT_STATUS.PROCESSING },
    {
      $set: {
        status: nextStatus,
        providerReference: result.providerReference ?? payout.providerReference,
        providerStatus: result.providerStatus,
        failureReason: result.failure ?? null,
      },
      $push: { statusHistory: appendStatus(nextStatus, { by: actorId, note: result.failure }) },
    },
  );

  if (nextStatus === PAYOUT_STATUS.UNKNOWN) {
    await recordAudit({
      req,
      actor: actorId,
      action: AUDIT_ACTIONS.PAYOUT_UNKNOWN,
      resourceType: 'Payout',
      resourceId: payout._id,
      message: `Payout ${payout.payoutNumber} outcome unknown — awaiting reconciliation`,
      after: { amount: payout.amount, providerStatus: result.providerStatus },
    }).catch(() => {});

    /**
     * ADMINISTRATORS ONLY. The payee is deliberately not told that we do not
     * know whether they were paid — it is alarming, actionable by nobody, and
     * usually resolves within minutes once somebody asks the provider.
     */
    await emit(DOMAIN_EVENTS.PAYOUT_UNKNOWN, { payoutId: payout._id });
  }

  return { payout: await Payout.findById(payout._id), changed: true, status: nextStatus };
}

/**
 * Request and immediately attempt. The ordinary path.
 *
 * An idempotent replay returns the existing payout WITHOUT re-instructing the
 * rail: if it is already PAID there is nothing to do, and if it is in flight a
 * second instruction is exactly what must not happen.
 */
export async function requestAndProcess(args) {
  const requested = await requestPayout(args);

  if (requested.duplicate) return { ...requested, processed: false };

  const processed = await processPayout(requested.payout._id, {
    actorId: args.actorId,
    req: args.req,
  });

  return { ...requested, payout: processed.payout, processed: true, status: processed.status };
}

/* ========================================================================== *
 * K19 — retry
 * ========================================================================== */

/**
 * Retry a payout that failed or whose outcome is unknown.
 *
 * A FAILED payout released its claim, so retrying it would send a payout whose
 * lines no longer own any money. Rather than silently paying zero, this refuses
 * and points at the correct action: request a new payout, which claims whatever
 * is payable now.
 *
 * An UNKNOWN payout still holds its claim, so retrying IS the right move — and
 * it is safe precisely because the provider key is unchanged: if the first
 * instruction did land, the rail returns that same transfer rather than making
 * a second.
 */
export async function retryPayout(payoutId, { actorId = null, req } = {}) {
  const payout = await Payout.findById(payoutId);
  if (!payout) throw ApiError.notFound('Payout not found');

  if (payout.status === PAYOUT_STATUS.PAID) {
    return { payout, changed: false, alreadyPaid: true };
  }

  if (payout.status === PAYOUT_STATUS.FAILED) {
    throw ApiError.conflict(
      'This payout failed and its funds were returned to the payable balance. Request a new payout instead of retrying this one.',
    );
  }

  if (![PAYOUT_STATUS.REQUESTED, PAYOUT_STATUS.UNKNOWN].includes(payout.status)) {
    throw ApiError.conflict(`A payout that is ${payout.status} cannot be retried.`);
  }

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.PAYOUT_RETRIED,
    resourceType: 'Payout',
    resourceId: payout._id,
    message: `Payout ${payout.payoutNumber} retried (attempt ${payout.attempts + 1})`,
  }).catch(() => {});

  return processPayout(payoutId, { actorId, req });
}

/* ========================================================================== *
 * K23 — reconciliation
 * ========================================================================== */

/**
 * Ask the provider what really happened to a payout we are unsure about.
 *
 * The ONLY way an UNKNOWN payout is resolved. It is never resolved by
 * assumption, by a timeout, or by an operator's belief — because the two wrong
 * answers are "paid them twice" and "never paid them at all", and neither is
 * detectable from our own records. So we ask the party that knows.
 */
export async function reconcilePayout(payoutId, { actorId = null, req } = {}) {
  const payout = await Payout.findById(payoutId);
  if (!payout) throw ApiError.notFound('Payout not found');

  if (Payout.TERMINAL.includes(payout.status)) {
    return { payout, changed: false, reason: `Payout is already ${payout.status}` };
  }

  const provider = getPayoutProvider(payout.provider);
  const result = normaliseProviderResult(await provider.verify({ payout }));

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.PAYOUT_RECONCILED,
    resourceType: 'Payout',
    resourceId: payout._id,
    message: `Provider reports ${result.status} for ${payout.payoutNumber}`,
    after: { providerStatus: result.providerStatus, resolved: result.status },
  }).catch(() => {});

  // If it is still genuinely unknown, leave it alone — including its claim.
  if (result.status === PROVIDER_PAYOUT_STATUS.UNKNOWN) {
    return { payout, changed: false, reason: 'STILL_UNKNOWN', providerStatus: result.providerStatus };
  }

  /**
   * `applyProviderOutcome` is conditional on PROCESSING, so move the payout
   * there first. This is the one place a status is nudged rather than earned,
   * and it is safe because the very next thing that happens is the provider's
   * own verdict being applied.
   */
  await Payout.updateOne(
    { _id: payout._id, status: { $in: Payout.LIVE } },
    { $set: { status: PAYOUT_STATUS.PROCESSING } },
  );

  const refreshed = await Payout.findById(payoutId);
  return applyProviderOutcome(refreshed, result, { actorId, req });
}

/**
 * Payouts that need a human.
 *
 * UNKNOWN, plus anything that has been PROCESSING for longer than a rail should
 * plausibly take. The second half matters: a payout stuck in PROCESSING because
 * the process died mid-call looks healthy in every list until somebody asks why
 * a seller has not been paid.
 */
export async function listExceptions({ stuckMinutes = 30, limit = 100 } = {}) {
  const cutoff = new Date(Date.now() - stuckMinutes * 60 * 1000);

  const [unknown, stuck] = await Promise.all([
    Payout.find({ status: PAYOUT_STATUS.UNKNOWN }).sort({ createdAt: -1 }).limit(limit),
    Payout.find({ status: PAYOUT_STATUS.PROCESSING, processedAt: { $lte: cutoff } })
      .sort({ processedAt: 1 })
      .limit(limit),
  ]);

  return {
    unknown: unknown.map((payout) => payout.toAdminJSON()),
    stuck: stuck.map((payout) => payout.toAdminJSON()),
    total: unknown.length + stuck.length,
  };
}

/* ========================================================================== *
 * Cancellation
 * ========================================================================== */

/**
 * Cancel a payout that has not been instructed yet.
 *
 * REQUESTED only. Once the rail has been told, cancelling is the provider's
 * decision, not ours — and pretending otherwise would release the claim on
 * money that may already be moving.
 */
export async function cancelPayout(payoutId, { reason, actorId = null, req } = {}) {
  const payout = await Payout.findById(payoutId);
  if (!payout) throw ApiError.notFound('Payout not found');

  if (payout.status !== PAYOUT_STATUS.REQUESTED) {
    throw ApiError.conflict(
      `Only a payout that has not been sent to the provider can be cancelled. This one is ${payout.status}.`,
    );
  }

  await withTransaction(
    async (session) => {
      const cancelled = await Payout.updateOne(
        { _id: payout._id, status: PAYOUT_STATUS.REQUESTED },
        {
          $set: {
            status: PAYOUT_STATUS.CANCELLED,
            failureReason: reason ?? 'Cancelled before submission',
            completedAt: new Date(),
          },
          $push: { statusHistory: appendStatus(PAYOUT_STATUS.CANCELLED, { by: actorId, note: reason }) },
        },
        { session },
      );

      if (cancelled.modifiedCount === 0) return;

      if (payout.payeeType === PAYEE_TYPE.SELLER) {
        await SettlementLedgerEntry.updateMany(
          { payout: payout._id, state: LEDGER_STATE.PROCESSING },
          { $set: { state: LEDGER_STATE.PAYABLE, payout: null } },
          { session },
        );
        await SellerBalance.updateOne(
          { seller: payout.seller },
          { $inc: { processing: -payout.amount, payable: payout.amount } },
          { session },
        );
      } else {
        await Commission.updateMany({ payout: payout._id }, { $set: { payout: null } }, { session });
      }
    },
    { label: 'payout.cancel' },
  );

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.PAYOUT_CANCELLED,
    resourceType: 'Payout',
    resourceId: payout._id,
    message: `Payout ${payout.payoutNumber} cancelled: ${reason ?? 'no reason given'}`,
  }).catch(() => {});

  return Payout.findById(payoutId);
}

/* ========================================================================== *
 * Reads
 * ========================================================================== */

/**
 * An affiliate's payable position.
 *
 * Derived from Commission rows on demand rather than cached. Affordable because
 * an affiliate has orders of magnitude fewer commissions than a seller has
 * ledger entries — and a cache that is not needed is a cache that cannot drift.
 *
 * PHASE H's FIGURES, UNCHANGED. `netAmount` is `amount − reversedAmount`,
 * computed by Phase H. Nothing here recalculates a commission.
 */
export async function affiliateBalance(affiliateId) {
  const grouped = await Commission.aggregate([
    { $match: { affiliate: new mongoose.Types.ObjectId(String(affiliateId)) } },
    {
      $group: {
        _id: '$status',
        net: { $sum: { $subtract: ['$amount', '$reversedAmount'] } },
        count: { $sum: 1 },
      },
    },
  ]);

  const byStatus = Object.fromEntries(grouped.map((row) => [row._id, row]));
  const net = (status) => byStatus[status]?.net ?? 0;

  // Claimed by a live payout: payable money that is already spoken for.
  const claimed = await Commission.aggregate([
    {
      $match: {
        affiliate: new mongoose.Types.ObjectId(String(affiliateId)),
        status: COMMISSION_STATUS.PAYABLE,
        payout: { $ne: null },
      },
    },
    { $group: { _id: null, net: { $sum: { $subtract: ['$amount', '$reversedAmount'] } } } },
  ]);

  const processing = claimed[0]?.net ?? 0;
  const payable = net(COMMISSION_STATUS.PAYABLE);

  return {
    currency: 'INR',
    pending: net(COMMISSION_STATUS.PENDING),
    approved: net(COMMISSION_STATUS.APPROVED),
    payable,
    /** What can actually be requested right now. */
    available: Math.max(0, payable - processing),
    processing,
    paid: net(COMMISSION_STATUS.PAID),
    reversed: byStatus[COMMISSION_STATUS.REVERSED]?.net ?? 0,
  };
}

/** One payout, scoped to its owner. 404 for a stranger — never 403. */
/**
 * Exactly one payee — a seller or an affiliate — or the call is refused
 * (Security Fix 4). With neither, the owner clause used to vanish and any
 * payout matched; with both, it matched nobody's on purpose but said nothing.
 */
function assertOnePayee({ seller, affiliate }) {
  if (Boolean(seller) === Boolean(affiliate)) {
    throw ApiError.forbidden('Payouts are read for one seller or one affiliate.');
  }
}

export async function getForPayee(payoutId, { seller = null, affiliate = null } = {}) {
  if (Boolean(seller) === Boolean(affiliate)) throw ApiError.notFound('Payout not found');
  if (!mongoose.isValidObjectId(payoutId)) throw ApiError.notFound('Payout not found');

  const filter = { _id: payoutId };
  if (seller) filter.seller = seller;
  if (affiliate) filter.affiliate = affiliate;

  const payout = await Payout.findOne(filter);
  /**
   * 404, not 403. Telling a stranger "this payout exists but is not yours"
   * confirms the id is real, which turns a guessed id into an enumeration
   * oracle. The established convention across this codebase.
   */
  if (!payout) throw ApiError.notFound('Payout not found');
  return payout;
}

export async function listForPayee(
  { seller = null, affiliate = null },
  { page = 1, limit = 20, status } = {},
) {
  assertOnePayee({ seller, affiliate });
  const filter = {};
  if (seller) filter.seller = seller;
  if (affiliate) filter.affiliate = affiliate;
  if (status) filter.status = status;

  const [items, total] = await Promise.all([
    Payout.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
    Payout.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

export async function listForAdmin({ page = 1, limit = 20, status, payeeType, sellerId, affiliateId } = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (payeeType) filter.payeeType = payeeType;
  if (sellerId && mongoose.isValidObjectId(sellerId)) filter.seller = sellerId;
  if (affiliateId && mongoose.isValidObjectId(affiliateId)) filter.affiliate = affiliateId;

  const [items, total] = await Promise.all([
    Payout.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
    Payout.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

export async function loadForAdmin(payoutId) {
  if (!mongoose.isValidObjectId(payoutId)) throw ApiError.notFound('Payout not found');
  const payout = await Payout.findById(payoutId);
  if (!payout) throw ApiError.notFound('Payout not found');
  return payout;
}

/**
 * Platform-wide affiliate commission totals.
 *
 * Grouped in the database by status, netting each row's reversals. The
 * affiliate half of what the admin dashboard reports — kept separate from the
 * seller figures all the way up to the screen, because they are separate money.
 */
export async function affiliateTotals() {
  const grouped = await Commission.aggregate([
    {
      $group: {
        _id: '$status',
        net: { $sum: { $subtract: ['$amount', '$reversedAmount'] } },
        reversed: { $sum: '$reversedAmount' },
      },
    },
  ]);

  const byStatus = Object.fromEntries(grouped.map((row) => [row._id, row]));
  const net = (status) => byStatus[status]?.net ?? 0;

  return {
    pending: net(COMMISSION_STATUS.PENDING),
    approved: net(COMMISSION_STATUS.APPROVED),
    payable: net(COMMISSION_STATUS.PAYABLE),
    paid: net(COMMISSION_STATUS.PAID),
    reversed: grouped.reduce((sum, row) => sum + (row.reversed ?? 0), 0),
  };
}

/** Platform payout totals for the admin dashboard. Aggregated in the database. */
export async function payoutTotals() {
  const grouped = await Payout.aggregate([
    { $group: { _id: { payeeType: '$payeeType', status: '$status' }, total: { $sum: '$amount' }, count: { $sum: 1 } } },
  ]);

  const shape = () => ({ paid: 0, processing: 0, failed: 0, unknown: 0, requested: 0, count: 0 });
  const totals = { SELLER: shape(), AFFILIATE: shape() };

  for (const row of grouped) {
    const bucket = totals[row._id.payeeType];
    if (!bucket) continue;
    bucket.count += row.count;

    if (row._id.status === PAYOUT_STATUS.PAID) bucket.paid += row.total;
    else if (row._id.status === PAYOUT_STATUS.PROCESSING) bucket.processing += row.total;
    else if (row._id.status === PAYOUT_STATUS.FAILED) bucket.failed += row.total;
    else if (row._id.status === PAYOUT_STATUS.UNKNOWN) bucket.unknown += row.total;
    else if (row._id.status === PAYOUT_STATUS.REQUESTED) bucket.requested += row.total;
  }

  return totals;
}

export const payoutService = Object.freeze({
  requestPayout,
  requestAndProcess,
  processPayout,
  retryPayout,
  reconcilePayout,
  cancelPayout,
  listExceptions,
  affiliateBalance,
  affiliateTotals,
  getForPayee,
  listForPayee,
  listForAdmin,
  loadForAdmin,
  payoutTotals,
});

export default payoutService;
