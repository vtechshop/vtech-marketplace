import { useEffect, useState } from 'react';

/**
 * A value that lags behind its input until the input stops changing.
 *
 * On a phone this matters more than on the web: a request per keystroke over a
 * mobile connection is nine wasted round trips for one word, they can land out
 * of order, and they cost the user data and battery.
 *
 * Debouncing the VALUE rather than the request is what makes the race
 * impossible: the query key changes once, so TanStack Query issues one request
 * and there is no earlier response left in flight to overwrite it.
 *
 * 350ms is slightly longer than the web's 300ms, because thumb typing has
 * bigger gaps than keyboard typing.
 */
export function useDebouncedValue<T>(value: T, delay = 350): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    // Cleared on change AND on unmount, so navigating away mid-type does not
    // leave a pending state update pointed at a gone component.
    return () => clearTimeout(timer);
  }, [value, delay]);

  return debounced;
}

export default useDebouncedValue;
