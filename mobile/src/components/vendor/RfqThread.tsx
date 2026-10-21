import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { AppText, Badge, Card, Row, SummaryRow, colors, radius, spacing } from '../../ui';
import { formatMoney } from '../../lib/money';
import { dateTime, formatRate, shortDate } from '../../features/vendor/sellerFormat';
import {
  TERMS_EVENTS,
  actorLabel,
  attentionLabel,
  eventTitle,
  tierRange,
  totalQuantity,
  unitWord,
  type PublishedTerms,
  type QuotationVersion,
  type RfqProgress,
  type SellerRfq,
  type ThreadEvent,
  type VersionTerms,
} from '../../features/vendor/sellerQuotations';

/**
 * ==========================================================================
 *  ONE REQUEST, READ FROM THE SUPPLIER'S SIDE — `features/b2b/rfq/*`
 * ==========================================================================
 *
 * The pieces of the website's request page, for a phone: where the request
 * stands, the terms on the table, and every move of the negotiation in order.
 *
 * EVERY FIGURE IS THE SERVER'S. A version already carries each line's subtotal
 * and tax and the totals, worked out from the product's own tax rate, so
 * nothing here multiplies or adds and nothing here can disagree with the order
 * the quotation becomes.
 *
 * The negotiation is built by the server from the records themselves — it is
 * the history, not a log that could drift from it — and none of it is editable.
 */

/* ========================================================================== *
 * Where it stands — `RfqBits.jsx`
 * ========================================================================== */

/** The stage, as a badge: "Quote sent", "Counter-offer received". The server's words. */
export function RfqStageBadge({ progress }: { progress: RfqProgress | null | undefined }) {
  if (!progress) return null;
  return <Badge label={progress.label} tone={progress.tone ?? 'neutral'} />;
}

/**
 * Who needs to act — in words, with a marker shaped differently for each case
 * so it never rests on colour alone: a filled dot when it is the reader's move,
 * a ring while they wait, a tick once it is over.
 */
export function RfqAttentionPill({ progress }: { progress: RfqProgress | null | undefined }) {
  if (!progress) return null;
  const required = progress.attention === 'REQUIRED';
  const done = progress.attention === 'DONE';

  return (
    <View
      style={[
        styles.pill,
        required && { backgroundColor: colors.primary, borderColor: colors.primary },
        done && { backgroundColor: colors.surfaceSunken, borderColor: colors.surfaceSunken },
      ]}
    >
      {required ? (
        <View style={[styles.dot, { backgroundColor: colors.onPrimary }]} />
      ) : done ? (
        <AppText variant="overline" color={colors.muted}>
          ✓
        </AppText>
      ) : (
        <View style={[styles.dot, styles.ring]} />
      )}
      <AppText
        variant="overline"
        color={required ? colors.onPrimary : done ? colors.muted : colors.inkSoft}
        style={{ textTransform: 'uppercase' }}
      >
        {attentionLabel(progress)}
      </AppText>
    </View>
  );
}

/** The line under the header of a request: what is needed, and from whom. */
export function RfqAttentionBanner({ progress }: { progress: RfqProgress | null | undefined }) {
  if (!progress) return null;
  const required = progress.attention === 'REQUIRED';
  const done = progress.attention === 'DONE';

  return (
    <View
      testID="rfq-attention"
      accessibilityLiveRegion="polite"
      style={[
        styles.banner,
        required && { backgroundColor: colors.brandSurface, borderColor: colors.brandBorder },
        done && { backgroundColor: colors.surfaceMuted },
      ]}
    >
      <RfqAttentionPill progress={progress} />
      <AppText variant={required ? 'smallStrong' : 'small'} color={required ? colors.ink : colors.inkSoft}>
        {progress.message}
      </AppText>
    </View>
  );
}

/** The product's picture, small. Decorative: the name beside it is the label. */
export function RfqThumb({ uri, size = 56 }: { uri: string | null | undefined; size?: number }) {
  return (
    <View
      style={[styles.thumb, { width: size, height: size }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {uri ? (
        <Image
          source={{ uri }}
          style={{ width: size - 8, height: size - 8 }}
          contentFit="contain"
          cachePolicy="memory-disk"
          transition={150}
        />
      ) : null}
    </View>
  );
}

/* ========================================================================== *
 * A set of terms — `QuotationTerms.jsx`
 * ========================================================================== */

/** "Tax (18%)" when every line shares one rate, "Tax" otherwise. */
function taxLabel(version: QuotationVersion): string {
  const rates = [...new Set(version.lines.map((line) => line.taxRateBasisPoints))];
  return rates.length === 1 && rates[0] > 0 ? `Tax (${formatRate(rates[0])})` : 'Tax';
}

/** The terms that came with the price. Only those that were set — nothing is shown as blank. */
export function RfqTermsList({ terms }: { terms: VersionTerms }) {
  const entries = (
    [
      ['Lead time', terms.deliveryDays != null ? `${terms.deliveryDays} days` : null],
      ['Valid until', terms.validUntil ? shortDate(terms.validUntil) : null],
      ['Payment', terms.paymentTerms],
      ['Delivery', terms.deliveryTerms],
      ['Advance', terms.advancePercentBasisPoints > 0 ? formatRate(terms.advancePercentBasisPoints) : null],
      ['Packaging', terms.packaging],
      ['Warranty', terms.warranty],
      ['Notes', terms.notes],
    ] as [string, string | null][]
  ).filter(([, value]) => Boolean(value));

  if (entries.length === 0) return null;

  return (
    <View style={{ gap: spacing.sm }}>
      {entries.map(([label, value]) => (
        <View key={label}>
          <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
            {label}
          </AppText>
          <AppText variant="small">{value}</AppText>
        </View>
      ))}
    </View>
  );
}

/**
 * One version as a reader checks it: what each line costs, what is added, the
 * total, and the terms that came with the price.
 */
export function RfqTermsBreakdown({ version }: { version: QuotationVersion }) {
  const { totals } = version;

  return (
    <View style={{ gap: spacing.sm }}>
      {version.lines.map((line) => (
        <Row key={line.id} justify="space-between" align="flex-start">
          <View style={{ flex: 1 }}>
            {version.lines.length > 1 ? <AppText variant="smallStrong">{line.name ?? 'Product'}</AppText> : null}
            <AppText variant="small" color={colors.inkSoft} style={styles.figures}>
              {line.quantity} {unitWord(line.unit, line.quantity)} × {formatMoney(line.unitPrice)}
            </AppText>
          </View>
          <AppText variant="smallStrong" style={styles.figures}>
            {formatMoney(line.lineSubtotal)}
          </AppText>
        </Row>
      ))}

      <View style={styles.rule} />

      <SummaryRow label="Subtotal" value={formatMoney(totals.subtotal)} />
      <SummaryRow label={taxLabel(version)} value={formatMoney(totals.taxTotal)} />
      <SummaryRow
        label="Shipping"
        value={totals.deliveryTotal > 0 ? formatMoney(totals.deliveryTotal) : 'Included'}
      />
      {totals.discountTotal > 0 ? (
        <SummaryRow label="Discount" value={`− ${formatMoney(totals.discountTotal)}`} />
      ) : null}
      <SummaryRow label="Total" value={formatMoney(totals.grandTotal)} strong />

      <RfqTermsList terms={version.terms} />
    </View>
  );
}

function Fact({ label, value }: { label: string; value: string | null }) {
  return (
    <View style={styles.fact}>
      <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
        {label}
      </AppText>
      <AppText variant={value ? 'smallStrong' : 'small'} color={value ? colors.ink : colors.muted} style={styles.figures}>
        {value ?? 'Not stated'}
      </AppText>
    </View>
  );
}

/**
 * THE CURRENT QUOTATION — the terms on the table, and the actions on them.
 *
 * Leads with what is compared first, the unit price and the total, then
 * everything that makes up the total, the supplier's own published MOQ and
 * volume pricing for reference, and the message that came with it. `children`
 * are the actions.
 */
export function RfqQuotationCard({
  version,
  rfq,
  publishedTerms,
  eyebrow,
  children,
}: {
  version: QuotationVersion;
  rfq: SellerRfq;
  publishedTerms: Record<string, PublishedTerms> | null | undefined;
  eyebrow: string;
  children?: React.ReactNode;
}) {
  const first = version.lines[0];
  const single = version.lines.length === 1;
  const quantity = totalQuantity(version.lines);
  const rfqLine = rfq.lines.find((line) => line.productId === first.productId) ?? rfq.lines[0];
  const published = publishedTerms?.[first.productId] ?? null;
  const moq = published?.moq ?? rfqLine?.moqAtRequest ?? null;
  const unit = first.unit ?? rfqLine?.moqUnit;

  const byline =
    version.authorType === 'BUYER'
      ? 'Buyer’s counter-offer'
      : version.kind === 'FINAL'
        ? 'Your final offer'
        : 'Your quotation';

  return (
    <Card testID="rfq-current-quotation" style={{ gap: spacing.md }}>
      <View>
        <AppText variant="overline" color={colors.trade} style={{ textTransform: 'uppercase' }}>
          {eyebrow}
        </AppText>
        <AppText variant="heading" accessibilityRole="header">
          {byline}{' '}
          <AppText variant="small" color={colors.muted}>
            · v{version.version}
          </AppText>
        </AppText>
      </View>

      <Row justify="space-between" align="flex-end">
        <View style={{ flex: 1 }}>
          {single ? (
            <AppText variant="title" style={styles.figures} testID="rfq-current-unit-price">
              {formatMoney(first.unitPrice)}
              <AppText variant="small" color={colors.muted}>
                {' '}
                / {unitWord(unit, 1)}
              </AppText>
            </AppText>
          ) : (
            <AppText variant="small" color={colors.inkSoft}>
              {version.lines.length} products
            </AppText>
          )}
          <AppText variant="small" color={colors.inkSoft} style={styles.figures}>
            {quantity} {unitWord(unit, quantity)}
          </AppText>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
            Estimated total
          </AppText>
          <AppText variant="heading" style={styles.figures} testID="rfq-current-total">
            {formatMoney(version.totals.grandTotal)}
          </AppText>
        </View>
      </Row>

      <View style={styles.facts}>
        <Fact label="MOQ" value={moq != null ? `${moq} ${unitWord(unit, moq)}` : null} />
        <Fact label="Lead time" value={version.terms.deliveryDays != null ? `${version.terms.deliveryDays} days` : null} />
        <Fact label={taxLabel(version)} value={formatMoney(version.totals.taxTotal)} />
        <Fact
          label="Shipping"
          value={version.totals.deliveryTotal > 0 ? formatMoney(version.totals.deliveryTotal) : 'Included'}
        />
        <Fact label="Valid until" value={version.terms.validUntil ? shortDate(version.terms.validUntil) : null} />
      </View>

      {single ? (
        <RfqTermsList terms={{ ...version.terms, deliveryDays: null, validUntil: null }} />
      ) : (
        <RfqTermsBreakdown version={version} />
      )}

      {published && published.tierPrices.length > 0 ? (
        <View style={{ gap: spacing.xs }}>
          <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
            Published volume pricing
          </AppText>
          {published.tierPrices.map((tier) => (
            <SummaryRow
              key={`${tier.minQuantity}-${tier.maxQuantity ?? 'up'}`}
              label={tierRange(tier)}
              value={formatMoney(tier.unitPrice)}
            />
          ))}
        </View>
      ) : null}

      {version.message ? <Quote>{`“${version.message}”`}</Quote> : null}

      {children ? (
        <>
          <View style={styles.rule} />
          <View style={{ gap: spacing.sm }}>{children}</View>
        </>
      ) : null}
    </Card>
  );
}

/** A plain panel for when there are no terms on the table: what happens next, and the actions. */
export function RfqNextStepPanel({
  title,
  children,
  actions,
}: {
  title: string;
  children?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <Card testID="rfq-next-step" style={{ gap: spacing.md }}>
      <View>
        <AppText variant="overline" color={colors.trade} style={{ textTransform: 'uppercase' }}>
          What happens next
        </AppText>
        <AppText variant="heading" accessibilityRole="header">
          {title}
        </AppText>
      </View>
      {children ? <View style={{ gap: spacing.sm }}>{children}</View> : null}
      {actions ? (
        <>
          <View style={styles.rule} />
          <View style={{ gap: spacing.sm }}>{actions}</View>
        </>
      ) : null}
    </Card>
  );
}

/* ========================================================================== *
 * The negotiation — `RfqTimeline.jsx`
 * ========================================================================== */

function Quote({ children }: { children: string }) {
  return (
    <View style={styles.quote}>
      <AppText variant="small" color={colors.inkSoft}>
        {children}
      </AppText>
    </View>
  );
}

/** A round marker: an initial for each side, a dot for the marketplace. */
function Marker({ actor }: { actor: ThreadEvent['actor'] }) {
  const mine = actor === 'SUPPLIER';
  const system = actor === 'SYSTEM';

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.marker,
        mine && { backgroundColor: colors.primary },
        actor === 'BUYER' && { backgroundColor: colors.ink },
        system && { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderStrong },
      ]}
    >
      {system ? (
        <View style={[styles.dot, { backgroundColor: colors.muted }]} />
      ) : (
        <AppText variant="overline" color={colors.onPrimary}>
          {mine ? 'S' : 'B'}
        </AppText>
      )}
    </View>
  );
}

/** What was asked for, as the buyer sent it. */
function RequestBody({ rfq }: { rfq: SellerRfq }) {
  const place = [rfq.delivery?.city, rfq.delivery?.state, rfq.delivery?.pincode].filter(Boolean).join(', ');
  const words = [rfq.requirements, rfq.notes].filter(Boolean).join('\n\n');
  const neededBy = rfq.delivery?.expectedBy ? shortDate(rfq.delivery.expectedBy) : '';

  return (
    <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
      {rfq.lines.map((line) => (
        <Row key={line.id} justify="space-between" align="flex-start">
          <AppText variant="small" style={{ flex: 1 }}>
            {line.name ?? 'Product'}
          </AppText>
          <AppText variant="small" color={colors.inkSoft} style={[styles.figures, { flexShrink: 1, textAlign: 'right' }]}>
            {line.quantity} {unitWord(line.moqUnit, line.quantity)}
            {line.targetUnitPrice != null ? ` · target ${formatMoney(line.targetUnitPrice)}` : ''}
          </AppText>
        </Row>
      ))}
      {words ? <Quote>{words}</Quote> : null}
      {place || neededBy ? (
        <AppText variant="caption" color={colors.muted}>
          {place ? `Deliver to ${place}` : ''}
          {place && neededBy ? ' · ' : ''}
          {neededBy ? `needed by ${neededBy}` : ''}
        </AppText>
      ) : null}
    </View>
  );
}

/** A set of terms inside the timeline: a one-line summary that opens into the breakdown. */
function TermsEvent({ event, version }: { event: ThreadEvent; version: QuotationVersion }) {
  // A first quotation starts folded, as on the website; every later round opens.
  const [open, setOpen] = useState(event.kind !== 'QUOTE');
  const first = version.lines[0];

  return (
    <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
      {version.message ? <Quote>{version.message}</Quote> : null}
      <View style={styles.fold}>
        <Pressable
          onPress={() => setOpen((value) => !value)}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`${open ? 'Hide' : 'Show'} the terms, ${formatMoney(version.totals.grandTotal)} in total`}
          testID={`rfq-event-terms-${version.id}`}
          style={styles.foldHead}
        >
          <AppText variant="small" style={[styles.figures, { flex: 1 }]}>
            {version.lines.length === 1 ? (
              <>
                <AppText variant="smallStrong">{formatMoney(first.unitPrice)}</AppText>
                <AppText variant="small" color={colors.muted}>
                  {' '}
                  / {unitWord(first.unit, 1)} ·{' '}
                </AppText>
                {first.quantity} {unitWord(first.unit, first.quantity)}
              </>
            ) : (
              `${version.lines.length} products`
            )}
          </AppText>
          <AppText variant="smallStrong" style={styles.figures}>
            {formatMoney(version.totals.grandTotal)} {open ? '▴' : '▾'}
          </AppText>
        </Pressable>
        {open ? (
          <View style={styles.foldBody}>
            <RfqTermsBreakdown version={version} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

function EventBody({
  event,
  rfq,
  onOpenOrder,
}: {
  event: ThreadEvent;
  rfq: SellerRfq;
  onOpenOrder: (orderId: string) => void;
}) {
  if (event.kind === 'REQUESTED') return <RequestBody rfq={rfq} />;

  if (TERMS_EVENTS.includes(event.kind) && event.version) {
    return <TermsEvent event={event} version={event.version} />;
  }

  if (event.kind === 'ORDER_CREATED' && event.orderId) {
    const orderId = event.orderId;
    return (
      <Pressable
        onPress={() => onOpenOrder(orderId)}
        accessibilityRole="link"
        accessibilityLabel={`Open order ${event.orderNumber ?? ''}`}
        hitSlop={8}
        style={{ marginTop: spacing.xs }}
        testID="rfq-event-order"
      >
        <AppText variant="small" color={colors.inkSoft}>
          The agreed terms became order{' '}
          <AppText variant="smallStrong" color={colors.primary}>
            {event.orderNumber}
          </AppText>
          .
        </AppText>
      </Pressable>
    );
  }

  if (event.text) {
    return (
      <View style={{ marginTop: spacing.sm }}>
        <Quote>{event.text}</Quote>
      </View>
    );
  }
  return null;
}

/**
 * THE NEGOTIATION, AS A CONVERSATION.
 *
 * Every move in order: the request, each question and answer, every set of
 * terms either side put forward, and how it ended. Each is marked with who made
 * it, in words and with a marker of its own, so the two voices read apart
 * without relying on colour; the supplier's own moves sit on a tinted card.
 */
export function RfqTimeline({
  events,
  rfq,
  onOpenOrder,
}: {
  events: ThreadEvent[];
  rfq: SellerRfq;
  onOpenOrder: (orderId: string) => void;
}) {
  return (
    <View style={{ gap: spacing.md }} testID="rfq-timeline">
      <AppText variant="heading" accessibilityRole="header">
        Negotiation
      </AppText>
      {events.map((event) => {
        const mine = event.actor === 'SUPPLIER';
        const system = event.actor === 'SYSTEM';
        return (
          <Row key={event.id} align="flex-start" gap={spacing.sm}>
            <Marker actor={event.actor} />
            <View
              style={[
                styles.event,
                mine && { backgroundColor: colors.brandSurface, borderColor: colors.brandBorder },
                system && { borderStyle: 'dashed', borderColor: colors.borderStrong },
              ]}
            >
              <AppText variant="smallStrong">{eventTitle(event)}</AppText>
              <AppText variant="caption" color={colors.muted}>
                <AppText variant="caption" color={colors.inkSoft}>
                  {actorLabel(event.actor)}
                </AppText>{' '}
                · {dateTime(event.at)}
              </AppText>
              <EventBody event={event} rfq={rfq} onOpenOrder={onOpenOrder} />
            </View>
          </Row>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  figures: { fontVariant: ['tabular-nums'] },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  ring: { borderWidth: 2, borderColor: colors.inkSoft, backgroundColor: 'transparent' },
  banner: {
    gap: spacing.xs,
    padding: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  thumb: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  rule: { height: 1, backgroundColor: colors.border },
  facts: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  fact: {
    width: '50%',
    flexGrow: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderColor: colors.border,
    gap: 2,
  },
  quote: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  marker: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  event: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  fold: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  foldHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  foldBody: {
    borderTopWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
  },
});
