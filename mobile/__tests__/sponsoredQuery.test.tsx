import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  SPONSORED PRODUCTS — the category is asked for by the server's name
 * ==========================================================================
 *
 * `GET /ads/sponsored` reads `categoryId` (server `sponsoredQuerySchema`), the
 * name the website sends (`features/ads/useAds.js`). The app used to send
 * `category`, which the server drops without a word — every category asked for
 * came back as the all-catalogue answer. Only the request is under test here.
 */
const mockGet = jest.fn();

jest.mock('../src/api/client', () => ({
  ApiError: class ApiError extends Error {},
  api: { get: (...args: unknown[]) => mockGet(...args) },
}));

/* eslint-disable import/first */
import { useSponsored } from '../src/features/catalog/useCatalog';
import { ENDPOINTS } from '../src/api/endpoints';
/* eslint-enable import/first */

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  mockGet.mockReset();
  mockGet.mockResolvedValue({ sponsored: [], disclosure: 'Sponsored' });
});

test('a category is sent as categoryId, the name the server reads', async () => {
  const { result } = await renderHook(() => useSponsored('64b000000000000000000001'), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));

  expect(mockGet).toHaveBeenCalledTimes(1);
  const [url, options] = mockGet.mock.calls[0];
  expect(url).toBe(ENDPOINTS.ads.sponsored);
  expect(options.params).toEqual({ categoryId: '64b000000000000000000001' });
  expect(options.params).not.toHaveProperty('category');
});

test('without a category nothing names one, so the server answers for the whole catalogue', async () => {
  const { result } = await renderHook(() => useSponsored(), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));

  const [, options] = mockGet.mock.calls[0];
  expect(options.params.categoryId).toBeUndefined();
  expect(options.params).not.toHaveProperty('category');
});
