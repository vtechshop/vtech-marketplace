import React from 'react';
import { ScrollView, Switch } from 'react-native';
import { Stack } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../src/api/client';
import { ENDPOINTS } from '../../src/api/endpoints';
import {
  AppText,
  Badge,
  Card,
  Divider,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  NOTIFICATION PREFERENCES  (Phase P C12)
 * ==========================================================================
 *
 * Three channels — in-app, email and push — per category.
 *
 * ---------------------------------------------------------------------------
 * THE SERVER DECIDES WHAT IS SWITCHABLE
 * ---------------------------------------------------------------------------
 * Each category arrives with a `critical` flag. ACCOUNT, PAYMENT and PAYOUT are
 * non-suppressible on EVERY channel, and the toggle is rendered fixed and
 * explained rather than hidden — a control that silently does nothing is worse
 * than one that says why it cannot move.
 *
 * A preference can only ever NARROW. `resolveChannels` on the server
 * intersects the type's declared channels with the person's preferences, so
 * switching push on for a category whose type never declares PUSH adds
 * nothing. The client cannot widen its own delivery.
 *
 * The channel list itself comes from the server too, so a deployment without
 * push shows two columns rather than a third that does nothing.
 */

interface CategoryPreference {
  category: string;
  email: boolean;
  inApp: boolean;
  push: boolean;
  critical: boolean;
}

interface PreferencesResponse {
  preferences: {
    categories: Record<string, CategoryPreference>;
    channels: string[];
    emailEnabled: boolean;
    pushEnabled: boolean;
  };
}

const CHANNEL_LABELS: Record<string, string> = {
  IN_APP: 'In app',
  EMAIL: 'Email',
  PUSH: 'Push',
};

export default function NotificationPreferences() {
  const queryClient = useQueryClient();

  const preferences = useQuery({
    queryKey: ['notifications', 'preferences'],
    queryFn: ({ signal }) =>
      api.get<PreferencesResponse>(ENDPOINTS.customer.notifications.preferences, { signal }),
    staleTime: 60_000,
  });

  const update = useMutation({
    mutationFn: (patch: Record<string, unknown>) =>
      api.patch(ENDPOINTS.customer.notifications.preferences, patch),
    // A preference is not a financial mutation, but a retried PATCH could
    // race a second change the user made meanwhile. One attempt.
    retry: 0,
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['notifications', 'preferences'] }),
  });

  if (preferences.isPending) return <Loading label="Loading your preferences…" />;

  if (preferences.isError) {
    const error = preferences.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void preferences.refetch() : undefined}
      />
    );
  }

  const data = preferences.data?.preferences;
  const channels = data?.channels ?? ['IN_APP', 'EMAIL'];
  const categories = Object.values(data?.categories ?? {});

  const setChannel = (category: string, channel: string, value: boolean) => {
    const key = channel === 'IN_APP' ? 'inApp' : channel === 'EMAIL' ? 'email' : 'push';
    update.mutate({ categories: { [category]: { [key]: value } } });
  };

  return (
    <>
      <Stack.Screen options={{ title: 'Notification settings' }} />

      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}>
        <Card>
          <AppText variant="bodyStrong">Master switches</AppText>
          <Divider />

          <Row justify="space-between">
            <AppText variant="body">Email</AppText>
            <Switch
              value={data?.emailEnabled ?? true}
              disabled={update.isPending}
              onValueChange={(value) => update.mutate({ emailEnabled: value })}
              accessibilityLabel="All email notifications"
              testID="master-email"
            />
          </Row>

          {channels.includes('PUSH') ? (
            <Row justify="space-between" style={{ marginTop: spacing.sm }}>
              <AppText variant="body">Push</AppText>
              <Switch
                value={data?.pushEnabled ?? true}
                disabled={update.isPending}
                onValueChange={(value) => update.mutate({ pushEnabled: value })}
                accessibilityLabel="All push notifications"
                testID="master-push"
              />
            </Row>
          ) : null}

          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
            These do not silence security, payment or payout notifications.
          </AppText>
        </Card>

        {update.isError ? (
          <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
            {(update.error as ApiError).message}
          </AppText>
        ) : null}

        {categories.map((category) => (
          <Card key={category.category} testID={`preference-${category.category}`}>
            <Row justify="space-between">
              <AppText variant="bodyStrong">
                {category.category.replace(/_/g, ' ').toLowerCase()}
              </AppText>
              {category.critical ? <Badge label="Always on" tone="info" /> : null}
            </Row>

            {category.critical ? (
              <AppText variant="caption" color={colors.onMuted} style={{ marginTop: spacing.xs }}>
                {/* Explained rather than hidden — a control that silently does
                    nothing is worse than one that says why. */}
                These matter to the safety of your account and money, so they cannot be turned
                off.
              </AppText>
            ) : null}

            <Divider />

            {channels.map((channel) => {
              const key =
                channel === 'IN_APP' ? 'inApp' : channel === 'EMAIL' ? 'email' : 'push';
              const value = category.critical
                ? true
                : (category[key as 'inApp' | 'email' | 'push'] ?? true);

              return (
                <Row key={channel} justify="space-between" style={{ marginTop: spacing.xs }}>
                  <AppText variant="caption" color={colors.onMuted}>
                    {CHANNEL_LABELS[channel] ?? channel}
                  </AppText>
                  <Switch
                    value={value}
                    // The server would refuse it anyway; disabling makes that
                    // visible instead of surprising.
                    disabled={category.critical || update.isPending}
                    onValueChange={(next) => setChannel(category.category, channel, next)}
                    accessibilityLabel={`${CHANNEL_LABELS[channel] ?? channel} for ${category.category.toLowerCase()}`}
                  />
                </Row>
              );
            })}
          </Card>
        ))}
      </ScrollView>
    </>
  );
}
