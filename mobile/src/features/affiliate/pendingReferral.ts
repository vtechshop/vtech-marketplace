import * as SecureStore from 'expo-secure-store';

/**
 * ==========================================================================
 *  A REFERRAL THAT HAS NOT BEEN CLAIMED YET
 * ==========================================================================
 *
 * THE WEBSITE'S RULE (`features/affiliate/ReferralCapture.jsx`). A code that
 * arrives on a link is held in `sessionStorage` — for that visit, in that tab —
 * a newer link replaces an older one, and it is claimed for whoever signs in
 * while it is held. When the tab is closed it is gone.
 *
 * WHAT A PHONE HAS INSTEAD OF A TAB. The nearest thing is one run of the app —
 * but a phone ends that run on its own whenever it wants the memory back, in
 * the middle of somebody creating their account. So the code is written down,
 * to survive THAT, and nothing more: it is not a standing instruction to credit
 * an affiliate whenever somebody eventually signs in on this phone.
 *
 * THE BOUND IS THIS APP'S, NOT THE WEBSITE'S. The website does not put a time
 * on a pending code; its tab does that for it. Having no tab, the app needs a
 * number, and the smallest safe one was chosen: a pending code is good for
 * ONE DAY from when its link was followed. After that it is not claimed and is
 * deleted — checked when it is read AND at the moment of claiming, not only
 * when the app starts.
 *
 * WHAT IS KEPT: the code and when it arrived. Nothing about the person, the
 * link or the screen. It sits in the device's secure store beside the session
 * because that is the storage this app has; it is not a secret.
 *
 * The server still decides everything that matters: whether the code is real,
 * whether this account may be attributed to it, and for how long that counts.
 */

const KEY = 'marketplace.pendingReferral';
/** How long a followed link stays claimable. See the note above. */
export const PENDING_REFERRAL_TTL_MS = 24 * 60 * 60 * 1000;
const CODE = /^[A-Z0-9]{4,16}$/;

export interface PendingReferral {
  code: string;
  /** When the link carrying it was followed (ms since the epoch). */
  savedAt: number;
}

/** Still inside its day — and not dated in the future by a changed clock. */
export function isPendingReferralFresh(entry: PendingReferral | null, now: number = Date.now()): boolean {
  if (!entry || !CODE.test(entry.code)) return false;
  const age = now - entry.savedAt;
  return age >= 0 && age < PENDING_REFERRAL_TTL_MS;
}

/*
 * ONE AT A TIME. Reading (which deletes a stale entry), remembering and
 * forgetting all touch the same key. Run concurrently, a stale entry's delete
 * could land AFTER the write of a code that had just arrived and erase it. So
 * every operation waits for the one before it.
 */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(operation: () => Promise<T>): Promise<T> {
  const run = queue.then(operation, operation);
  queue = run.catch(() => undefined);
  return run;
}

/** Remember `code`, followed at `savedAt`, as waiting to be claimed. A newer one replaces an older. */
export function rememberPendingReferral(code: string, savedAt: number = Date.now()): Promise<void> {
  return inTurn(async () => {
    if (!CODE.test(code)) return;
    try {
      await SecureStore.setItemAsync(KEY, JSON.stringify({ code, savedAt } satisfies PendingReferral));
    } catch {
      // A device whose store is unavailable keeps it for this run only.
    }
  });
}

/** The code still waiting to be claimed, or null. Anything stale or unreadable is deleted. */
export function readPendingReferral(now: number = Date.now()): Promise<PendingReferral | null> {
  return inTurn(async () => {
    try {
      const raw = await SecureStore.getItemAsync(KEY);
      if (!raw) return null;

      let entry: PendingReferral | null = null;
      try {
        const parsed = JSON.parse(raw) as Partial<PendingReferral>;
        if (typeof parsed.code === 'string' && typeof parsed.savedAt === 'number') {
          entry = { code: parsed.code, savedAt: parsed.savedAt };
        }
      } catch {
        entry = null;
      }

      if (!isPendingReferralFresh(entry, now)) {
        await SecureStore.deleteItemAsync(KEY).catch(() => undefined);
        return null;
      }
      return entry;
    } catch {
      return null;
    }
  });
}

/**
 * Forget it: claimed, refused, or too old.
 *
 * `code` makes it conditional — forget THIS code, and leave a different one
 * that has arrived since alone.
 */
export function forgetPendingReferral(code?: string): Promise<void> {
  return inTurn(async () => {
    try {
      if (code) {
        const raw = await SecureStore.getItemAsync(KEY);
        if (!raw) return;
        try {
          if ((JSON.parse(raw) as Partial<PendingReferral>).code !== code) return;
        } catch {
          /* unreadable: delete it */
        }
      }
      await SecureStore.deleteItemAsync(KEY);
    } catch {
      /* nothing to forget */
    }
  });
}
