import React from 'react';
import { FlatList, View } from 'react-native';
import { useRouter, Stack } from 'expo-router';
import {
  useMarkRead,
  useNotifications,
} from '../../src/features/notifications/useNotifications';
import { usePushRegistration } from '../../src/features/notifications/usePush';
import { resolveNotificationLink } from '../../src/features/notifications/push';
import {
  AppText,
  Badge,
  Button,
  Card,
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
 */
export default function NotificationsScreen() {
  const router = useRouter();
  const notifications = useNotifications();
  const markRead = useMarkRead();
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

    const link = resolveNotificationLink(notification.link);
    if (link) router.push(link as never);
  };

  return (
    <>
      <Stack.Screen options={{ title: 'Notifications' }} />

      <FlatList
        data={list}
        keyExtractor={(notification) => notification.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        refreshing={notifications.isRefetching}
        onRefresh={() => void notifications.refetch()}
        initialNumToRender={12}
        windowSize={7}
        removeClippedSubviews
        ListHeaderComponent={
          <Card style={{ marginBottom: spacing.sm }}>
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
        }
        ListEmptyComponent={
          <EmptyState
            title="Nothing yet"
            description="Order updates and replies from suppliers will appear here."
          />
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
                {unread ? <Badge label="New" tone="info" /> : null}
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
