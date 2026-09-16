import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthProvider';
import type { NotificationDTO } from '../../api/types';

/**
 * ==========================================================================
 *  NOTIFICATIONS  (Phase P12)
 * ==========================================================================
 *
 * The IN-APP inbox, which is the existing notification domain unchanged. The
 * app reads and marks read; it creates nothing and decides nothing about
 * delivery, channels or suppression — all of that is Phase L's, on the server.
 *
 * Push is a separate concern and is deliberately NOT wired here. See
 * `src/features/notifications/push.ts` for the exact backend seam it would
 * need and why inventing one would have been unsafe.
 */

export const notificationKeys = {
  all: ['notifications'] as const,
  list: () => [...notificationKeys.all, 'list'] as const,
  unread: () => [...notificationKeys.all, 'unread'] as const,
};

export function useNotifications() {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: notificationKeys.list(),
    enabled: isAuthenticated,
    queryFn: ({ signal }) =>
      api.envelope<NotificationDTO[]>(ENDPOINTS.customer.notifications.base, {
        params: { limit: 30 },
        signal,
      }),
    staleTime: 30_000,
  });
}

/**
 * The badge count.
 *
 * Polled rather than pushed, because there is no push channel yet. Sixty
 * seconds is a deliberate compromise: frequent enough that a badge is not
 * embarrassingly stale, infrequent enough that it is not a battery cost. Once
 * the push seam exists this becomes event-driven and the interval goes away.
 */
export function useUnreadCount(): number {
  const { isAuthenticated } = useAuth();

  const { data } = useQuery({
    queryKey: notificationKeys.unread(),
    enabled: isAuthenticated,
    // The server answers `{ count }` — the same field the web client reads.
    queryFn: ({ signal }) =>
      api.get<{ count: number }>(ENDPOINTS.customer.notifications.unreadCount, { signal }),
    refetchInterval: 60_000,
    retry: false,
  });

  return data?.count ?? 0;
}

export function useMarkRead() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (notificationId: string) =>
      api.post(ENDPOINTS.customer.notifications.read(notificationId)),
    // Idempotent on the server — marking an already-read notification read
    // changes nothing — but there is no reason to retry a cosmetic action.
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: notificationKeys.all });
    },
  });
}
