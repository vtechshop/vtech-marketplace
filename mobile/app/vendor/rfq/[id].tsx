import React from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams, Stack } from 'expo-router';
import { useVendorRfq } from '../../../src/features/vendor/useVendor';
import {
  AppText,
  Badge,
  Card,
  Divider,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
} from '../../../src/ui';
import { ApiError } from '../../../src/api/client';

/**
 * ==========================================================================
 *  SUPPLIER RFQ DETAIL  (Phase P C2)
 * ==========================================================================
 *
 * What a buyer has asked this supplier to price.
 *
 * READ ONLY, deliberately. Composing a quotation means per-line pricing, tax
 * rates, delivery terms, payment terms and a validity window — a document that
 * becomes an order at the price it states. Entering that on a phone invites
 * exactly the mistakes that are expensive to unwind, so the mobile console
 * shows what needs answering and the answer is written in the web console
 * where the line editor has room to be checked.
 *
 * That is a product decision. It is stated here so nobody adds a cramped
 * quotation form later without weighing what it costs to get one wrong.
 *
 * The server scopes this by the authenticated seller, so another supplier's
 * RFQ answers 404 rather than 403.
 */
export default function VendorRfqDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const rfq = useVendorRfq(id);

  if (rfq.isPending) return <Loading label="Loading request…" />;

  if (rfq.isError) {
    const error = rfq.error as ApiError;
    return (
      <ErrorState
        title={error.status === 404 ? 'Request not found' : 'Could not load this request'}
        message={
          error.status === 404
            ? 'This request does not exist, or it was not sent to you.'
            : error.message
        }
        onRetry={error.isRetryable ? () => void rfq.refetch() : undefined}
      />
    );
  }

  const item = rfq.data?.rfq;
  if (!item) return <ErrorState title="Request not found" />;

  return (
    <>
      <Stack.Screen options={{ title: item.rfqNumber }} />

      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        <Card>
          <Row justify="space-between">
            <AppText variant="heading">{item.rfqNumber}</AppText>
            <Badge
              label={item.status.replace(/_/g, ' ')}
              tone={item.status === 'OPEN' || item.status === 'SUBMITTED' ? 'warning' : 'neutral'}
            />
          </Row>
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
            Received {new Date(item.createdAt).toLocaleDateString()}
            {item.expiresAt
              ? ` · closes ${new Date(item.expiresAt).toLocaleDateString()}`
              : ''}
          </AppText>
        </Card>

        <Card>
          <AppText variant="heading">What they need</AppText>
          <Divider />
          {item.lines.map((line, index) => (
            <Row
              key={`${line.product}-${index}`}
              justify="space-between"
              style={{ marginBottom: spacing.xs }}
            >
              <View style={{ flex: 1, paddingRight: spacing.md }}>
                <AppText variant="body" numberOfLines={2}>
                  {line.name ?? line.product}
                </AppText>
              </View>
              <AppText variant="bodyStrong">{line.quantity}</AppText>
            </Row>
          ))}
        </Card>

        <Card>
          <AppText variant="bodyStrong">Answering this request</AppText>
          <AppText variant="caption" color={colors.onMuted} style={{ marginTop: spacing.xs }}>
            Quotations are composed in the web console. A quote sets a price per line, the tax
            treatment, delivery and payment terms and how long it stands — and accepting it
            creates an order at exactly those numbers, so it is worth the larger screen.
          </AppText>
        </Card>
      </ScrollView>
    </>
  );
}
