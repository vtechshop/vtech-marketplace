import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AppText, Badge, Card, Row, colors, spacing, radius, touchTarget } from '../../ui';
import {
  formatDayTime,
  orderStatusLabel,
  orderStatusTone,
  trackingSteps,
  type StatusTone,
  type TrackingStep,
} from '../../features/orders/orderDisplay';
import type { OrderDTO } from '../../api/types';

/**
 * Where an order is — `client/src/features/orders/OrderTracking.jsx`.
 *
 * A picture of the order's existing status and history. It changes nothing and
 * asks for nothing: every label is the application's own status label, every
 * time is a time the order's history recorded, and every note is the note
 * recorded with it (the seller's dispatch note names the carrier, for
 * instance). Where the history has nothing, nothing is shown.
 *
 * THREE STATES, NOT THREE COLOURS
 * -------------------------------
 * Done is a filled circle with a tick; now is a ringed circle and the word
 * "Current"; not yet is a dashed, hollow circle. Colour follows those shapes
 * rather than carrying the meaning alone, and each step also says its state to
 * a screen reader.
 */

const MARKER = 28;

const STATE_TEXT: Record<TrackingStep['state'], string> = {
  complete: 'completed',
  current: 'current status',
  upcoming: 'not reached yet',
};

const TONE_COLOR: Record<StatusTone, string> = {
  success: colors.success,
  warning: colors.warning,
  danger: colors.danger,
  brand: colors.primaryDeep,
  info: colors.info,
  neutral: colors.muted,
};

/** The circle for one step. */
function Marker({ step }: { step: TrackingStep }) {
  const tone = orderStatusTone(step.status);

  if (step.state === 'complete') {
    return (
      <View style={[styles.marker, { backgroundColor: colors.primary, borderColor: colors.primary }]}>
        <AppText variant="smallStrong" color={colors.onPrimary}>
          ✓
        </AppText>
      </View>
    );
  }

  if (step.state === 'current') {
    // Where the order is now. A finished order is ticked; a cancelled or
    // refunded one crossed; one waiting on a refund, return or dispute marked.
    if (tone === 'success') {
      return (
        <View style={[styles.marker, { backgroundColor: colors.success, borderColor: colors.success }]}>
          <AppText variant="smallStrong" color={colors.onPrimary}>
            ✓
          </AppText>
        </View>
      );
    }
    if (step.offTrack) {
      const fill = tone === 'danger' ? colors.danger : colors.warning;
      return (
        <View style={[styles.marker, { backgroundColor: fill, borderColor: fill }]}>
          <AppText variant="smallStrong" color={colors.onPrimary}>
            {['CANCELLED', 'REFUNDED'].includes(step.status) ? '✕' : '!'}
          </AppText>
        </View>
      );
    }
    return (
      <View style={[styles.marker, { borderColor: colors.primary, backgroundColor: colors.surface }]}>
        <View style={styles.dot} />
      </View>
    );
  }

  return (
    <View
      style={[
        styles.marker,
        { borderColor: colors.borderStrong, borderStyle: 'dashed', backgroundColor: colors.surface },
      ]}
    />
  );
}

export function OrderTracking({ order }: { order: Pick<OrderDTO, 'status' | 'timeline'> }) {
  const steps = trackingSteps(order);
  const history = order.timeline ?? [];
  const [open, setOpen] = useState(false);

  return (
    <Card testID="order-tracking">
      <AppText variant="heading" accessibilityRole="header">
        Order Tracking
      </AppText>
      <AppText variant="small" color={colors.muted}>
        Each stage this order has reached, as recorded on the order.
      </AppText>

      <Row gap={spacing.md} style={{ marginTop: spacing.md, flexWrap: 'wrap' }}>
        <AppText variant="smallStrong" color={colors.muted}>
          Current Status
        </AppText>
        <Badge label={order.status} tone={orderStatusTone(order.status)} testID="order-current-status" />
      </Row>

      <View style={{ marginTop: spacing.lg }} accessibilityLabel="Order progress">
        {steps.map((step, index) => {
          const last = index === steps.length - 1;
          // The connector leaving this step is solid when the order has already
          // travelled it, dashed when it has not.
          const travelled = step.state === 'complete' && steps[index + 1]?.state !== 'upcoming';
          const when = formatDayTime(step.at);

          return (
            <View
              key={step.status}
              style={styles.step}
              accessible
              accessibilityLabel={`${orderStatusLabel(step.status)} — ${STATE_TEXT[step.state]}${when ? `, ${when}` : ''}${step.note ? `. ${step.note}` : ''}`}
              testID={`tracking-step-${step.status}`}
            >
              <View style={styles.rail}>
                <Marker step={step} />
                {!last ? (
                  <View
                    style={[
                      styles.connector,
                      // A one-sided dashed border does not draw on every Android, so
                      // the road ahead is a paler line instead; the markers carry the state.
                      { backgroundColor: travelled ? colors.primary : colors.border },
                    ]}
                  />
                ) : null}
              </View>

              <View style={[styles.stepBody, !last && { paddingBottom: spacing.lg }]}>
                <AppText
                  variant={step.state === 'upcoming' ? 'small' : 'smallStrong'}
                  color={step.state === 'upcoming' ? colors.muted : colors.ink}
                >
                  {orderStatusLabel(step.status)}
                </AppText>
                {step.state === 'current' ? (
                  <AppText
                    variant="overline"
                    color={TONE_COLOR[orderStatusTone(step.status)]}
                    style={{ textTransform: 'uppercase' }}
                  >
                    Current
                  </AppText>
                ) : null}
                {when ? (
                  <AppText variant="caption" color={colors.muted}>
                    {when}
                  </AppText>
                ) : null}
                {step.note ? (
                  <AppText variant="caption" color={colors.muted}>
                    {step.note}
                  </AppText>
                ) : null}
              </View>
            </View>
          );
        })}
      </View>

      {history.length > 0 ? (
        <View style={styles.history}>
          <Pressable
            onPress={() => setOpen((value) => !value)}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={`Full status history, ${history.length} ${history.length === 1 ? 'update' : 'updates'}`}
            style={styles.historyToggle}
            testID="order-history-toggle"
          >
            <AppText variant="smallStrong" style={{ flex: 1 }}>
              Full status history{' '}
              <AppText variant="small" color={colors.muted}>
                ({history.length} {history.length === 1 ? 'update' : 'updates'})
              </AppText>
            </AppText>
            <AppText variant="body" color={colors.muted}>
              {open ? '▴' : '▾'}
            </AppText>
          </Pressable>

          {/* Every entry on the order, including repeats and branches. */}
          {open ? (
            <View style={styles.historyList} testID="order-history">
              {history.map((event, index) => (
                <Row key={`${event.status}-${index}`} gap={spacing.md} align="flex-start">
                  <View style={styles.bullet} />
                  <View style={{ flex: 1 }}>
                    <AppText variant="smallStrong">{orderStatusLabel(event.status)}</AppText>
                    <AppText variant="caption" color={colors.muted}>
                      {formatDayTime(event.at)}
                      {event.note ? ` · ${event.note}` : ''}
                    </AppText>
                  </View>
                </Row>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  step: { flexDirection: 'row', gap: spacing.md },
  rail: { alignItems: 'center', width: MARKER },
  marker: {
    width: MARKER,
    height: MARKER,
    borderRadius: MARKER / 2,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary },
  connector: { flex: 1, minHeight: spacing.md, width: 2, marginVertical: 2 },
  stepBody: { flex: 1, minWidth: 0, paddingTop: 3, gap: 1 },
  history: {
    marginTop: spacing.lg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceMuted,
  },
  historyToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: touchTarget,
    paddingHorizontal: spacing.lg,
  },
  historyList: {
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  bullet: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary, marginTop: 6 },
});

export default OrderTracking;
