import User from '../models/User.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { ROLES, SELF_ASSIGNABLE_ROLES } from '../constants/roles.js';
import { recordAudit } from './auditLog.service.js';
import ApiError from '../utils/ApiError.js';
import { ERROR_CODES } from '../constants/httpStatus.js';
import {
  isEnforced,
  hasApprovedApplication,
  wasMovedToVerification,
} from './businessBuyerAccess.service.js';

/**
 * ==========================================================================
 *  BECOMING A BUSINESS BUYER, ON AN ACCOUNT THAT ALREADY EXISTS
 * ==========================================================================
 *
 * `B2B_BUYER` can be chosen at signup, and only there. A customer who found the
 * wholesale catalogue later was told at every turn that they "need a business
 * buyer account", with no way to get one short of registering a second time
 * under another email address — and splitting their orders between the two.
 *
 * This adds the role to the account the caller is already signed in to.
 *
 *   1. THE CALLER'S OWN ACCOUNT, AND NO OTHER. There is no user id to pass. The
 *      id comes from the authenticated request, so "upgrade somebody else" is
 *      not a request that can be expressed.
 *
 *   2. ADDED, NEVER REPLACED. `$addToSet`, exactly as `registerSeller` and the
 *      affiliate registration do: a customer who starts buying wholesale stays a
 *      customer, and an account that is also a seller or an affiliate keeps
 *      that too. The operator is idempotent in the database, so two requests at
 *      once still leave one `B2B_BUYER`.
 *
 *   3. NO WIDER THAN SIGNUP. This grants what the registration form already
 *      hands to anyone who picks "Business buyer", and it is tied to that rule
 *      on purpose: should `B2B_BUYER` ever stop being self-assignable there, it
 *      stops being self-assignable here in the same change.
 *
 * `tokenVersion` is deliberately NOT bumped, for the reason `registerSeller`
 * gives: `middleware/authenticate.js` re-reads the user and resolves permissions
 * from the live roles on every request, so the role takes effect on the very
 * next call. Bumping would end the session to no security gain. (An
 * ADMINISTRATOR changing somebody's roles does bump it — that is a different
 * act, by a different person, and it can take roles away.)
 */

/**
 * Add the business buyer role to the signed-in account.
 *
 * @param {string} userId  the authenticated caller — never a client-supplied id
 * @returns {Promise<{ user: import('mongoose').Document, changed: boolean }>}
 */
export async function registerBusinessBuyer(userId, { req } = {}) {
  if (!SELF_ASSIGNABLE_ROLES.includes(ROLES.B2B_BUYER)) {
    throw ApiError.forbidden('Business buyer access cannot be added to an account from here.');
  }

  // Phase 3: once verification is enforced the role comes only with an
  // administrator's approval of an application. This route then points there.
  if (await isEnforced()) {
    throw new ApiError(
      403,
      'Business buyer accounts now need verification. Apply from your account page with your PAN and GST certificate.',
      { code: ERROR_CODES.B2B_VERIFICATION_REQUIRED },
    );
  }

  // Phase 3: an account moved to verification by migration 031 cannot take the
  // role back here, even while the switch is still OFF — only approval of its
  // application returns it.
  if ((await wasMovedToVerification(userId)) && !(await hasApprovedApplication(userId))) {
    throw new ApiError(
      403,
      'Your business buyer account is being moved to verification. Complete your application from your account page.',
      { code: ERROR_CODES.B2B_VERIFICATION_REQUIRED },
    );
  }

  const user = await User.findById(userId);
  // `authenticate` has already loaded this account; it going missing between
  // the two reads is the only way to arrive here.
  if (!user) throw ApiError.notFound('Account not found');

  const before = [...user.roles];
  if (before.includes(ROLES.B2B_BUYER)) return { user, changed: false };

  // The database says whether THIS request is the one that added it. Two
  // requests arriving together both read the account without the role above;
  // only one of them modifies the document, and only that one is a change.
  const { modifiedCount } = await User.updateOne(
    { _id: user._id, roles: { $ne: ROLES.B2B_BUYER } },
    { $addToSet: { roles: ROLES.B2B_BUYER } },
  );
  const fresh = await User.findById(user._id);
  if (modifiedCount === 0) return { user: fresh, changed: false };

  await recordAudit({
    req,
    actor: user._id,
    action: AUDIT_ACTIONS.USER_ROLES_CHANGED,
    resourceType: 'User',
    resourceId: user._id,
    message: 'Business buyer role added by the account holder',
    before: { roles: before },
    after: { roles: [...fresh.roles] },
  }).catch(() => {});

  return { user: fresh, changed: true };
}

export default { registerBusinessBuyer };
