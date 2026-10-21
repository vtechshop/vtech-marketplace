import React, { useState } from 'react';
import { FlatList, View } from 'react-native';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import {
  SCOPE_LABELS,
  availableScopes,
  flattenNotifications,
  useMarkAllRead,
  useMarkRead,
  useNotifications,
  useUnreadCount,
  type NotificationScope,
} from '../../src/features/notifications/useNotifications';
import { useMySeller } from '../../src/features/vendor/sellerProfile';
import { useAuth } from '../../src/auth/AuthProvider';
import { usePushRegistration } from '../../src/features/notifications/usePush';
import { resolveNotificationLink } from '../../src/features/notifications/push';
import { toAppRoute } from '../../src/features/notifications/notificationRoutes';
import {
  categoryLabel,
  categoryTone,
  filterByGroup,
  groupChips,
  relativeTime,
  type ReadFilter,
} from '../../src/features/notifications/notificationDisplay';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  NOTIFICATION INBOX  (Phase P C10, C12)
 * ==========================================================================
 *
 * The in-app list, which exists whether or not push is configured — that
 * separation is the point of the notification domain's design: an unconfigured
 * transport marks its deliveries SKIPPED and the person can still read
 * everything here.
 *
 * ---------------------------------------------------------------------------
 * WHY THE PUSH PROMPT LIVES ON THIS SCREEN
 * ---------------------------------------------------------------------------
 * Somebody looking at their notifications is somebody thinking about
 * notifications. Asking here has context; asking on first launch does not, and
 * iOS gives an app exactly one chance before the answer becomes permanent.
 *
 * Tapping a row follows the SERVER's link, re-checked at this sink. The
 * destination screen then fetches from the server, which applies the same
 * authorisation it always does — arriving from a notification grants nothing.
 *
 * "Unread" and "Read" are the server's own filters (`unreadOnly`, `readOnly`),
 * and "Mark all as read" is its own route — the website's controls.
 *
 * A ROW reads as the website's does: what it is about (the category), what
 * happened, and how long ago. Opening one marks it read; so does its own
 * "Mark read", which goes nowhere. Nothing is marked by being scrolled past.
 *
 * The TYPE chips narrow what has been loaded, on the phone — the website's
 * bell does the same. They are offered only when there is more than one type
 * to choose between.
 */
export default function NotificationsScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const params = useLocalSearchParams<{ scope?: string }>();

  // Which inboxes this account has. "Selling" follows the seller PROFILE, as
  // on the website — the server opens that inbox to a seller, not to a role.
  const seller = useMySeller();
  const isSeller = Boolean(seller.data?.isSeller ?? seller.data?.seller);
  const scopes = availableScopes({ roles: user?.roles ?? [], isSeller });

  // `?scope=` names one (a seller's bell opens the selling inbox). One this
  // account does not hold falls back to shopping; the server would refuse it.
  const [chosen, setChosen] = useState<NotificationScope | null>(null);
  const requested = (chosen ?? params.scope) as NotificationScope | undefined;
  const scope: NotificationScope = requested && scopes.includes(requested) ? requested : 'customer';

  const [filter, setFilter] = useState<ReadFilter>('all');
  const [chosenGroup, setChosenGroup] = useState<string | null>(null);
  const notifications = useNotifications({ filter, scope });
  const markRead = useMarkRead(scope);
  const markAllRead = useMarkAllRead(scope);
  const unreadCount = useUnreadCount(scope);
  const { register } = usePushRegistration();

  if (notifications.isPending) return <Loading label="Loading your notifications…" />;

  // The whole screen is an error only when there is NOTHING to show — the first
  // page failed. A later page failing leaves what is already loaded where it
  // is, with a way to try that page again at the foot of the list.
  if (notifications.isError && !notifications.data) {
    const error = notifications.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void notifications.refetch() : undefined}
      />
    );
  }

  const loaded = flattenNotifications(notifications.data?.pages);
  const types = groupChips(loaded);
  // A type that is no longer among what is loaded is no longer a choice.
  const group = types.some((entry) => entry.id === chosenGroup) ? chosenGroup : null;
  const list = filterByGroup(loaded, group);

  const show = (next: ReadFilter) => {
    setFilter(next);
    setChosenGroup(null);
  };

  // Pulling to refresh failed, and there is a list to keep: it stays where it
  // is, with the website's own words above it and a way to ask again. (A NEXT
  // page failing is the footer's to say.)
  const refreshError =
    notifications.isError && !notifications.isFetchNextPageError
      ? (notifications.error as ApiError | null)
      : null;
  const loadMore = () => void notifications.fetchNextPage();

  const open = (notification: (typeof list)[number]) => {
    if (!notification.readAt) markRead.mutate(notification.id);

    // Checked as a safe in-app path, then translated from the website's path
    // to this app's. A link this app has no screen for goes nowhere.
    const route = toAppRoute(resolveNotificationLink(notification.link));
    if (route) router.push(route as never);
  };

  return (
    <>
      <Stack.Screen options={{ title: 'Notifications' }} />

      <FlatList
        data={list}
        keyExtractor={(notification) => notification.id}
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        refreshing={notifications.isRefetching}
        onRefresh={() => void notifications.refetch()}
        initialNumToRender={12}
        windowSize={7}
        removeClippedSubviews
        // The next page, as the end of this one comes into view.
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          // Not while one is loading — and not straight after one FAILED: the
          // end of the list is still on screen, and asking again by itself
          // would be a request loop. The button below asks again.
          if (
            notifications.hasNextPage &&
            !notifications.isFetchingNextPage &&
            !notifications.isFetchNextPageError
          ) {
            void notifications.fetchNextPage();
          }
        }}
        ListFooterComponent={
          notifications.isFetchingNextPage ? (
            <Loading label="Loading more…" />
          ) : notifications.isFetchNextPageError ? (
            // "Could not load notifications" + the server's words + "Try again",
            // as the website shows for a page that failed — here for the page
            // that failed only, under the ones that did load.
            <View style={{ gap: spacing.sm }} testID="notifications-more-error">
              <AppText variant="smallStrong" color={colors.danger}>
                Could not load more notifications
              </AppText>
              <AppText variant="small" color={colors.muted}>
                {(notifications.error as ApiError | null)?.message ?? 'Please try again.'}
              </AppText>
              <Button
                title="Try again"
                variant="secondary"
                size="sm"
                fullWidth={false}
                onPress={loadMore}
                testID="notifications-more-retry"
              />
            </View>
          ) : null
        }
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.sm }}>
          {refreshError ? (
            <Alert tone="danger" title="Could not load notifications" testID="notifications-refresh-error">
              <AppText variant="small" color={colors.inkSoft}>
                {refreshError.message}
              </AppText>
              <View style={{ marginTop: spacing.sm }}>
                <Button
                  title="Try again"
                  variant="secondary"
                  size="sm"
                  fullWidth={false}
                  loading={notifications.isRefetching}
                  onPress={() => void notifications.refetch()}
                  testID="notifications-refresh-retry"
                />
              </View>
            </Alert>
          ) : null}
          {scopes.length > 1 ? (
            <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
              {scopes.map((entry) => (
                <Chip
                  key={entry}
                  label={SCOPE_LABELS[entry]}
                  selected={entry === scope}
                  onPress={() => {
                    setChosen(entry);
                    setChosenGroup(null);
                  }}
                  testID={`notifications-scope-${entry}`}
                />
              ))}
            </Row>
          ) : null}
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            <Chip label="All" selected={filter === 'all'} onPress={() => show('all')} testID="notifications-all" />
            <Chip
              label={unreadCount > 0 ? `Unread (${unreadCount > 99 ? '99+' : unreadCount})` : 'Unread'}
              selected={filter === 'unread'}
              onPress={() => show('unread')}
              testID="notifications-unread"
            />
            <Chip label="Read" selected={filter === 'read'} onPress={() => show('read')} testID="notifications-read" />
          </Row>
          {types.length > 0 ? (
            <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
              <Chip
                label={`All types (${loaded.length})`}
                selected={group === null}
                onPress={() => setChosenGroup(null)}
                testID="notifications-type-all"
              />
              {types.map((entry) => (
                <Chip
                  key={entry.id}
                  label={`${entry.label} (${entry.count})`}
                  selected={group === entry.id}
                  onPress={() => setChosenGroup(entry.id)}
                  testID={`notifications-type-${entry.id}`}
                />
              ))}
            </Row>
          ) : null}
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            <Button
              title="Mark all as read"
              size="sm"
              variant="secondary"
              fullWidth={false}
              disabled={unreadCount === 0}
              loading={markAllRead.isPending}
              onPress={() => markAllRead.mutate()}
              testID="notifications-mark-all"
            />
            <Button
              title="Settings"
              size="sm"
              variant="ghost"
              fullWidth={false}
              onPress={() => router.push('/notifications/preferences')}
              testID="notifications-settings"
            />
          </Row>
          {markAllRead.isError ? (
            <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
              {(markAllRead.error as ApiError).message}
            </AppText>
          ) : null}
          <Card>
            <AppText variant="bodyStrong">Get notified on this device</AppText>
            <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
              Order updates, payment results and supplier replies, as they happen.
            </AppText>
            <View style={{ marginTop: spacing.md }}>
              <Button
                title="Turn on notifications"
                variant="secondary"
                onPress={() => void register()}
                testID="enable-push"
                accessibilityHint="Asks this device for permission to show notifications"
              />
            </View>
          </Card>
          </View>
        }
        ListEmptyComponent={
          filter === 'unread' ? (
            // The website's words (`pages/account/Notifications.jsx`).
            <EmptyState
              title="Nothing unread"
              description="We will tell you when something happens on your account."
            />
          ) : filter === 'read' ? (
            <EmptyState
              title="Nothing read yet"
              description="We will tell you when something happens on your account."
            />
          ) : (
            <EmptyState
              title="Nothing yet"
              description="We will tell you when something happens on your account."
            />
          )
        }
        renderItem={({ item }) => {
          const unread = !item.readAt;

          return (
            <Card
              onPress={() => open(item)}
              accessibilityLabel={`${item.title}${unread ? ', unread' : ''}, ${categoryLabel(item.category)}, ${relativeTime(item.createdAt)}`}
              testID={`notification-${item.id}`}
              style={unread ? { borderColor: colors.primary } : undefined}
            >
              <Row justify="space-between" align="flex-start">
                <View style={{ flex: 1, paddingRight: spacing.md }}>
                  <AppText variant={unread ? 'bodyStrong' : 'body'} numberOfLines={2}>
                    {item.title}
                  </AppText>
                  <AppText
                    variant="caption"
                    color={colors.onMuted}
                    numberOfLines={3}
                    style={{ marginTop: spacing.xs }}
                  >
                    {item.body}
                  </AppText>
                </View>
                {unread ? <Badge label="New" tone="brand" /> : null}
              </Row>

              {/* What it is about, and how long ago — the website's row. */}
              <Row gap={spacing.sm} style={{ marginTop: spacing.sm, flexWrap: 'wrap' }}>
                <Badge
                  label={categoryLabel(item.category)}
                  tone={categoryTone(item.category)}
                  testID={`notification-category-${item.id}`}
                />
                <AppText variant="caption" color={colors.muted} testID={`notification-time-${item.id}`}>
                  {relativeTime(item.createdAt)}
                </AppText>
              </Row>

              {/* Marks it read and stays here. Only this tap, or opening it, does. */}
              {unread ? (
                <View style={{ marginTop: spacing.sm, alignItems: 'flex-start' }}>
                  <Button
                    title="Mark read"
                    variant="ghost"
                    size="sm"
                    fullWidth={false}
                    disabled={markRead.isPending}
                    onPress={() => markRead.mutate(item.id)}
                    accessibilityHint={`Marks “${item.title}” as read`}
                    testID={`notification-mark-read-${item.id}`}
                  />
                </View>
              ) : null}
            </Card>
          );
        }}
      />
    </>
  );
}
