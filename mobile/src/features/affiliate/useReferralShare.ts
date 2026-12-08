import { useEffect, useRef, useState } from 'react';
import { Share } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import type { AffiliateProfile } from './types';

/** How long the button reads "Copied" — the website's two seconds. */
export const COPIED_FOR_MS = 2000;

/**
 * Copy and Share for an affiliate's referral — the affiliate screen's card and
 * the affiliate's Profile both use this, so both behave the same.
 *
 * WHAT IS COPIED is `shareable`: the link the server gave, or the code when
 * there is no link. Nothing is put together on the phone.
 *
 * "COPIED" IS SAID ONLY WHEN IT WAS. The clipboard answers whether the text
 * was placed on it; a refusal, or an error, leaves the button reading "Copy"
 * — the code and the link are on screen either way. After two seconds it
 * reads "Copy" again, as on the website (`AffiliateDashboard.jsx` `ReferralCard`).
 *
 * "Share" is the phone's own share sheet. Dismissing it is not an error, and
 * neither is having nowhere to send it.
 */
export function useReferralShare(profile: Pick<AffiliateProfile, 'referralUrl' | 'referralCode'>) {
  const shareable = profile.referralUrl ?? profile.referralCode;
  const [copied, setCopied] = useState(false);
  const copying = useRef(false);
  const revert = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Leaving the screen within the two seconds must not leave a timer behind.
  useEffect(
    () => () => {
      if (revert.current) clearTimeout(revert.current);
    },
    [],
  );

  const copy = async () => {
    // One tap, one copy: a second tap while the first is being done does nothing.
    if (copying.current) return;
    copying.current = true;

    let placed = false;
    try {
      placed = await Clipboard.setStringAsync(shareable);
    } catch {
      // Clipboard access can be refused; the code is on screen either way.
      placed = false;
    }
    copying.current = false;

    if (revert.current) clearTimeout(revert.current);
    setCopied(placed);
    if (placed) revert.current = setTimeout(() => setCopied(false), COPIED_FOR_MS);
  };

  const share = () => {
    Share.share({ message: shareable }).catch(() => undefined);
  };

  return { shareable, copied, copy, share };
}
