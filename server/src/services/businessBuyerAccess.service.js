import mongoose from 'mongoose';
import BusinessBuyerApplication from '../models/BusinessBuyerApplication.js';
import ApiError from '../utils/ApiError.js';
import { ERROR_CODES } from '../constants/httpStatus.js';
import { CHANNELS } from '../constants/status.js';
import { BUYER_APPLICATION_STATUS } from '../constants/b2bVerification.js';
import { b2bVerificationConfig } from './platformSettings.service.js';

/**
 * ==========================================================================
 *  WHO MAY BUY WHOLESALE (Phase 3)
 * ==========================================================================
 *
 * The one place that answers "is this account an approved business buyer?".
 * Every wholesale write — creating or submitting an RFQ, answering a
 * clarification, countering or accepting a quotation, creating the order,
 * opening or writing a conversation, paying a wholesale order — asks here, in
 * the SERVICE, so no route, app or script can go around it.
 *
 * While `b2bVerification.enforced` is OFF every check passes and the platform
 * behaves exactly as before (the route permissions still apply). That is what
 * makes it safe to deploy before migration 031 has run.
 */

const STATUS = BUYER_APPLICATION_STATUS;

const MESSAGES = Object.freeze({
  NONE: 'Wholesale buying needs an approved business buyer account. Apply from your account page.',
  [STATUS.DRAFT]:
    'Your business buyer application is not submitted yet. Complete it from your account page.',
  [STATUS.PENDING]:
    'Your business buyer application is being reviewed. Wholesale buying opens once it is approved.',
  [STATUS.CHANGES_REQUESTED]:
    'Your business buyer application needs changes. Update it from your account page.',
  [STATUS.REJECTED]:
    'Your business buyer application was not approved. See your account page for details.',
  [STATUS.REVOKED]: 'Your business buyer access was withdrawn. See your account page for details.',
});

export async function isEnforced({ fresh = false } = {}) {
  return (await b2bVerificationConfig({ fresh })).enforced;
}

/** The most recent application of an account, or null. */
export async function latestApplication(userId) {
  if (!mongoose.isValidObjectId(userId)) return null;
  return BusinessBuyerApplication.findOne({ user: userId }).sort({ createdAt: -1, _id: -1 });
}

/** True when the account has an APPROVED application (regardless of the switch). */
export async function hasApprovedApplication(userId) {
  if (!mongoose.isValidObjectId(userId)) return false;
  const found = await BusinessBuyerApplication.exists({ user: userId, status: STATUS.APPROVED });
  return Boolean(found);
}

/**
 * True when migration 031 moved this account to verification (its application
 * is marked legacy). Such an account gets the role back only by approval —
 * even while the switch is still OFF, so the window between the migration and
 * switching ON cannot be used to undo it.
 */
export async function wasMovedToVerification(userId) {
  if (!mongoose.isValidObjectId(userId)) return false;
  const found = await BusinessBuyerApplication.exists({
    user: userId,
    'legacy.migratedAt': { $ne: null },
  });
  return Boolean(found);
}

function refusal(status) {
  return new ApiError(403, MESSAGES[status] ?? MESSAGES.NONE, {
    code: ERROR_CODES.B2B_VERIFICATION_REQUIRED,
  });
}

/**
 * Refuses unless the account may buy wholesale. A no-op while verification
 * is not enforced.
 */
export async function assertApprovedBuyer(userId) {
  if (!(await isEnforced())) return;
  if (await hasApprovedApplication(userId)) return;
  const latest = await latestApplication(userId);
  throw refusal(latest?.status ?? null);
}

/**
 * Paying an order. Retail orders are never affected. A wholesale order may be
 * paid by an approved buyer, or — the one exception (owner's decision 3) — by
 * an account moved to verification by migration 031, for an order recorded
 * then as already created from a quotation accepted before the move.
 */
export async function assertCanPayOrder(order, userId) {
  if (!order || order.channel !== CHANNELS.B2B) return;
  if (!(await isEnforced())) return;
  if (await hasApprovedApplication(userId)) return;

  const exempt = await BusinessBuyerApplication.exists({
    user: userId,
    'legacy.payableOrders': order._id,
  });
  if (exempt) return;

  const latest = await latestApplication(userId);
  throw refusal(latest?.status ?? null);
}

export const businessBuyerAccess = Object.freeze({
  isEnforced,
  latestApplication,
  hasApprovedApplication,
  wasMovedToVerification,
  assertApprovedBuyer,
  assertCanPayOrder,
});

export default businessBuyerAccess;
