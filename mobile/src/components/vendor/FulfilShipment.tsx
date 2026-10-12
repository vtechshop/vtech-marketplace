import React, { useRef, useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';
import { Alert, AppText, Badge, Button, Card, Input, Row, colors, radius, spacing } from '../../ui';
import type { ApiError } from '../../api/client';
import {
  dateTime,
  errorLines,
  fieldError,
  newIdempotencyKey,
  safeExternalUrl,
} from '../../features/vendor/sellerFormat';
import {
  orderStatusTone,
  useCreateConsignment,
  type SellerShipment,
} from '../../features/vendor/sellerFulfilment';

/**
 * ==========================================================================
 *  CONSIGNMENTS — `features/b2b/FulfillmentTimeline.jsx` and the dialogs of
 *  `pages/vendor/VendorB2BOrderDetail.jsx`
 * ==========================================================================
 *
 * A consignment is created, then dispatched: creating it records what is going
 * and does not send it; "Mark dispatched" is what says it has left and moves
 * the order on.
 *
 * The carrier and tracking reference are shown exactly as the supplier typed
 * them, and the card says so: no logistics integration exists, so a reference
 * that looked live would be a promise the system cannot keep.
 */

/** The order's own history, as it actually is rather than as a fixed set of milestones. */
export function FulfilTimeline({ timeline }: { timeline: { status: string; at: string; note?: string | null }[] }) {
  if (timeline.length === 0) return null;

  return (
    <View testID="order-history">
      {timeline.map((event, index) => (
        <View
          // Append-only and never reordered, so the position is a stable key.
          key={`${event.status}-${index}`}
          style={[styles.historyRow, index === timeline.length - 1 && { borderBottomWidth: 0 }]}
        >
          <Row justify="space-between" align="flex-start">
            <Badge label={event.status} tone={orderStatusTone(event.status)} />
            <AppText variant="caption" color={colors.muted} style={styles.figures}>
              {dateTime(event.at)}
            </AppText>
          </Row>
          {event.note ? (
            <AppText variant="small" color={colors.muted} style={{ marginTop: spacing.xs }}>
              {event.note}
            </AppText>
          ) : null}
        </View>
      ))}
    </View>
  );
}

function Field({ label, value }: { label: string; value: string | null }) {
  return (
    <View style={{ width: '50%', paddingRight: spacing.sm, marginBottom: spacing.sm }}>
      <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
        {label}
      </AppText>
      <AppText variant="small">{value || '—'}</AppText>
    </View>
  );
}

/** One consignment: what is in it, who carries it, and where it has got to. */
export function FulfilShipmentCard({ shipment, children }: { shipment: SellerShipment; children?: React.ReactNode }) {
  const trackingUrl = safeExternalUrl(shipment.trackingUrl);

  return (
    <View style={styles.shipment} testID={`shipment-${shipment.id}`}>
      <Row justify="space-between" align="flex-start">
        <View style={{ flex: 1 }}>
          <AppText variant="bodyStrong">{shipment.shipmentNumber}</AppText>
          <AppText variant="caption" color={colors.muted}>
            {shipment.lines.map((line) => `${line.name} × ${line.quantity}`).join(', ')}
          </AppText>
        </View>
        <Badge label={shipment.status} tone={orderStatusTone(shipment.status)} />
      </Row>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: spacing.md }}>
        <Field label="Carrier" value={shipment.carrier} />
        <Field label="Tracking reference" value={shipment.trackingReference} />
        <Field label="Dispatched" value={shipment.dispatchedAt ? dateTime(shipment.dispatchedAt) : null} />
        <Field label="Delivered" value={shipment.deliveredAt ? dateTime(shipment.deliveredAt) : null} />
      </View>

      {trackingUrl ? (
        <Pressable
          onPress={() => void Linking.openURL(trackingUrl)}
          accessibilityRole="link"
          hitSlop={8}
          testID={`shipment-tracking-link-${shipment.id}`}
        >
          <AppText variant="smallStrong" color={colors.primary}>
            Open the carrier’s tracking page
          </AppText>
        </Pressable>
      ) : null}

      {shipment.events.length > 0 ? (
        <View style={styles.events}>
          {shipment.events.map((event) => (
            <Row key={event.id} justify="space-between" align="flex-start">
              <AppText variant="caption" style={{ flex: 1 }}>
                {event.status
                  .toLowerCase()
                  .split('_')
                  .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
                  .join(' ')}
                {event.location ? ` · ${event.location}` : ''}
                {event.note ? ` — ${event.note}` : ''}
              </AppText>
              <AppText variant="caption" color={colors.muted} style={styles.figures}>
                {dateTime(event.at)}
              </AppText>
            </Row>
          ))}
        </View>
      ) : null}

      <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
        Tracking is entered by the supplier. This marketplace is not connected to the carrier’s systems.
      </AppText>

      {children}
    </View>
  );
}

/**
 * Dispatch one consignment.
 *
 * The server refuses to dispatch without both a carrier and a tracking
 * reference — a "shipped" order the buyer cannot trace is worse than one still
 * marked ready — so the button waits for both, and the server checks again.
 */
export function FulfilDispatchForm({
  shipment,
  pending,
  disabled,
  onDispatch,
}: {
  shipment: SellerShipment;
  /** THIS consignment's dispatch is in flight. */
  pending: boolean;
  /** Something else on the order is in flight. */
  disabled: boolean;
  onDispatch: (input: { shipmentId: string; carrier: string; trackingReference: string }) => void;
}) {
  const [carrier, setCarrier] = useState(shipment.carrier ?? '');
  const [trackingReference, setTrackingReference] = useState(shipment.trackingReference ?? '');

  return (
    <View style={styles.dispatch}>
      <Input
        label="Carrier"
        value={carrier}
        onChangeText={setCarrier}
        maxLength={120}
        placeholder="Blue Dart, DTDC…"
        testID={`dispatch-carrier-${shipment.id}`}
      />
      <Input
        label="Tracking reference"
        value={trackingReference}
        onChangeText={setTrackingReference}
        maxLength={120}
        autoCapitalize="characters"
        autoCorrect={false}
        testID={`dispatch-tracking-${shipment.id}`}
      />
      <Button
        title="Mark dispatched"
        onPress={() =>
          onDispatch({
            shipmentId: shipment.id,
            carrier: carrier.trim(),
            trackingReference: trackingReference.trim(),
          })
        }
        loading={pending}
        disabled={disabled || !carrier.trim() || !trackingReference.trim()}
        accessibilityHint="Records that this consignment has left"
        testID={`dispatch-${shipment.id}`}
      />
    </View>
  );
}

/**
 * Create a consignment for everything not yet shipped.
 *
 * ONE IDEMPOTENCY KEY PER FORM. It is made the first time the form submits and
 * reused for every press after that, so a double tap — or a request that was
 * sent and whose answer was lost — resolves on the server to the consignment it
 * already created rather than a second dispatch notice in front of the buyer.
 * Made inside the mutation, every retry would get a new key and the guard
 * would do nothing. A new form is a new consignment and a new key.
 */
export function FulfilShipmentForm({
  orderId,
  pendingCount,
  onDone,
}: {
  orderId: string;
  /** Consignments already created on this order that have not been dispatched. */
  pendingCount: number;
  onDone: () => void;
}) {
  const createShipment = useCreateConsignment();
  const idempotencyKey = useRef<string | null>(null);

  const [carrier, setCarrier] = useState('');
  const [trackingReference, setTrackingReference] = useState('');
  const [packageCount, setPackageCount] = useState('');

  const error = createShipment.error as ApiError | null;
  const packages = packageCount.trim();
  const packagesProblem = packages !== '' && !/^[1-9]\d{0,4}$/.test(packages);

  const submit = () => {
    idempotencyKey.current ??= newIdempotencyKey('ship');

    createShipment.mutate(
      {
        orderId,
        idempotencyKey: idempotencyKey.current,
        ...(carrier.trim() ? { carrier: carrier.trim() } : {}),
        ...(trackingReference.trim() ? { trackingReference: trackingReference.trim() } : {}),
        ...(packages ? { packageCount: Number(packages) } : {}),
      },
      { onSuccess: onDone },
    );
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: 'Create a shipment' }} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }} keyboardShouldPersistTaps="handled">
        <Card>
          <AppText variant="small" color={colors.muted} style={{ marginBottom: spacing.md }}>
            This covers everything on the order that has not been shipped yet. Creating it does not dispatch
            it — you mark it dispatched once it leaves.
          </AppText>

          {pendingCount > 0 ? (
            <View style={{ marginBottom: spacing.md }}>
              <Alert tone="warning">
                {`${pendingCount} consignment${pendingCount === 1 ? '' : 's'} on this order ${
                  pendingCount === 1 ? 'has' : 'have'
                } not been dispatched yet.`}
              </Alert>
            </View>
          ) : null}

          <Input
            label="Carrier"
            value={carrier}
            onChangeText={setCarrier}
            maxLength={120}
            placeholder="Blue Dart, DTDC…"
            hint="Required before you can dispatch. You can add it later."
            error={fieldError(error, 'carrier')}
            testID="carrier"
          />
          <Input
            label="Tracking reference"
            value={trackingReference}
            onChangeText={setTrackingReference}
            maxLength={120}
            autoCapitalize="characters"
            autoCorrect={false}
            error={fieldError(error, 'trackingReference')}
            testID="tracking"
          />
          <Input
            label="Number of packages"
            value={packageCount}
            onChangeText={setPackageCount}
            keyboardType="number-pad"
            maxLength={5}
            error={fieldError(error, 'packageCount') ?? (packagesProblem ? 'Enter a whole number of packages.' : undefined)}
            testID="package-count"
          />
        </Card>

        {error ? (
          <Alert tone="danger" testID="shipment-error">
            {errorLines(error, ['carrier', 'trackingReference', 'packageCount']).join('\n')}
          </Alert>
        ) : null}

        <View style={{ gap: spacing.sm }}>
          <Button
            title="Create the shipment"
            onPress={submit}
            loading={createShipment.isPending}
            disabled={packagesProblem}
            testID="create-shipment"
          />
          <Button
            title="Cancel"
            variant="secondary"
            onPress={onDone}
            disabled={createShipment.isPending}
            testID="cancel-shipment"
          />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  figures: { fontVariant: ['tabular-nums'] },
  historyRow: {
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderColor: colors.border,
  },
  shipment: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
  },
  events: {
    gap: spacing.xs,
    marginTop: spacing.md,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderColor: colors.border,
  },
  dispatch: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
  },
});
