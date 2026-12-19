import React, { useState } from 'react';
import { useRouter } from 'expo-router';
import { AdminGate, AdminScroll, Mono, Pager, QueryError } from '../../src/components/admin-finance';
import { PERMISSIONS } from '../../src/features/admin/permissions';
import { dateOnly } from '../../src/features/admin/finance/shared';
import { useAdminBusinessBuyers } from '../../src/features/b2b/useBusinessBuyerApplication';
import { buyerStatusLabel, buyerStatusTone } from '../../src/features/b2b/businessBuyerDisplay';
import { AppText, Badge, Card, EmptyState, Loading, PageHeader, Row, Select, colors, spacing } from '../../src/ui';

/**
 * Phase 3 — the business buyer review queue (website: /admin/business-buyers).
 *
 * PAN and GSTIN are masked here; the application's own screen shows them in
 * full, and the server logs that access.
 */

const FILTERS = [
  { value: 'PENDING', label: 'Awaiting review' },
  { value: 'CHANGES_REQUESTED', label: 'Changes requested' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'REVOKED', label: 'Revoked' },
  { value: 'DRAFT', label: 'Not submitted' },
  { value: '', label: 'All' },
];

function BusinessBuyers() {
  const router = useRouter();
  const [status, setStatus] = useState('PENDING');
  const [page, setPage] = useState(1);
  const queue = useAdminBusinessBuyers({ page, ...(status && { status }) });
  const items = queue.data?.items ?? [];
  const pagination = queue.data?.pagination;

  return (
    <AdminScroll refreshing={queue.isRefetching} onRefresh={() => void queue.refetch()} testID="admin-business-buyers">
      <PageHeader
        title="Business buyers"
        description={pagination ? `${pagination.total} ${pagination.total === 1 ? 'application' : 'applications'}` : undefined}
      />
      <Select
        label="Show"
        value={status}
        options={FILTERS}
        onChange={(next) => {
          setStatus(next);
          setPage(1);
        }}
        testID="business-buyers-status"
      />

      {queue.isPending ? <Loading label="Loading applications…" /> : null}
      {!queue.isPending && queue.isError ? (
        <QueryError title="Could not load applications" error={queue.error} onRetry={() => void queue.refetch()} />
      ) : null}
      {!queue.isPending && !queue.isError && items.length === 0 ? (
        <EmptyState title="Nothing to review" description="No application matches this filter." />
      ) : null}

      {!queue.isPending && !queue.isError
        ? items.map((row) => (
            <Card
              key={row.id}
              testID={`business-buyer-${row.id}`}
              onPress={() => router.push(`/admin/business-buyer/${row.id}` as never)}
              accessibilityLabel={`${row.legalName || 'Unnamed business'}, ${buyerStatusLabel(row.status)}`}
              style={{ gap: spacing.xs }}
            >
              <AppText variant="bodyStrong">{row.legalName || 'Unnamed business'}</AppText>
              <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                <Badge label={buyerStatusLabel(row.status)} tone={buyerStatusTone(row.status)} />
                {row.gstin ? <Mono>{row.gstin}</Mono> : null}
                {row.hasDuplicates ? <Badge label="Duplicate" tone="warning" /> : null}
                {row.isLegacy ? <Badge label="Existing buyer" tone="neutral" /> : null}
                <AppText variant="caption" color={colors.muted}>
                  {dateOnly(row.submittedAt ?? row.createdAt)}
                </AppText>
              </Row>
            </Card>
          ))
        : null}

      {!queue.isPending && !queue.isError ? <Pager pagination={pagination} onPage={setPage} /> : null}
    </AdminScroll>
  );
}

export default function AdminBusinessBuyersScreen() {
  return (
    <AdminGate title="Business buyers" permission={PERMISSIONS.B2B_BUYER_VERIFY}>
      <BusinessBuyers />
    </AdminGate>
  );
}
