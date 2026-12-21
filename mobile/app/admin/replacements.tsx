import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { AdminGate, AdminIntro, AdminScroll, ListStatus, Pager } from '../../src/components/admin';
import { ReplacementStatusBadge } from '../../src/components/replacements/ReplacementParts';
import {
  REPLACEMENT_COPY,
  REPLACEMENT_STATUS_FILTERS,
  istDate,
  replacementReasonLabel,
} from '../../src/features/replacements/replacementDisplay';
import { useAdminReplacements } from '../../src/features/replacements/useReplacements';
import { PERMISSIONS } from '../../src/features/admin/permissions';
import { AppText, Button, Card, Row, Select, colors, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  REPLACEMENTS — the administrator's desk, the list
 * ==========================================================================
 *
 * Every retail replacement request, newest first, filtered by status — the
 * only filter `GET /admin/replacements` takes. Reading needs ORDER_READ_ANY
 * (and is recorded in the access audit log by the server); changing one, on
 * the request itself, needs DISPUTE_MANAGE.
 */
function Replacements() {
  const router = useRouter();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);

  const query = useAdminReplacements({ page, status });

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-replacements">
      <AdminIntro
        title="Replacements"
        description="Retail customers' requests to replace a delivered item. Sellers handle them; every change made here is an override."
      />

      <Select
        label="Filter by status"
        value={status}
        options={REPLACEMENT_STATUS_FILTERS}
        onChange={(value) => {
          setStatus(value);
          setPage(1);
        }}
        testID="admin-replacements-status"
      />

      <ListStatus
        query={query}
        label="replacement requests"
        emptyTitle="No replacement requests"
        emptyDescription="Requests appear here when a customer makes one."
        testID="admin-replacements"
      />

      {query.data?.items.map((row) => (
        <Card key={row.id} style={{ gap: spacing.md }} testID={`admin-replacement-${row.id}`}>
          <View style={{ gap: spacing.xs }}>
            <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
              <AppText variant="bodyStrong">{row.requestNumber}</AppText>
              <ReplacementStatusBadge status={row.status} testID={`admin-replacement-${row.id}-status`} />
            </Row>
            <AppText variant="small" numberOfLines={2}>
              {row.product.name ?? 'Item'} · {row.quantity} · {replacementReasonLabel(row.reason)}
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              Order {row.orderNumber} · sent {istDate(row.createdAt) ?? ''}
            </AppText>
          </View>
          <Button
            title={row.isActive ? 'Review' : 'View'}
            variant="secondary"
            size="sm"
            onPress={() => router.push(`/admin/replacement/${row.id}` as never)}
            testID={`admin-replacement-${row.id}-open`}
          />
        </Card>
      ))}

      <Pager
        pagination={query.data?.pagination}
        onPage={setPage}
        noun="requests"
        testID="admin-replacements-pager"
      />
    </AdminScroll>
  );
}

export default function AdminReplacementsScreen() {
  return (
    <>
      <Stack.Screen options={{ title: REPLACEMENT_COPY.menu }} />
      <AdminGate permission={PERMISSIONS.ORDER_READ_ANY}>
        <Replacements />
      </AdminGate>
    </>
  );
}
