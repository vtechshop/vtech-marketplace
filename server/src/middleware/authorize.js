import ApiError from '../utils/ApiError.js';
import { hasPermission } from '../constants/permissions.js';
import { ROLES } from '../constants/roles.js';

/**
 * RBAC guards. All of these run AFTER `authenticate`.
 *
 * Prefer `authorize(...)` (permission-based) in feature routes.
 * `requireRole(...)` exists for the few genuinely role-shaped cases, such as
 * mounting the admin router.
 */

function requireAuthContext(req) {
  if (!req.auth) {
    // A programming error, not a user error: the route forgot `authenticate`.
    throw ApiError.internal('authorize() was used without authenticate()');
  }
}

/**
 * Requires ALL of the given permissions.
 *
 *   router.post('/products', authenticate, authorize(PERMISSIONS.CATALOG_MANAGE), create)
 */
export function authorize(...permissions) {
  const required = permissions.flat();

  return tagRequired(function authorizeMiddleware(req, _res, next) {
    requireAuthContext(req);

    const missing = required.filter((permission) => !req.auth.permissions.includes(permission));

    if (missing.length > 0) {
      return next(
        ApiError.forbidden('You do not have permission to perform this action', {
          errors: missing.map((permission) => ({ permission, message: 'Missing permission' })),
        }),
      );
    }

    return next();
  }, required);
}

/**
 * Records what an `authorize()` middleware requires, read-only, on the
 * function itself. Nothing at run time reads it; the route-coverage contract
 * test (tests/contract/routeGuards.contract.test.js) uses it to prove every
 * admin route sits behind ADMIN_PANEL_ACCESS.
 */
function tagRequired(middleware, required) {
  Object.defineProperty(middleware, 'requiredPermissions', {
    value: Object.freeze([...required]),
    enumerable: false,
  });
  return middleware;
}

/** Requires AT LEAST ONE of the given permissions. */
export function authorizeAny(...permissions) {
  const accepted = permissions.flat();

  return function authorizeAnyMiddleware(req, _res, next) {
    requireAuthContext(req);

    const allowed = accepted.some((permission) => req.auth.permissions.includes(permission));
    if (!allowed) {
      return next(ApiError.forbidden('You do not have permission to perform this action'));
    }

    return next();
  };
}

/** Requires the user to hold at least one of the given roles. */
export function requireRole(...roles) {
  const accepted = roles.flat();

  return function requireRoleMiddleware(req, _res, next) {
    requireAuthContext(req);

    const allowed = accepted.some((role) => req.auth.roles.includes(role));
    if (!allowed) {
      return next(ApiError.forbidden('This area is restricted'));
    }

    return next();
  };
}

export const requireAdmin = requireRole(ROLES.ADMIN);

/**
 * Ownership check for `/:userId`-style routes.
 *
 * Lets a user act on their own resource, and lets anyone holding
 * `overridePermission` (typically an admin) act on anyone's. Most "can they
 * touch this record?" questions in the marketplace reduce to this shape.
 */
export function requireSelfOr(overridePermission, paramName = 'userId') {
  return function requireSelfOrMiddleware(req, _res, next) {
    requireAuthContext(req);

    const isSelf = req.params[paramName] === req.auth.userId;
    if (isSelf || hasPermission(req.auth.roles, overridePermission)) {
      return next();
    }

    return next(ApiError.forbidden('You can only access your own resources'));
  };
}

export default authorize;
