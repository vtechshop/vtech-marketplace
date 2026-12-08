import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AuthContext } from './auth-context';
import {
  SESSION_CHANGED,
  bumpSessionEpoch,
  setAccessToken,
  setIdentityChangedHandler,
  setSessionExpiredHandler,
  setSessionUser,
} from '@/api/client';
import * as authApi from './auth.api';
import { clearLogoutPending, isLogoutPending, markLogoutPending, openSessionChannel } from './sessionSync';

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
 *
 * ONE ACCOUNT'S DATA NEVER OUTLIVES ITS SESSION
 * ---------------------------------------------
 * Whenever a session ends or changes hands — sign-out (whether or not the
 * server could be reached), expiry, a password change, another tab signing out
 * or in as somebody else, a refresh that answers for a different account —
 * this provider, in one step:
 *
 *   - ends the API client's session epoch, so a response still in flight for
 *     the previous account is refused rather than cached (`api/client.js`);
 *   - cancels every query and clears the whole React Query cache, mutations
 *     included — every cached key here is the signed-in account's;
 *   - remounts everything below it (`generation`), so no screen keeps the
 *     previous account's data in component state or as "previous data".
 *
 * Signing in clears the cache too, so whoever signs in starts from nothing.
 * Other tabs are told (`sessionSync.js`) and do the same.
 */

/** What the person is told when a session ends or changes without them asking here. */
const NOTICES = {
  logoutUnconfirmed: {
    tone: 'warning',
    message:
      'You are signed out on this device, but we could not reach the server to end the session there. ' +
      'We will try again the next time this site is opened in this browser. On a shared computer, sign in ' +
      'and sign out again once you are back online, or change your password.',
  },
  signedOutElsewhere: { tone: 'info', message: 'You signed out in another tab.' },
  switched: (who) => ({
    tone: 'info',
    message:
      `You are now signed in as ${who}: the account was changed in another tab. ` +
      'Pages from the previous account were closed.',
  }),
};

const nameOf = (user) =>
  [user?.firstName, user?.lastName].filter(Boolean).join(' ') || user?.email || 'another account';

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState('loading');
  /** Why the session was ended from this side, for the sign-in page to say. */
  const [signOutNotice, setSignOutNotice] = useState(null);
  /** `{ tone, message }` — a session that ended or changed without being asked for here. */
  const [sessionNotice, setSessionNotice] = useState(null);
  /** Changing it remounts everything below the provider. */
  const [generation, setGeneration] = useState(0);
  /**
   * The account whose session ended last. The sign-in page sends somebody back
   * to the page they were on only when that same account signs in again — never
   * a second person to the first one's order or quotation.
   */
  const [endedUserId, setEndedUserId] = useState(null);

  /** Who is signed in, readable from callbacks without re-creating them. */
  const userIdRef = useRef(null);
  const channelRef = useRef(null);
  /** The latest cross-tab re-sync; an older one that answers late is ignored. */
  const adoptSeq = useRef(0);
  /**
   * The in-flight session restore, shared across mounts.
   *
   * A ref rather than a boolean flag, because the flag version deadlocked. See
   * the effect below.
   */
  const restorePromise = useRef(null);

  const track = useCallback((next) => {
    userIdRef.current = next?.id ?? null;
    setSessionUser(userIdRef.current);
  }, []);

  /** Drop every cached answer and anything still on its way. */
  const resetCache = useCallback(() => {
    bumpSessionEpoch();
    void queryClient.cancelQueries();
    queryClient.clear();
  }, [queryClient]);

  /** This browser forgets the session and everything fetched under it. */
  const forgetLocally = useCallback(() => {
    if (userIdRef.current) setEndedUserId(userIdRef.current);
    resetCache();
    setAccessToken(null);
    track(null);
    setGeneration((current) => current + 1);
  }, [resetCache, track]);

  const endLocally = useCallback(
    ({ notice = null, signOut = null } = {}) => {
      forgetLocally();
      setUser(null);
      setStatus('unauthenticated');
      setSessionNotice(notice);
      setSignOutNotice(signOut);
    },
    [forgetLocally],
  );

  /**
   * Another tab changed whose session the shared cookie holds. Close
   * everything shown here, then ask once — behind the client's cross-tab
   * refresh lock — who is signed in now.
   */
  const adoptFromOtherTab = useCallback(() => {
    const seq = ++adoptSeq.current;
    const previous = userIdRef.current;
    forgetLocally();
    setUser(null);
    setStatus('loading');
    setSessionNotice(null);

    // A refresh already in flight belongs to the epoch that just ended and is
    // refused as stale; ask once more, as the new one.
    authApi
      .restoreSession()
      .catch((error) => {
        if (error?.code === SESSION_CHANGED && seq === adoptSeq.current) return authApi.restoreSession();
        throw error;
      })
      .then((payload) => {
        if (seq !== adoptSeq.current) return;
        const next = payload.user ?? null;
        track(next);
        setUser(next);
        setStatus(next ? 'authenticated' : 'unauthenticated');
        if (next && previous && next.id !== previous) setSessionNotice(NOTICES.switched(nameOf(next)));
      })
      .catch(() => {
        if (seq !== adoptSeq.current) return;
        setStatus('unauthenticated');
      });
  }, [forgetLocally, track]);

  // Called by the axios interceptor when a refresh finally fails.
  useEffect(() => {
    setSessionExpiredHandler(() => endLocally());
    return () => setSessionExpiredHandler(null);
  }, [endLocally]);

  /**
   * A routine renewal answered for a DIFFERENT account. The client has already
   * ended the old epoch and holds the new account's token; here the screen is
   * cleared and remounted, and the person is told who is signed in now.
   */
  useEffect(() => {
    setIdentityChangedHandler((next) => {
      if (userIdRef.current) setEndedUserId(userIdRef.current);
      void queryClient.cancelQueries();
      queryClient.clear();
      track(next);
      setGeneration((current) => current + 1);
      setUser(next);
      setStatus('authenticated');
      setSessionNotice(NOTICES.switched(nameOf(next)));
    });
    return () => setIdentityChangedHandler(null);
  }, [queryClient, track]);

  /** What the other tabs of this browser say. */
  useEffect(() => {
    const channel = openSessionChannel((message) => {
      if (message?.type === 'signed-out') {
        if (userIdRef.current) endLocally({ notice: NOTICES.signedOutElsewhere });
        return;
      }
      if (message?.type === 'signed-in') {
        if (message.userId && message.userId === userIdRef.current) return;
        adoptFromOtherTab();
      }
    });
    channelRef.current = channel;
    return () => {
      channel.close();
      channelRef.current = null;
    };
  }, [endLocally, adoptFromOtherTab]);

  const announce = useCallback((message) => channelRef.current?.post(message), []);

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

    /**
     * A sign-out the server never confirmed (see `logout`): end that session
     * now instead of restoring it. Whatever the answer, nobody is signed in.
     */
    const finishPendingLogout = () =>
      authApi
        .logout()
        .then(() => clearLogoutPending())
        .catch(() => {})
        .then(() => ({ user: null }));

    restorePromise.current ??= isLogoutPending() ? finishPendingLogout() : authApi.restoreSession();

    restorePromise.current
      .then((payload) => {
        if (cancelled) return;
        track(payload.user ?? null);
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
  }, [track]);

  /** Kept in step when a screen replaces the user (a profile edit does). */
  useEffect(() => {
    if (user) track(user);
  }, [user, track]);

  /**
   * Whoever signs in starts from an empty cache. If somebody is still signed
   * in here, their session is closed first, screens included.
   */
  const beginSignIn = useCallback(() => {
    if (userIdRef.current) {
      forgetLocally();
      setUser(null);
    } else {
      resetCache();
    }
  }, [forgetLocally, resetCache]);

  const completeSignIn = useCallback(
    (payload) => {
      // A new sign-in replaced the cookie a failed sign-out left behind.
      clearLogoutPending();
      track(payload.user);
      setSignOutNotice(null);
      setSessionNotice(null);
      setUser(payload.user);
      setStatus('authenticated');
      announce({ type: 'signed-in', userId: payload.user?.id ?? null });
      return payload.user;
    },
    [announce, track],
  );

  const login = useCallback(
    async (credentials) => {
      beginSignIn();
      return completeSignIn(await authApi.login(credentials));
    },
    [beginSignIn, completeSignIn],
  );

  const register = useCallback(
    async (credentials) => {
      beginSignIn();
      return completeSignIn(await authApi.register(credentials));
    },
    [beginSignIn, completeSignIn],
  );

  /**
   * Sign out. This browser is ALWAYS left signed out and cleared, whether or
   * not the server could be reached — but it does not pretend the server ended
   * the session when it did not: the person is told, and the next page load
   * asks the server again rather than restoring that session.
   *
   * Resolves `{ confirmed }` and never throws: there is nothing a caller could
   * do with a failure that this has not already done.
   */
  const logout = useCallback(async () => {
    let confirmed = true;
    try {
      await authApi.logout();
      clearLogoutPending();
    } catch {
      confirmed = false;
      markLogoutPending();
    }
    endLocally({ notice: confirmed ? null : NOTICES.logoutUnconfirmed });
    announce({ type: 'signed-out' });
    return { confirmed };
  }, [endLocally, announce]);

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
  const endSession = useCallback(
    (notice = null) => {
      endLocally({ signOut: notice });
      announce({ type: 'signed-out' });
    },
    [endLocally, announce],
  );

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
      sessionNotice,
      dismissSessionNotice: () => setSessionNotice(null),
      endedUserId,
      refreshUser,
      setUser,
    };
  }, [user, status, signOutNotice, sessionNotice, endedUserId, login, register, logout, endSession, refreshUser]);

  return (
    <AuthContext.Provider value={value}>
      <Fragment key={generation}>{children}</Fragment>
    </AuthContext.Provider>
  );
}

export default AuthProvider;
