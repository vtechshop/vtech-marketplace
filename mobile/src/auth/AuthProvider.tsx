import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, setAccessToken, setSessionLostHandler, ApiError } from '../api/client';
import { ENDPOINTS } from '../api/endpoints';
import { sessionStore, type SessionUser } from './session';
import {
  clearDeliveredNotifications,
  forgetDevice,
  registerDevice,
  unregisterDevice,
} from '../features/notifications/deviceRegistration';
import { dropHeldTap } from '../features/notifications/notificationTaps';

/** An account as the server sends it: enough to sign somebody in with. */
function isSessionUser(value: unknown): value is SessionUser {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<SessionUser>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    typeof candidate.email === 'string' &&
    Array.isArray(candidate.roles)
  );
}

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
  /**
   * "Affiliate" on Create Account: a PENDING application made together with the
   * account, which holds no affiliate role until an administrator approves it.
   */
  affiliateApplication?: { displayName: string; website?: string; promotionMethod?: string };
  /** Phase 3. "Business buyer" while verification is required: opens a DRAFT application. */
  businessApplication?: { legalName: string; gstin: string; pan: string };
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

    /**
     * Security Fix 2. This handset now belongs to THIS account, at once — not
     * when somebody happens to open the notifications screen. Without it a
     * shared phone kept the previous account's registration until then. Silent
     * (only if permission was already granted) and in the background: push is
     * an enhancement and must never hold up signing in.
     */
    void registerDevice();
  }, []);

  const clearSession = useCallback(async () => {
    setAccessToken(null);
    // Everything cached was fetched as somebody. None of it survives them —
    // dropped BEFORE the signed-out render, so no screen draws once more from
    // the previous account's cache. Clearing also cancels anything in flight,
    // so a late answer for them lands nowhere.
    queryClient.clear();
    setUser(null);
    await sessionStore.clear();
  }, [queryClient]);

  /**
   * The previous account's traces on the handset itself, beyond the cache:
   * its notifications in the shade and on the badge, and a tap of theirs that
   * was waiting to be followed. Run whenever a session ENDS — not when one
   * begins, so a tap made while signed out still waits for its owner.
   */
  const clearAccountTraces = useCallback(() => {
    dropHeldTap();
    void clearDeliveredNotifications();
  }, []);

  /**
   * A session that ended without this app asking for it to — the server
   * refused it on refresh, or a password change ended every session. There is
   * nothing to call the server with; it stopped pushing here already, because
   * this handset's registration is bound to the sign-in that just ended.
   */
  const endSessionLocally = useCallback(async () => {
    clearAccountTraces();
    void forgetDevice();
    await clearSession();
  }, [clearAccountTraces, clearSession]);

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

      const restored = await api.restoreSession();

      if (cancelled) return;

      if (!restored) {
        // `refreshSession` has already cleared the token if it was rejected;
        // if it failed on the network it kept it. Either way there is no live
        // session right now, and the hint must not stand in for one.
        const stillStored = await sessionStore.getRefreshToken();
        if (!stillStored) {
          // Refused: whoever was signed in here is not any more. Their device
          // key and their notifications in the shade go too. A tap that
          // launched the app is kept — it is followed only if the server says
          // it belongs to whoever signs in next.
          void forgetDevice();
          void clearDeliveredNotifications();
          await clearSession();
        } else setUser(hint);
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
      // The session is live: make sure this handset is registered under it.
      // Every launch, as both platforms ask — a token can rotate at any time.
      void registerDevice();

      try {
        /**
         * Still the server's answer, and still fresh: the refresh just read
         * the account from the database (refusing a suspended one) and sent it
         * back - the same `toPublicJSON()` GET /auth/me returns. Asking again
         * was a second round trip in a row before the first screen, for the
         * same object. /auth/me is asked only when the answer did not carry a
         * usable account (an older server).
         */
        const fresh = isSessionUser(restored.user)
          ? restored.user
          : (await api.get<{ user: SessionUser }>(ENDPOINTS.auth.me)).user;
        if (cancelled) return;
        setUser(fresh);
        await sessionStore.setUserHint(fresh);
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
      void endSessionLocally();
    });
    return () => setSessionLostHandler(null);
  }, [endSessionLocally]);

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
     * Phase P / Security Fix 2. Stop pushing to THIS handset first, while the
     * session is still valid enough to authenticate the call — this handset
     * only. The account's other phones are not signing out and keep receiving.
     *
     * The logout below ends the sign-in this handset's registration is bound
     * to, which stops the server pushing here even if this call failed. Best
     * effort: a failed de-registration must not trap somebody in a session
     * they asked to leave.
     */
    await unregisterDevice().catch(() => {});

    try {
      // Tell the server so the refresh token is revoked rather than left live
      // until it expires. Best effort: a failed call must not trap somebody in
      // a session they asked to leave.
      await api.post(ENDPOINTS.auth.logout, refreshToken ? { refreshToken } : undefined);
    } catch {
      // Offline sign-out is still a sign-out on this device. The server never
      // heard, so the session — and this handset's pushes, which carry only
      // generic words — live on there until it expires. The refresh token is
      // NOT kept to retry with later: a live token left on a signed-out phone
      // is worse than generic pushes.
    }

    clearAccountTraces();
    await clearSession();
  }, [clearAccountTraces, clearSession]);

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
      endSessionLocally,
    }),
    [user, isRestoring, signIn, signUp, signOut, refreshProfile, endSessionLocally],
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
