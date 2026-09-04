import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { useClaimReferral } from '@/features/affiliate/useAffiliate';

/**
 * Closes the loop on a referral link.
 *
 * THE FLOW
 * --------
 *   1. A visitor follows `/api/v1/r/CODE`. The server counts an anonymous
 *      click and redirects to the storefront with `?ref=CODE`.
 *   2. This component holds the code until somebody is signed in.
 *   3. Once they are, it POSTs to `/affiliate/attribute` — and the SERVER
 *      binds the attribution to the authenticated account.
 *
 * WHY THE CODE SITS IN sessionStorage AND NOT A COOKIE
 * ----------------------------------------------------
 * The code is not an attribution and grants nothing. It is a hint, and the
 * server re-validates it: an unknown code, a suspended affiliate, or the
 * affiliate's own account are all refused there. Somebody who copies another
 * person's code into their own storage attributes THEMSELVES to that affiliate,
 * which is exactly what following the link would have done anyway.
 *
 * sessionStorage rather than localStorage so the hint dies with the tab. A
 * referral that follows somebody around for weeks after they closed the page is
 * an attribution nobody chose.
 *
 * It renders nothing. Mounted once in the app shell.
 */

const STORAGE_KEY = 'mp_pending_referral';

export function ReferralCapture() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { isAuthenticated } = useAuth();
  const claim = useClaimReferral();

  // One attempt per code per mount. Without this, a failed claim would retry
  // on every render — a request loop against an endpoint that already said no.
  const attempted = useRef(null);

  // 1. Capture the code from the URL and take it back out, so it is not
  //    carried into every subsequent link the visitor shares.
  useEffect(() => {
    const code = searchParams.get('ref');
    if (!code) return;

    try {
      window.sessionStorage.setItem(STORAGE_KEY, code.toUpperCase());
    } catch {
      // Private browsing can refuse storage. The claim below still works if the
      // visitor is already signed in; otherwise the referral is simply lost,
      // which is better than crashing a landing page over it.
    }

    const next = new URLSearchParams(searchParams);
    next.delete('ref');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  // 2. Claim it once somebody is actually signed in.
  useEffect(() => {
    if (!isAuthenticated) return;

    let pending = null;
    try {
      pending = window.sessionStorage.getItem(STORAGE_KEY);
    } catch {
      return;
    }

    if (!pending || attempted.current === pending) return;
    attempted.current = pending;

    claim.mutate(
      { code: pending },
      {
        // Clear on BOTH outcomes. A code the server refused — unknown,
        // suspended, self-referral — will be refused again, and retrying it on
        // every navigation is a request loop with no possible success.
        onSettled: () => {
          try {
            window.sessionStorage.removeItem(STORAGE_KEY);
          } catch {
            // Nothing useful to do; the ref guard already prevents a retry.
          }
        },
      },
    );
  }, [isAuthenticated, claim]);

  return null;
}

export default ReferralCapture;
