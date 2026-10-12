import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { AppText, Row, colors, radius, spacing } from '../../ui';
import { formatMoney } from '../../lib/money';
import {
  TERMS_EVENTS,
  actorLabel,
  dateTime,
  eventTitle,
  shortDate,
  unitWord,
} from '../../features/b2b/display';
import type { QuotationVersion, Rfq, ThreadEvent } from '../../features/b2b/types';
import { Quote } from './bits';
import { TermsBreakdown } from './QuotationTerms';

/**
 * THE NEGOTIATION, AS A CONVERSATION — the phone's `RfqTimeline`.
 *
 * Every move in order: the request, each question and answer, every set of
 * terms either side put forward, and how it ended. It is built by the server
 * from the records themselves, so it is the history rather than a log that
 * could drift from it — and nothing in it can be edited.
 *
 * Each move is marked with who made it, in words ("You", "Supplier",
 * "Marketplace") and with a marker of its own, so the two voices read apart at
 * a glance without relying on colour. The buyer's own moves sit on a tinted card.
 *
 * `renderAfter(event)` lets the screen put an action under one event — the
 * answer box under an open question.
 */
export function RfqTimeline({
  events,
  rfq,
  renderAfter,
}: {
  events: ThreadEvent[];
  rfq: Rfq;
  renderAfter?: (event: ThreadEvent) => React.ReactNode;
}) {
  return (
    <View style={{ gap: spacing.md }} testID="rfq-timeline">
      <AppText variant="heading" accessibilityRole="header">
        Negotiation
      </AppText>
      {events.map((event) => {
        const mine = event.actor === 'BUYER';
        const system = event.actor === 'SYSTEM';
        return (
          <Row key={event.id} align="flex-start" gap={spacing.sm}>
            <Marker actor={event.actor} />
            <View
              style={[
                styles.event,
                mine && { borderColor: colors.brandBorder, backgroundColor: colors.brandSurface },
                system && { borderStyle: 'dashed', borderColor: colors.borderStrong },
              ]}
            >
              <AppText variant="smallStrong">{eventTitle(event)}</AppText>
              <AppText variant="caption" color={colors.muted}>
                <AppText variant="caption" color={colors.inkSoft} style={{ fontWeight: '600' }}>
                  {actorLabel(event.actor)}
                </AppText>
                {' · '}
                {dateTime(event.at)}
              </AppText>
              <EventBody event={event} rfq={rfq} />
              {renderAfter?.(event)}
            </View>
          </Row>
        );
      })}
    </View>
  );
}

/** A round marker: an initial for each side, a dot for the marketplace. */
function Marker({ actor }: { actor: ThreadEvent['actor'] }) {
  const initial = actor === 'BUYER' ? 'B' : actor === 'SUPPLIER' ? 'S' : '•';
  const system = actor === 'SYSTEM';
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.marker,
        actor === 'BUYER' && { backgroundColor: colors.primary },
        actor === 'SUPPLIER' && { backgroundColor: colors.trade },
        system && { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderStrong },
      ]}
    >
      <AppText variant="caption" color={system ? colors.muted : colors.onPrimary} style={{ fontWeight: '700' }}>
        {initial}
      </AppText>
    </View>
  );
}

function EventBody({ event, rfq }: { event: ThreadEvent; rfq: Rfq }) {
  const router = useRouter();

  if (event.kind === 'REQUESTED') return <RequestBody rfq={rfq} />;

  if (TERMS_EVENTS.includes(event.kind) && event.version) {
    return (
      <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
        {event.version.message ? <Quote>{event.version.message}</Quote> : null}
        {/* The first quotation starts folded, as on the website; every later round starts open. */}
        <TermsDisclosure version={event.version} initiallyOpen={event.kind !== 'QUOTE'} />
      </View>
    );
  }

  if (event.kind === 'ORDER_CREATED' && event.orderId) {
    return (
      <AppText variant="small" color={colors.inkSoft} style={{ marginTop: spacing.xs }}>
        The agreed terms became order{' '}
        <AppText
          variant="smallStrong"
          color={colors.primary}
          accessibilityRole="link"
          onPress={() => router.push(`/b2b/order/${event.orderId}`)}
          testID="timeline-order-link"
        >
          {event.orderNumber}
        </AppText>
        .
      </AppText>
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

/** One set of terms: its headline always, the full breakdown when opened. */
function TermsDisclosure({ version, initiallyOpen }: { version: QuotationVersion; initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const first = version.lines[0];

  return (
    <View style={styles.disclosure}>
      <Pressable
        onPress={() => setOpen((value) => !value)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`Version ${version.version} terms, ${formatMoney(version.totals.grandTotal)}`}
        style={styles.disclosureHead}
      >
        <AppText variant="small" style={{ flex: 1, fontVariant: ['tabular-nums'] }}>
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
        <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
          {formatMoney(version.totals.grandTotal)} {open ? '▴' : '▾'}
        </AppText>
      </Pressable>
      {open ? (
        <View style={styles.disclosureBody}>
          <TermsBreakdown version={version} />
        </View>
      ) : null}
    </View>
  );
}

/** What was asked for, as the buyer sent it. */
function RequestBody({ rfq }: { rfq: Rfq }) {
  const place = [rfq.delivery?.city, rfq.delivery?.state, rfq.delivery?.pincode].filter(Boolean).join(', ');
  const expectedBy = rfq.delivery?.expectedBy ? shortDate(rfq.delivery.expectedBy) : '';
  const words = [rfq.requirements, rfq.notes].filter(Boolean).join('\n\n');

  return (
    <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
      {rfq.lines.map((line) => (
        <View key={line.id}>
          <AppText variant="small">{line.name ?? 'Product'}</AppText>
          <AppText variant="caption" color={colors.inkSoft} style={{ fontVariant: ['tabular-nums'] }}>
            {line.quantity} {unitWord(line.moqUnit, line.quantity)}
            {line.targetUnitPrice != null ? ` · target ${formatMoney(line.targetUnitPrice)}` : ''}
          </AppText>
          {line.notes ? (
            <AppText variant="caption" color={colors.muted}>
              {line.notes}
            </AppText>
          ) : null}
        </View>
      ))}
      {words ? <Quote>{words}</Quote> : null}
      {place || expectedBy ? (
        <AppText variant="caption" color={colors.muted}>
          {place ? `Deliver to ${place}` : ''}
          {place && expectedBy ? ' · ' : ''}
          {expectedBy ? `needed by ${expectedBy}` : ''}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  marker: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.ink,
  },
  event: {
    flex: 1,
    minWidth: 0,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    gap: 2,
  },
  disclosure: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  disclosureHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  disclosureBody: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    padding: spacing.md,
  },
});

export default RfqTimeline;
