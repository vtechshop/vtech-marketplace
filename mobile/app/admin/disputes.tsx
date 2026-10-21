import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  ListStatus,
  Pager,
  formatDate,
  lowerWords,
} from '../../src/components/admin';
import {
  DISPUTE_STATUS_FILTERS,
  disputeStatusLabel,
  disputeStatusTone,
} from '../../src/features/admin/core/disputeDisplay';
import { useAdminDisputes } from '../../src/features/admin/core/useAdminCore';
import { PERMISSIONS } from '../../src/features/admin/permissions';
import { formatMoney } from '../../src/lib/money';
import { AppText, Badge, Button, Card, Row, Select, colors, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  DISPUTES — `pages/admin/AdminDisputes.jsx`, the list
 * ==========================================================================
 *
 * Every case, newest first as the server orders them. Deciding one happens on
 * the case itself (`dispute/[id]`), where both sides of it can be read first.
 *
 * "Review" or "View" follows `isLive`, the server's own answer to whether a
 * case can still be decided.
 */

function Disputes() {
  const router = useRouter();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);

  const query = useAdminDisputes({ page, limit: 20, ...(status && { status }) });

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-disputes">
      <AdminIntro
        title="Disputes"
        description="Deciding a case in the buyer's favour issues a real refund. Read both sides before you decide."
      />

      <Select
        label="Filter by status"
        value={status}
        options={DISPUTE_STATUS_FILTERS}
        onChange={(value) => {
          setStatus(value);
          setPage(1);
        }}
        testID="admin-disputes-status"
      />

      <ListStatus
        query={query}
        label="disputes"
        emptyTitle="No disputes"
        emptyDescription="Cases appear here when a buyer opens one."
        testID="admin-disputes"
      />

      {query.data?.items.map((dispute) => (
        <Card key={dispute.id} style={{ gap: spacing.md }} testID={`admin-dispute-${dispute.id}`}>
          <View style={{ gap: spacing.xs }}>
            <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
              <AppText variant="bodyStrong">{dispute.disputeNumber}</AppText>
              <Badge
                tone={disputeStatusTone(dispute.status)}
                label={disputeStatusLabel(dispute.status)}
                testID={`admin-dispute-${dispute.id}-status`}
              />
            </Row>
            <AppText variant="caption" color={colors.muted}>
              {lowerWords(dispute.reason)} · opened {formatDate(dispute.openedAt)}
              {dispute.claimedAmount != null ? ` · claiming ${formatMoney(dispute.claimedAmount)}` : ''}
            </AppText>
            <AppText variant="small" color={colors.muted} numberOfLines={2}>
              {dispute.description}
            </AppText>
          </View>

          <Button
            title={dispute.isLive ? 'Review' : 'View'}
            variant="secondary"
            size="sm"
            onPress={() => router.push(`/admin/dispute/${dispute.id}` as never)}
            testID={`admin-dispute-${dispute.id}-open`}
          />
        </Card>
      ))}

      <Pager pagination={query.data?.pagination} onPage={setPage} noun="cases" testID="admin-disputes-pager" />
    </AdminScroll>
  );
}

export default function AdminDisputesScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Disputes' }} />
      <AdminGate permission={PERMISSIONS.DISPUTE_MANAGE}>
        <Disputes />
      </AdminGate>
    </>
  );
}
