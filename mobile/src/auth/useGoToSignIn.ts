import { useCallback } from 'react';
import { useGlobalSearchParams, usePathname, useRouter, useSegments } from 'expo-router';
import { returnPath } from './returnPath';

/**
 * "Sign in" — from a screen that would rather show the person's own things.
 *
 * The Cart, Orders and Profile tabs are open to a signed-out visitor: each says
 * what it is for and offers a way to sign in. This is that way. It takes the
 * visitor to the sign-in screen CARRYING WHERE THEY WERE — the real address,
 * its query and all — so that signing in brings them back to it instead of
 * dropping them on Home. The website's `ProtectedRoute` does the same with the
 * location it turns a visitor away from.
 *
 * The address is built by the same `returnPath` the navigation gate uses, and
 * read back by the same `destinationAfterSignIn` that both the sign-in screen
 * and the gate use. One rule for what is carried, one for what is followed:
 * an address that is not plainly inside the app is not followed at all.
 */
export function useGoToSignIn(): () => void {
  const router = useRouter();
  const pathname = usePathname();
  const params = useGlobalSearchParams();
  const segments = useSegments();

  return useCallback(() => {
    router.push({
      pathname: '/(auth)/login',
      params: { next: returnPath(pathname, params, segments) },
    });
  }, [router, pathname, params, segments]);
}

export default useGoToSignIn;
