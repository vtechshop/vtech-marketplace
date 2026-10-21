import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, setAccessToken, setSessionLostHandler, ApiError } from '../api/client';
import { ENDPOINTS } from '../api/endpoints';
import { sessionStore, type SessionUser } from './session';
import { unregisterDevice } from '../features/notifications/deviceRegistration';

/**
 * ==========================================================================
 *  AUTHENTICATION  (Phase P4)
 * ==========================================================================
 *
 * The app's session state, and nothing else. It holds no permission logic: the
 * server decides what a role may do and re-reads the user on every
 * authenticated request, so a client that edited its own `roles` array would
 * gain exactly nothing.
 *
 * ---------------------------------------------------------------------------
 * LAUNCH: THREE OUTCOMES, ONE OF WHICH IS EASY TO GET WRONG
 * ---------------------------------------------------------------------------
 *   1. No stored refresh token          → signed out. Show the app anonymously.
 *   2. Stored token, refresh succeeds   → signed in, with a FRESH profile.
 *   3. Stored token, refresh fails      → it depends on WHY, and this is the
 *                                         part that matters.
 *
 * A rejected token means the session is over: clear it, sign out. A NETWORK
 * failure means nothing about the session — keep the token and stay optimistic,
 * because signing people out whenever they open the app in a lift is its own
 * kind of bug. `client.ts` draws that line; this provider just honours it.
 */

interface AuthState {
  user: SessionUser | null;
  /** True until the launch restore has finished. Gate navigation on it. */
  isRestoring: boolean;
  isAuthenticated: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (input: SignUpInput) => Promise<void>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  /**
   * Forget the session on THIS device, without asking the server to end it.
   *
   * For the one case where the server has ended it already: changing the
   * password revokes every session, this one included. Signing out normally
   * would call the server with a session that no longer exists. It can only
   * ever sign somebody OUT.
   */
  endSessionLocally: () => Promise<void>;
}

export interface SignUpInput {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  role?: string;
}

interface SessionResponse {
  user: SessionUser;
  accessToken: string;
  /** Present because the client sends `X-Client: mobile`. */
  refreshToken?: string;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [isRestoring, setIsRestoring] = useState(true);
  const queryClient = useQueryClient();

  /**
   * Persist a session that the server just issued.
   *
   * The refresh token goes to the Keychain/Keystore; the access token stays in
   * memory inside the api client. If secure storage refuses the write we do
   * NOT pretend to be signed in — a session that cannot survive a restart
   * would strand the user on the next launch with no way to recover.
   */
  const adoptSession = useCallback(async (session: SessionResponse) => {
    setAccessToken(session.accessToken);

    if (session.refreshToken) {
      const stored = await sessionStore.setRefreshToken(session.refreshToken);
      if (!stored) {
        setAccessToken(null);
        throw new ApiError({
          status: 0,
          code: 'SECURE_STORE_UNAVAILABLE',
          message:
            'This device would not let the app store your session securely. ' +
            'Check that a screen lock is set, then try again.',
        });
      }
    }

    await sessionStore.setUserHint(session.user);
    setUser(session.user);
  }, []);

  const clearSession = useCallback(async () => {
    setAccessToken(null);
    setUser(null);
    await sessionStore.clear();
    // Everything cached was fetched as somebody. None of it survives them.
    queryClient.clear();
  }, [queryClient]);

  /* --- launch ----------------------------------------------------------- */

  useEffect(() => {
    let cancelled = false;

    (async () => {
      const token = await sessionStore.getRefreshToken();

      if (!token) {
        if (!cancelled) setIsRestoring(false);
        return;
      }

      // Paint the signed-in shell immediately from the cached hint, so the app
      // does not flash the login screen at somebody who is signed in.
      const hint = await sessionStore.getUserHint();
      if (hint && !cancelled) setUser(hint);

      const accessToken = await api.refreshSession();

      if (cancelled) return;

      if (!accessToken) {
        // `refreshSession` has already cleared the token if it was rejected;
        // if it failed on the network it kept it. Either way there is no live
        // session right now, and the hint must not stand in for one.
        const stillStored = await sessionStore.getRefreshToken();
        if (!stillStored) await clearSession();
        else setUser(hint);
        setIsRestoring(false);
        return;
      }

      /**
       * The profile comes from the SERVER, never from the cached hint.
       *
       * Roles can be revoked, an account can be suspended, a vendor can be
       * un-approved — all while the app was closed. Trusting the hint for
       * anything but the first paint would show a vendor a console they no
       * longer have.
       */
      try {
        const fresh = await api.get<{ user: SessionUser }>(ENDPOINTS.auth.me);
        if (cancelled) return;
        setUser(fresh.user);
        await sessionStore.setUserHint(fresh.user);
      } catch {
        // Refresh worked, so the session is live; a failed profile read is
        // transient. Keep the hint and let the next screen retry.
      }

      if (!cancelled) setIsRestoring(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [clearSession]);

  /**
   * When the api client gives up on a session mid-flight, the app has to
   * follow. Registered here rather than in the client so navigation stays a
   * React concern.
   */
  useEffect(() => {
    setSessionLostHandler(() => {
      void clearSession();
    });
    return () => setSessionLostHandler(null);
  }, [clearSession]);

  /* --- actions ---------------------------------------------------------- */

  const signIn = useCallback(
    async (email: string, password: string) => {
      // Any previous account's cached data goes first, so a failed sign-in
      // cannot leave the new user looking at the old one's cart.
      await clearSession();
      const session = await api.post<SessionResponse>(
        ENDPOINTS.auth.login,
        { email, password },
        { anonymous: true },
      );
      await adoptSession(session);
    },
    [adoptSession, clearSession],
  );

  const signUp = useCallback(
    async (input: SignUpInput) => {
      await clearSession();
      const session = await api.post<SessionResponse>(ENDPOINTS.auth.register, input, {
        anonymous: true,
      });
      await adoptSession(session);
    },
    [adoptSession, clearSession],
  );

  const signOut = useCallback(async () => {
    const refreshToken = await sessionStore.getRefreshToken();

    /**
     * Phase P. Stop pushing to this handset FIRST, while the session is still
     * valid enough to authenticate the call.
     *
     * Without it, the next person to sign in on a shared phone keeps receiving
     * the previous account's order and payout notifications. The server also
     * reassigns a token when a new account registers it, so the two mechanisms
     * cover each other — but a handset nobody signs into again would otherwise
     * keep receiving for ever.
     *
     * Best effort: a failed de-registration must not trap somebody in a
     * session they asked to leave.
     */
    await unregisterDevice().catch(() => {});

    try {
      // Tell the server so the refresh token is revoked rather than left live
      // until it expires. Best effort: a failed call must not trap somebody in
      // a session they asked to leave.
      await api.post(ENDPOINTS.auth.logout, refreshToken ? { refreshToken } : undefined);
    } catch {
      // Offline sign-out is still a sign-out on this device.
    }

    await clearSession();
  }, [clearSession]);

  const refreshProfile = useCallback(async () => {
    const fresh = await api.get<{ user: SessionUser }>(ENDPOINTS.auth.me);
    setUser(fresh.user);
    await sessionStore.setUserHint(fresh.user);
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      user,
      isRestoring,
      isAuthenticated: Boolean(user),
      signIn,
      signUp,
      signOut,
      refreshProfile,
      endSessionLocally: clearSession,
    }),
    [user, isRestoring, signIn, signUp, signOut, refreshProfile, clearSession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside an AuthProvider');
  return context;
}

/**
 * Does the signed-in user hold this role?
 *
 * A RENDERING convenience — it decides which tabs to show, never what the user
 * may do. Every protected endpoint is guarded server-side by
 * `authorize(PERMISSIONS.X)`, so hiding a tab is presentation and the real
 * boundary is elsewhere (Phase P3).
 */
export function useHasRole(role: string): boolean {
  const { user } = useAuth();
  return Boolean(user?.roles?.includes(role));
}
