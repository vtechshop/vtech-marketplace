import React, { useState } from 'react';
import { RefreshControl, ScrollView } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ApiError } from '../../../src/api/client';
import { useMyReplacement } from '../../../src/features/replacements/useReplacements';
import {
  ReplacementHistory,
  ReplacementPhotos,
  ReplacementSummary,
} from '../../../src/components/replacements/ReplacementParts';
import { REPLACEMENT_COPY } from '../../../src/features/replacements/replacementDisplay';
import { Button, ErrorState, Loading, colors, spacing } from '../../../src/ui';

/**
 * ==========================================================================
 *  ONE REPLACEMENT REQUEST — the customer's own
 * ==========================================================================
 *
 * Where it stands, everything that has happened to it (with the seller's
 * notes — how to hand the product back, for one), the reason if it was
 * rejected, and the way back to the order. The customer cannot change a
 * request's status: the server has no route for it, so nothing here offers one.
 *
 * Somebody else's request answers 404, and is said to be not found.
 */
export default function MyReplacementScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = useMyReplacement(id);
  const [pulling, setPulling] = useState(false);

  const title = <Stack.Screen options={{ title: 'Replacement request' }} />;

  if (query.isPending) {
    return (
      <>
        {title}
        <Loading label="Loading your request…" />
      </>
    );
  }

  if (query.isError) {
    const error = query.error as ApiError;
    return (
      <>
        {title}
        <ErrorState
          error={error}
          title={error.status === 404 ? 'Request not found' : 'Could not load this request'}
          message={error.status === 404 ? 'This request does not exist, or it is not yours.' : error.message}
          onRetry={error.isRetryable ? () => void query.refetch() : undefined}
          testID="replacement-error"
        />
      </>
    );
  }

  const replacement = query.data;

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
      refreshControl={
        <RefreshControl
          refreshing={pulling}
          onRefresh={() => {
            setPulling(true);
            void query.refetch().finally(() => setPulling(false));
          }}
        />
      }
      testID="replacement-detail"
    >
      {title}
      <ReplacementSummary
        replacement={replacement}
        orderAction={
          <Button
            title="View order"
            variant="secondary"
            size="sm"
            fullWidth={false}
            onPress={() => router.push(`/order/${replacement.orderId}`)}
            testID="replacement-open-order"
          />
        }
      />
      <ReplacementPhotos evidence={replacement.evidence} />
      <ReplacementHistory history={replacement.history} viewer="customer" />
      <Button
        title={REPLACEMENT_COPY.policyLink}
        variant="ghost"
        onPress={() => router.push('/legal/return-replacement-policy' as never)}
        testID="replacement-policy-link"
      />
    </ScrollView>
  );
}
