import React, { useState } from 'react';
import { Stack, useRouter } from 'expo-router';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  ListStatus,
  Pager,
  formatDate,
} from '../../src/components/admin';
import { useVerificationQueue } from '../../src/features/admin/core/useAdminCore';
import { PERMISSIONS } from '../../src/features/admin/permissions';
import { AppText, Badge, Card, Row, colors, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  SELLER VERIFICATION — `pages/admin/AdminSellerReview.jsx`, the queue
 * ==========================================================================
 *
 * Applications awaiting review, oldest first, as the server orders them. The
 * website shows the queue beside the application; a phone shows one, then the
 * other (`seller/[id]`).
 *
 * NO DOCUMENT LINK IS IN THIS LIST. The server mints those only for the single
 * application being read — a queue response that carried them would hold live
 * access to every applicant's GST certificate at once.
 */

function Queue() {
  const router = useRouter();
  const [page, setPage] = useState(1);
  const query = useVerificationQueue({ page, limit: 20 });

  const waiting = query.data?.pagination?.total ?? query.data?.items.length ?? 0;

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-sellers">
      <AdminIntro
        title="Seller verification"
        description={
          query.data
            ? `${waiting} ${waiting === 1 ? 'application' : 'applications'} awaiting review, oldest first.`
            : undefined
        }
      />

      <ListStatus
        query={query}
        label="the queue"
        emptyTitle="Nothing to review"
        emptyDescription="The queue is empty."
        testID="admin-sellers"
      />

      {query.data?.items.map((entry) => (
        <Card
          key={entry.id}
          onPress={() => router.push(`/admin/seller/${entry.id}` as never)}
          accessibilityLabel={`${entry.seller?.businessName ?? 'Unknown business'}, round ${entry.round}, submitted ${formatDate(entry.submittedAt)}`}
          style={{ gap: spacing.xs }}
          testID={`admin-seller-${entry.id}`}
        >
          <AppText variant="bodyStrong">{entry.seller?.businessName ?? 'Unknown business'}</AppText>
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            {entry.seller?.sellerType ? (
              <AppText variant="caption" color={colors.muted}>
                {entry.seller.sellerType}
              </AppText>
            ) : null}
            <Badge label={`Round ${entry.round}`} />
            <AppText variant="caption" color={colors.muted}>
              {formatDate(entry.submittedAt)}
            </AppText>
          </Row>
        </Card>
      ))}

      <Pager pagination={query.data?.pagination} onPage={setPage} noun="applications" testID="admin-sellers-pager" />
    </AdminScroll>
  );
}

export default function AdminSellersScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Seller verification' }} />
      <AdminGate permission={PERMISSIONS.SELLER_APPROVE}>
        <Queue />
      </AdminGate>
    </>
  );
}
