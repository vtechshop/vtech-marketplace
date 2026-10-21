import React from 'react';
import { StyleSheet, View } from 'react-native';
import * as Linking from 'expo-linking';
import { AppText, Badge, Row, colors, radius, spacing } from '../../ui';
import { dateTime, orderTone, safeExternalUrl, statusLabel } from '../../features/b2b/display';
import type { B2BOrder, Shipment } from '../../features/b2b/types';
import { Field } from './bits';

/**
 * The order's own history — the phone's `FulfillmentTimeline`.
 *
 * Renders the history as it actually is rather than as a fixed set of
 * milestones with ticks. A designed stepper would have to decide in advance
 * which states exist, and would then quietly mislead on the orders that took an
 * unusual route — cancelled after payment, disputed in transit, refunded
 * without a return. The history is the record; this shows it.
 */
export function FulfillmentTimeline({ timeline }: { timeline: B2BOrder['timeline'] }) {
  if (!timeline?.length) return null;

  return (
    <View testID="order-timeline">
      {timeline.map((event, index) => (
        // The history is append-only and never reordered, so the index is stable here.
        <View key={`${event.status}-${index}`} style={[styles.event, index > 0 && styles.ruled]}>
          <Row justify="space-between" align="flex-start">
            <Badge label={statusLabel(event.status)} tone={orderTone(event.status)} />
            <AppText variant="caption" color={colors.muted} style={{ fontVariant: ['tabular-nums'] }}>
              {dateTime(event.at)}
            </AppText>
          </Row>
          {event.note ? (
            <AppText variant="small" color={colors.muted}>
              {event.note}
            </AppText>
          ) : null}
        </View>
      ))}
    </View>
  );
}

/**
 * One consignment.
 *
 * The carrier and tracking reference are shown exactly as the supplier typed
 * them, and the card says so: no logistics integration exists, so a reference
 * that looked live would be a promise the system cannot keep. `trackingUrl` is
 * a link the supplier supplied — opened in the browser, and only if it is http(s).
 */
export function ShipmentCard({ shipment }: { shipment: Shipment }) {
  const trackingUrl = safeExternalUrl(shipment.trackingUrl);

  return (
    <View style={styles.shipment} testID={`shipment-${shipment.id}`}>
      <Row justify="space-between" align="flex-start">
        <View style={{ flex: 1, paddingRight: spacing.sm }}>
          <AppText variant="smallStrong">{shipment.shipmentNumber}</AppText>
          <AppText variant="caption" color={colors.muted}>
            {shipment.lines.map((line) => `${line.name} × ${line.quantity}`).join(', ')}
          </AppText>
        </View>
        <Badge label={statusLabel(shipment.status)} tone={orderTone(shipment.status)} />
      </Row>

      <View style={{ gap: spacing.sm }}>
        <Field label="Carrier" value={shipment.carrier ?? '—'} />
        <Field label="Tracking reference" value={shipment.trackingReference ?? '—'} />
        <Field label="Dispatched" value={shipment.dispatchedAt ? dateTime(shipment.dispatchedAt) : '—'} />
        <Field label="Delivered" value={shipment.deliveredAt ? dateTime(shipment.deliveredAt) : '—'} />
      </View>

      {trackingUrl ? (
        <AppText
          variant="smallStrong"
          color={colors.primary}
          accessibilityRole="link"
          onPress={() => void Linking.openURL(trackingUrl)}
          testID={`shipment-tracking-${shipment.id}`}
        >
          Open the carrier’s tracking page
        </AppText>
      ) : null}

      {shipment.events.length > 0 ? (
        <View style={[styles.ruled, { paddingTop: spacing.sm, gap: spacing.xs }]}>
          {shipment.events.map((event) => (
            <View key={event.id}>
              <AppText variant="caption">
                {statusLabel(event.status)}
                {event.location ? ` · ${event.location}` : ''}
                {event.note ? ` — ${event.note}` : ''}
              </AppText>
              <AppText variant="caption" color={colors.muted} style={{ fontVariant: ['tabular-nums'] }}>
                {dateTime(event.at)}
              </AppText>
            </View>
          ))}
        </View>
      ) : null}

      <AppText variant="caption" color={colors.muted}>
        Tracking is entered by the supplier. This marketplace is not connected to the carrier’s systems.
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  event: { paddingVertical: spacing.sm, gap: spacing.xs },
  ruled: { borderTopWidth: 1, borderTopColor: colors.border },
  shipment: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.md,
  },
});
