import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuthContext } from './auth-context';
import { setSessionExpiredHandler } from '@/api/client';
import * as authApi from './auth.api';

/**
 * The single source of truth for "who is signed in".
 *
 * `status` is a three-state machine, not a boolean:
 *   'loading'         - the boot-time session restore is still running
 *   'authenticated'   - user is present
 *   'unauthenticated' - confirmed signed out
 *
 * The distinction matters: with a boolean, a protected route would redirect to
 * /login during the first render of every page load, bouncing signed-in users
 * out of deep links before the refresh call had a chance to answer.
 */

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState('loading');
  /** Why the session was ended from this side, for the sign-in page to say. */
  const [signOutNotice, setSignOutNotice] = useState(null);
  /**
   * The in-flight session restore, shared across mounts.
   *
   * A ref rather than a boolean flag, because the flag version deadlocked. See
   * the effect below.
   */
  const restorePromise = useRef(null);

  // Called by the axios interceptor when a refresh finally fails.
  useEffect(() => {
    setSessionExpiredHandler(() => {
      setUser(null);
      setStatus('unauthenticated');
    });
    return () => setSessionExpiredHandler(null);
  }, []);

  /**
   * Boot-time session restore: ONE request, and every mount settles from it.
   *
   * Two refresh calls would trip the backend's token-reuse detection, so the
   * request must not be repeated — but StrictMode double-invokes effects in
   * development, and the obvious guard deadlocks:
   *
   *   mount 1   starts the request, sets `attempted = true`
   *   unmount   cleanup sets that closure's `cancelled = true`
   *   mount 2   `attempted` is still true (the ref survives) -> early return
   *   response  the only handler left sees `cancelled` -> returns silently
   *   result    `status` stays 'loading' for ever; every gated route shows a
   *             spinner, and nobody can sign in on the dev server
   *
   * Sharing the PROMISE instead of blocking the second subscriber keeps the
   * single-flight property and removes the deadlock: mount 2 attaches its own
   * handlers, with its own `cancelled` still false, so whichever mount survives
   * is the one that settles the state.
   */
  useEffect(() => {
    let cancelled = false;

    restorePromise.current ??= authApi.restoreSession();

    restorePromise.current
      .then((payload) => {
        if (cancelled) return;
        setUser(payload.user ?? null);
        setStatus(payload.user ? 'authenticated' : 'unauthenticated');
      })
      .catch(() => {
        // No valid refresh cookie: a normal signed-out visitor.
        if (cancelled) return;
        setUser(null);
        setStatus('unauthenticated');
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (credentials) => {
    const payload = await authApi.login(credentials);
    setSignOutNotice(null);
    setUser(payload.user);
    setStatus('authenticated');
    return payload.user;
  }, []);

  const register = useCallback(async (credentials) => {
    const payload = await authApi.register(credentials);
    setUser(payload.user);
    setStatus('authenticated');
    return payload.user;
  }, []);

  const logout = useCallback(async () => {
    await authApi.logout();
    setUser(null);
    setStatus('unauthenticated');
  }, []);

  /**
   * Re-read the signed-in user after the SERVER has changed their roles.
   *
   * Becoming a seller and joining the affiliate programme both grant a role on
   * the server, but the `user.permissions` held here were captured at sign-in.
   * So every permission-gated route answered "Access denied" — to the person who
   * had just been granted access — until they happened to reload. The server was
   * right throughout (it re-reads roles on every request); only this copy was
   * stale.
   *
   * `/users/me` rather than `/auth/refresh`: a second refresh rotates the token
   * and can trip reuse detection, which is the hazard the restore effect above
   * exists to avoid.
   */
  /**
   * The server has already ended this session (a password change does). Drop
   * it here too, with no request — there is nothing left to ask for.
   *
   * `notice` is why. The route guard is what sends a signed-out visitor to the
   * sign-in page, so the reason has to reach the guard: a page that navigated
   * there itself would simply be overtaken by it, and the visitor would land
   * on a bare sign-in form with no idea the change had worked.
   */
  const endSession = useCallback((notice = null) => {
    authApi.forgetSession();
    setSignOutNotice(notice);
    setUser(null);
    setStatus('unauthenticated');
  }, []);

  const refreshUser = useCallback(async () => {
    const { user: fresh } = await authApi.getCurrentUser();
    if (fresh) setUser(fresh);
    return fresh ?? null;
  }, []);

  const value = useMemo(() => {
    const roles = user?.roles ?? [];
    const permissions = user?.permissions ?? [];

    return {
      user,
      status,
      isLoading: status === 'loading',
      isAuthenticated: status === 'authenticated',
      roles,
      permissions,

      /**
       * UI-level checks. These decide what to RENDER, never what is allowed —
       * the server re-authorises every request regardless of what the browser
       * believes.
       */
      hasRole: (...wanted) => wanted.flat().some((role) => roles.includes(role)),
      hasPermission: (...wanted) => wanted.flat().every((perm) => permissions.includes(perm)),
      hasAnyPermission: (...wanted) => wanted.flat().some((perm) => permissions.includes(perm)),

      login,
      register,
      logout,
      endSession,
      signOutNotice,
      refreshUser,
      setUser,
    };
  }, [user, status, signOutNotice, login, register, logout, endSession, refreshUser]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export default AuthProvider;
