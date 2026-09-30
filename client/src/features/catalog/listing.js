import { useEffect, useState } from 'react';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';

/**
 * The results grid, shared by the retail listing, the wholesale catalogue,
 * their skeletons and the suggestions.
 *
 * A commerce grid with a set number of columns per width rather than as many
 * as fit: two on a phone and a tablet, three at 1024px, four from 1280px. The
 * card carries an image, a name, prices and an action, and four is the most
 * that leaves each of those room at a laptop's width.
 *
 * Kept out of the component files so they export components only, which is
 * what lets fast refresh keep their state.
 */
export const LISTING_GRID = 'grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4';

/**
 * A listing's search box: LOCAL state, debounced into the URL's `q`.
 *
 * Writing every keystroke straight to the URL would push a history entry per
 * character — the back button would then walk backwards through a half-typed
 * word rather than to the previous page. Debouncing the value means one URL
 * update, one history entry and one request per word (M19).
 *
 * The URL stays authoritative: a back/forward navigation or a pasted link
 * updates the box rather than the box fighting it.
 *
 * @returns {[string, (value: string) => void]}
 */
export function useListingSearchTerm(q, searchParams, setSearchParams) {
  const [term, setTerm] = useState(q);
  const debouncedTerm = useDebouncedValue(term, 300);

  useEffect(() => setTerm(q), [q]);

  useEffect(() => {
    if (debouncedTerm === q) return;
    const next = new URLSearchParams(searchParams);
    if (debouncedTerm) next.set('q', debouncedTerm);
    else next.delete('q');
    next.delete('page');
    setSearchParams(next, { replace: true });
    // `searchParams` is deliberately excluded: including it would re-run this
    // on every unrelated filter change and fight the user's typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedTerm]);

  return [term, setTerm];
}
