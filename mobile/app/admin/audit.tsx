import React, { useState } from 'react';
import { Stack } from 'expo-router';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  ListStatus,
  Pager,
  formatDateTime,
  lowerWords,
} from '../../src/components/admin';
import { useAuditLog } from '../../src/features/admin/core/useAdminCore';
import { PERMISSIONS } from '../../src/features/admin/permissions';
import { AppText, Badge, Card, Row, Select, colors, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  AUDIT LOG — `pages/admin/AdminOperations.jsx` `AdminAudit`
 * ==========================================================================
 *
 * Who did what, and when. Read only, and there is no other mode: the API has
 * no route that edits or removes an entry, for an administrator or anybody
 * else. A trail you can rewrite is not a trail.
 *
 * The filter is the website's — by the type of record acted on. The value is
 * one of a fixed list; the server accepts a short alphabetic identifier there
 * and nothing that could carry a pattern into the query.
 */

const RESOURCE_FILTERS = [
  { value: '', label: 'Everything' },
  { value: 'User', label: 'Users' },
  { value: 'SellerProfile', label: 'Sellers' },
  { value: 'Product', label: 'Products' },
  { value: 'Order', label: 'Orders' },
  { value: 'Payment', label: 'Payments' },
  { value: 'Inventory', label: 'Inventory' },
  { value: 'Dispute', label: 'Disputes' },
  { value: 'PlatformSetting', label: 'Settings' },
];

function AuditLog() {
  const [resourceType, setResourceType] = useState('');
  const [page, setPage] = useState(1);

  const query = useAuditLog({ page, limit: 25, ...(resourceType && { resourceType }) });

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-audit">
      <AdminIntro
        title="Audit log"
        description="Who did what, and when. Entries cannot be edited or removed by anybody, including an administrator — a trail you can rewrite is not a trail."
      />

      <Select
        label="Filter by record type"
        value={resourceType}
        options={RESOURCE_FILTERS}
        onChange={(value) => {
          setResourceType(value);
          setPage(1);
        }}
        testID="admin-audit-resource"
      />

      <ListStatus
        query={query}
        label="the audit log"
        emptyTitle="Nothing recorded"
        emptyDescription="Entries appear as actions are taken across the platform."
        testID="admin-audit"
      />

      {query.data?.items.map((entry) => (
        <Card key={entry.id} style={{ gap: spacing.xs }} testID={`admin-audit-${entry.id}`}>
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            <Badge label={lowerWords(entry.action)} />
            <AppText variant="small">{entry.resourceType}</AppText>
          </Row>
          <AppText variant="caption" color={colors.muted}>
            {entry.actor ? `${entry.actor.name} (${entry.actor.email})` : 'System'} · {formatDateTime(entry.at)}
          </AppText>
          {entry.message ? (
            <AppText variant="small" color={colors.muted}>
              {entry.message}
            </AppText>
          ) : null}
        </Card>
      ))}

      <Pager pagination={query.data?.pagination} onPage={setPage} noun="entries" testID="admin-audit-pager" />
    </AdminScroll>
  );
}

export default function AdminAuditScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Audit log' }} />
      <AdminGate permission={PERMISSIONS.AUDIT_LOG_READ}>
        <AuditLog />
      </AdminGate>
    </>
  );
}
