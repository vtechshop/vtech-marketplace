import ApiError from '../utils/ApiError.js';
import { ACCOUNT_TYPE_MESSAGES, hasRoleConflict } from '../constants/roles.js';

/**
 * REFUSES THE AFFILIATE WORKSPACE TO A LEGACY VENDOR + AFFILIATE ACCOUNT.
 *
 * One account is one account type (docs/RBAC.md). New accounts can no longer
 * reach both roles: seller registration refuses affiliates, affiliate
 * activation refuses sellers, and role edits refuse the pair. Accounts that
 * already held both before that rule are resolved by an administrator
 * (`POST /admin/users/:userId/account-type`).
 *
 * Until then the web and mobile apps show such an account its Vendor
 * workspace only. This is the server half of that rule: without it, the
 * affiliate API was still reachable directly, including setting a payout
 * destination and requesting a payout.
 *
 * What it does NOT touch: commissions, referrals and balances are kept
 * exactly as they are (owner's rule: "Preserve all historical affiliate
 * commissions and unpaid earnings"), and the account's Vendor workspace is
 * unaffected. Once an administrator keeps one role, the refusal ends by
 * itself because the roles are re-read on every request.
 *
 * Must run after `authenticate`.
 */
export function refuseRoleConflict(req, _res, next) {
  if (!req.auth) {
    return next(ApiError.internal('refuseRoleConflict was used without authenticate()'));
  }
  if (hasRoleConflict(req.auth.roles)) {
    return next(
      ApiError.forbidden(ACCOUNT_TYPE_MESSAGES.ROLE_CONFLICT, {
        errors: [{ field: 'accountType', message: 'ROLE_CONFLICT' }],
      }),
    );
  }
  return next();
}

export default refuseRoleConflict;
