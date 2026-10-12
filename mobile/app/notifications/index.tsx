import React, { useState } from 'react';
import { FlatList, View } from 'react-native';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import {
  SCOPE_LABELS,
  availableScopes,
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
 * "Unread" is the server's own filter (`unreadOnly`), and "Mark all as read"
 * is its own route — the same two controls as the website's page.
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

  const [unreadOnly, setUnreadOnly] = useState(false);
  const notifications = useNotifications({ unreadOnly, scope });
  const markRead = useMarkRead(scope);
  const markAllRead = useMarkAllRead(scope);
  const unreadCount = useUnreadCount(scope);
  const { register } = usePushRegistration();

  if (notifications.isPending) return <Loading label="Loading your notifications…" />;

  if (notifications.isError) {
    const error = notifications.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void notifications.refetch() : undefined}
      />
    );
  }

  const list = notifications.data?.data ?? [];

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
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.sm }}>
          {scopes.length > 1 ? (
            <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
              {scopes.map((entry) => (
                <Chip
                  key={entry}
                  label={SCOPE_LABELS[entry]}
                  selected={entry === scope}
                  onPress={() => setChosen(entry)}
                  testID={`notifications-scope-${entry}`}
                />
              ))}
            </Row>
          ) : null}
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            <Chip label="All" selected={!unreadOnly} onPress={() => setUnreadOnly(false)} testID="notifications-all" />
            <Chip
              label={unreadCount > 0 ? `Unread (${unreadCount})` : 'Unread'}
              selected={unreadOnly}
              onPress={() => setUnreadOnly(true)}
              testID="notifications-unread"
            />
          </Row>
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
          unreadOnly ? (
            <EmptyState title="You are all caught up" description="There is nothing unread." />
          ) : (
            <EmptyState
              title="Nothing yet"
              description="Order updates and replies from suppliers will appear here."
            />
          )
        }
        renderItem={({ item }) => {
          const unread = !item.readAt;

          return (
            <Card
              onPress={() => open(item)}
              accessibilityLabel={`${item.title}${unread ? ', unread' : ''}`}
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

              <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
                {new Date(item.createdAt).toLocaleString()}
              </AppText>
            </Card>
          );
        }}
      />
    </>
  );
}
