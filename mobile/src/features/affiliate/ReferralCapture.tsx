import { useEffect, useMemo, useRef } from 'react';
import * as Linking from 'expo-linking';
import { useAuth } from '../../auth/AuthProvider';
import { referralCodeFromUrl } from './referral';
import { useClaimReferral } from './useAffiliate';

/**
 * Closes the loop on a referral link — `features/affiliate/ReferralCapture.jsx`.
 *
 * THE FLOW, AS ON THE WEBSITE
 * ---------------------------
 *   1. Somebody follows an affiliate's link and the app opens on `?ref=CODE`.
 *   2. This holds the code until somebody is signed in.
 *   3. Once they are, it POSTs to `/affiliate/attribute` — and the SERVER binds
 *      the attribution to the authenticated account.
 *
 * The code is not an attribution and grants nothing. The server re-validates
 * it: an unknown code, a suspended affiliate and the affiliate's own account
 * are all refused there.
 *
 * HELD IN MEMORY, NOT ON THE DEVICE. The website keeps the code in
 * sessionStorage so that it dies with the tab; here it lives only as long as
 * the link that opened the app is the current one, and is gone when the app is
 * closed. A referral that follows somebody around for weeks after they put the
 * phone down is an attribution nobody chose.
 *
 * ONE ATTEMPT PER CODE. A code the server refused will be refused again, and
 * trying it on every render is a request loop with no possible success.
 *
 * It renders nothing. Mount it once, inside the auth and query providers.
 */
export function ReferralCapture() {
  const url = Linking.useLinkingURL();
  const { isAuthenticated } = useAuth();
  const { mutate } = useClaimReferral();

  const code = useMemo(() => referralCodeFromUrl(url), [url]);
  const attempted = useRef<string | null>(null);

  useEffect(() => {
    if (!isAuthenticated || !code || attempted.current === code) return;
    attempted.current = code;
    mutate({ code });
  }, [isAuthenticated, code, mutate]);

  return null;
}

export default ReferralCapture;
