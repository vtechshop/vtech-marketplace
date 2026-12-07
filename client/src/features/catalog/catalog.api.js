import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * Public storefront API wrappers.
 *
 * Read-only. Prices arrive as INTEGER MINOR UNITS (paise) and stay that way
 * until `@/lib/money` formats them for display — nothing here converts.
 *
 * Filters and sorting are query parameters applied SERVER-SIDE. The client
 * never narrows a returned page itself: what a shopper may see is a server
 * decision (§68.42), and filtering locally would both disagree with the
 * pagination total and imply the unfiltered set was ever sent.
 *
 * `listProducts` reads the RAW response rather than going through `api.get`.
 * The shared interceptor unwraps `{ success, message, data, meta }` down to
 * `data`, which is right for every single-object endpoint and wrong for a
 * paginated one — `meta.pagination` is a sibling of `data` and would be lost.
 * Reading the envelope here keeps that shared helper untouched.
 */

/** Drops empty values so the URL carries only real filters. */
function toQuery(params = {}) {
  const query = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    query[key] = value;
  }
  return query;
}

export async function listProducts(params = {}) {
  const response = await apiClient.get(ENDPOINTS.catalog.products, { params: toQuery(params) });

  return {
    items: response.data?.data ?? [],
    pagination: response.data?.meta?.pagination ?? null,
  };
}

/**
 * The Phase M search.
 *
 * Reads the RAW envelope for the same reason `listProducts` does — and one
 * more: `meta.sponsored`, `meta.suggestions` and `meta.category` are siblings
 * of `data`, and the shared interceptor would unwrap them away. Sponsored
 * placements arriving in a separate field is the whole point; losing them to a
 * convenience helper would quietly merge paid and organic.
 */
export async function search(params = {}) {
  const response = await apiClient.get(ENDPOINTS.catalog.search, { params: toQuery(params) });
  const meta = response.data?.meta ?? {};

  return {
    items: response.data?.data ?? [],
    pagination: meta.pagination ?? null,
    // Kept SEPARATE from `items`, all the way to the component.
    sponsored: meta.sponsored ?? [],
    suggestions: meta.suggestions ?? null,
    category: meta.category ?? null,
    sort: meta.sort ?? null,
    appliedQuery: meta.appliedQuery ?? null,
  };
}

export function searchFacets(params = {}) {
  return api.get(ENDPOINTS.catalog.searchFacets, { params: toQuery(params) });
}

/** Every active category, flat, with `parentId` and `ancestors` for building paths. */
export function categories() {
  return api.get(ENDPOINTS.catalog.categories).then((data) => data.categories ?? []);
}

export function categoryTree(params = {}) {
  return api.get(ENDPOINTS.catalog.categoryTree, { params: toQuery(params) });
}

/** The Categories page: every category with something to buy, as a tree, with counts and pictures. */
export function browseCategories() {
  return api.get(ENDPOINTS.catalog.categoryBrowse).then((data) => data.categories ?? []);
}

export function discover(params = {}) {
  return api.get(ENDPOINTS.catalog.discover, { params: toQuery(params) });
}

export function relatedProducts(productId, params = {}) {
  return api.get(ENDPOINTS.catalog.related(productId), { params: toQuery(params) });
}

/**
 * One more unwrap than the interceptor performs.
 *
 * The detail endpoint nests its payload — `data: { product }` — so stopping at
 * `data` hands the page an envelope it reads as a product: every field comes
 * back `undefined`, including the id that Add to cart sends. Nothing throws and
 * nothing 500s, so the failure is silent; see E2E-3. `relatedProducts` and
 * `categoryTree` nest the same way and their callers already unwrap them.
 */
export function getProduct(productId) {
  return api.get(ENDPOINTS.catalog.productById(productId)).then((data) => data.product);
}

export function getFacets(params = {}) {
  return api.get(ENDPOINTS.catalog.facets, { params: toQuery(params) });
}

export function getHome(params = {}) {
  return api.get(ENDPOINTS.catalog.home, { params: toQuery(params) });
}
