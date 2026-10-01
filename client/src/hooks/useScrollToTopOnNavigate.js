import { useLayoutEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

/**
 * A new page starts at its top.
 *
 * This is a single-page app: following a link swaps the page's content and
 * leaves the window where it was. Nothing reset it, so a product opened from
 * far down a listing appeared at the listing's scroll offset — at its related
 * products, or its footer. (Whether it showed depended on timing: when the
 * new page was briefly short while loading, the browser clamped the offset to
 * the top by itself; when it was not, it did not.)
 *
 * What counts as "a new page" is deliberately narrow:
 *
 *   - THE PATH CHANGED. Listing → product, product → another product. A
 *     change to the query alone — a filter, a sort, a page number, a tab — is
 *     the same page, and is left exactly where it is.
 *   - BY FOLLOWING A LINK, not Back or Forward. Those return to somewhere the
 *     reader has already been, and the browser puts them back where they were;
 *     this stays out of its way.
 *   - NOT TO A PLACE ON THE PAGE. A link carrying a `#fragment` is asking for
 *     that element, not the top.
 *
 * Dialogs, drawers, the quick view and the image viewer do not navigate, so
 * none of them reach this. It moves the WINDOW only — never a scrolling panel
 * inside the page.
 *
 * A layout effect, so the new page is never painted at the old offset, and it
 * runs once the new location has rendered — after the navigation, not before.
 * `behavior: 'auto'` is an instant jump: a new page gliding up from the middle
 * would be an animation nobody asked for.
 */
export function useScrollToTopOnNavigate() {
  const { pathname, hash } = useLocation();
  const navigationType = useNavigationType();

  useLayoutEffect(() => {
    if (navigationType === 'POP' || hash) return;
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    // Only a change of PATH is a new page. `hash` and the navigation type are
    // read as they are at that moment; neither should re-run this on its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
}

export default useScrollToTopOnNavigate;
