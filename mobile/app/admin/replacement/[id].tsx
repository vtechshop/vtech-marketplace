import React from 'react';
import { Stack, useLocalSearchParams } from 'expo-router';
import { AdminGate, AdminScroll, QueryError } from '../../../src/components/admin';
import {
  ReplacementActions,
  ReplacementHistory,
  ReplacementPhotos,
  ReplacementSummary,
} from '../../../src/components/replacements/ReplacementParts';
import {
  useAdminReplacement,
  useAdminReplacementStatus,
} from '../../../src/features/replacements/useReplacements';
import { PERMISSIONS, useCan } from '../../../src/features/admin/permissions';
import { Alert, Loading } from '../../../src/ui';

/**
 * ==========================================================================
 *  ONE REPLACEMENT REQUEST — the administrator's desk
 * ==========================================================================
 *
 * The same request the customer and the seller read, and the moves the server
 * allows an administrator from where it stands — the seller's, plus the
 * overrides (reopen a rejection, reject an approval before dispatch).
 *
 * EVERY CHANGE HERE IS AN OVERRIDE AND NEEDS A NOTE (at least 5 characters),
 * as the server requires. Reading needs ORDER_READ_ANY; changing needs
 * DISPUTE_MANAGE — an account without it reads the request and is told so.
 */
function Request({ id }: { id: string }) {
  const query = useAdminReplacement(id);
  const change = useAdminReplacementStatus();
  const mayChange = useCan(PERMISSIONS.DISPUTE_MANAGE);

  if (query.isPending) return <Loading label="Loading the request…" />;

  if (query.isError) {
    return (
      <QueryError
        title="Could not load this request"
        error={query.error}
        onRetry={() => query.refetch()}
        testID="admin-replacement-error"
      />
    );
  }

  const replacement = query.data;

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-replacement">
      <ReplacementSummary replacement={replacement} />
      <ReplacementPhotos evidence={replacement.evidence} />
      <ReplacementHistory history={replacement.history} viewer="admin" />
      {mayChange ? (
        <ReplacementActions
          replacement={replacement}
          mutation={change}
          refetch={() => query.refetch()}
          noteRequired
        />
      ) : (
        <Alert tone="info" title="Read only" testID="admin-replacement-read-only">
          You can read this request but not change it. Changing a replacement request needs the dispute
          management permission.
        </Alert>
      )}
    </AdminScroll>
  );
}

export default function AdminReplacementScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <>
      <Stack.Screen options={{ title: 'Replacement request' }} />
      <AdminGate permission={PERMISSIONS.ORDER_READ_ANY}>
        <Request id={String(id)} />
      </AdminGate>
    </>
  );
}
