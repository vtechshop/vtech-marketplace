import { useEffect, useState } from 'react';

/**
 * A value that lags behind its input until the input stops changing.
 *
 * WHY SEARCH NEEDS THIS
 * ---------------------
 * A search box wired straight to a query fires one request per keystroke.
 * Typing "headphones" is ten requests, nine of which are obsolete before they
 * return — and on a slow connection they can land out of order, so the grid
 * ends up showing results for "headphon" while the box reads "headphones".
 *
 * Debouncing the VALUE rather than the request is what makes that impossible:
 * the query key only changes once, so TanStack Query issues one request and
 * there is no race to lose (M19).
 *
 * WHY NOT `useDeferredValue`
 * --------------------------
 * React's deferred value yields to rendering priority, not to time. It would
 * still fire a request per keystroke on a fast machine, which is exactly the
 * behaviour being avoided — the cost here is a network round trip, not a
 * render.
 *
 * The timer is cleared on every change AND on unmount, so navigating away
 * mid-type does not leave a pending state update pointed at a gone component.
 *
 * @param {*} value
 * @param {number} delay  milliseconds. 300 is about the gap between keystrokes
 *                        for an average typist — long enough to coalesce a
 *                        word, short enough not to feel laggy.
 */
export function useDebouncedValue(value, delay = 300) {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);

  return debounced;
}

export default useDebouncedValue;
