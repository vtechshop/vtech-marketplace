import crypto from 'node:crypto';
import PayoutProfile from '../models/PayoutProfile.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';
import env from '../config/env.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { getPayoutProvider } from './payout/providers/index.js';
import { BENEFICIARY_STATUS } from './payout/provider.contract.js';
import { PAYEE_TYPE, PAYOUT_DESTINATION_STATUS } from '../constants/status.js';

/**
 * ==========================================================================
 *  PAYOUT DESTINATION — the one function that ever sees a bank account number.
 * ==========================================================================
 *
 * AND IT DOES NOT KEEP IT.
 *
 * `upsert()` below receives an account number, passes it to the provider, and
 * lets it fall out of scope. It is not written to a document, not put in an
 * audit row, not logged, not included in an error message, and not returned.
 * The only things that survive the call are the provider's beneficiary token,
 * the last four digits, and a keyed fingerprint.
 *
 * WHY NOT JUST ENCRYPT IT
 * -----------------------
 * Because this codebase has no key management. No KMS, no envelope encryption,
 * no rotation, no separation between the key and the data it protects. An
 * `AES-256-GCM` call with a key from the same `.env` as the database URI
 * produces something that reads as "encrypted at rest" in a review and falls to
 * anyone who reaches the environment, a backup, or a heap dump.
 *
 * Inventing that and calling it secure would be worse than not having it, since
 * it stops the question being asked again. So the account number is not stored,
 * and the security property is structural rather than cryptographic: there is
 * nothing in the database to steal.
 *
 * This also happens to be the integration shape every real payout rail expects
 * — register a beneficiary, receive a token, address transfers to the token — so
 * it is not a workaround for a missing feature. See docs/SETTLEMENT.md for the
 * manual configuration a live deployment needs.
 *
 * -------------------------------------------------------------------------
 * WHY THE FINGERPRINT IS KEYED
 * -------------------------------------------------------------------------
 * "Have two sellers registered the same bank account?" is a real fraud signal
 * and answering it needs a comparable value. A plain SHA-256 of a nine-digit
 * account number is not one: the search space is a billion, which a laptop
 * exhausts in seconds, so an unkeyed digest is the account number with extra
 * steps. An HMAC under a server-held secret is not reversible without that
 * secret, and the secret is never in the database beside the values it protects.
 */

/**
 * The fingerprint key.
 *
 * Required in production; an ephemeral per-process value otherwise. That
 * asymmetry is deliberate: in development a fingerprint that does not survive a
 * restart is harmless, and generating one is better than shipping a default
 * that would eventually reach production and make every fingerprint forgeable.
 */
function fingerprintSecret() {
  if (env.PAYOUT_FINGERPRINT_SECRET) return env.PAYOUT_FINGERPRINT_SECRET;

  if (env.isProduction) {
    throw ApiError.serviceUnavailable(
      'PAYOUT_FINGERPRINT_SECRET is not configured. Payout destinations cannot be registered.',
    );
  }

  if (!fingerprintSecret.ephemeral) {
    fingerprintSecret.ephemeral = crypto.randomBytes(32).toString('hex');
    logger.warn(
      'PAYOUT_FINGERPRINT_SECRET is not set — using an ephemeral development key. ' +
        'Destination fingerprints will not survive a restart.',
    );
  }
  return fingerprintSecret.ephemeral;
}

/** Exported for Easy Split vendor onboarding, which must match the same accounts. */
export function fingerprintOf(accountNumber, ifsc) {
  return crypto
    .createHmac('sha256', fingerprintSecret())
    .update(`${String(ifsc).toUpperCase()}:${String(accountNumber)}`)
    .digest('hex');
}

/** The owner's existing destination, or null. */
/**
 * Exactly one owner — a seller or an affiliate (Security Fix 4). With neither,
 * this used to query `{ affiliate: null }`, which matches EVERY seller's
 * profile; `upsert` would then have treated a stranger's destination as the
 * caller's own.
 */
function assertOneOwner({ seller, affiliate }) {
  if (Boolean(seller) === Boolean(affiliate)) {
    throw ApiError.forbidden('A payout destination belongs to one seller or one affiliate.');
  }
}

export async function getFor({ seller = null, affiliate = null } = {}) {
  assertOneOwner({ seller, affiliate });
  const filter = seller ? { seller } : { affiliate };
  return PayoutProfile.findOne(filter);
}

/**
 * Create or replace a payout destination.
 *
 * REGISTERS WITH THE PROVIDER FIRST. If the rail refuses the details, nothing
 * is stored and the caller is told why — a rejected destination saved as
 * "unverified" would sit there looking like progress while every payout to it
 * fails.
 *
 * CHANGING ONE RESETS THE CLOCK. `lastChangedAt` moves, and
 * `payout.service.js` refuses to pay a destination inside the configured
 * cooling-off window. That is the account-takeover defence: compromise a login,
 * repoint the bank details, collect the next payout — the window gives the real
 * owner time to notice.
 *
 * @param {string} args.accountNumber  read, forwarded, and never persisted
 */
export async function upsert({
  payeeType,
  seller = null,
  affiliate = null,
  accountHolderName,
  accountNumber,
  ifsc,
  bankName = null,
  actorId = null,
  req,
} = {}) {
  // Before anything is sent to the provider.
  assertOneOwner({ seller, affiliate });

  if (!accountNumber || !/^\d{6,20}$/.test(String(accountNumber))) {
    throw ApiError.badRequest('Enter a valid bank account number.');
  }

  const provider = getPayoutProvider();
  const payeeRef = String(seller ?? affiliate);

  /**
   * The account number's entire lifetime is these few lines.
   *
   * Note that no `logger` call anywhere in this function takes the details, and
   * the failure branch below reports the provider's reason without echoing what
   * was submitted.
   */
  const registration = await provider.registerBeneficiary({
    accountHolderName,
    accountNumber,
    ifsc,
    payeeRef,
  });

  if (registration.status === BENEFICIARY_STATUS.REJECTED || !registration.beneficiaryId) {
    throw ApiError.badRequest(
      registration.failure ?? 'The bank could not verify these account details.',
    );
  }

  const last4 = String(accountNumber).slice(-4);
  const fingerprint = fingerprintOf(accountNumber, ifsc);

  const existing = await getFor({ seller, affiliate });
  const before = existing
    ? { last4: existing.last4, ifsc: existing.ifsc, status: existing.status }
    : null;

  /**
   * A fraud signal, logged rather than blocked.
   *
   * Two payees legitimately sharing an account happens — a person who sells and
   * also promotes, a family business with two storefronts. Refusing outright
   * would break those; ignoring it entirely would miss the case where it is one
   * fraudster with ten seller accounts. So it is surfaced for a human.
   */
  const shared = await PayoutProfile.findOne({
    fingerprint,
    ...(seller ? { seller: { $ne: seller } } : { affiliate: { $ne: affiliate } }),
  });

  if (shared) {
    logger.warn('Payout destination is shared with another payee', {
      // Ids only. Never the fingerprint, never the account.
      payeeRef,
      otherProfileId: String(shared._id),
    });
  }

  const now = new Date();

  const profile = await PayoutProfile.findOneAndUpdate(
    seller ? { seller } : { affiliate },
    {
      $set: {
        payeeType,
        seller,
        affiliate,
        accountHolderName,
        bankName,
        last4,
        ifsc: String(ifsc).toUpperCase(),
        provider: provider.name,
        providerBeneficiaryId: registration.beneficiaryId,
        fingerprint,
        status:
          registration.status === BENEFICIARY_STATUS.VERIFIED
            ? PAYOUT_DESTINATION_STATUS.VERIFIED
            : PAYOUT_DESTINATION_STATUS.PENDING,
        verifiedAt: registration.status === BENEFICIARY_STATUS.VERIFIED ? now : null,
        rejectionReason: null,
        lastChangedAt: now,
      },
      $inc: { changeCount: 1 },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );

  /**
   * The audit row records THAT it changed and to which masked account — never
   * the number, and never the fingerprint. An audit log is kept forever and
   * read by more people than the record it describes.
   */
  await recordAudit({
    req,
    actor: actorId,
    seller,
    action: AUDIT_ACTIONS.PAYOUT_DESTINATION_CHANGED,
    resourceType: 'PayoutProfile',
    resourceId: profile._id,
    message: `Payout destination set to ${profile.bankName ?? 'bank'} ••••${last4}`,
    before,
    after: { last4, ifsc: profile.ifsc, status: profile.status },
  }).catch(() => {});

  return profile;
}

/**
 * An administrator's verdict on a destination.
 *
 * Exists for the manual-review case a real rail eventually produces — a
 * beneficiary that comes back PENDING and needs a human. It cannot invent a
 * beneficiary token, so a destination the provider never accepted still cannot
 * be paid: `isPayable()` requires both VERIFIED and a token.
 */
export async function review(profileId, { decision, reason, actorId = null, req } = {}) {
  const profile = await PayoutProfile.findById(profileId);
  if (!profile) throw ApiError.notFound('Payout destination not found');

  const before = { status: profile.status };

  profile.status =
    decision === 'APPROVE'
      ? PAYOUT_DESTINATION_STATUS.VERIFIED
      : PAYOUT_DESTINATION_STATUS.REJECTED;
  profile.verifiedAt = decision === 'APPROVE' ? new Date() : null;
  profile.rejectionReason = decision === 'APPROVE' ? null : (reason ?? 'Rejected on review');

  await profile.save();

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.PAYOUT_DESTINATION_CHANGED,
    resourceType: 'PayoutProfile',
    resourceId: profile._id,
    message: `Payout destination ${profile.status.toLowerCase()}`,
    before,
    after: { status: profile.status },
  }).catch(() => {});

  return profile;
}

export const payoutProfileService = Object.freeze({
  getFor,
  upsert,
  review,
  PAYEE_TYPE,
});

export default payoutProfileService;
