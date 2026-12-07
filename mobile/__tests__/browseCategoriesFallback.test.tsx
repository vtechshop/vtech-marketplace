import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';
import { useBrowseCategories } from '../src/features/catalog/useCatalog';

/**
 * ==========================================================================
 *  THE CATEGORIES TAB AGAINST AN OLDER SERVER
 * ==========================================================================
 *
 * An installed app can be newer than the server it talks to. Where the server
 * has no `/catalog/categories/browse` yet (404), the tab is built from
 * `/catalog/categories/tree` — its top-level categories, with the counts that
 * endpoint already gives — instead of showing an error. Anything else that
 * goes wrong is still an error.
 */
const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

let routes: Record<string, () => ReturnType<typeof json>>;
let asked: string[];

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })}>
    {children}
  </QueryClientProvider>
);

beforeEach(() => {
  asked = [];
  global.fetch = jest.fn(async (url: unknown) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
    asked.push(path);
    return (routes[path] ?? (() => json(404, { success: false, message: 'Not found' })))();
  }) as unknown as typeof fetch;
});

describe('useBrowseCategories', () => {
  it('reads the browse endpoint where the server has it', async () => {
    const tree = [
      { id: 'c1', name: 'Tools', slug: 'tools', path: '/tools/', depth: 0, parentId: null, productCount: 2, picture: null, children: [] },
    ];
    routes = { '/catalog/categories/browse': () => json(200, { success: true, message: 'ok', data: { categories: tree } }) };

    const { result } = await renderHook(() => useBrowseCategories(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(tree);
    expect(asked).toEqual(['/catalog/categories/browse']);
  });

  it('without it, uses the top-level list: real counts, only those with something in them, no pictures', async () => {
    routes = {
      '/catalog/categories/tree': () =>
        json(200, {
          success: true,
          message: 'ok',
          data: {
            categories: [
              { id: 'c1', name: 'General Goods', slug: 'general-goods', path: '/general-goods/', productCount: 3 },
              { id: 'c2', name: 'Empty Shelf', slug: 'empty-shelf', path: '/empty-shelf/', productCount: 0 },
              { id: 'c3', name: 'Sugar', slug: 'sugar', path: '/sugar/', productCount: 1 },
            ],
          },
        }),
    };

    const { result } = await renderHook(() => useBrowseCategories(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(asked).toEqual(['/catalog/categories/browse', '/catalog/categories/tree']);
    expect(result.current.data).toEqual([
      { id: 'c1', name: 'General Goods', slug: 'general-goods', path: '/general-goods/', depth: 0, parentId: null, productCount: 3, picture: null, children: [] },
      { id: 'c3', name: 'Sugar', slug: 'sugar', path: '/sugar/', depth: 0, parentId: null, productCount: 1, picture: null, children: [] },
    ]);
  });

  it('any other failure is still a failure', async () => {
    routes = { '/catalog/categories/browse': () => json(503, { success: false, message: 'Busy' }) };

    const { result } = await renderHook(() => useBrowseCategories(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(asked).toEqual(['/catalog/categories/browse']);
  });
});
