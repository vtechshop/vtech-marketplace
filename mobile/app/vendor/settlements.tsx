import React, { useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import {
  ENTRY_TONES,
  STATE_FILTERS,
  STATE_TONES,
  TYPE_FILTERS,
  entryLabel,
  stateLabel,
  useSellerEarnings,
  useSellerPayoutList,
  useSellerStatement,
  type StatementEntry,
} from '../../src/features/vendor/sellerPayouts';
import { formatRate, shortDate } from '../../src/features/vendor/sellerFormat';
import {
  HOLD_COPY,
  heldDescription,
  holdSplit,
  introText,
  nextReleaseText,
  splitDescription,
  statementHoldText,
} from '../../src/features/vendor/holdDisplay';
import { PayoutDestinationForm, PayoutGetPaidCard, PayoutRow } from '../../src/components/vendor/PayoutPanels';
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Loading,
  PageHeader,
  Row,
  SectionHeader,
  Select,
  SummaryRow,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import { PagedListFoot, PagedListRefreshError } from '../../src/components/PagedListStates';
import { loadNextOnScroll } from '../../src/lib/pagedList';

/**
 * ==========================================================================
 *  THE SELLER'S MONEY — `pages/vendor/VendorSettlements.jsx`
 * ==========================================================================
 *
 * SEPARATE FIGURES, NOT ONE. "Balance: ₹40,000" is the display this screen
 * refuses to be. A seller needs to know which part they can have today, which
 * is held until the customer's replacement window closes, and which is already
 * on its way to their bank — different answers one number hides. So each gets
 * its own card, with the reason underneath it.
 *
 * WHY MONEY IS HELD, AND UNTIL WHEN, IS THE SERVER'S ANSWER. Retail earnings
 * stay on hold until the 7-day replacement window has closed, and while a
 * replacement request is in progress. The server sends the held amount split
 * by reason, the next release and each entry's expected release; `holdDisplay`
 * only words and formats them. An older server sends none of it, and the
 * screen then shows only the figures it always did.
 *
 * EVERY FIGURE COMES FROM THE SERVER. Nothing here adds two amounts together.
 *
 * THE TERMS ARE SHOWN WHERE THE MONEY IS. The fee rate, the hold period and the
 * minimum payout are on this screen: a seller whose payout button is disabled
 * needs to know why, or the refusal is inexplicable.
 *
 * The statement is PAGED and FILTERED on the server — neither filter is applied
 * on the phone.
 */

type Tone = 'neutral' | 'success' | 'warning' | 'brand';

function MoneyCard({
  label,
  amount,
  value,
  description,
  tone = 'neutral',
  emphasis = false,
  testID,
}: {
  label: string;
  /** Paise — or `value`, already worded, for a figure that is not money. */
  amount?: number;
  value?: string;
  description: string;
  tone?: Tone;
  emphasis?: boolean;
  testID: string;
}) {
  return (
    <Card style={emphasis ? { borderColor: colors.brandBorder } : undefined}>
      <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
        <AppText variant={emphasis ? 'display' : 'title'} style={styles.figures} testID={testID}>
          {value ?? formatMoney(amount ?? 0)}
        </AppText>
        {tone !== 'neutral' ? <Badge label={label} tone={tone} /> : null}
      </Row>
      {tone === 'neutral' ? (
        <AppText variant="smallStrong" style={{ marginTop: spacing.xs }}>
          {label}
        </AppText>
      ) : null}
      <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
        {description}
      </AppText>
    </Card>
  );
}

function StatementRow({ entry }: { entry: StatementEntry }) {
  const debit = entry.signedAmount < 0;
  const holdText = statementHoldText(entry);

  return (
    <Card testID={`statement-entry-${entry.id}`}>
      <Row justify="space-between" align="flex-start" gap={spacing.md}>
        <View style={{ flex: 1, gap: spacing.xs }}>
          <Row gap={spacing.xs} style={{ flexWrap: 'wrap' }}>
            <Badge label={entryLabel(entry.type)} tone={ENTRY_TONES[entry.type] ?? 'neutral'} />
            <Badge label={stateLabel(entry.state)} tone={STATE_TONES[entry.state] ?? 'neutral'} />
          </Row>
          <AppText variant="caption" color={colors.muted}>
            {entry.orderNumber ?? '—'} · {shortDate(entry.createdAt)}
          </AppText>
          {holdText ? (
            <AppText variant="caption" color={colors.warning} testID={`statement-hold-${entry.id}`}>
              {holdText}
            </AppText>
          ) : null}
        </View>
        {/* The server's sign, shown; the figure beside it is the same amount, unsigned. */}
        <AppText variant="bodyStrong" color={debit ? colors.danger : colors.ink} style={styles.figures}>
          {debit ? '−' : '+'}
          {formatMoney(Math.abs(entry.signedAmount))}
        </AppText>
      </Row>
    </Card>
  );
}

export default function VendorSettlements() {
  const router = useRouter();

  const [editingDestination, setEditingDestination] = useState(false);
  const [entryState, setEntryState] = useState('');
  const [entryType, setEntryType] = useState('');

  const earnings = useSellerEarnings();
  const statement = useSellerStatement({ state: entryState || undefined, type: entryType || undefined });
  // The ten most recent, as on the website; the whole history is one tap away.
  const payouts = useSellerPayoutList(10);

  if (earnings.isPending) {
    return (
      <>
        <Stack.Screen options={{ title: 'Earnings' }} />
        <Loading label="Loading your earnings…" />
      </>
    );
  }

  if (earnings.isError) {
    const error = earnings.error as ApiError;
    return (
      <>
        <Stack.Screen options={{ title: 'Earnings' }} />
        <ErrorState
          title="Could not load your earnings"
          message={error.message}
          onRetry={error.isRetryable ? () => void earnings.refetch() : undefined}
          testID="vendor-earnings-error"
        />
      </>
    );
  }

  const { balance, terms, destination, hold } = earnings.data;
  // Absent from an older server: then neither the next release nor the split is shown.
  const split = hold ? holdSplit(hold) : [];
  const splitNote = hold ? splitDescription(terms) : null;

  if (editingDestination) {
    return <PayoutDestinationForm destination={destination} onDone={() => setEditingDestination(false)} />;
  }

  const entries = statement.data?.pages.flatMap((page) => page.items) ?? [];
  const statementError = statement.error as ApiError | null;
  const payoutsError = payouts.error as ApiError | null;
  const recent = payouts.data?.pages[0]?.items ?? [];
  const narrowed = Boolean(entryState || entryType);

  return (
    <>
      <Stack.Screen options={{ title: 'Earnings' }} />
      <FlatList
        testID="statement-list"
        // What is loaded is shown. A later page, or a refresh, that failed takes
        // nothing away: the failure is said beside the rows, not instead of them.
        data={entries}
        keyExtractor={(entry) => entry.id}
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          // Not while a page is loading, and not straight after one FAILED — the
          // end of the list is still on screen, and asking again by itself would
          // be a request loop. "Try again" at the foot asks again.
          loadNextOnScroll(statement);
        }}
        refreshing={earnings.isRefetching}
        onRefresh={() => {
          void earnings.refetch();
          void statement.refetch();
          void payouts.refetch();
        }}
        ListHeaderComponent={
          <>
            {/* A refresh that failed: said here, with the rows still shown below. */}
            <PagedListRefreshError query={statement} testID="statement" />
            {<View style={{ gap: spacing.lg, marginBottom: spacing.xs }}>
            <PageHeader
              title="Earnings"
              description={introText(terms, formatRate(terms.platformFeeBasisPoints))}
            />

            {/* The debt case, stated plainly rather than hidden behind a zero. */}
            {balance.recoverable > 0 ? (
              <Alert tone="warning" title="Refunds exceed your current earnings">
                {`${formatMoney(
                  balance.recoverable,
                )} will be recovered from your next sales. This happens when an order is refunded after you have already been paid for it — nothing has been taken from your bank account.`}
              </Alert>
            ) : null}

            <View style={{ gap: spacing.md }}>
              <MoneyCard
                label={HOLD_COPY.TOTAL_LABEL}
                amount={balance.lifetime.net}
                description={HOLD_COPY.TOTAL_DESCRIPTION}
                testID="balance-total"
              />
              <MoneyCard
                label={HOLD_COPY.AVAILABLE_LABEL}
                amount={balance.available}
                description={HOLD_COPY.AVAILABLE_DESCRIPTION}
                tone="success"
                emphasis
                testID="balance-available"
              />
              <MoneyCard
                label={HOLD_COPY.HELD_LABEL}
                amount={balance.held}
                description={heldDescription(terms)}
                tone="warning"
                testID="balance-held"
              />
              {hold ? (
                <MoneyCard
                  label={HOLD_COPY.NEXT_RELEASE_LABEL}
                  value={nextReleaseText(hold)}
                  description={HOLD_COPY.NEXT_RELEASE_DESCRIPTION}
                  testID="balance-next-release"
                />
              ) : null}
              <MoneyCard
                label="Paying out"
                amount={balance.processing}
                description="On its way to your bank."
                tone="brand"
                testID="balance-processing"
              />
              <MoneyCard
                label="Paid to date"
                amount={balance.lifetime.paid}
                description="Everything we have sent you."
                testID="balance-paid"
              />
            </View>

            {/* Why money is on hold — only what the server listed. */}
            {split.length > 0 ? (
              <Card style={{ gap: spacing.sm }} testID="hold-split">
                <SectionHeader title={HOLD_COPY.SPLIT_TITLE} description={splitNote ?? undefined} />
                <View>
                  {split.map((row) => (
                    <SummaryRow
                      key={row.reason}
                      label={row.label}
                      value={formatMoney(row.amount)}
                      testID={`hold-reason-${row.reason}`}
                    />
                  ))}
                </View>
              </Card>
            ) : null}

            <PayoutGetPaidCard earnings={earnings.data} onEditDestination={() => setEditingDestination(true)} />

            <Card style={{ gap: spacing.md }}>
              <SectionHeader
                title="Payouts"
                actionLabel={recent.length > 0 ? 'See all' : undefined}
                onAction={recent.length > 0 ? () => router.push('/vendor/payouts' as never) : undefined}
                testID="payouts-see-all"
              />

              {payouts.isPending ? <Loading label="Loading payouts…" /> : null}

              {/* A failed read is not an empty list. */}
              {payoutsError ? (
                <Alert tone="danger" title="Could not load your payouts">
                  <AppText variant="small" color={colors.inkSoft}>
                    {payoutsError.message}
                  </AppText>
                  {payoutsError.isRetryable ? (
                    <View style={{ marginTop: spacing.sm }}>
                      <Button
                        title="Try again"
                        variant="secondary"
                        size="sm"
                        fullWidth={false}
                        loading={payouts.isFetching}
                        onPress={() => void payouts.refetch()}
                      />
                    </View>
                  ) : null}
                </Alert>
              ) : null}

              {!payouts.isPending && !payoutsError && recent.length === 0 ? (
                <EmptyState title="No payouts yet" description="Your payouts will be listed here." />
              ) : null}

              {!payoutsError && recent.length > 0 ? (
                <View>
                  {recent.map((payout, index) => (
                    <PayoutRow key={payout.id} payout={payout} last={index === recent.length - 1} />
                  ))}
                </View>
              ) : null}
            </Card>

            <View style={{ gap: spacing.md }}>
              <SectionHeader
                title="Statement"
                description="Every sale, fee and refund that makes up your balance."
              />
              <View>
                <Select
                  label="State"
                  value={entryState}
                  options={STATE_FILTERS}
                  onChange={setEntryState}
                  placeholder="Any state"
                  testID="statement-state"
                />
                <Select
                  label="Kind"
                  value={entryType}
                  options={TYPE_FILTERS}
                  onChange={setEntryType}
                  placeholder="Any kind"
                  testID="statement-type"
                />
              </View>
            </View>
          </View>}
          </>
        }
        ListEmptyComponent={
          statement.isPending ? (
            <Loading label="Loading your statement…" />
          ) : statementError && !statement.data ? (
            <ErrorState
              title="Could not load your statement"
              message={statementError.message}
              onRetry={statementError.isRetryable ? () => void statement.refetch() : undefined}
              testID="statement-error"
            />
          ) : (
            <EmptyState
              title={narrowed ? 'Nothing matches' : 'Nothing yet'}
              description={
                narrowed
                  ? 'No entries match these filters. Clear them to see everything.'
                  : 'Entries appear here when your orders are delivered.'
              }
            />
          )
        }
        ListFooterComponent={<PagedListFoot query={statement} what="entries" testID="statement" />}
        renderItem={({ item }) => <StatementRow entry={item} />}
      />
    </>
  );
}

const styles = StyleSheet.create({
  figures: { fontVariant: ['tabular-nums'] },
});
