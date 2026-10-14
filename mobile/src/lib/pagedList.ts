import { mayAutoLoadNextPage, mayLoadNextPage } from '../features/catalog/storefront';

/**
 * ==========================================================================
 *  A LIST THAT LOADS A PAGE AT A TIME — what to do when a page fails
 * ==========================================================================
 *
 * Every paged list in the app is one infinite query: page one, then the next
 * as the end of the list comes into view. Three different things can go wrong,
 * and they are not the same thing:
 *
 *   THE FIRST PAGE FAILED    there is nothing to show. The list's own
 *                            full-size error says so, as it always has.
 *
 *   A LATER PAGE FAILED      the rows already loaded are still true. They
 *                            stay, the failure is said under them, and "Try
 *                            again" — a person's tap — asks for that page again.
 *                            Scrolling does NOT ask again by itself: the end of
 *                            the list is still on screen, and that would be a
 *                            request loop.
 *
 *   A REFRESH FAILED         the rows already loaded stay, and the failure is
 *                            said above them.
 *
 * The library reports all three as "error" while keeping the data it has
 * (`isError` with `data` still there). A screen that tests `isError` alone
 * therefore throws away rows it still holds — which is what these are for.
 *
 * The rules for asking are the catalogue's (`storefront.ts`), used by the
 * Orders list, the notification inbox and search. One rule, everywhere.
 */

/** As much of an infinite query as these rules read. */
export interface PagedQuery {
  data?: unknown;
  error?: unknown;
  isPending: boolean;
  isError: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  isRefetching: boolean;
  hasNextPage?: boolean;
  fetchNextPage: (options?: { cancelRefetch?: boolean }) => unknown;
  refetch: () => unknown;
}

/**
 * ONE REQUEST FOR ONE PAGE. The library's default, when asked for the next page
 * while that page is already on its way, is to drop the request in flight and
 * send another. A list can report its end several times before the screen has
 * been drawn again to say "loading" — so the request in flight is kept, and
 * the second asking simply waits for it.
 */
const KEEP_THE_REQUEST_IN_FLIGHT = { cancelRefetch: false } as const;

const pagingOf = (query: PagedQuery) => ({
  hasNextPage: Boolean(query.hasNextPage),
  isFetchingNextPage: query.isFetchingNextPage,
  isFetchNextPageError: query.isFetchNextPageError,
});

/** Nothing could be loaded at all: the first page failed. */
export function firstPageFailed(query: PagedQuery): boolean {
  return query.isError && query.data === undefined;
}

/** A later page failed; what was loaded before it is still there. */
export function nextPageFailed(query: PagedQuery): boolean {
  return query.isFetchNextPageError && query.data !== undefined;
}

/** A refresh failed; what was loaded before it is still there. */
export function refreshFailed(query: PagedQuery): boolean {
  return query.isError && query.data !== undefined && !query.isFetchNextPageError;
}

/**
 * The end of the list has come into view. Asks for the next page — unless one
 * is on its way, there is none, or the last one asked for FAILED.
 */
export function loadNextOnScroll(query: PagedQuery): void {
  if (mayAutoLoadNextPage(pagingOf(query))) void query.fetchNextPage(KEEP_THE_REQUEST_IN_FLIGHT);
}

/** "Try again" under a page that failed: one request, and not while one is on its way. */
export function loadNextOnRequest(query: PagedQuery): void {
  if (mayLoadNextPage(pagingOf(query))) void query.fetchNextPage(KEEP_THE_REQUEST_IN_FLIGHT);
}

/** What a failure said, in the server's own words when it gave any. */
export function failureMessage(query: PagedQuery): string {
  const message = (query.error as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' && message ? message : 'Please try again.';
}
