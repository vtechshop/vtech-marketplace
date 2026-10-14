import type { CategoryNode, ProductDTO } from '../../api/types';
import type { SearchCategoryScope } from './useCatalog';

/**
 * ==========================================================================
 *  THE STOREFRONT'S OWN RULES — `pages/Home.jsx`, `pages/ProductList.jsx`
 * ==========================================================================
 *
 * What Home shows first and which categories it offers are the website's
 * decisions, written once there. They are repeated here as plain functions so
 * the app makes the same choices from the same data — and so the choices can
 * be tested without drawing a screen. Nothing here invents a product, an offer
 * or a category: each function only selects from what the server sent.
 */

/** How many products the opening shows — the website's `slice(0, 2)`. */
export const SHOWCASE_SIZE = 2;

const hasPicture = (product: ProductDTO) =>
  Boolean(product.media?.some((asset) => asset.kind === 'IMAGE' && asset.url));

/**
 * "On the storefront now" — `Home.jsx` `showcase`.
 *
 * Today's deals first, then the newest arrivals, each product once; those with
 * a picture ahead of those without; the first two. They are products the page
 * shows again further down, exactly as on the website — this is the storefront
 * putting two of its own shelves' items where a visitor sees them first, not a
 * separate selection.
 */
export function pickShowcase(deals: ProductDTO[] = [], arrivals: ProductDTO[] = []): ProductDTO[] {
  const seen = new Set<string>();
  const candidates: ProductDTO[] = [];
  for (const product of [...deals, ...arrivals]) {
    if (seen.has(product.id)) continue;
    seen.add(product.id);
    candidates.push(product);
  }
  return [...candidates.filter(hasPicture), ...candidates.filter((product) => !hasPicture(product))].slice(
    0,
    SHOWCASE_SIZE,
  );
}

/**
 * The categories Home offers — `Home.jsx` `categories`.
 *
 * Every category with something in it. A category whose count the server did
 * not send is KEPT (the website's `productCount == null || productCount > 0`):
 * "not counted" is not "empty". Only a category counted at nothing is left out.
 */
export function shoppableCategories(categories: CategoryNode[] = []): CategoryNode[] {
  return categories.filter((category) => category.productCount == null || category.productCount > 0);
}

/** "3 products" / "1 product" — or nothing, when the server sent no count. */
export function productCountLabel(count: number | null | undefined): string | null {
  if (count == null) return null;
  return `${count} ${count === 1 ? 'product' : 'products'}`;
}

export interface CategoryStep {
  id: string;
  name: string;
  /** Where it sits relative to the category that is applied. */
  kind: 'ancestor' | 'current' | 'child';
}

/**
 * The way UP and the way DOWN from an applied category —
 * `ProductList.jsx` `FilterPanel`'s option list, in the same order: the
 * category's ancestors (outermost first), the category itself, its children.
 *
 * It is the server's own description of where the category sits
 * (`search.service.js`, sent with the results); nothing is inferred. The
 * server's breadcrumb ends with the category itself, so that entry is not
 * offered twice.
 */
export function categoryTrail(scope: SearchCategoryScope | null | undefined): CategoryStep[] {
  if (!scope) return [];

  const steps: CategoryStep[] = [];
  const offered = new Set<string>();
  const offer = (id: string | undefined, name: string, kind: CategoryStep['kind']) => {
    if (!id || offered.has(id)) return;
    offered.add(id);
    steps.push({ id, name, kind });
  };

  for (const crumb of scope.breadcrumb ?? []) {
    if (crumb.id !== scope.id) offer(crumb.id, crumb.name, 'ancestor');
  }
  offer(scope.id, scope.name, 'current');
  for (const child of scope.children ?? []) offer(child.id, child.name, 'child');

  return steps;
}

/** The catalogue's sort when none is asked for — `ProductList.jsx` `sort ?? 'relevance'`. */
export const DEFAULT_SORT = 'relevance';

/** What the catalogue is showing: the search, how it is ordered, how it is narrowed. */
export interface CatalogueState<Filters> {
  term: string;
  sort: string;
  filters: Filters;
}

/**
 * "Clear all" — `ProductList.jsx` `clearAll`:
 * `setSearchParams(params.q ? { q: params.q } : {})`.
 *
 * EVERY FILTER GOES, THE SEARCH TERM STAYS. Category, brand, price, stock —
 * and the sort, which the website drops along with them, so the list is back
 * in its ordinary order. What was searched for is still what is searched for.
 */
export function clearFilters<Filters>(state: CatalogueState<Filters>, none: Filters): CatalogueState<Filters> {
  return { term: state.term, sort: DEFAULT_SORT, filters: none };
}

/**
 * "Clear search and filters" — the empty state's button, `setSearchParams({})`.
 * Offered only when nothing matched: it starts the catalogue again from nothing.
 */
export function clearSearchAndFilters<Filters>(none: Filters): CatalogueState<Filters> {
  return { term: '', sort: DEFAULT_SORT, filters: none };
}

/**
 * The address an order will be delivered to — `pages/Checkout.jsx`:
 * `chosenAddressId ?? defaultAddressId`, where the default is the address
 * marked default or, failing that, the first.
 *
 * So a shopper with ONE address — the one they have just added on the way
 * through checkout — has it selected without choosing it. An address that was
 * chosen and has since been deleted is not sent: the choice falls back.
 */
export function chooseShippingAddress(
  addresses: { id: string; isDefault?: boolean }[] = [],
  chosenId: string | null = null,
): string | null {
  if (chosenId && addresses.some((address) => address.id === chosenId)) return chosenId;
  return (addresses.find((address) => address.isDefault) ?? addresses[0])?.id ?? null;
}

/** The catalogue state an address can carry — the website's own URL parameters. */
export interface CatalogueRouteParams {
  q?: string;
  category?: string;
  brand?: string;
  sort?: string;
  minPrice?: string;
  maxPrice?: string;
  inStockOnly?: string;
  /** "Show exactly this": the same link pressed twice is still a new visit. */
  visit?: string;
  /** "Open the search box": says nothing about WHAT to show. */
  focus?: string;
}

/**
 * Does this address say what the catalogue should SHOW?
 *
 * A link from a category tile, "View all", a brand, or the website does. The
 * search bar on Home does not: it only asks for the search box, and whatever
 * was being searched or filtered must still be there when it opens.
 */
export function carriesCatalogueState(params: CatalogueRouteParams): boolean {
  return [
    params.q,
    params.category,
    params.brand,
    params.sort,
    params.minPrice,
    params.maxPrice,
    params.inStockOnly,
    params.visit,
  ].some((value) => value !== undefined && value !== '');
}

/**
 * Every product loaded so far, each ONCE.
 *
 * The catalogue is asked for a page at a time. A listing published or
 * withdrawn between two pages shifts the rest by one, so the last product of
 * one page can come back as the first of the next. The id decides: the first
 * sighting is kept, and the order the server sent is not changed.
 */
export function mergeProductPages<T extends { id: string }>(pages: { products: T[] }[] | undefined): T[] {
  const seen = new Set<string>();
  const list: T[] = [];
  for (const page of pages ?? []) {
    for (const product of page.products) {
      if (seen.has(product.id)) continue;
      seen.add(product.id);
      list.push(product);
    }
  }
  return list;
}

/** What the foot of a paged list has to say. */
export type PagingFoot = 'none' | 'loading' | 'error' | 'more' | 'end';

export interface PagingState {
  /** How many rows are on screen. */
  count: number;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
}

/**
 * The foot of the list: the next page on its way, the next page that FAILED
 * (the rows above stay; "Try again" asks for that page), more to come, or the
 * end. An empty list has no foot — its empty state speaks for it.
 */
export function pagingFoot(state: PagingState): PagingFoot {
  if (state.count === 0) return 'none';
  if (state.isFetchingNextPage) return 'loading';
  if (state.isFetchNextPageError) return 'error';
  return state.hasNextPage ? 'more' : 'end';
}

/**
 * May the next page be asked for BY SCROLLING? Never while one is on its way —
 * one request at a time — and never straight after one failed: the end of the
 * list is still on screen, and asking again unprompted would be a request loop.
 * After a failure it is the "Try again" button that asks.
 */
export function mayAutoLoadNextPage(state: Omit<PagingState, 'count'>): boolean {
  return state.hasNextPage && !state.isFetchingNextPage && !state.isFetchNextPageError;
}

/** May it be asked for by a button? Only that there is one, and none on its way. */
export function mayLoadNextPage(state: Pick<PagingState, 'hasNextPage' | 'isFetchingNextPage'>): boolean {
  return state.hasNextPage && !state.isFetchingNextPage;
}
