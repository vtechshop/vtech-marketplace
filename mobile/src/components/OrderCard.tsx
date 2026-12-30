import React from 'react';
import { View, StyleSheet } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { AppText, Badge, Card, colors, spacing } from '../ui';
import { formatMoney } from '../lib/money';
import {
  formatDay,
  orderStatusTone,
  paymentMethodLabel,
  plural,
  type OrderLineView,
  type OrderView,
  type StatusTone,
} from '../features/orders/orderDisplay';
import { LineThumb } from './customer/LineBits';

/**
 * One order, in a list — the website's order card (`pages/Orders.jsx`).
 *
 * The same card for a shopper's orders, a business buyer's and a seller's.
 * Each order is shown by WHAT WAS BOUGHT: every line's picture, name, SKU and
 * quantity, so an order can be recognised without opening it.
 *
 * ---------------------------------------------------------------------------
 * EVERYTHING ON IT IS THE ORDER'S OWN
 * ---------------------------------------------------------------------------
 * The pictures and names are the lines' own, as the order recorded them when
 * it was placed — not the products as they are listed today, which may since
 * have been renamed, repriced or withdrawn. A line with no picture gets a plain
 * tile; a stand-in photograph would be a picture of something they did not buy.
 *
 * Nothing is added up here. The totals are the server's, and so is the status.
 *
 * ---------------------------------------------------------------------------
 * IT DOES NOT DECIDE WHERE IT LEADS
 * ---------------------------------------------------------------------------
 * `onPress` is the caller's. A shopper's order, a wholesale order and a
 * seller's order open different screens, and that is each list's business.
 * The whole card is ONE control, so a screen reader meets one stop per order.
 */

/** The badge colour for an order status — the website's `statusTone`. */
export function statusTone(status: string): StatusTone {
  return orderStatusTone(status);
}

/** Lines shown on the card before the rest are summarised as "N more". */
const PREVIEW_LINES = 3;

function Line({ item, showLineTotal }: { item: OrderLineView; showLineTotal: boolean }) {
  return (
    <View style={styles.line}>
      <LineThumb uri={item.image} size={56} />
      <View style={styles.lineMain}>
        {item.brand ? (
          <AppText variant="overline" color={colors.muted} numberOfLines={1} style={{ textTransform: 'uppercase' }}>
            {item.brand}
          </AppText>
        ) : null}
        <AppText variant="smallStrong" numberOfLines={2}>
          {item.name}
        </AppText>
        <AppText variant="caption" color={colors.muted} numberOfLines={2}>
          {`Qty ${item.quantity}`}
          {item.sku ? ` · SKU ${item.sku}` : ''}
          {` · ${formatMoney(item.unitPrice)}${item.unit ? ` / ${item.unit}` : ' each'}`}
        </AppText>
      </View>
      {showLineTotal ? (
        <View style={{ alignItems: 'flex-end' }}>
          <AppText variant="smallStrong" style={styles.figure}>
            {formatMoney(item.lineTotal)}
          </AppText>
          {/* What the order charged for the line, tax included — so it reads as
              more than quantity × unit price, and says why. */}
          {(item.taxAmount ?? 0) > 0 ? (
            <AppText variant="caption" color={colors.muted}>
              incl. tax
            </AppText>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function OrderCard({
  order,
  onPress,
  testID,
  note,
}: {
  order: OrderView;
  onPress: () => void;
  testID?: string;
  /** A word about the order the list wants said beside the count — "Wholesale", say. */
  note?: string;
}) {
  const items = order.items ?? [];
  // Four lines fit as easily as three plus a "1 more" note, so the cut only
  // happens when it actually saves space.
  const cut = items.length > PREVIEW_LINES + 1;
  const shown = cut ? items.slice(0, PREVIEW_LINES) : items;
  const hidden = items.length - shown.length;
  const multi = items.length > 1;
  const method = paymentMethodLabel(order.payment?.method);
  const count = order.itemCount ?? items.length;

  const footnote = [
    multi && order.totalQuantity != null ? plural(order.totalQuantity, 'unit', 'units') : null,
    method,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Card
      onPress={onPress}
      accessibilityLabel={`View order ${order.orderNumber}, ${order.status.toLowerCase().replace(/_/g, ' ')}, ${formatMoney(order.totals?.grandTotal)}`}
      testID={testID}
      style={styles.card}
    >
      <View style={styles.header}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <AppText variant="smallStrong" numberOfLines={1}>
            {order.orderNumber}
          </AppText>
          <AppText variant="caption" color={colors.muted} numberOfLines={1}>
            Placed {formatDay(order.placedAt)} · {plural(count, 'item', 'items')}
            {note ? ` · ${note}` : ''}
          </AppText>
          {/* One order of a multi-seller checkout — text only; the order links the checkout. */}
          {order.checkout ? (
            <AppText variant="caption" color={colors.muted} numberOfLines={1} testID="order-card-checkout">
              {`Order ${order.checkout.sellerIndex} of ${order.checkout.sellerCount} · checkout ${order.checkout.number}`}
            </AppText>
          ) : null}
        </View>
        <View style={styles.badges}>
          <Badge label={order.status} tone={statusTone(order.status)} />
          {/* Said only when the server says so: `false`, not merely absent. */}
          {order.stockReserved === false && order.status !== 'CANCELLED' ? (
            <Badge label="Stock not yet reserved" tone="warning" />
          ) : null}
        </View>
      </View>

      <View style={styles.lines}>
        {shown.map((item) => (
          <Line key={item.id} item={item} showLineTotal={multi} />
        ))}
      </View>

      {hidden > 0 ? (
        <AppText variant="caption" color={colors.muted} style={styles.more}>
          + {plural(hidden, 'more item', 'more items')} — all {items.length} are listed in the order
        </AppText>
      ) : null}

      <View style={styles.footer}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <AppText variant="caption" color={colors.muted}>
            Order total
          </AppText>
          <AppText variant="heading" style={styles.figure}>
            {formatMoney(order.totals?.grandTotal)}
          </AppText>
          {footnote ? (
            <AppText variant="caption" color={colors.muted} numberOfLines={1}>
              {footnote}
            </AppText>
          ) : null}
        </View>
        <View style={styles.open}>
          <AppText variant="smallStrong" color={colors.primary}>
            View order
          </AppText>
          <SymbolView
            name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
            size={18}
            tintColor={colors.primary}
            fallback={<View style={{ width: 18, height: 18 }} />}
          />
        </View>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { padding: 0, overflow: 'hidden' },
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    columnGap: spacing.sm,
    rowGap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    backgroundColor: colors.surfaceMuted,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, justifyContent: 'flex-end' },
  lines: { paddingHorizontal: spacing.md },
  line: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  // `minWidth: 0` lets the text inside shrink and clamp instead of pushing the card wider.
  lineMain: { flex: 1, minWidth: 0, gap: 2 },
  more: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  figure: { fontVariant: ['tabular-nums'] },
  open: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 24 },
});

export default OrderCard;
