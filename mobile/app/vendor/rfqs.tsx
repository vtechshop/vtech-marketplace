import React, { useState } from 'react';
import { FlatList, ScrollView, StyleSheet, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import {
  RFQ_VIEWS,
  requestTitle,
  totalQuantity,
  unitWord,
  useSellerRfqList,
  useSellerRfqSummary,
  type RfqView,
  type SellerRfqRow,
} from '../../src/features/vendor/sellerQuotations';
import { relativeTime } from '../../src/features/vendor/sellerFormat';
import { RfqAttentionPill, RfqStageBadge, RfqThumb } from '../../src/components/vendor/RfqThread';
import { formatMoney } from '../../src/lib/money';
import {
  AppText,
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  Loading,
  PageHeader,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import { PagedListFoot, PagedListRefreshError } from '../../src/components/PagedListStates';
import { loadNextOnScroll } from '../../src/lib/pagedList';

/**
 * ==========================================================================
 *  QUOTATION REQUESTS — `pages/vendor/VendorRfqs.jsx` + `rfq/RfqList.jsx`
 * ==========================================================================
 *
 * The supplier's procurement desk: one list of every request sent to this
 * supplier, each row saying where it stands and whether it is waiting on them.
 * A quotation is part of its request's row rather than a second queue to
 * reconcile; "Action required" is the filter a supplier opens this for.
 *
 * The filter is a question the SERVER answers (`?view=`), and the counts on the
 * chips are the server's, over the same rows the chips show. Nothing is
 * filtered or counted on the phone.
 */

const isView = (value: string | undefined): value is RfqView => RFQ_VIEWS.some((option) => option.value === value);

/** The terms on the table, or what the buyer hoped for, or nothing yet — never a guess. */
function PriceSummary({ row, unit }: { row: SellerRfqRow; unit: string | null | undefined }) {
  const { latest } = row;

  if (latest && latest.unitPrice != null) {
    const single = latest.lineCount === 1;
    return (
      <View style={{ flex: 1 }}>
        <AppText variant="overline" color={colors.muted} style={styles.upper}>
          {latest.authorType === 'BUYER' ? 'Counter-offer' : 'Latest quote'}
        </AppText>
        <AppText variant="bodyStrong" style={styles.figures}>
          {single ? formatMoney(latest.unitPrice) : formatMoney(latest.grandTotal)}
          {single ? (
            <AppText variant="caption" color={colors.muted}>
              {' '}
              / {unitWord(unit, 1)}
            </AppText>
          ) : null}
        </AppText>
        {single && latest.grandTotal != null ? (
          <AppText variant="caption" color={colors.muted} style={styles.figures}>
            {formatMoney(latest.grandTotal)} total
          </AppText>
        ) : null}
      </View>
    );
  }

  const target = row.lines[0]?.targetUnitPrice;
  return (
    <View style={{ flex: 1 }}>
      <AppText variant="overline" color={colors.muted} style={styles.upper}>
        {target != null ? 'Target price' : 'Price'}
      </AppText>
      <AppText variant="smallStrong" color={colors.inkSoft} style={styles.figures}>
        {target != null ? `${formatMoney(target)} / ${unitWord(unit, 1)}` : 'No quote yet'}
      </AppText>
    </View>
  );
}

/** One request: the product, where it stands, who has to move, and the terms on the table. */
function RfqRow({ row, onOpen }: { row: SellerRfqRow; onOpen: () => void }) {
  const quantity = row.latest?.quantity ?? totalQuantity(row.lines);
  const unit = row.lines[0]?.moqUnit;
  const required = row.progress?.attention === 'REQUIRED';

  return (
    <Card
      testID={`vendor-rfq-${row.id}`}
      onPress={onOpen}
      accessibilityLabel={`RFQ ${row.rfqNumber}, ${requestTitle(row.lines)}, ${row.progress?.label ?? ''}`}
      style={{ gap: spacing.md, ...(required ? { borderColor: colors.brandBorder } : null) }}
    >
      <Row align="flex-start" gap={spacing.md}>
        <RfqThumb uri={row.lines[0]?.image} />
        <View style={{ flex: 1, gap: spacing.xs }}>
          <Row gap={spacing.xs} style={{ flexWrap: 'wrap' }}>
            <RfqStageBadge progress={row.progress} />
            <RfqAttentionPill progress={row.progress} />
          </Row>
          <AppText variant="bodyStrong">{requestTitle(row.lines)}</AppText>
          <AppText variant="caption" color={colors.muted}>
            {row.rfqNumber} · Business buyer · {quantity} {unitWord(unit, quantity)} · Updated{' '}
            {relativeTime(row.lastActivityAt ?? row.updatedAt)}
          </AppText>
          {row.unreadMessages > 0 ? (
            <AppText variant="caption" color={colors.primary} testID={`vendor-rfq-unread-${row.id}`}>
              ● {row.unreadMessages} new {row.unreadMessages === 1 ? 'message' : 'messages'}
            </AppText>
          ) : null}
        </View>
      </Row>

      <View style={styles.rule} />

      <Row justify="space-between" gap={spacing.md}>
        <PriceSummary row={row} unit={unit} />
        <Button
          title="Open RFQ"
          size="sm"
          fullWidth={false}
          variant={required ? 'primary' : 'secondary'}
          onPress={onOpen}
          accessibilityHint={`Opens request ${row.rfqNumber}`}
          testID={`vendor-rfq-open-${row.id}`}
        />
      </Row>
    </Card>
  );
}

export default function VendorRfqs() {
  const router = useRouter();
  const params = useLocalSearchParams<{ view?: string }>();

  // A link may ask for a filter (`?view=action`), as on the website.
  const [view, setView] = useState<RfqView>(isView(params.view) ? params.view : 'all');

  const summary = useSellerRfqSummary();
  const rfqs = useSellerRfqList(view);
  const rows = rfqs.data?.pages.flatMap((page) => page.items) ?? [];
  const error = rfqs.error as ApiError | null;
  const filtered = view !== 'all';

  return (
    <>
      <Stack.Screen options={{ title: 'Quotation requests' }} />
      <FlatList
        testID="vendor-rfqs-list"
        // What is loaded is shown. A later page, or a refresh, that failed takes
        // nothing away: the failure is said beside the rows, not instead of them.
        data={rows}
        keyExtractor={(row) => row.id}
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        initialNumToRender={8}
        windowSize={7}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          // Not while a page is loading, and not straight after one FAILED — the
          // end of the list is still on screen, and asking again by itself would
          // be a request loop. "Try again" at the foot asks again.
          loadNextOnScroll(rfqs);
        }}
        refreshing={rfqs.isRefetching && !rfqs.isFetchingNextPage}
        onRefresh={() => {
          void rfqs.refetch();
          void summary.refetch();
        }}
        ListHeaderComponent={
          <>
            {/* A refresh that failed: said here, with the rows still shown below. */}
            <PagedListRefreshError query={rfqs} testID="vendor-rfqs" />
            {<View style={{ gap: spacing.md, marginBottom: spacing.xs }}>
            <PageHeader
              title="Quotation requests"
              description="Requests from business buyers, your quotations and every negotiation — each showing whether it is waiting on you or on the buyer."
            />
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: spacing.sm }}
              accessibilityLabel="Filter requests"
            >
              {RFQ_VIEWS.map((option) => {
                const count = summary.data?.[option.value];
                return (
                  <Chip
                    key={option.value}
                    label={count != null ? `${option.label} ${count}` : option.label}
                    accessibilityLabel={count != null ? `${option.label}, ${count}` : option.label}
                    selected={view === option.value}
                    onPress={() => setView(option.value)}
                    testID={`vendor-rfq-view-${option.value}`}
                  />
                );
              })}
            </ScrollView>
          </View>}
          </>
        }
        ListEmptyComponent={
          rfqs.isPending ? (
            <Loading label="Loading requests…" />
          ) : error && !rfqs.data ? (
            <ErrorState
              title="Could not load your requests"
              message={error.message}
              onRetry={error.isRetryable ? () => void rfqs.refetch() : undefined}
              testID="vendor-rfqs-error"
            />
          ) : (
            <EmptyState
              title={filtered ? 'Nothing here' : 'No RFQs yet'}
              description={
                filtered
                  ? 'No requests match this filter right now.'
                  : 'When a business buyer asks you for a quotation, it appears here.'
              }
            />
          )
        }
        ListFooterComponent={<PagedListFoot query={rfqs} what="requests" testID="vendor-rfqs" />}
        renderItem={({ item }) => <RfqRow row={item} onOpen={() => router.push(`/vendor/rfq/${item.id}`)} />}
      />
    </>
  );
}

const styles = StyleSheet.create({
  upper: { textTransform: 'uppercase' },
  figures: { fontVariant: ['tabular-nums'] },
  rule: { height: 1, backgroundColor: colors.border },
});
