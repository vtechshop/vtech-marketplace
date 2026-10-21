import React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { AppText, Card, Divider, Row, colors, spacing } from '../../ui';
import { formatMoney } from '../../lib/money';
import {
  relativeTime,
  requestTitle,
  supplierLabel,
  totalQuantity,
  unitWord,
} from '../../features/b2b/display';
import type { RfqRow } from '../../features/b2b/types';
import { AttentionPill, Overline, StageBadge, Thumb } from './bits';

/**
 * One request: the product, where it stands, who has to move, and the terms on
 * the table — the phone's `RfqRow`.
 *
 * A request and its quotation are one conversation, so they are one row. The
 * stage and the "waiting on" are the server's (`progress`); a row that needs
 * the buyer is outlined, and says so in words.
 */
export function RfqRowCard({ row, footer }: { row: RfqRow; footer?: React.ReactNode }) {
  const router = useRouter();

  const quantity = row.latest?.quantity ?? totalQuantity(row.lines);
  const unit = row.lines[0]?.moqUnit;
  const required = row.progress?.attention === 'REQUIRED';

  return (
    <Card
      onPress={() => router.push(`/b2b/rfq/${row.id}`)}
      testID={`rfq-${row.id}`}
      accessibilityLabel={`Open RFQ ${row.rfqNumber}, ${row.progress?.label ?? row.status.toLowerCase()}`}
      style={required ? { borderColor: colors.brandBorder, borderWidth: 1.5 } : undefined}
    >
      <Row align="flex-start" gap={spacing.md}>
        <Thumb src={row.lines[0]?.image} />
        <View style={{ flex: 1, minWidth: 0, gap: spacing.xs }}>
          <Row gap={spacing.xs} style={{ flexWrap: 'wrap' }}>
            <StageBadge progress={row.progress} />
            <AttentionPill progress={row.progress} />
          </Row>
          <AppText variant="smallStrong" numberOfLines={2}>
            {requestTitle(row.lines)}
          </AppText>
          <AppText variant="caption" color={colors.muted}>
            {row.rfqNumber} · {supplierLabel(row.counterparty)} · {quantity} {unitWord(unit, quantity)} · Updated{' '}
            {relativeTime(row.lastActivityAt ?? row.updatedAt)}
          </AppText>
          {row.unreadMessages > 0 ? (
            <AppText variant="caption" color={colors.primary} style={{ fontWeight: '600' }}>
              ● {row.unreadMessages} new {row.unreadMessages === 1 ? 'message' : 'messages'}
            </AppText>
          ) : null}
        </View>
      </Row>

      <Divider />

      <PriceSummary row={row} unit={unit} />
      {footer}
    </Card>
  );
}

/** The terms on the table, or what the buyer hoped for, or nothing yet — never a guess. */
function PriceSummary({ row, unit }: { row: RfqRow; unit: string | null | undefined }) {
  const { latest } = row;

  if (latest && latest.unitPrice != null) {
    const single = latest.lineCount === 1;
    return (
      <Row justify="space-between" align="flex-end">
        <View>
          <Overline>{latest.authorType === 'BUYER' ? 'Counter-offer' : 'Latest quote'}</Overline>
          <AppText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
            {single ? `${formatMoney(latest.unitPrice)} / ${unitWord(unit, 1)}` : formatMoney(latest.grandTotal)}
          </AppText>
        </View>
        {single && latest.grandTotal != null ? (
          <AppText variant="caption" color={colors.muted} style={{ fontVariant: ['tabular-nums'] }}>
            {formatMoney(latest.grandTotal)} total
          </AppText>
        ) : null}
      </Row>
    );
  }

  const target = row.lines[0]?.targetUnitPrice;
  return (
    <View>
      <Overline>{target != null ? 'Target price' : 'Price'}</Overline>
      <AppText variant="smallStrong" color={colors.inkSoft} style={{ fontVariant: ['tabular-nums'] }}>
        {target != null ? `${formatMoney(target)} / ${unitWord(unit, 1)}` : 'No quote yet'}
      </AppText>
    </View>
  );
}

export default RfqRowCard;
