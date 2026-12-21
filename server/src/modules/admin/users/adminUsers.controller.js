import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import adminUsersService from '../../../services/adminUsers.service.js';

/**
 * Administrative user management. Person 2.
 *
 * EVERY DECISION IS MADE IN THE SERVICE, NOT HERE
 * -----------------------------------------------
 * Self-suspension, the last-administrator rule and role validation all live in
 * `adminUsers.service.js`. This file reads the validated request, names the
 * actor from `req.auth.userId`, and shapes the response. That split is the
 * point: a rule enforced in a controller is a rule that a second controller
 * calling the same service will not have.
 *
 * THE ACTOR IS ALWAYS THE TOKEN, NEVER THE BODY
 * ---------------------------------------------
 * `actorId: req.auth.userId` on every mutation. No endpoint here accepts an
 * actor, a role, a permission set or a status from the request — the schemas do
 * not declare those fields, so Zod strips them before a controller sees them.
 */

/** GET /admin/users */
export const listUsers = asyncHandler(async (req, res) => {
  const { page, limit, search, role, status, roleConflict } = req.validated.query;
  const result = await adminUsersService.list({ page, limit, search, role, status, roleConflict });

  return sendPaginated(res, {
    items: result.items.map((user) => adminUsersService.toAdminUserJSON(user)),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Users fetched',
  });
});

/** GET /admin/users/:userId */
export const getUser = asyncHandler(async (req, res) => {
  const { user, profiles } = await adminUsersService.getById(req.validated.params.userId);

  return sendSuccess(res, {
    message: 'User fetched',
    data: { user: adminUsersService.toAdminUserJSON(user, { profiles }) },
  });
});

/**
 * POST /admin/users/:userId/suspend
 *
 * A reason is REQUIRED by the schema. Suspending an account is visible to the
 * person it happens to and is the sort of decision that gets questioned weeks
 * later; an audit row that says only "suspended" answers nothing.
 */
export const suspendUser = asyncHandler(async (req, res) => {
  const user = await adminUsersService.suspend(req.validated.params.userId, {
    actorId: req.auth.userId,
    reason: req.validated.body.reason,
    req,
  });

  return sendSuccess(res, {
    message: 'User suspended',
    data: { user: adminUsersService.toAdminUserJSON(user) },
  });
});

/** POST /admin/users/:userId/reactivate */
export const reactivateUser = asyncHandler(async (req, res) => {
  const user = await adminUsersService.reactivate(req.validated.params.userId, {
    actorId: req.auth.userId,
    reason: req.validated.body.reason,
    req,
  });

  return sendSuccess(res, {
    message: 'User reactivated',
    data: { user: adminUsersService.toAdminUserJSON(user) },
  });
});

/**
 * PATCH /admin/users/:userId/roles
 *
 * Behind `ROLE_MANAGE`, which is a different permission from the `USER_MANAGE`
 * that guards suspension. Approving or blocking an account is day-to-day
 * moderation; minting an administrator is not, and the two should not travel
 * together on one credential.
 */
export const setUserRoles = asyncHandler(async (req, res) => {
  const user = await adminUsersService.setRoles(
    req.validated.params.userId,
    req.validated.body.roles,
    { actorId: req.auth.userId, req },
  );

  return sendSuccess(res, {
    message: 'Roles updated',
    data: { user: adminUsersService.toAdminUserJSON(user) },
  });
});

/**
 * POST /admin/users/:userId/account-type
 *
 * Resolve a legacy account holding both VENDOR and AFFILIATE by naming the one
 * it keeps. Behind `ROLE_MANAGE`, like the roles endpoint: it changes roles.
 * Every rule (no conflict, open orders, unpaid money, self-edit) is in the
 * service.
 */
export const resolveAccountType = asyncHandler(async (req, res) => {
  const user = await adminUsersService.resolveAccountType(req.validated.params.userId, {
    keep: req.validated.body.keep,
    reason: req.validated.body.reason,
    actorId: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: 'Account type resolved',
    data: { user: adminUsersService.toAdminUserJSON(user) },
  });
});

/** POST /admin/users/:userId/revoke-sessions */
export const revokeSessions = asyncHandler(async (req, res) => {
  const user = await adminUsersService.revokeSessions(req.validated.params.userId, {
    actorId: req.auth.userId,
    reason: req.validated.body.reason,
    req,
  });

  return sendSuccess(res, {
    message: 'All sessions revoked',
    data: { user: adminUsersService.toAdminUserJSON(user) },
  });
});
