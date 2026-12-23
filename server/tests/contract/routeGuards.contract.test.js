import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Router } from 'express';

/**
 * ==========================================================================
 *  CONTRACT: EVERY SELLER, ADMIN AND AFFILIATE ROUTE CARRIES ITS GUARD
 * ==========================================================================
 *
 * Seller isolation is enforced in the services (every query is filtered by the
 * seller the SESSION resolves), and that only holds while every `/vendor` route
 * resolves the seller from the session in the first place. This test walks the
 * real routers and fails when a route is added without its guard:
 *
 *   /vendor/*     authenticate + one of requireSellerContext,
 *                 attachSellerContext, requireSellerIdentity
 *   /admin/*      authenticate + authorize(ADMIN_PANEL_ACCESS)
 *   /affiliate/*  authenticate, and refuseRoleConflict on every workspace route
 *
 * A route that is deliberately different goes in an ALLOWLIST below, with the
 * reason. Adding to an allowlist is a security decision; make it in review.
 *
 * HOW THE PATHS ARE KNOWN. Express 5 does not keep a mounted path on its
 * layers, so `Router.prototype.use` and `.route` are wrapped while the route
 * files load, recording the path each layer was registered with. The wrappers
 * call the originals unchanged and are removed afterwards.
 */

const originalUse = Router.prototype.use;
const originalRoute = Router.prototype.route;

let guards;
let routers;

beforeAll(async () => {
  Router.prototype.use = function recordUse(...args) {
    const first = args[0];
    const path = typeof first === 'string' ? first : Array.isArray(first) ? first.join('|') : '/';
    const before = this.stack.length;
    const result = originalUse.apply(this, args);
    for (const layer of this.stack.slice(before)) layer.mountPath = path;
    return result;
  };
  Router.prototype.route = function recordRoute(path) {
    const route = originalRoute.call(this, path);
    this.stack[this.stack.length - 1].mountPath = path;
    return route;
  };

  try {
    const [authn, sellerContext, accountType, permissions, vendor, admin, affiliate] =
      await Promise.all([
        import('../../src/middleware/authenticate.js'),
        import('../../src/middleware/sellerContext.js'),
        import('../../src/middleware/accountType.js'),
        import('../../src/constants/permissions.js'),
        import('../../src/modules/vendor/vendor.routes.js'),
        import('../../src/modules/admin/admin.routes.js'),
        import('../../src/modules/affiliate/affiliate.routes.js'),
      ]);
    guards = {
      authenticate: authn.authenticate,
      seller: new Set([
        sellerContext.requireSellerContext,
        sellerContext.attachSellerContext,
        sellerContext.requireSellerIdentity,
      ]),
      refuseRoleConflict: accountType.refuseRoleConflict,
      adminPanel: permissions.PERMISSIONS.ADMIN_PANEL_ACCESS,
    };
    routers = { vendor: vendor.default, admin: admin.default, affiliate: affiliate.default };
  } finally {
    Router.prototype.use = originalUse;
    Router.prototype.route = originalRoute;
  }
});

afterAll(() => {
  Router.prototype.use = originalUse;
  Router.prototype.route = originalRoute;
});

const join = (prefix, path) => {
  const joined = `${prefix}/${path ?? ''}`.replace(/\/+/g, '/');
  return joined.length > 1 ? joined.replace(/\/$/, '') : joined;
};

/**
 * A middleware registered at `scope` runs for a layer registered at `path`.
 * An array scope (`router.use(['/a', '/b'], fn)`) was recorded as `/a|/b`.
 */
const covers = (scope, path) =>
  String(scope)
    .split('|')
    .some((one) => one === '/' || path === one || String(path).startsWith(`${one}/`));

/**
 * Every route in a router, with every function that runs before its handler:
 * middleware inherited from the routers above it, middleware registered
 * earlier on its own router, and the route's own chain.
 */
function collectRoutes(stack, prefix = '', inherited = []) {
  const routes = [];
  const earlier = [];

  for (const layer of stack) {
    const path = layer.mountPath ?? layer.route?.path ?? '/';
    const applicable = earlier
      .filter((entry) => covers(entry.scope, path))
      .map((entry) => entry.fn);

    if (layer.route) {
      const methods = Object.keys(layer.route.methods)
        .filter((method) => layer.route.methods[method])
        .map((method) => method.toUpperCase());
      routes.push({
        label: `${methods.join(',')} ${join(prefix, path)}`,
        path: join(prefix, path),
        methods,
        chain: [...inherited, ...applicable, ...layer.route.stack.map((entry) => entry.handle)],
      });
    } else if (Array.isArray(layer.handle?.stack)) {
      routes.push(
        ...collectRoutes(layer.handle.stack, join(prefix, path), [...inherited, ...applicable]),
      );
    } else {
      earlier.push({ scope: path, fn: layer.handle });
    }
  }
  return routes;
}

const describeChain = (route) => route.chain.map((fn) => fn.name || '(anonymous)').join(' → ');

describe('route guards', () => {
  it('/vendor: every route resolves the seller from the session', () => {
    /**
     * POST /register is where a signed-in account BECOMES a seller, so there is
     * no seller profile to resolve yet. The service refuses a second profile,
     * an affiliate account, and a closed registration.
     */
    const ALLOWLIST = new Set(['POST /register']);

    const routes = collectRoutes(routers.vendor.stack);
    expect(routes.length, 'the walker found the vendor routes').toBeGreaterThan(80);

    const missing = routes.filter((route) => {
      if (ALLOWLIST.has(route.label)) return false;
      const authed = route.chain.includes(guards.authenticate);
      const seller = route.chain.some((fn) => guards.seller.has(fn));
      return !(authed && seller);
    });
    expect(missing.map((route) => `${route.label}: ${describeChain(route)}`)).toEqual([]);

    for (const label of ALLOWLIST) {
      const route = routes.find((entry) => entry.label === label);
      expect(route, `${label} is still a route`).toBeTruthy();
      expect(route.chain.includes(guards.authenticate), `${label} still needs a session`).toBe(
        true,
      );
    }
  });

  it('/admin: every route requires a session and ADMIN_PANEL_ACCESS', () => {
    const routes = collectRoutes(routers.admin.stack);
    expect(routes.length, 'the walker found the admin routes').toBeGreaterThan(100);

    const missing = routes.filter((route) => {
      const authed = route.chain.includes(guards.authenticate);
      const panel = route.chain.some((fn) =>
        (fn.requiredPermissions ?? []).includes(guards.adminPanel),
      );
      return !(authed && panel);
    });
    expect(missing.map((route) => `${route.label}: ${describeChain(route)}`)).toEqual([]);
  });

  it('/affiliate: every workspace route refuses an unresolved VENDOR + AFFILIATE account', () => {
    /**
     * Open to such an account on purpose:
     *   POST /register   refuses everybody (applications start at sign-up)
     *   POST /attribute  a SHOPPER attaching a referral code; nothing affiliate-side
     *   GET  /me         the apps read the affiliate status here to show the notice
     *   /notifications   the account's inbox
     */
    const ALLOWLIST = new Set(['POST /register', 'POST /attribute', 'GET /me']);
    const isInbox = (route) =>
      route.path === '/notifications' || route.path.startsWith('/notifications/');

    const routes = collectRoutes(routers.affiliate.stack);
    expect(routes.length, 'the walker found the affiliate routes').toBeGreaterThan(12);

    const unauthenticated = routes.filter((route) => !route.chain.includes(guards.authenticate));
    expect(unauthenticated.map((route) => route.label)).toEqual([]);

    const unguarded = routes.filter(
      (route) =>
        !ALLOWLIST.has(route.label) &&
        !isInbox(route) &&
        !route.chain.includes(guards.refuseRoleConflict),
    );
    expect(unguarded.map((route) => `${route.label}: ${describeChain(route)}`)).toEqual([]);

    for (const label of ALLOWLIST) {
      expect(
        routes.some((route) => route.label === label),
        `${label} is still a route`,
      ).toBe(true);
    }
  });
});
