import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';
import { useUnreadCount } from '../src/features/notifications/useNotifications';

/**
 * ==========================================================================
 *  UNREAD BADGE
 * ==========================================================================
 *
 * The badge must read the count from the SAME field the server writes.
 *
 * `GET /unread-count` answers `{ data: { count } }` — the web client and the
 * server's own specs both read `count`. A hook reading any other name renders
 * 0 for every account, silently, and no type check can catch it when the
 * response type is declared to match the mistake.
 *
 * `fetch` is stubbed at the network boundary, as in client.test.ts.
 */

jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ isAuthenticated: true }),
}));

const envelope = (data: unknown) => ({
  ok: true,
  status: 200,
  json: async () => ({ success: true, message: 'ok', data }),
});

it('shows the unread count the server returns', async () => {
  global.fetch = jest.fn().mockResolvedValue(envelope({ count: 3 }));

  // gcTime Infinity: React Query otherwise schedules a five-minute cache
  // timer that keeps Jest alive long after the assertion has run.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  const { result, unmount } = await renderHook(() => useUnreadCount(), { wrapper });

  await waitFor(() => expect(result.current).toBe(3));
  expect((global.fetch as jest.Mock).mock.calls[0][0]).toContain(
    '/customer/notifications/unread-count',
  );

  await unmount();
  client.clear();
});
