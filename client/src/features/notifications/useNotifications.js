import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';

/**
 * ==========================================================================
 *  NOTIFICATION hooks — one implementation, four audiences.
 * ==========================================================================
 *
 * The server mounts the same router under `/customer`, `/vendor`, `/affiliate`
 * and `/admin`, so these hooks take the endpoint GROUP rather than hard-coding
 * a prefix. Four copies of a "mark read" mutation would be four places to fix
 * the next bug in, and a certainty that one gets missed.
 *
 * -------------------------------------------------------------------------
 * POLLING, NOT SOCKETS
 * -------------------------------------------------------------------------
 * The unread count refetches on an interval. There is no WebSocket anywhere in
 * this project, and adding one for a number that changes a few times a day
 * would mean a connection to hold open, a reconnect strategy, an auth handshake
 * and a scaling story — all to avoid one cheap indexed query (L45).
 *
 * The query is genuinely cheap: it counts against a PARTIAL index that holds
 * only unread rows, so a user with ten thousand read notifications and three
 * unread has three index entries to scan. That is what makes a 60-second poll
 * affordable, and it is why the server-side index matters more than the
 * transport.
 *
 * The service and API are shaped so a real-time transport can be added later
 * without touching any of this — the components read a count, not a socket.
 *
 * -------------------------------------------------------------------------
 * NOTHING IS COUNTED HERE
 * -------------------------------------------------------------------------
 * The unread count comes from the server. A client that fetched every
 * notification and counted the unread ones would make the bell icon the most
 * expensive thing on the page, and would be wrong the moment a notification
 * arrived on another device.
 */

/** How often the bell asks. See the note above on why polling is enough. */
const UNREAD_POLL_MS = 60_000;

export const notificationKeys = {
  all: ['notifications'],
  scope: (scope) => ['notifications', scope],
  list: (scope, params) => ['notifications', scope, 'list', params],
  unread: (scope) => ['notifications', scope, 'unread'],
  preferences: (scope) => ['notifications', scope, 'preferences'],
};

/** Unwraps the standard paginated envelope: `data` is the array. */
async function fetchPage(url, params) {
  const response = await apiClient.get(url, { params });
  return {
    items: response.data?.data ?? [],
    pagination: response.data?.meta?.pagination ?? null,
  };
}

/**
 * The notification list for one audience.
 *
 * @param {object} group   an ENDPOINTS.*.notifications group
 * @param {string} scope   cache key segment — 'customer', 'vendor', …
 * @param {object} params  page, limit, filters — part of the cache key
 * @param {object} options `enabled`, the same switch `useUnreadCount` takes
 */
export function useNotifications(
  group,
  scope,
  params = { page: 1, limit: 20 },
  { enabled = true } = {},
) {
  return useQuery({
    queryKey: notificationKeys.list(scope, params),
    queryFn: () => fetchPage(group.list, params),
    enabled: enabled && Boolean(group),
  });
}

/**
 * The unread count.
 *
 * `refetchOnWindowFocus` as well as the interval, so switching back to the tab
 * shows a current number rather than a stale one — that is the moment somebody
 * actually looks at the bell.
 */
export function useUnreadCount(group, scope, { enabled = true } = {}) {
  return useQuery({
    queryKey: notificationKeys.unread(scope),
    queryFn: async () => (await api.get(group.unreadCount)).count,
    enabled: enabled && Boolean(group),
    refetchInterval: UNREAD_POLL_MS,
    refetchOnWindowFocus: true,
    // A failed poll should not clear the badge — the last known count is a
    // better answer than zero, which would read as "nothing waiting".
    placeholderData: (previous) => previous,
  });
}

/**
 * Every notification query for this audience, dropped.
 *
 * Marking one read changes the list AND the count, and patching the cache would
 * leave one of them stale. The queries are cheap; correctness is worth the
 * round trip.
 */
function useNotificationMutation(scope, mutationFn) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: notificationKeys.scope(scope) }),
  });
}

export const useMarkRead = (group, scope) =>
  useNotificationMutation(scope, ({ notificationId }) => api.post(group.read(notificationId), {}));

export const useMarkAllRead = (group, scope) =>
  useNotificationMutation(scope, () => api.post(group.readAll, {}));

/* -------------------------------------------------------------------------- *
 * Preferences
 * -------------------------------------------------------------------------- */

export function useNotificationPreferences(group, scope) {
  return useQuery({
    queryKey: notificationKeys.preferences(scope),
    queryFn: async () => (await api.get(group.preferences)).preferences,
    enabled: Boolean(group),
  });
}

/**
 * Change your own preferences.
 *
 * Sends only the categories that changed — the server's schema is a partial
 * record, so a request naming one switch does not have to restate the other
 * ten. `ignoredCritical` comes back naming any category that stays on for
 * account safety, so the UI can explain a toggle that will not move rather than
 * appearing broken.
 */
export function useUpdatePreferences(group, scope) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (patch) => api.patch(group.preferences, patch),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: notificationKeys.scope(scope) }),
  });
}
