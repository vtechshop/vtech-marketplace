import { useCallback, useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { focusManager } from '@tanstack/react-query';

/**
 * ==========================================================================
 *  "THE USER CAME BACK" — what a browser tells a website, said by the app
 * ==========================================================================
 *
 * On the website a query can ask to be read again when the browser tab regains
 * focus (`refetchOnWindowFocus`). The procurement conversation does exactly
 * that, and nothing else: "A procurement thread is not live chat; polling every
 * few seconds would cost far more than it is worth. Refetching on focus covers
 * the real case: the user comes back to the tab." (`features/b2b/useB2B.js`)
 *
 * A phone has no browser tab. It has two things that mean the same:
 *
 *   THE APP COMES BACK TO THE FOREGROUND   — `useAppFocusForQueries`, once, at
 *       the root. It tells the query library, which then re-reads the queries
 *       that asked for it. The app's default is still NOT to: only a query that
 *       sets `refetchOnWindowFocus: true` is affected.
 *
 *   THE SCREEN IS RETURNED TO              — `useRefetchOnScreenFocus`. On the
 *       website going back to a page draws it afresh, and a fresh page reads
 *       again. In the app the screen underneath was never taken down, so it is
 *       told.
 *
 * NEITHER IS A TIMER. Nothing is asked for while nobody is looking, and nothing
 * is left running when the screen is closed.
 */

/** Mounted ONCE, at the root: the app's foreground / background, told to the query library. */
export function useAppFocusForQueries(): void {
  useEffect(() => {
    const onChange = (status: AppStateStatus) => focusManager.setFocused(status === 'active');
    const subscription = AppState.addEventListener('change', onChange);
    return () => subscription.remove();
  }, []);
}

/** As much of a query as this reads. */
interface Refetchable {
  isStale: boolean;
  refetch: (options?: { cancelRefetch?: boolean }) => unknown;
}

/**
 * Read a query again when its screen is RETURNED TO — not when it is first
 * opened (the query reads then anyway), and not if what it holds is still
 * fresh. A read already on its way is kept, not replaced.
 */
export function useRefetchOnScreenFocus(query: Refetchable): void {
  // Read while drawing, so that the screen is drawn again — and this kept up to
  // date — at the moment what the query holds stops being fresh.
  const { isStale, refetch } = query;
  const latest = useRef({ isStale, refetch });
  useEffect(() => {
    latest.current = { isStale, refetch };
  }, [isStale, refetch]);

  const opened = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!opened.current) {
        opened.current = true;
        return;
      }
      if (latest.current.isStale) void latest.current.refetch({ cancelRefetch: false });
    }, []),
  );
}
