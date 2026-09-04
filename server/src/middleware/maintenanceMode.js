import { PERMISSIONS } from '../constants/permissions.js';
import { optionalAuthenticate } from './authenticate.js';
import platformSettingsService from '../services/platformSettings.service.js';

/**
 * ==========================================================================
 *  MAINTENANCE MODE — real server state, not a banner.
 * ==========================================================================
 *
 * A frontend-only maintenance switch stops nothing: the API is still open and
 * anyone with curl walks straight past it. So the check lives here, in front of
 * every versioned route.
 *
 * WHAT STAYS OPEN WHILE MAINTENANCE IS ON
 * ---------------------------------------
 * Three things, and each one exists to prevent a specific way of locking the
 * platform out of its own recovery:
 *
 *   1. Every safe read (GET, HEAD, OPTIONS). Maintenance is about stopping
 *      WRITES during a migration or an incident. Blocking reads as well turns
 *      a partial outage into a total one for no extra safety, and preflight
 *      requests failing would break the admin console itself.
 *
 *   2. Authentication. Somebody has to be able to sign in to turn it off. A
 *      maintenance mode that blocks /auth/login is a locked door with the key
 *      inside.
 *
 *   3. Anything from a user holding ADMIN_PANEL_ACCESS. The people fixing the
 *      platform must be able to use it while it is down.
 *
 * Everything else — placing an order, paying, submitting a product — gets 503
 * with the operator's own message and a `Retry-After` header, so a client can
 * tell this apart from a crash.
 *
 * FAILING OPEN IS DELIBERATE
 * --------------------------
 * If the settings read fails, the request proceeds. A database blip must not
 * take the whole platform down through the component that was supposed to
 * manage a controlled outage.
 */

/** Methods that cannot change anything, and are therefore always allowed. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Paths that stay open regardless.
 *
 * Matched as a prefix against the path WITHIN the v1 router, since this is
 * mounted inside it. `/auth` covers login, refresh and logout — everything
 * needed to obtain the session that turns maintenance back off.
 */
const ALWAYS_OPEN = ['/auth', '/health'];

export async function maintenanceMode(req, res, next) {
  try {
    if (SAFE_METHODS.has(req.method)) return next();

    const path = req.path ?? '';
    if (ALWAYS_OPEN.some((prefix) => path.startsWith(prefix))) return next();

    // Cached, so the common case — maintenance OFF — costs one map lookup and
    // no database round trip on any request.
    const { enabled, message } = await platformSettingsService.maintenanceState();
    if (!enabled) return next();

    /**
     * ONLY NOW resolve who is asking.
     *
     * This middleware runs in front of the whole v1 router, before the module
     * routers call `authenticate` — so `req.auth` is not populated yet. To
     * recognise an administrator we have to resolve the token here.
     *
     * Doing that unconditionally would add a database read to every write in
     * the platform for a flag that is false almost always. Doing it only once
     * maintenance is ON confines the cost to the outage it exists for.
     *
     * `optionalAuthenticate` never rejects: an absent or invalid token simply
     * leaves `req.auth` unset, and the 503 below is the right answer for that.
     */
    await new Promise((resolve) => {
      optionalAuthenticate(req, res, () => resolve());
    });

    const permissions = req.auth?.permissions ?? [];
    if (permissions.includes(PERMISSIONS.ADMIN_PANEL_ACCESS)) return next();

    res.setHeader('Retry-After', '600');
    return res.status(503).json({
      success: false,
      message: message ?? 'The platform is temporarily unavailable for maintenance.',
      code: 'MAINTENANCE_MODE',
      requestId: req.id,
    });
  } catch {
    // Fail OPEN. See the note in the header.
    return next();
  }
}

export default maintenanceMode;
