import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack } from 'expo-router';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  QueryError,
  SkeletonRows,
  errorMessage,
} from '../../src/components/admin';
import { useAdminFeatures, useSetFeature } from '../../src/features/admin/core/useAdminCore';
import type { FeatureSwitch } from '../../src/features/admin/core/types';
import { PERMISSIONS, useCan } from '../../src/features/admin/permissions';
import { Alert, AppText, Badge, Button, Card, ConfirmDialog, colors, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  FEATURE CONTROLS (SaaS S2) — website: pages/admin/AdminFeatureControls.jsx
 * ==========================================================================
 *
 * The same switches, the same words and the same permissions as the website:
 * seen on PLATFORM_SETTINGS_READ, changed on PLATFORM_FEATURES_MANAGE. The
 * server enforces both, and what each switch does; this screen only shows and
 * changes the value, after asking.
 *
 * A feature that is not built yet shows OFF with "Not available yet" and has
 * no button to switch it on (the server refuses it too).
 */

function FeatureCard({
  feature,
  canManage,
  busy,
  onAsk,
}: {
  feature: FeatureSwitch;
  canManage: boolean;
  busy: boolean;
  onAsk: (feature: FeatureSwitch) => void;
}) {
  const locked = !feature.available && !feature.enabled;

  return (
    <Card style={{ gap: spacing.sm }} testID={`admin-feature-${feature.key}`}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs }}>
        <AppText variant="heading" accessibilityRole="header">
          {feature.label}
        </AppText>
        <Badge
          label={feature.enabled ? 'ON' : 'OFF'}
          tone={feature.enabled ? 'success' : 'neutral'}
          testID={`admin-feature-state-${feature.key}`}
        />
        {!feature.available ? <Badge label="Not available yet" tone="warning" /> : null}
      </View>
      <AppText variant="small" color={colors.muted}>
        {feature.description}
      </AppText>
      <AppText variant="small" color={colors.muted}>
        When off: {feature.offMeans}
      </AppText>
      {canManage && !locked ? (
        <Button
          title={feature.enabled ? 'Turn off' : 'Turn on'}
          variant={feature.enabled ? 'secondary' : 'primary'}
          disabled={busy}
          onPress={() => onAsk(feature)}
          testID={`admin-feature-toggle-${feature.key}`}
        />
      ) : null}
    </Card>
  );
}

function FeatureControls() {
  const query = useAdminFeatures();
  const setFeature = useSetFeature();
  const canManage = useCan(PERMISSIONS.PLATFORM_FEATURES_MANAGE);

  const [asking, setAsking] = useState<FeatureSwitch | null>(null);
  const [result, setResult] = useState<{ label: string; enabled: boolean } | null>(null);

  const confirm = () => {
    if (!asking) return;
    const target = { key: asking.key, label: asking.label, enabled: !asking.enabled };
    setResult(null);
    setFeature.mutate(
      { key: target.key, enabled: target.enabled },
      {
        onSuccess: () => setResult({ label: target.label, enabled: target.enabled }),
        onSettled: () => setAsking(null),
      },
    );
  };

  const turningOff = asking?.enabled === true;

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-features">
      <AdminIntro
        title="Feature controls"
        description="Turn platform features on or off. Turning a feature off never deletes its data."
      />

      {query.isPending ? <SkeletonRows rows={4} label="Loading feature controls…" /> : null}

      {query.isError ? (
        <QueryError
          title="Could not load feature controls"
          error={query.error}
          onRetry={() => query.refetch()}
          testID="admin-features-error"
        />
      ) : null}

      {result ? (
        <Alert tone="success" title="Saved" testID="admin-features-saved">
          {`${result.label} is now ${result.enabled ? 'ON' : 'OFF'}, for everyone, from now.`}
        </Alert>
      ) : null}

      {setFeature.isError ? (
        <Alert tone="danger" title="Not changed" testID="admin-features-change-error">
          {errorMessage(setFeature.error)}
        </Alert>
      ) : null}

      {query.data && !canManage ? (
        <Alert tone="info" title="Read only">
          You can see these switches but not change them. That needs the feature management permission.
        </Alert>
      ) : null}

      {query.data?.map((feature) => (
        <FeatureCard
          key={feature.key}
          feature={feature}
          canManage={canManage}
          busy={setFeature.isPending}
          onAsk={setAsking}
        />
      ))}

      {query.data ? (
        <AppText variant="caption" color={colors.muted}>
          Payments, refunds, settlement, payouts and order fulfilment are not switchable here, on purpose.
        </AppText>
      ) : null}

      <ConfirmDialog
        open={Boolean(asking)}
        title={asking ? `Turn ${asking.label} ${turningOff ? 'off' : 'on'}?` : ''}
        message={
          asking
            ? `${turningOff ? asking.offMeans : asking.description} This takes effect for everyone straight away and is recorded in the audit log.`
            : undefined
        }
        confirmLabel={turningOff ? 'Yes, turn it off' : 'Yes, turn it on'}
        destructive={turningOff}
        loading={setFeature.isPending}
        onConfirm={confirm}
        onCancel={() => setAsking(null)}
        testID="admin-features-confirm"
      />
    </AdminScroll>
  );
}

export default function AdminFeaturesScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Feature controls' }} />
      <AdminGate permission={PERMISSIONS.PLATFORM_SETTINGS_READ}>
        <FeatureControls />
      </AdminGate>
    </>
  );
}
