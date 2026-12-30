import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import {
  AdminGate,
  AdminScroll,
  Field,
  FieldGrid,
  QueryError,
  SkeletonRows,
  errorMessage,
  formatDate,
} from '../../../src/components/admin';
import {
  REASON_MAX,
  REASON_MIN,
  STORE_STATUS_LABELS,
  useAdminStore,
  useDecideSlugRequest,
  useSuspendStore,
  useUnsuspendStore,
} from '../../../src/features/admin/stores/useAdminStores';
import { PERMISSIONS, useCan } from '../../../src/features/admin/permissions';
import { AdminStoreDesignCard } from '../../../src/features/admin/stores/AdminStoreDesignCard';
import { useFeatureOn } from '../../../src/features/platform/usePlatformFeatures';
import { Alert, AppText, Badge, Button, Card, ConfirmDialog, Input, Row, colors, spacing } from '../../../src/ui';

/**
 * ==========================================================================
 *  ONE STORE (SaaS S5) — website: pages/admin/AdminStoreDetail.jsx
 * ==========================================================================
 *
 * The store, its seller and contact details (reading it is audited on the
 * server), its earlier addresses, and the same three actions as the website,
 * each confirmed first:
 *
 *   SUSPEND, with a reason the seller sees; nothing is deleted
 *   LIFT the suspension, with a reason: back PAUSED (DRAFT if never open)
 *   DECIDE an address request: approve, or reject with a reason
 *
 * S6d. While the store builder is on, the store's design too
 * (AdminStoreDesignCard): read it, see it as shoppers do, remove it.
 */

type Action = 'suspend' | 'unsuspend' | 'approve' | 'reject';

const ACTIONS: Record<Action, { title: string; body: string; label: string | null; confirm: string; destructive: boolean }> = {
  suspend: {
    title: 'Suspend this store?',
    body: 'Shoppers will no longer see it, and the seller cannot reopen it. Its products, orders and settings are kept. The seller sees your reason.',
    label: 'Reason (the seller sees this)',
    confirm: 'Suspend store',
    destructive: true,
  },
  unsuspend: {
    title: 'Lift the suspension?',
    body: 'The store comes back paused (or as a draft if it was never open). The seller decides when to reopen it.',
    label: 'Reason (for the audit log)',
    confirm: 'Lift suspension',
    destructive: false,
  },
  approve: {
    title: 'Approve the new address?',
    body: 'The store moves to the new address straight away. Links to the old address keep leading to it, and no other store can take the old one.',
    label: null,
    confirm: 'Approve',
    destructive: false,
  },
  reject: {
    title: 'Reject the request?',
    body: 'The address stays as it is. The seller sees your reason and can ask again.',
    label: 'Reason (the seller sees this)',
    confirm: 'Reject request',
    destructive: true,
  },
};

function StoreDetail({ storeId }: { storeId: string }) {
  const query = useAdminStore(storeId);
  const suspend = useSuspendStore();
  const unsuspend = useUnsuspendStore();
  const decide = useDecideSlugRequest();
  const canModerate = useCan(PERMISSIONS.STORE_MODERATE);
  const canDecide = useCan(PERMISSIONS.STORE_SLUG_APPROVE);
  const builderOn = useFeatureOn('storeBuilder');
  const [asking, setAsking] = useState<Action | null>(null);
  const [reason, setReason] = useState('');
  const [done, setDone] = useState<Action | null>(null);

  const mutation = asking === 'suspend' ? suspend : asking === 'unsuspend' ? unsuspend : decide;
  const failed = [suspend, unsuspend, decide].find((entry) => entry.isError);

  if (query.isPending) return <SkeletonRows rows={4} label="Loading the store…" />;
  if (query.isError) {
    return (
      <QueryError
        title="Could not load this store"
        error={query.error}
        onRetry={() => query.refetch()}
        testID="admin-store-error-load"
      />
    );
  }

  const store = query.data;
  const { label, tone } = STORE_STATUS_LABELS[store.status] ?? { label: store.status, tone: 'neutral' as const };
  const request = store.slugRequest;
  const action = asking ? ACTIONS[asking] : null;
  const needsReason = Boolean(asking && asking !== 'approve');
  const reasonOk = reason.trim().length >= REASON_MIN;

  const open = (kind: Action) => {
    setReason('');
    setDone(null);
    for (const entry of [suspend, unsuspend, decide]) entry.reset();
    setAsking(kind);
  };

  const confirm = () => {
    if (!asking || (needsReason && !reasonOk)) return;
    const trimmed = reason.trim();
    const kind = asking;
    const after = { onSuccess: () => setDone(kind), onSettled: () => setAsking(null) };
    if (kind === 'suspend') suspend.mutate({ storeId, reason: trimmed }, after);
    if (kind === 'unsuspend') unsuspend.mutate({ storeId, reason: trimmed }, after);
    if (kind === 'approve') decide.mutate({ storeId, decision: 'APPROVED' }, after);
    if (kind === 'reject') decide.mutate({ storeId, decision: 'REJECTED', reason: trimmed }, after);
  };

  const address = [store.contact.addressLine, store.contact.city, store.contact.state, store.contact.pincode]
    .filter(Boolean)
    .join(', ');

  const saved: Record<Action, string> = {
    suspend: 'The store is suspended.',
    unsuspend: `The suspension is lifted. The store is now ${label.toLowerCase()}.`,
    approve: `The store’s address is now ${store.path}.`,
    reject: 'The request was rejected. The seller can see your reason.',
  };

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-store-detail">
      <View style={{ gap: spacing.xs }}>
        <AppText variant="title" accessibilityRole="header">
          {store.name}
        </AppText>
        <AppText variant="small" color={colors.muted}>
          {store.path}
        </AppText>
        <Row gap={spacing.sm}>
          <Badge label={label} tone={tone} testID="admin-store-status" />
        </Row>
      </View>

      {done ? (
        <Alert tone="success" title="Saved" testID="admin-store-saved">
          {saved[done]}
        </Alert>
      ) : null}
      {failed ? (
        <Alert tone="danger" title="Not changed" testID="admin-store-error">
          {errorMessage(failed.error)}
        </Alert>
      ) : null}

      {store.status === 'SUSPENDED' && store.suspension ? (
        <Alert tone="danger" title={`Suspended on ${formatDate(store.suspension.at)}`} testID="admin-store-suspension">
          {store.suspension.reason}
        </Alert>
      ) : null}

      {canModerate ? (
        store.status === 'SUSPENDED' ? (
          <Button title="Lift suspension" onPress={() => open('unsuspend')} testID="admin-store-unsuspend" />
        ) : (
          <Button title="Suspend store" variant="danger" onPress={() => open('suspend')} testID="admin-store-suspend" />
        )
      ) : null}

      {request?.status === 'PENDING' ? (
        <Card style={{ gap: spacing.sm }} testID="admin-store-request">
          <AppText variant="heading">Address request</AppText>
          <AppText variant="small">
            From {store.path} to <AppText variant="smallStrong" testID="admin-store-request-slug">{`/store/${request.slug}`}</AppText>
          </AppText>
          <AppText variant="caption" color={colors.muted}>
            Asked on {formatDate(request.requestedAt)}
          </AppText>
          {request.note ? (
            <AppText variant="small" color={colors.muted}>
              “{request.note}”
            </AppText>
          ) : null}
          {canDecide ? (
            <Row gap={spacing.sm}>
              <View style={{ flex: 1 }}>
                <Button title="Approve" onPress={() => open('approve')} testID="admin-store-approve" />
              </View>
              <View style={{ flex: 1 }}>
                <Button title="Reject" variant="secondary" onPress={() => open('reject')} testID="admin-store-reject" />
              </View>
            </Row>
          ) : null}
        </Card>
      ) : null}

      <Card style={{ gap: spacing.sm }}>
        <FieldGrid>
          <Field
            label="Seller"
            value={`${store.seller.businessName ?? 'Seller'}${
              store.seller.status && store.seller.status !== 'APPROVED' ? ` (${store.seller.status.toLowerCase()})` : ''
            }`}
          />
          <Field label="Opened" value={store.publishedAt ? formatDate(store.publishedAt) : 'Never'} />
          <Field label="Description" value={store.description || '—'} />
          <Field label="Email" value={store.contact.email ?? '—'} />
          <Field label="Phone" value={store.contact.phone ?? '—'} />
          <Field
            label="Address"
            value={address ? `${address}${store.contact.showAddress ? '' : ' (not shown to shoppers)'}` : '—'}
          />
          <Field
            label="Earlier addresses"
            value={
              store.slugHistory.length
                ? store.slugHistory.map((entry) => `/store/${entry.slug} (until ${formatDate(entry.changedAt)})`).join(', ')
                : '—'
            }
            testID="admin-store-history"
          />
        </FieldGrid>
      </Card>

      {builderOn ? <AdminStoreDesignCard storeId={storeId} canModerate={canModerate} /> : null}

      <ConfirmDialog
        open={Boolean(asking)}
        title={action?.title ?? ''}
        message={action?.body}
        confirmLabel={action?.confirm}
        destructive={action?.destructive}
        loading={mutation.isPending}
        onConfirm={confirm}
        onCancel={() => setAsking(null)}
        testID="admin-store-confirm"
      >
        {asking === 'approve' && request ? (
          <AppText variant="small">{`New address: /store/${request.slug}`}</AppText>
        ) : null}
        {needsReason && action?.label ? (
          <Input
            label={action.label}
            value={reason}
            onChangeText={setReason}
            maxLength={REASON_MAX}
            multiline
            hint={`At least ${REASON_MIN} characters.`}
            error={reason && !reasonOk ? `At least ${REASON_MIN} characters.` : undefined}
            testID="admin-store-reason"
          />
        ) : null}
      </ConfirmDialog>
    </AdminScroll>
  );
}

export default function AdminStoreScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <>
      <Stack.Screen options={{ title: 'Store' }} />
      <AdminGate permission={PERMISSIONS.STORE_READ_ANY}>{id ? <StoreDetail storeId={id} /> : null}</AdminGate>
    </>
  );
}
