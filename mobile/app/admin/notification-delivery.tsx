import React, { useState } from 'react';
import { View } from 'react-native';
import { AdminGate, AdminScroll, Mono, Pager, QueryError } from '../../src/components/admin-finance';
import { ADMIN_PERMISSIONS, useCan } from '../../src/features/admin/finance/access';
import { canRetry, messageOf, relativeTime } from '../../src/features/admin/finance/shared';
import {
  DELIVERY_STATUS_FILTERS,
  channelLabel,
  deliveryLabel,
  deliveryTone,
  useDeliveries,
  useDeliveryExceptions,
  useProcessDueDeliveries,
  useRetryDelivery,
  type AdminDelivery,
} from '../../src/features/admin/notifications/useAdminNotifications';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Loading,
  PageHeader,
  Row,
  Select,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  NOTIFICATION DELIVERY — `AdminNotificationDeliveries` in
 *  `pages/admin/AdminNotifications.jsx`
 * ==========================================================================
 *
 * THERE IS NO CONTROL ON THIS SCREEN THAT MARKS A MESSAGE SENT.
 *
 * A delivery becomes SENT when a provider says so and at no other time. What an
 * operator can do is make something eligible to be ATTEMPTED again — a request
 * to the provider, not an assertion about what already happened.
 *
 * WHAT THIS SCREEN IS FOR
 * -----------------------
 * Answering "why did this person not get the email". That has four possible
 * answers and this screen distinguishes them: the notification was never
 * created, it was created but email was suppressed by preference, it was
 * attempted and permanently failed, or nobody knows.
 *
 * ADDRESSES ARE MASKED, by the server's DTO rather than here.
 *
 * Reading needs `notification:read:any`. Retrying and "Send what is due" need
 * `notification:manage`, and are not drawn without it.
 */

function Deliveries() {
  const canManage = useCan(ADMIN_PERMISSIONS.NOTIFICATION_MANAGE);

  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [confirming, setConfirming] = useState<AdminDelivery | null>(null);

  const exceptions = useDeliveryExceptions();
  const deliveries = useDeliveries({ page, limit: 20, ...(status && { status }) });
  const retry = useRetryDelivery();
  const processDue = useProcessDueDeliveries();

  const items = deliveries.data?.items ?? [];
  const health = exceptions.data;

  const attention: string[] = [];
  if (health) {
    if (health.unknown.length > 0) {
      attention.push(`${health.unknown.length} with an unknown outcome — the provider never said.`);
    }
    if (health.permanentlyFailed.length > 0) {
      attention.push(`${health.permanentlyFailed.length} permanently failed.`);
    }
    if (health.stuck.length > 0) {
      attention.push(`${health.stuck.length} stuck — a worker did not finish.`);
    }
  }

  return (
    <>
      <AdminScroll
        refreshing={deliveries.isRefetching || exceptions.isRefetching}
        onRefresh={() => {
          void deliveries.refetch();
          void exceptions.refetch();
        }}
        testID="admin-notification-delivery"
      >
        <PageHeader
          title="Notification delivery"
          description="Why a message did or did not reach somebody. In-app notifications always arrive; this is about email."
        />

        {canManage ? (
          <Button
            title="Send what is due"
            variant="secondary"
            loading={processDue.isPending}
            onPress={() => processDue.mutate()}
            testID="deliveries-process"
          />
        ) : null}

        {processDue.isError ? (
          <Alert tone="danger" testID="deliveries-process-error">
            {messageOf(processDue.error)}
          </Alert>
        ) : null}
        {processDue.isSuccess ? (
          <Alert tone="success" testID="deliveries-process-done">
            Delivery sweep complete
          </Alert>
        ) : null}

        {/*
          An operator should learn that email is unwired from a dashboard, not
          from a customer complaint.
        */}
        {health && !health.emailConfigured ? (
          <Alert tone="danger" title="Email is not configured" testID="deliveries-email-unconfigured">
            No sender identity or provider is set, so email deliveries are being recorded as &quot;not sent&quot; rather than attempted. In-app notifications are unaffected.
          </Alert>
        ) : null}

        {health && health.total > 0 ? (
          <Alert tone="warning" title={`${health.total} deliver(ies) need attention`} testID="deliveries-attention">
            {attention.map((line) => (
              <AppText key={line} variant="small" color={colors.inkSoft}>
                {line}
              </AppText>
            ))}
          </Alert>
        ) : null}

        {health?.healthy ? (
          <Alert tone="success" title="Everything is delivering" testID="deliveries-healthy">
            No failures, nothing unknown, nothing stuck.
          </Alert>
        ) : null}

        {/*
          A failed health check must not read as health. A page with no warning
          on it looks exactly like a platform with no problems, which is the one
          conclusion an operator must not draw here.
        */}
        {exceptions.isError ? (
          <Alert tone="danger" title="Could not check delivery health" testID="deliveries-health-error">
            <AppText variant="small" color={colors.inkSoft}>
              {messageOf(exceptions.error)}
            </AppText>
            {canRetry(exceptions.error) ? (
              <View style={{ marginTop: spacing.sm }}>
                <Button
                  title="Try again"
                  variant="secondary"
                  size="sm"
                  fullWidth={false}
                  loading={exceptions.isFetching}
                  onPress={() => void exceptions.refetch()}
                />
              </View>
            ) : null}
          </Alert>
        ) : null}

        {retry.isError ? (
          <Alert tone="danger" testID="delivery-retry-error">
            {messageOf(retry.error)}
          </Alert>
        ) : null}
        {retry.isSuccess ? (
          <Alert tone="info" testID="delivery-retry-done">
            Delivery queued for another attempt
          </Alert>
        ) : null}

        <Select
          label="Filter by status"
          value={status}
          options={DELIVERY_STATUS_FILTERS}
          onChange={(next) => {
            setStatus(next);
            setPage(1);
          }}
          testID="deliveries-status"
        />

        {deliveries.isPending ? <Loading /> : null}

        {/* "The list could not be loaded" is not the same as "there is nothing". */}
        {!deliveries.isPending && deliveries.isError ? (
          <QueryError
            title="Could not load deliveries"
            error={deliveries.error}
            onRetry={() => void deliveries.refetch()}
            testID="deliveries-error"
          />
        ) : null}

        {!deliveries.isPending && !deliveries.isError && items.length === 0 ? (
          <EmptyState
            title="No deliveries"
            description="Email deliveries appear here as notifications are created."
          />
        ) : null}

        {!deliveries.isPending && !deliveries.isError
          ? items.map((delivery) => (
              <Card key={delivery.id} testID={`delivery-${delivery.id}`} style={{ gap: spacing.xs }}>
                <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                  <Badge
                    label={deliveryLabel(delivery.status)}
                    tone={deliveryTone(delivery.status)}
                    testID={`delivery-status-${delivery.id}`}
                  />
                  <AppText variant="small">{channelLabel(delivery.channel)}</AppText>
                </Row>
                {/* Masked by the server. Recognisable, not readable. */}
                <Mono>{delivery.destination ?? '—'}</Mono>
                <AppText variant="caption" color={colors.muted}>
                  {delivery.attempts} attempt{delivery.attempts === 1 ? '' : 's'} · {relativeTime(delivery.createdAt)}
                  {delivery.provider ? ` · via ${delivery.provider}` : ''}
                  {delivery.providerReference ? ` · ${delivery.providerReference}` : ''}
                </AppText>
                {delivery.failureReason ? (
                  <AppText variant="caption" color={colors.danger}>
                    {delivery.failureReason}
                  </AppText>
                ) : null}
                {delivery.status === 'UNKNOWN' ? (
                  <AppText variant="caption" color={colors.muted}>
                    The provider did not confirm. It may have been delivered — retrying could send it twice.
                  </AppText>
                ) : null}

                {/*
                  Retry is offered only where it is meaningful. A SENT delivery
                  has nothing to retry, and the server refuses — the button does
                  not tempt anybody into finding that out.
                */}
                {canManage && delivery.status !== 'SENT' && delivery.status !== 'PROCESSING' ? (
                  <View style={{ marginTop: spacing.sm }}>
                    <Button
                      title="Try again"
                      variant="secondary"
                      size="sm"
                      loading={retry.isPending && retry.variables?.deliveryId === delivery.id}
                      disabled={retry.isPending}
                      onPress={() =>
                        // An unknown outcome may already have arrived, so that one asks first.
                        delivery.status === 'UNKNOWN'
                          ? setConfirming(delivery)
                          : retry.mutate({ deliveryId: delivery.id })
                      }
                      testID={`delivery-retry-${delivery.id}`}
                    />
                  </View>
                ) : null}
              </Card>
            ))
          : null}

        {!deliveries.isPending && !deliveries.isError ? (
          <Pager pagination={deliveries.data?.pagination} onPage={setPage} testID="deliveries-pager" />
        ) : null}
      </AdminScroll>

      <ConfirmDialog
        open={confirming !== null}
        title="Try this delivery again?"
        message="The provider did not confirm. It may have been delivered — retrying could send it twice."
        confirmLabel="Try again"
        loading={retry.isPending}
        onCancel={() => setConfirming(null)}
        onConfirm={() =>
          confirming && retry.mutate({ deliveryId: confirming.id }, { onSettled: () => setConfirming(null) })
        }
        testID="delivery-retry-confirm"
      />
    </>
  );
}

export default function AdminNotificationDeliveryScreen() {
  return (
    <AdminGate title="Notification delivery" permission={ADMIN_PERMISSIONS.NOTIFICATION_READ_ANY}>
      <Deliveries />
    </AdminGate>
  );
}
