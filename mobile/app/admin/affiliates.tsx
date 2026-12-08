import React, { useState } from 'react';
import { useRouter } from 'expo-router';
import { AdminGate, AdminScroll, Mono, Pager, QueryError } from '../../src/components/admin-finance';
import { ADMIN_PERMISSIONS } from '../../src/features/admin/finance/access';
import {
  AFFILIATE_STATUS_FILTERS,
  affiliateLabel,
  affiliateTone,
} from '../../src/features/admin/finance/display';
import { dateOnly } from '../../src/features/admin/finance/shared';
import { useAffiliateQueue } from '../../src/features/admin/finance/useAffiliates';
import { AppText, Badge, Card, EmptyState, Loading, PageHeader, Row, Select, colors, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  AFFILIATES — the list half of `pages/admin/AdminAffiliateReview.jsx`
 * ==========================================================================
 *
 * WHY THIS SCREEN EXISTS
 * ----------------------
 * An affiliate reaches ACTIVE only through `POST /admin/affiliates/:id/review`,
 * and a payout is refused to anyone who is not ACTIVE. Applications wait here
 * for a decision.
 *
 * It opens on the queue that needs one — "Awaiting approval" — as the website
 * does. Choosing an account opens its own screen, where the earnings, the
 * configuration and the decision are; on the website that is the panel beside
 * the list.
 */

function Affiliates() {
  const router = useRouter();

  // Defaults to the applications actually awaiting a decision.
  const [status, setStatus] = useState('PENDING');
  const [page, setPage] = useState(1);

  const queue = useAffiliateQueue({ page, limit: 20, ...(status && { status }) });

  const items = queue.data?.items ?? [];
  const pagination = queue.data?.pagination;

  return (
    <AdminScroll refreshing={queue.isRefetching} onRefresh={() => void queue.refetch()} testID="admin-affiliates">
      <PageHeader
        title="Affiliates"
        description={
          pagination
            ? `${pagination.total} ${pagination.total === 1 ? 'account' : 'accounts'}${
                status ? ` · ${affiliateLabel(status).toLowerCase()}` : ''
              }`
            : undefined
        }
      />

      <Select
        label="Show"
        value={status}
        options={AFFILIATE_STATUS_FILTERS}
        onChange={(next) => {
          setStatus(next);
          setPage(1);
        }}
        testID="affiliates-status"
      />

      {queue.isPending ? <Loading label="Loading affiliates…" /> : null}

      {!queue.isPending && queue.isError ? (
        <QueryError
          title="Could not load affiliates"
          error={queue.error}
          onRetry={() => void queue.refetch()}
          testID="affiliates-error"
        />
      ) : null}

      {!queue.isPending && !queue.isError && items.length === 0 ? (
        <EmptyState
          title="Nothing to review"
          description={
            status === 'PENDING'
              ? 'No affiliate is waiting for a decision.'
              : 'No affiliate account matches this filter.'
          }
        />
      ) : null}

      {!queue.isPending && !queue.isError
        ? items.map((affiliate) => (
            <Card
              key={affiliate.id}
              testID={`affiliate-${affiliate.id}`}
              onPress={() => router.push(`/admin/affiliate/${affiliate.id}` as never)}
              accessibilityLabel={`${affiliate.displayName || 'Unnamed affiliate'}, ${affiliateLabel(affiliate.status)}`}
              style={{ gap: spacing.xs }}
            >
              <AppText variant="bodyStrong">{affiliate.displayName || 'Unnamed affiliate'}</AppText>
              <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                <Badge label={affiliateLabel(affiliate.status)} tone={affiliateTone(affiliate.status)} />
                <Mono>{affiliate.referralCode}</Mono>
                {affiliate.createdAt ? (
                  <AppText variant="caption" color={colors.muted}>
                    {dateOnly(affiliate.createdAt)}
                  </AppText>
                ) : null}
              </Row>
            </Card>
          ))
        : null}

      {!queue.isPending && !queue.isError ? (
        <Pager pagination={pagination} onPage={setPage} testID="affiliates-pager" />
      ) : null}
    </AdminScroll>
  );
}

export default function AdminAffiliatesScreen() {
  return (
    <AdminGate title="Affiliates" permission={ADMIN_PERMISSIONS.AFFILIATE_READ_ANY}>
      <Affiliates />
    </AdminGate>
  );
}
