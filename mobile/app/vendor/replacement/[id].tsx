import React from 'react';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ApiError } from '../../../src/api/client';
import { useAuth } from '../../../src/auth/AuthProvider';
import { SELLER_PERMISSIONS } from '../../../src/features/vendor/sellerProfile';
import {
  useSellerReplacement,
  useSellerReplacementStatus,
} from '../../../src/features/replacements/useReplacements';
import {
  ReplacementActions,
  ReplacementHistory,
  ReplacementPhotos,
  ReplacementSummary,
} from '../../../src/components/replacements/ReplacementParts';
import { AccessDenied, Button, ErrorState, Loading } from '../../../src/ui';
import { AdminScroll } from '../../../src/components/admin';

/**
 * ==========================================================================
 *  ONE REPLACEMENT REQUEST — the seller's desk
 * ==========================================================================
 *
 * The order, the line, how many, why, the customer's words and photos, the
 * window it was asked in and everything that has happened since — then the
 * moves the server allows this seller from where it stands now.
 *
 * Reject asks for its reason; a note is optional, and it is how the customer
 * is told how to hand the product back. Another seller's request answers 404.
 * The seller opens the order itself for the delivery address, as for any order.
 */
export default function VendorReplacementScreen() {
  const { user } = useAuth();
  const { id } = useLocalSearchParams<{ id: string }>();
  const allowed = Boolean(user?.permissions?.includes(SELLER_PERMISSIONS.RETURN_MANAGE));

  return (
    <>
      <Stack.Screen options={{ title: 'Replacement request' }} />
      {allowed ? <Request id={String(id)} /> : <AccessDenied testID="vendor-replacement-denied" />}
    </>
  );
}

function Request({ id }: { id: string }) {
  const router = useRouter();
  const query = useSellerReplacement(id);
  const change = useSellerReplacementStatus();

  if (query.isPending) return <Loading label="Loading the request…" />;

  if (query.isError) {
    const error = query.error as ApiError;
    return (
      <ErrorState
        error={error}
        title={error.status === 404 ? 'Request not found' : 'Could not load this request'}
        message={error.status === 404 ? 'This request does not exist, or it is not yours.' : error.message}
        onRetry={error.isRetryable ? () => void query.refetch() : undefined}
        testID="vendor-replacement-error"
      />
    );
  }

  const replacement = query.data;

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="vendor-replacement">
      <ReplacementSummary
        replacement={replacement}
        orderAction={
          <Button
            title="Open the order"
            variant="secondary"
            size="sm"
            fullWidth={false}
            onPress={() => router.push(`/vendor/order/${replacement.orderId}`)}
            testID="vendor-replacement-open-order"
          />
        }
      />
      <ReplacementPhotos evidence={replacement.evidence} />
      <ReplacementHistory history={replacement.history} viewer="vendor" />
      <ReplacementActions
        replacement={replacement}
        mutation={change}
        refetch={() => query.refetch()}
        noteRequired={false}
      />
    </AdminScroll>
  );
}
