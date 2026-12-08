import { useEffect, useMemo, useRef, useState } from 'react';
import * as Linking from 'expo-linking';
import { useAuth } from '../../auth/AuthProvider';
import { ApiError } from '../../api/client';
import { referralCodeFromUrl } from './referral';
import {
  forgetPendingReferral,
  isPendingReferralFresh,
  readPendingReferral,
  rememberPendingReferral,
  type PendingReferral,
} from './pendingReferral';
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
 * WHAT IS THE SAME AS THE WEBSITE
 *   - a newer link replaces an older pending code;
 *   - one attempt per code: a refused code is not tried again;
 *   - a claim the server ANSWERED — accepted or refused — clears the code.
 *
 * WHERE A PHONE DIFFERS, AND WHAT WAS CHOSEN (see `pendingReferral.ts`)
 *   - The website holds the code for the life of the tab. The app writes it
 *     down so it survives the phone ending the app mid-sign-up, and for no
 *     longer than ONE DAY from the link being followed. The day is checked
 *     again at the moment of claiming, so a code that went stale while the app
 *     stayed open is not claimed either.
 *   - The website clears the code on a failed request too, so a claim that
 *     never reached the server is simply lost. Here such a claim (no
 *     connection, or the server stumbled) leaves the code where it is, and the
 *     next launch inside its day tries once more. The server never answered,
 *     so nothing it decided is being overridden.
 *
 * It renders nothing. Mount it once, inside the auth and query providers.
 */
export function ReferralCapture() {
  const url = Linking.useLinkingURL();
  const { isAuthenticated } = useAuth();
  const { mutate } = useClaimReferral();

  const linked = useMemo(() => referralCodeFromUrl(url), [url]);

  // A code left waiting by an earlier run (and when ITS link was followed).
  const [stored, setStored] = useState<PendingReferral | null>(null);
  // When the link that opened the app in THIS run was followed.
  const linkedAt = useRef<{ code: string; savedAt: number } | null>(null);
  const attempted = useRef<string | null>(null);

  // 1. Read back what an earlier run left, once, when the app starts. (Reading
  //    also deletes an entry that has gone stale.) Declared first, so its turn
  //    at the store comes before the write below.
  useEffect(() => {
    let live = true;
    void readPendingReferral().then((entry) => {
      if (live && entry) setStored(entry);
    });
    return () => {
      live = false;
    };
  }, []);

  // 2. The link that opened the app. It is written down, replacing an older
  //    code — a newer link wins, as on the website.
  useEffect(() => {
    if (!linked || linkedAt.current?.code === linked) return;
    linkedAt.current = { code: linked, savedAt: Date.now() };
    void rememberPendingReferral(linked, linkedAt.current.savedAt);
  }, [linked]);

  // 3. Claim it once somebody is actually signed in. A link followed in this
  //    run is newer than anything read back from the device, so it comes first.
  useEffect(() => {
    if (!isAuthenticated) return;

    const pending: PendingReferral | null = linked
      ? { code: linked, savedAt: linkedAt.current?.code === linked ? linkedAt.current.savedAt : Date.now() }
      : stored;
    if (!pending || attempted.current === pending.code) return;

    const { code } = pending;
    // One attempt per code in a run, whatever happens next.
    attempted.current = code;

    // Checked NOW, not only when the app started: a code that went stale while
    // the app stayed open is not claimed. It is deleted instead.
    if (!isPendingReferralFresh(pending)) {
      void forgetPendingReferral(code);
      return;
    }

    mutate(
      { code },
      {
        // The server answered yes: there is nothing left to remember.
        onSuccess: () => {
          setStored((current) => (current?.code === code ? null : current));
          void forgetPendingReferral(code);
        },
        onError: (error) => {
          // No connection, or the server stumbled: it never answered, so the
          // code stays for the next launch to try. Anything else IS its answer
          // (an unknown code, the person's own, a suspended affiliate) and
          // would be the same next time.
          if (error instanceof ApiError && error.isRetryable) return;
          setStored((current) => (current?.code === code ? null : current));
          void forgetPendingReferral(code);
        },
      },
    );
  }, [isAuthenticated, linked, stored, mutate]);

  return null;
}

export default ReferralCapture;
