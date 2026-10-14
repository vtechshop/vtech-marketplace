import type { CategoryNode, ProductDTO } from '../src/api/types';
import {
  carriesCatalogueState,
  categoryTrail,
  pickShowcase,
  productCountLabel,
  shoppableCategories,
} from '../src/features/catalog/storefront';

/**
 * ==========================================================================
 *  THE STOREFRONT'S RULES, AS THE WEBSITE HAS THEM
 * ==========================================================================
 *
 * `pages/Home.jsx` decides which two products open the page and which
 * categories are offered; `pages/ProductList.jsx` decides how a category's
 * ancestors and children are offered. The app makes the same choices from the
 * same data. These pin the choices down — none of them invents anything.
 */

const product = (id: string, withPicture = true): ProductDTO =>
  ({
    id,
    name: `Product ${id}`,
    media: withPicture ? [{ url: `/p/${id}.png`, kind: 'IMAGE' }] : [],
  }) as unknown as ProductDTO;

const category = (id: string, productCount?: number | null): CategoryNode =>
  ({ id, name: `Category ${id}`, slug: id, productCount }) as CategoryNode;

describe('"On the storefront now" — Home.jsx `showcase`', () => {
  it('takes deals first, then new arrivals, two in all', () => {
    const picked = pickShowcase([product('d1'), product('d2'), product('d3')], [product('a1')]);
    expect(picked.map((item) => item.id)).toEqual(['d1', 'd2']);
  });

  it('fills from new arrivals when there are not enough deals', () => {
    expect(pickShowcase([product('d1')], [product('a1'), product('a2')]).map((item) => item.id)).toEqual([
      'd1',
      'a1',
    ]);
    expect(pickShowcase([], [product('a1'), product('a2'), product('a3')]).map((item) => item.id)).toEqual([
      'a1',
      'a2',
    ]);
  });

  it('shows a product once even when it is both a deal and a new arrival', () => {
    expect(pickShowcase([product('x')], [product('x'), product('a1')]).map((item) => item.id)).toEqual([
      'x',
      'a1',
    ]);
  });

  it('puts products that have a picture ahead of those that do not', () => {
    const picked = pickShowcase([product('bare', false), product('d2')], [product('a1')]);
    expect(picked.map((item) => item.id)).toEqual(['d2', 'a1']);
  });

  it('still shows a product without a picture when that is all there is', () => {
    expect(pickShowcase([product('bare', false)], []).map((item) => item.id)).toEqual(['bare']);
  });

  it('is empty when the storefront is — nothing is invented', () => {
    expect(pickShowcase([], [])).toEqual([]);
    expect(pickShowcase(undefined, undefined)).toEqual([]);
  });
});

describe('the categories Home offers — Home.jsx `categories`', () => {
  it('keeps every category with something in it, in the server’s order', () => {
    const offered = shoppableCategories([category('a', 3), category('b', 1), category('c', 12)]);
    expect(offered.map((entry) => entry.id)).toEqual(['a', 'b', 'c']);
  });

  it('leaves out a category counted at nothing', () => {
    expect(shoppableCategories([category('a', 3), category('empty', 0)]).map((entry) => entry.id)).toEqual([
      'a',
    ]);
  });

  it('KEEPS a category whose count was not sent — not counted is not empty', () => {
    const offered = shoppableCategories([category('uncounted', null), category('also', undefined)]);
    expect(offered.map((entry) => entry.id)).toEqual(['uncounted', 'also']);
  });

  it('says how many, in words, and says nothing when it was not told', () => {
    expect(productCountLabel(1)).toBe('1 product');
    expect(productCountLabel(3)).toBe('3 products');
    expect(productCountLabel(0)).toBe('0 products');
    expect(productCountLabel(null)).toBeNull();
    expect(productCountLabel(undefined)).toBeNull();
  });
});

describe('the way up and down from a category — ProductList.jsx `FilterPanel`', () => {
  const scope = {
    id: 'drills',
    name: 'Cordless Drills',
    // The server's breadcrumb ends with the category itself.
    breadcrumb: [
      { id: 'supplies', name: 'Industrial Supplies' },
      { id: 'power', name: 'Power Tools' },
      { id: 'drills', name: 'Cordless Drills' },
    ],
    children: [
      { id: 'hammer', name: 'Hammer Drills' },
      { id: 'compact', name: 'Compact Drills' },
    ],
  };

  it('offers the ancestors (outermost first), the category, then its children', () => {
    expect(categoryTrail(scope)).toEqual([
      { id: 'supplies', name: 'Industrial Supplies', kind: 'ancestor' },
      { id: 'power', name: 'Power Tools', kind: 'ancestor' },
      { id: 'drills', name: 'Cordless Drills', kind: 'current' },
      { id: 'hammer', name: 'Hammer Drills', kind: 'child' },
      { id: 'compact', name: 'Compact Drills', kind: 'child' },
    ]);
  });

  it('does not offer the category twice, though the breadcrumb names it', () => {
    const steps = categoryTrail(scope);
    expect(steps.filter((step) => step.id === 'drills')).toHaveLength(1);
  });

  it('a top-level category has no way up; a leaf has no way down', () => {
    expect(
      categoryTrail({ id: 'top', name: 'Top', breadcrumb: [{ id: 'top', name: 'Top' }], children: [] }),
    ).toEqual([{ id: 'top', name: 'Top', kind: 'current' }]);
  });

  it('does not flatten the tree: only DIRECT children are offered, as the server sent them', () => {
    const steps = categoryTrail({ ...scope, children: [{ id: 'hammer', name: 'Hammer Drills' }] });
    expect(steps.filter((step) => step.kind === 'child').map((step) => step.id)).toEqual(['hammer']);
  });

  it('is nothing when no category is applied', () => {
    expect(categoryTrail(null)).toEqual([]);
    expect(categoryTrail(undefined)).toEqual([]);
  });
});

describe('does an address say what the catalogue should show?', () => {
  it.each([
    ['a search', { q: 'drill' }],
    ['a category tile', { category: '507f1f77bcf86cd799439011' }],
    ['a brand', { brand: 'ProLine' }],
    ['"View all" deals', { sort: 'discount' }],
    ['a website link with a price range', { minPrice: '50000', maxPrice: '900000' }],
    ['a website link for in-stock only', { inStockOnly: 'true' }],
    ['"Browse all products"', { visit: '1700000000000' }],
  ])('%s does', (_what, params) => {
    expect(carriesCatalogueState(params)).toBe(true);
  });

  it('Home’s search bar does NOT — it asks for the search box and nothing else', () => {
    // So the search and filters already there are left exactly as they were.
    expect(carriesCatalogueState({ focus: '1700000000000' })).toBe(false);
    expect(carriesCatalogueState({})).toBe(false);
    expect(carriesCatalogueState({ q: '', focus: '1' })).toBe(false);
  });
});
