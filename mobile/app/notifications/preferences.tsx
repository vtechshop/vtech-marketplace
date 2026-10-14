import React, { useState } from 'react';
import { RefreshControl, ScrollView, Switch, View } from 'react-native';
import { Stack } from 'expo-router';
import { useAuth } from '../../src/auth/AuthProvider';
import {
  useNotificationPreferences,
  useUpdatePreferences,
  type CategoryPreference,
} from '../../src/features/notifications/useNotifications';
import { ApiError } from '../../src/api/client';
import {
  Alert,
  AppText,
  Badge,
  Card,
  Divider,
  EmptyState,
  ErrorState,
  Loading,
  Row,
  colors,
  humanise,
  spacing,
} from '../../src/ui';
import { useGoToSignIn } from '../../src/auth/useGoToSignIn';

/**
 * ==========================================================================
 *  NOTIFICATION SETTINGS — the preferences card of
 *  `client/src/pages/account/Notifications.jsx`
 * ==========================================================================
 *
 * What to be told about, and how: in the app, and by email, per category.
 *
 * ---------------------------------------------------------------------------
 * THE SERVER DECIDES WHAT IS SWITCHABLE
 * ---------------------------------------------------------------------------
 * Each category arrives with a `critical` flag. Account, payment and payout
 * notifications cannot be silenced on ANY channel, and their switches are drawn
 * fixed and explained rather than hidden — a control that silently does nothing
 * is worse than one that says why it cannot move.
 *
 * A preference can only ever NARROW. The server intersects a notification's
 * declared channels with the person's preferences, so nothing set here can
 * widen what is delivered.
 *
 * ---------------------------------------------------------------------------
 * PUSH IS SHOWN, AND CANNOT BE CHANGED FROM HERE — BECAUSE THE API CANNOT
 * ---------------------------------------------------------------------------
 * The server REPORTS a push setting for each category and a master one, and
 * lists PUSH among the channels where a push provider is configured. But
 * `PATCH /notifications/preferences` accepts `emailEnabled` and, per category,
 * `email` and `inApp` — and nothing else. There is no field through which a
 * push preference can be saved. A switch here would either be refused or do
 * nothing while looking as if it had worked.
 *
 * So push is shown as what it currently is. Until it is given a setting of its
 * own, the server has it follow email: turn a category's email off and its push
 * goes with it. That is said on the screen, in those words.
 */

/** `features/notifications/notificationDisplay.js` — the website's names for each category. */
const CATEGORY_LABELS: Record<string, string> = {
  ACCOUNT: 'Account and security',
  ORDER: 'Orders and delivery',
  PAYMENT: 'Payments and refunds',
  CATALOG: 'My products',
  SELLER: 'Selling account',
  B2B: 'Wholesale enquiries',
  DISPUTE: 'Disputes',
  AFFILIATE: 'Affiliate programme',
  SETTLEMENT: 'Earnings',
  PAYOUT: 'Payouts',
  ADS: 'Sponsored campaigns',
  ADMIN_OPS: 'Platform operations',
};

const CATEGORY_DESCRIPTIONS: Record<string, string> = {
  ACCOUNT: 'Sign-in, account status and security changes.',
  ORDER: 'Dispatch, delivery and cancellation.',
  PAYMENT: 'Payment outcomes and refunds.',
  CATALOG: 'Product approvals and moderation decisions.',
  SELLER: 'Your seller application and account status.',
  B2B: 'Requests for quotation, quotations and negotiation.',
  DISPUTE: 'Cases opened, responded to and decided.',
  AFFILIATE: 'Your affiliate account and commission.',
  SETTLEMENT: 'Earnings becoming available, and adjustments.',
  PAYOUT: 'Money sent to your bank account.',
  ADS: 'Campaign moderation and budget.',
  ADMIN_OPS: 'Operational alerts for administrators.',
};

const categoryLabel = (category: string) => CATEGORY_LABELS[category] ?? humanise(category);

/** The two channels the API lets a person switch, and the field each one is saved under. */
const SWITCHABLE: { channel: string; field: 'inApp' | 'email'; label: string }[] = [
  { channel: 'IN_APP', field: 'inApp', label: 'In app' },
  { channel: 'EMAIL', field: 'email', label: 'Email' },
];

function ToggleRow({
  label,
  description,
  value,
  disabled,
  onChange,
  accessibilityLabel,
  testID,
}: {
  label: string;
  description?: string;
  value: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
  accessibilityLabel: string;
  testID?: string;
}) {
  return (
    <Row justify="space-between" gap={spacing.md} style={{ minHeight: 44 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText variant="small">{label}</AppText>
        {description ? (
          <AppText variant="caption" color={colors.muted}>
            {description}
          </AppText>
        ) : null}
      </View>
      <Switch
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        trackColor={{ true: colors.primary, false: colors.borderStrong }}
        accessibilityLabel={accessibilityLabel}
        testID={testID}
      />
    </Row>
  );
}

export default function NotificationPreferences() {
  const { isAuthenticated } = useAuth();
  // Sign in, and come back HERE afterwards — not to Home.
  const goToSignIn = useGoToSignIn();
  const preferences = useNotificationPreferences();
  const update = useUpdatePreferences();
  const [pulling, setPulling] = useState(false);

  if (!isAuthenticated) {
    return (
      <>
        <Stack.Screen options={{ title: 'Notification settings' }} />
        <EmptyState
          title="Sign in to manage your notifications"
          actionLabel="Sign in"
          onAction={goToSignIn}
        />
      </>
    );
  }

  if (preferences.isPending) return <Loading label="Loading your settings…" />;

  if (preferences.isError) {
    const error = preferences.error as ApiError;
    return (
      <ErrorState
        title="Could not load your settings"
        message={error.message}
        onRetry={error.isRetryable ? () => void preferences.refetch() : undefined}
        testID="preferences-error"
      />
    );
  }

  const data = preferences.data;
  const channels = data?.channels ?? ['IN_APP', 'EMAIL'];
  // Only where this deployment can actually deliver one.
  const pushOffered = channels.includes('PUSH');
  // The name is the KEY. Carried alongside the settings it names.
  const categories = Object.entries(data?.categories ?? {}) as [string, CategoryPreference][];
  const saving = update.isPending;

  const refresh = () => {
    setPulling(true);
    void preferences.refetch().finally(() => setPulling(false));
  };

  return (
    <>
      <Stack.Screen options={{ title: 'Notification settings' }} />

      <ScrollView
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={refresh} />}
      >
        <View>
          <AppText variant="title" accessibilityRole="header">
            What we tell you about
          </AppText>
          <AppText variant="small" color={colors.muted}>
            In-app notifications always appear in your inbox. Email is optional for most things.
          </AppText>
        </View>

        <Card>
          <ToggleRow
            label="Email me at all"
            description="Turning this off stops every optional email. Security and money alerts still arrive."
            value={data?.emailEnabled ?? true}
            disabled={saving}
            onChange={(value) => update.mutate({ emailEnabled: value })}
            accessibilityLabel="Email me at all"
            testID="master-email"
          />

          {pushOffered ? (
            <>
              <Divider />
              {/* Shown, not switched: the API has no field to save it under. */}
              <View
                style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}
                testID="master-push"
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <AppText variant="small">Push notifications</AppText>
                  <AppText variant="caption" color={colors.muted}>
                    Push follows your email choices for now: a category with email turned off is not
                    pushed either. Security and money alerts are always pushed.
                  </AppText>
                </View>
                <Badge
                  label={data?.pushEnabled ? 'On' : 'Off'}
                  tone={data?.pushEnabled ? 'success' : 'neutral'}
                  testID="master-push-state"
                />
              </View>
            </>
          ) : null}
        </Card>

        {update.isError ? (
          <Alert tone="danger" testID="preferences-save-error">
            {(update.error as ApiError).message}
          </Alert>
        ) : null}

        {categories.map(([category, value]) => (
          <Card key={category} testID={`preference-${category}`}>
            <Row justify="space-between" align="flex-start" gap={spacing.sm}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText variant="bodyStrong">{categoryLabel(category)}</AppText>
                {CATEGORY_DESCRIPTIONS[category] ? (
                  <AppText variant="caption" color={colors.muted}>
                    {CATEGORY_DESCRIPTIONS[category]}
                  </AppText>
                ) : null}
              </View>
              {value.critical ? <Badge label="Always on" tone="warning" /> : null}
            </Row>

            {/*
              A fixed switch needs an explanation, or it reads as broken. This
              is the honest one: it is not that we want to email you, it is that
              there is no other way to tell you.
            */}
            {value.critical ? (
              <AppText variant="caption" color={colors.warning} style={{ marginTop: spacing.xs }}>
                Always on — this is how you find out about account and money changes.
              </AppText>
            ) : null}

            <Divider />

            {SWITCHABLE.filter((entry) => channels.includes(entry.channel)).map((entry) => (
              <ToggleRow
                key={entry.channel}
                label={entry.label}
                value={value.critical ? true : value[entry.field]}
                // The server would ignore it anyway; disabling makes that
                // visible instead of surprising.
                disabled={value.critical || saving}
                onChange={(next) =>
                  update.mutate({ categories: { [category]: { [entry.field]: next } } })
                }
                accessibilityLabel={`${categoryLabel(category)} ${entry.label.toLowerCase()}`}
                testID={`preference-${category}-${entry.field}`}
              />
            ))}

            {pushOffered ? (
              <Row justify="space-between" gap={spacing.md} style={{ minHeight: 44 }}>
                <AppText variant="small" style={{ flex: 1 }}>
                  Push
                </AppText>
                <Badge
                  label={value.push ? 'On' : 'Off'}
                  tone={value.push ? 'success' : 'neutral'}
                  testID={`preference-${category}-push`}
                />
              </Row>
            ) : null}
          </Card>
        ))}

        <AppText variant="caption" color={colors.muted}>
          We only send notifications about things you did or that happened to your account. There is
          no marketing email on this platform.
        </AppText>
      </ScrollView>
    </>
  );
}
