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
  const restoreRequest = useRef(null);

  // Called by the axios interceptor when a refresh finally fails.
  useEffect(() => {
    setSessionExpiredHandler(() => {
      setUser(null);
      setStatus('unauthenticated');
    });
    return () => setSessionExpiredHandler(null);
  }, []);

  // Boot-time session restore: ONE refresh call, applied by whichever mount is
  // still alive.
  //
  // StrictMode runs mount -> cleanup -> mount in development. The request is
  // shared through a ref rather than re-sent, because a second refresh call
  // would trip the backend's token-reuse detection and revoke the session. The
  // second mount must still subscribe: the first mount's cleanup has cancelled
  // ITS subscription, and skipping the effect entirely left no mount to apply
  // the result — status stayed 'loading' forever.
  useEffect(() => {
    let cancelled = false;

    restoreRequest.current ??= authApi.restoreSession();

    restoreRequest.current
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
