import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthProvider';
import type { NotificationDTO } from '../../api/types';
import { readFilterParams, type ReadFilter } from './notificationDisplay';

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

/**
 * WHICH INBOX — `features/notifications/notificationDisplay.js`.
 *
 * One account can be told things in more than one capacity: as a shopper, as a
 * seller, as an affiliate, as an administrator. The server keeps those apart,
 * each behind its own route group, so a seller's order notifications do not
 * bury the same person's commission ones. The website's page has a switch
 * between them ("Shopping", "Selling", "Affiliate", "Platform"); this is that.
 *
 * Every group is the same shared router mounted at a different path, and every
 * one of them is scoped by the server to the signed-in account. Asking for a
 * scope the account does not hold is refused there — the switch only decides
 * what is worth asking for.
 */
export type NotificationScope = 'customer' | 'vendor' | 'affiliate' | 'admin';

const SCOPE_BASE: Record<NotificationScope, string> = {
  customer: '/customer/notifications',
  vendor: '/vendor/notifications',
  affiliate: '/affiliate/notifications',
  admin: '/admin/notifications',
};

/** The endpoint group for a scope — the website's `notificationPaths`. */
export function notificationPaths(scope: NotificationScope = 'customer') {
  const base = SCOPE_BASE[scope] ?? SCOPE_BASE.customer;
  return {
    base,
    unreadCount: `${base}/unread-count`,
    read: (id: string) => `${base}/${id}/read`,
    readAll: `${base}/read-all`,
    preferences: `${base}/preferences`,
  };
}

export const SCOPE_LABELS: Record<NotificationScope, string> = {
  customer: 'Shopping',
  vendor: 'Selling',
  affiliate: 'Affiliate',
  admin: 'Platform',
};

/**
 * The inboxes this account could have anything in — `canUseScope`.
 *
 * "Selling" needs a seller PROFILE, not the VENDOR role: the server mounts that
 * inbox behind a seller identity, and an account can hold the role with no
 * profile behind it. `isSeller` is `GET /vendor/me`'s answer.
 */
export function availableScopes({
  roles = [],
  isSeller = false,
}: {
  roles?: string[];
  isSeller?: boolean;
}): NotificationScope[] {
  const scopes: NotificationScope[] = ['customer'];
  if (isSeller) scopes.push('vendor');
  if (roles.includes('AFFILIATE')) scopes.push('affiliate');
  if (roles.includes('ADMIN')) scopes.push('admin');
  return scopes;
}

export const notificationKeys = {
  all: ['notifications'] as const,
  // The customer inbox keeps its original keys; the others are keyed by scope.
  list: (scope: NotificationScope = 'customer') =>
    scope === 'customer'
      ? ([...notificationKeys.all, 'list'] as const)
      : ([...notificationKeys.all, scope, 'list'] as const),
  unread: (scope: NotificationScope = 'customer') =>
    scope === 'customer'
      ? ([...notificationKeys.all, 'unread'] as const)
      : ([...notificationKeys.all, scope, 'unread'] as const),
};

export function useNotifications({
  unreadOnly = false,
  filter = unreadOnly ? 'unread' : 'all',
  scope = 'customer',
}: { unreadOnly?: boolean; filter?: ReadFilter; scope?: NotificationScope } = {}) {
  const { isAuthenticated } = useAuth();

  // PAGED, as on the website (`pages/account/Notifications.jsx`): the server
  // sends twenty at a time and says whether there are more. The website has
  // Previous / Next; here the next page is asked for as the list is scrolled.
  return useInfiniteQuery({
    queryKey: [...notificationKeys.list(scope), filter] as const,
    enabled: isAuthenticated,
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const envelope = await api.envelope<NotificationDTO[]>(notificationPaths(scope).base, {
        // `unreadOnly` and `readOnly` are the server's own filters, as on the website.
        params: { page: pageParam, limit: NOTIFICATIONS_PER_PAGE, ...readFilterParams(filter) },
        signal,
      });
      return {
        items: envelope.data ?? [],
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
        total: envelope.meta?.pagination?.total ?? null,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 30_000,
  });
}

/** The website's page size. */
export const NOTIFICATIONS_PER_PAGE = 20;

/**
 * Every notification loaded so far, each ONCE.
 *
 * A notification that arrives while the list is open pushes the rest down by
 * one, so the last row of one page can come back as the first row of the next.
 * The id decides: the first sighting is kept.
 */
export function flattenNotifications(
  pages: { items: NotificationDTO[] }[] | undefined,
): NotificationDTO[] {
  const seen = new Set<string>();
  const list: NotificationDTO[] = [];
  for (const page of pages ?? []) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      list.push(item);
    }
  }
  return list;
}

/**
 * The badge count.
 *
 * Polled rather than pushed, because there is no push channel yet. Sixty
 * seconds is a deliberate compromise: frequent enough that a badge is not
 * embarrassingly stale, infrequent enough that it is not a battery cost. Once
 * the push seam exists this becomes event-driven and the interval goes away.
 */
export function useUnreadCount(scope: NotificationScope = 'customer', enabled = true): number {
  const { isAuthenticated } = useAuth();

  const { data } = useQuery({
    queryKey: notificationKeys.unread(scope),
    enabled: isAuthenticated && enabled,
    // The server answers `{ count }` — the same field the web client reads.
    queryFn: ({ signal }) =>
      api.get<{ count: number }>(notificationPaths(scope).unreadCount, { signal }),
    refetchInterval: 60_000,
    // And when the app is come back to — the website's `refetchOnWindowFocus`:
    // "that is the moment somebody actually looks at the bell". See `lib/appFocus.ts`.
    refetchOnWindowFocus: true,
    retry: false,
  });

  return data?.count ?? 0;
}

export function useMarkRead(scope: NotificationScope = 'customer') {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (notificationId: string) =>
      api.post(notificationPaths(scope).read(notificationId), {}),
    // Idempotent on the server — marking an already-read notification read
    // changes nothing — but there is no reason to retry a cosmetic action.
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: notificationKeys.all });
    },
  });
}

/**
 * Mark everything in this inbox read — `POST /notifications/read-all`.
 *
 * The same button the website has. It touches only the signed-in account's own
 * notifications; the route takes no ids.
 */
export function useMarkAllRead(scope: NotificationScope = 'customer') {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => api.post(notificationPaths(scope).readAll, {}),
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: notificationKeys.all });
    },
  });
}

/* ========================================================================== *
 * Preferences
 * ========================================================================== */

/**
 * One category's settings — `NotificationPreference.toOwnerJSON()`.
 *
 * The category's NAME is not in here: `categories` is an object keyed by it
 * (`{ ORDER: {…}, PAYMENT: {…} }`).
 *
 * Each value is the RESOLVED one — what will actually happen — so the screen
 * shows the truth rather than an unset field drawn as "on". `critical` marks a
 * category nobody may silence, on any channel.
 */
export interface CategoryPreference {
  email: boolean;
  inApp: boolean;
  push: boolean;
  critical: boolean;
}

export interface NotificationPreferences {
  categories: Record<string, CategoryPreference>;
  /** The channels this deployment can deliver on. PUSH is absent where it cannot. */
  channels: string[];
  emailEnabled: boolean;
  pushEnabled: boolean;
  updatedAt?: string;
}

/**
 * What `PATCH /notifications/preferences` accepts — `updatePreferencesSchema`,
 * field for field.
 *
 * `emailEnabled`, and per category `email` and `inApp`. NOTHING ELSE: there is
 * no `pushEnabled` and no per-category `push` in the schema. The validator
 * strips a key it does not know, so a patch carrying only a push change is
 * answered 422 ("Provide at least one preference to change") or, inside a
 * category, silently changes nothing. So this type does not let one be sent.
 */
export interface PreferencesPatch {
  emailEnabled?: boolean;
  categories?: Record<string, { email?: boolean; inApp?: boolean }>;
}

export const preferenceKeys = {
  mine: () => [...notificationKeys.all, 'preferences'] as const,
};

/**
 * This account's notification settings.
 *
 * Preferences belong to the PERSON, not to a role: an account that both sells
 * and shops has one set, whichever inbox it is read through.
 */
export function useNotificationPreferences() {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: preferenceKeys.mine(),
    enabled: isAuthenticated,
    queryFn: async ({ signal }) =>
      (
        await api.get<{ preferences: NotificationPreferences }>(
          ENDPOINTS.customer.notifications.preferences,
          { signal },
        )
      ).preferences,
    staleTime: 60_000,
  });
}

export function useUpdatePreferences() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (patch: PreferencesPatch) =>
      api.patch<{ preferences: NotificationPreferences; ignoredCritical?: string[] }>(
        ENDPOINTS.customer.notifications.preferences,
        patch,
      ),
    // A preference is not a financial mutation, but a retried PATCH could race
    // a second change the person made meanwhile. One attempt.
    retry: 0,
    // The server answers with the settings as they now stand; show those at
    // once, then read them again so nothing here is a guess.
    onSuccess: (data) => {
      if (data?.preferences) queryClient.setQueryData(preferenceKeys.mine(), data.preferences);
      void queryClient.invalidateQueries({ queryKey: preferenceKeys.mine() });
    },
  });
}
