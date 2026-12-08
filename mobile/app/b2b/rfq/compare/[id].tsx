import React from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCompareQuotations, useWholesaleProduct } from '../../../../src/features/b2b/useB2B';
import {
  publishedPriceFor,
  quoteLabel,
  quoteTone,
  shortDate,
  tierRange,
  unitLabel,
} from '../../../../src/features/b2b/display';
import { formatMoney } from '../../../../src/lib/money';
import { Fact, FactGrid } from '../../../../src/components/b2b/bits';
import type { RfqLine } from '../../../../src/features/b2b/types';
import {
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  EmptyState,
  ErrorState,
  Loading,
  Row,
  SectionHeader,
  SummaryRow,
  colors,
  spacing,
} from '../../../../src/ui';

/**
 * ==========================================================================
 *  COMPARE QUOTATIONS
 * ==========================================================================
 *
 * Every quotation received against one request — the phone's
 * `/b2b/rfqs/:id/compare`.
 *
 * The website lays these out as a table, so a column can be read down. A phone
 * is one column wide, so each quotation is a card carrying the SAME rows in the
 * SAME order — total, lead time, payment terms, validity — and the eye finds
 * each figure in the same place on every card.
 *
 * The lowest total is marked, and only the total — not "best offer". Lead time
 * and payment terms routinely matter more than price in procurement, and a
 * badge that declares a winner would be the screen making a commercial
 * judgment it is not entitled to make. Marking it is a comparison of two
 * server totals; nothing is computed.
 */
export default function CompareQuotations() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const comparison = useCompareQuotations(id);

  if (comparison.isPending) return <Loading label="Loading quotations…" />;

  if (comparison.isError) {
    const error = comparison.error;
    return (
      <ErrorState
        error={error}
        title={error.status === 404 ? 'Request not found' : 'Could not load the comparison'}
        message={error.status === 404 ? 'This request does not exist, or it is not yours.' : error.message}
        onRetry={error.isRetryable ? () => void comparison.refetch() : undefined}
      />
    );
  }

  const { rfq, entries } = comparison.data;
  const totals = entries
    .map((entry) => entry.currentVersion?.totals.grandTotal)
    .filter((total): total is number => total != null);
  const cheapest = totals.length ? Math.min(...totals) : null;

  return (
    <ScrollView
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
      refreshControl={
        <RefreshControl
          refreshing={comparison.isRefetching}
          onRefresh={() => void comparison.refetch()}
          tintColor={colors.primary}
        />
      }
      testID="compare-quotations"
    >
      <Stack.Screen options={{ title: 'Compare quotations' }} />

      <AppText variant="small" color={colors.muted}>
        {entries.length} {entries.length === 1 ? 'quotation' : 'quotations'} for {rfq.rfqNumber}
      </AppText>

      {entries.length === 0 ? (
        <EmptyState
          title="No quotations yet"
          description="Nothing to compare until a supplier responds to this request."
          actionLabel="Back to the request"
          onAction={() => router.replace(`/b2b/rfq/${rfq.id}`)}
        />
      ) : (
        entries.map(({ quotation, currentVersion }) => {
          const total = currentVersion?.totals.grandTotal ?? null;
          return (
            <Card key={quotation.id} testID={`compare-quotation-${quotation.id}`}>
              <Row justify="space-between" align="flex-start">
                <View style={{ flex: 1, paddingRight: spacing.sm }}>
                  <AppText variant="bodyStrong">{quotation.quotationNumber}</AppText>
                  <AppText variant="caption" color={colors.muted}>
                    v{quotation.versionCount}
                    {quotation.isFinal ? ' · final' : ''}
                  </AppText>
                </View>
                <Badge label={quoteLabel(quotation.status)} tone={quoteTone(quotation.status)} />
              </Row>

              <Divider />

              <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
                Quoted unit prices
              </AppText>
              {currentVersion?.lines?.length ? (
                currentVersion.lines.map((line) => (
                  <AppText key={line.id} variant="small" style={{ fontVariant: ['tabular-nums'] }}>
                    <AppText variant="smallStrong">{formatMoney(line.unitPrice)}</AppText>
                    <AppText variant="small" color={colors.muted}>
                      {' '}
                      × {line.quantity} · {line.name ?? 'Product'}
                    </AppText>
                  </AppText>
                ))
              ) : (
                <AppText variant="small">—</AppText>
              )}

              <View style={{ marginTop: spacing.md }}>
                <Row justify="space-between">
                  <AppText variant="bodyStrong">Total</AppText>
                  <Row gap={spacing.sm}>
                    {total != null && total === cheapest ? <Badge label="Lowest total" tone="success" /> : null}
                    <AppText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
                      {total != null ? formatMoney(total) : '—'}
                    </AppText>
                  </Row>
                </Row>
                <SummaryRow
                  label="Lead time"
                  value={
                    currentVersion?.terms.deliveryDays != null ? `${currentVersion.terms.deliveryDays} days` : '—'
                  }
                />
                <SummaryRow label="Payment terms" value={currentVersion?.terms.paymentTerms ?? '—'} />
                <SummaryRow
                  label="Valid until"
                  value={quotation.validUntil ? shortDate(quotation.validUntil) : '—'}
                />
              </View>

              <View style={{ marginTop: spacing.md }}>
                <Button
                  title="Open"
                  variant="secondary"
                  size="sm"
                  onPress={() => router.push(`/b2b/quotation/${quotation.id}`)}
                  testID={`compare-open-${quotation.id}`}
                />
              </View>
            </Card>
          );
        })
      )}

      {rfq.lines?.length > 0 ? (
        <View style={{ gap: spacing.md }}>
          <SectionHeader
            title="Published wholesale terms"
            description="What each supplier listing publishes, at the quantity you asked for — the baseline to measure a quotation against."
          />
          {rfq.lines.map((line) => (
            <PublishedTermsCard key={line.id} line={line} />
          ))}
        </View>
      ) : null}

      <AppText variant="caption" color={colors.muted}>
        Only the lowest total is marked. Lead time, payment terms and packaging often matter more than price
        — this page does not rank them for you.
      </AppText>
    </ScrollView>
  );
}

/**
 * One requested product's PUBLISHED terms, read from the wholesale listing
 * itself. A listing that is no longer offered for wholesale says so rather than
 * showing stale numbers.
 */
function PublishedTermsCard({ line }: { line: RfqLine }) {
  const router = useRouter();
  const product = useWholesaleProduct(line.productId);

  if (product.isPending) {
    return (
      <Card>
        <AppText variant="small" color={colors.muted}>
          Loading {line.name ?? 'product'}…
        </AppText>
      </Card>
    );
  }

  if (product.isError || !product.data) {
    return (
      <Card>
        <AppText variant="small" color={colors.muted}>
          <AppText variant="smallStrong">{line.name ?? 'This product'}</AppText> is no longer listed for
          wholesale.
        </AppText>
      </Card>
    );
  }

  const listing = product.data;
  const b2b = listing.b2b;
  const { unitPrice, tier } = publishedPriceFor(b2b, line.quantity);
  const specs = listing.specifications ?? [];

  return (
    <Card
      onPress={() => router.push(`/b2b/product/${listing.id}` as never)}
      accessibilityLabel={`${listing.name ?? 'Product'}, published wholesale terms`}
      testID={`compare-published-${line.productId}`}
    >
      <AppText variant="bodyStrong">{listing.name ?? 'Product'}</AppText>
      <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.sm }}>
        You asked for {line.quantity} {unitLabel(b2b, line.quantity)}
      </AppText>

      <FactGrid>
        <Fact label="Wholesale price" value={b2b?.wholesalePrice != null ? formatMoney(b2b.wholesalePrice) : '—'} />
        <Fact
          label={`At ${line.quantity}`}
          value={unitPrice != null ? `${formatMoney(unitPrice)}${tier ? ` (${tierRange(tier)})` : ''}` : '—'}
        />
        <Fact
          label="MOQ"
          value={
            b2b?.moq != null ? `${b2b.moq}${line.quantity < b2b.moq ? ' — above your quantity' : ''}` : '—'
          }
        />
        <Fact label="Ready stock" value={b2b?.readyStock ? 'Yes' : b2b?.madeToOrder ? 'Made to order' : 'No'} />
        <Fact label="Lead time" value={b2b?.leadTimeDays != null ? `${b2b.leadTimeDays} days` : '—'} />
        <Fact label="Price tiers" value={b2b?.tierPrices?.length ? String(b2b.tierPrices.length) : 'None'} />
      </FactGrid>

      {specs.length > 0 ? (
        <View style={{ marginTop: spacing.sm }}>
          {specs.slice(0, 6).map((spec) => (
            <SummaryRow key={spec.key} label={spec.key} value={spec.value} />
          ))}
        </View>
      ) : null}
    </Card>
  );
}
