import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * Bring a section into view when the URL points at it, e.g. `/vendor/settlements#get-paid`.
 *
 * `useScrollToTopOnNavigate` already leaves a `#fragment` link alone, but in a
 * single-page app nothing then moves to the element — and on a page that loads
 * its data first, the element is not there yet when the route changes. So this
 * waits for `ready`, then scrolls to the element and moves focus to it (it
 * should carry `tabIndex={-1}`), so keyboard and screen-reader users land
 * there too.
 *
 * Only when the hash names THIS section: a visit without one is untouched.
 */
export function useScrollToHash(id, ready) {
  const { hash } = useLocation();

  useEffect(() => {
    if (!ready || hash !== `#${id}`) return;
    const element = document.getElementById(id);
    if (!element) return;
    element.scrollIntoView({ block: 'start' });
    element.focus({ preventScroll: true });
  }, [id, ready, hash]);
}

export default useScrollToHash;
