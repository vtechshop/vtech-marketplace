import React, { useState } from 'react';
import { Stack } from 'expo-router';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  ListStatus,
  Pager,
  formatDate,
  lowerWords,
} from '../../src/components/admin';
import { useAdminQuotations, useAdminRfqs } from '../../src/features/admin/core/useAdminCore';
import { PERMISSIONS } from '../../src/features/admin/permissions';
import { formatMoney } from '../../src/lib/money';
import { AppText, Badge, Card, Chip, Row, colors, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  B2B OVERSIGHT — `pages/admin/AdminOperations.jsx` `AdminB2B`
 * ==========================================================================
 *
 * READ ONLY. The platform watches procurement; it does not take part in a
 * negotiation between two of its customers. The API offers an administrator
 * two lists and no write, and so does this screen.
 *
 * A request carries its lines; a quotation carries its total. Each row shows
 * what its record has.
 */

type Tab = 'rfqs' | 'quotations';

const TABS: { key: Tab; label: string }[] = [
  { key: 'rfqs', label: 'Requests' },
  { key: 'quotations', label: 'Quotations' },
];

function Oversight() {
  const [tab, setTab] = useState<Tab>('rfqs');
  const [page, setPage] = useState(1);

  // Only the list on screen is asked for.
  const rfqs = useAdminRfqs({ page, limit: 20 }, tab === 'rfqs');
  const quotations = useAdminQuotations({ page, limit: 20 }, tab === 'quotations');
  const query = tab === 'rfqs' ? rfqs : quotations;

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-b2b">
      <AdminIntro
        title="B2B oversight"
        description="Read-only. The platform watches procurement; it does not take part in a negotiation between two of its customers."
      />

      <Row gap={spacing.sm}>
        {TABS.map((entry) => (
          <Chip
            key={entry.key}
            label={entry.label}
            selected={tab === entry.key}
            onPress={() => {
              setTab(entry.key);
              setPage(1);
            }}
            testID={`admin-b2b-tab-${entry.key}`}
          />
        ))}
      </Row>

      <ListStatus
        query={query}
        label={tab === 'rfqs' ? 'requests' : 'quotations'}
        emptyTitle="Nothing here yet"
        emptyDescription="Requests and quotations appear as buyers and suppliers create them."
        testID="admin-b2b"
      />

      {tab === 'rfqs'
        ? rfqs.data?.items.map((rfq) => {
            const lines = rfq.lines?.length ?? 0;
            return (
              <Card key={rfq.id} style={{ gap: spacing.xs }} testID={`admin-rfq-${rfq.id}`}>
                <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                  <AppText variant="bodyStrong">{rfq.rfqNumber ?? rfq.id}</AppText>
                  <Badge label={lowerWords(rfq.status)} />
                </Row>
                <AppText variant="caption" color={colors.muted}>
                  {lines} line{lines === 1 ? '' : 's'} · {formatDate(rfq.createdAt)}
                </AppText>
              </Card>
            );
          })
        : quotations.data?.items.map((quotation) => (
            <Card key={quotation.id} style={{ gap: spacing.xs }} testID={`admin-quotation-${quotation.id}`}>
              <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                <AppText variant="bodyStrong">{quotation.quotationNumber ?? quotation.id}</AppText>
                <Badge label={lowerWords(quotation.status)} />
              </Row>
              <AppText variant="caption" color={colors.muted}>
                {formatDate(quotation.createdAt)}
                {quotation.grandTotal != null ? ` · ${formatMoney(quotation.grandTotal)}` : ''}
              </AppText>
            </Card>
          ))}

      <Pager
        pagination={query.data?.pagination}
        onPage={setPage}
        noun={tab === 'rfqs' ? 'rfqs' : 'quotations'}
        testID="admin-b2b-pager"
      />
    </AdminScroll>
  );
}

export default function AdminB2BScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'B2B oversight' }} />
      <AdminGate permission={PERMISSIONS.B2B_READ_ANY}>
        <Oversight />
      </AdminGate>
    </>
  );
}
