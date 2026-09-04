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
  const restoreAttempted = useRef(false);

  // Called by the axios interceptor when a refresh finally fails.
  useEffect(() => {
    setSessionExpiredHandler(() => {
      setUser(null);
      setStatus('unauthenticated');
    });
    return () => setSessionExpiredHandler(null);
  }, []);

  // Boot-time session restore, exactly once (StrictMode double-invokes effects
  // in development, and two refresh calls would trip the backend's
  // token-reuse detection).
  useEffect(() => {
    if (restoreAttempted.current) return;
    restoreAttempted.current = true;

    let cancelled = false;

    authApi
      .restoreSession()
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
      setUser,
    };
  }, [user, status, login, register, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export default AuthProvider;
