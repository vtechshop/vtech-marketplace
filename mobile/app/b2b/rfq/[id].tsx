import React from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { useRfq, useSubmitRfq, useWithdrawRfq } from '../../../src/features/b2b/useB2B';
import { formatMoney } from '../../../src/lib/money';
import {
  AppText,
  Badge,
  Button,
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
 * One request for quote, and the supplier answers it has attracted.
 *
 * A DRAFT can be sent and a live one withdrawn; both are guarded transitions on
 * the server's RFQ state machine, and the buttons follow the status the server
 * reported rather than a rule reimplemented here.
 *
 * Another buyer's RFQ answers 404, not 403 — the server refuses to confirm that
 * it exists at all, which is the platform's rule for every owned resource.
 */
export default function BuyerRfqDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();

  const rfq = useRfq(id);
  const submit = useSubmitRfq();
  const withdraw = useWithdrawRfq();

  if (rfq.isPending) return <Loading label="Loading request…" />;

  if (rfq.isError) {
    const error = rfq.error as ApiError;
    return (
      <ErrorState
        title={error.status === 404 ? 'Request not found' : 'Could not load this request'}
        message={
          error.status === 404 ? 'This request does not exist, or it is not yours.' : error.message
        }
        onRetry={error.isRetryable ? () => void rfq.refetch() : undefined}
      />
    );
  }

  const detail = rfq.data;
  if (!detail) return <ErrorState title="Request not found" />;

  const { rfq: item, quotations } = detail;
  const busy = submit.isPending || withdraw.isPending;
  const actionError = (submit.error ?? withdraw.error) as ApiError | null;

  return (
    <>
      <Stack.Screen options={{ title: item.rfqNumber }} />

      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        <Card>
          <Row justify="space-between">
            <AppText variant="heading">{item.rfqNumber}</AppText>
            <Badge
              label={item.status.replace(/_/g, ' ')}
              tone={item.status === 'DRAFT' ? 'neutral' : 'info'}
            />
          </Row>
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
            Created {new Date(item.createdAt).toLocaleDateString()}
            {item.expiresAt
              ? ` · closes ${new Date(item.expiresAt).toLocaleDateString()}`
              : ''}
          </AppText>
        </Card>

        <Card>
          <AppText variant="heading">What you asked for</AppText>
          <Divider />
          {item.lines.map((line, index) => (
            <Row key={`${line.product}-${index}`} justify="space-between">
              <AppText variant="body" numberOfLines={2} style={{ flex: 1 }}>
                {line.name ?? line.product}
              </AppText>
              <AppText variant="bodyStrong">{line.quantity}</AppText>
            </Row>
          ))}
        </Card>

        <View style={{ gap: spacing.sm }}>
          <AppText variant="heading">
            Quotations {quotations?.length ? `(${quotations.length})` : ''}
          </AppText>

          {quotations?.length ? (
            quotations.map((quotation) => (
              <Card
                key={quotation.id}
                onPress={() => router.push(`/b2b/quotation/${quotation.id}`)}
                accessibilityLabel={`Quotation ${quotation.quotationNumber}`}
                testID={`rfq-quotation-${quotation.id}`}
              >
                <Row justify="space-between">
                  <AppText variant="bodyStrong">{quotation.quotationNumber}</AppText>
                  <AppText variant="bodyStrong">
                    {formatMoney(quotation.totals?.grandTotal)}
                  </AppText>
                </Row>
                <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
                  Version {quotation.version} · {quotation.status.replace(/_/g, ' ')}
                </AppText>
              </Card>
            ))
          ) : (
            <AppText variant="caption" color={colors.muted}>
              No supplier has answered yet.
            </AppText>
          )}
        </View>

        {actionError ? (
          <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
            {actionError.message}
          </AppText>
        ) : null}

        {item.status === 'DRAFT' ? (
          <Button
            title="Send to suppliers"
            onPress={() => submit.mutate(item.id)}
            loading={submit.isPending}
            disabled={busy}
            testID="submit-rfq"
          />
        ) : null}

        {item.status === 'OPEN' || item.status === 'SUBMITTED' ? (
          <Button
            title="Withdraw this request"
            variant="secondary"
            onPress={() => withdraw.mutate(item.id)}
            loading={withdraw.isPending}
            disabled={busy}
            testID="withdraw-rfq"
          />
        ) : null}
      </ScrollView>
    </>
  );
}
