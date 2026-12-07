import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { verifyAccessToken } from '../utils/token.js';
import { resolvePermissions } from '../constants/permissions.js';
import asyncHandler from '../utils/asyncHandler.js';
import { attachUserToContext } from './requestContext.js';

/**
 * Verifies the bearer token and attaches `req.user`.
 *
 * The user is re-read from the database on every request rather than trusted
 * from the token payload. That costs one indexed lookup and buys correctness:
 * a suspended account or a revoked role takes effect immediately instead of
 * lingering until the access token expires.
 */

function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;

  const token = header.slice(7).trim();
  return token || null;
}

export const authenticate = asyncHandler(async (req, _res, next) => {
  const token = extractBearerToken(req);

  if (!token) {
    throw ApiError.unauthorized('Authentication required');
  }

  const payload = verifyAccessToken(token);
  const user = await User.findById(payload.sub);

  if (!user) {
    throw ApiError.unauthorized('Account no longer exists');
  }

  if (user.status === 'SUSPENDED') {
    throw ApiError.forbidden('This account has been suspended');
  }

  // Password change / role change / forced logout invalidates old tokens.
  if (payload.tokenVersion !== user.tokenVersion) {
    throw ApiError.unauthorized('Session is no longer valid, please sign in again');
  }

  req.user = user;
  req.auth = {
    userId: user._id.toString(),
    roles: user.roles,
    permissions: resolvePermissions(user.roles),
    // Which of the user's sign-ins this request came from. Identifies; grants
    // nothing. Null for a token issued before session ids existed.
    sessionId: typeof payload.sid === 'string' ? payload.sid : null,
  };

  /**
   * Phase 7. Identity is not known when the correlation context is opened —
   * this middleware is what discovers it — so it is recorded here. Every log
   * line written downstream, including ones in services that never see a `req`,
   * then carries who the request was for. The id only; see requestContext.js.
   */
  attachUserToContext(req.auth.userId);

  return next();
});

/**
 * Attaches `req.user` when a valid token is present, but never rejects.
 *
 * For endpoints that serve everyone yet personalise for signed-in users —
 * a product listing showing B2B pricing to a B2B buyer, for instance.
 */
export const optionalAuthenticate = asyncHandler(async (req, _res, next) => {
  const token = extractBearerToken(req);
  if (!token) return next();

  try {
    const payload = verifyAccessToken(token);
    const user = await User.findById(payload.sub);

    if (user && user.status !== 'SUSPENDED' && payload.tokenVersion === user.tokenVersion) {
      req.user = user;
      req.auth = {
        userId: user._id.toString(),
        roles: user.roles,
        permissions: resolvePermissions(user.roles),
        sessionId: typeof payload.sid === 'string' ? payload.sid : null,
      };
      attachUserToContext(req.auth.userId);
    }
  } catch {
    // An invalid token is treated as no token here, by design.
  }

  return next();
});

export default authenticate;
