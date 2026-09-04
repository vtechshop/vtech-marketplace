import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import {
  useAcceptQuotation,
  useQuotation,
  useRejectQuotation,
} from '../../../src/features/b2b/useB2B';
import { useAddresses } from '../../../src/features/commerce/useCommerce';
import { formatMoney } from '../../../src/lib/money';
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
  colors,
  spacing,
} from '../../../src/ui';
import { ApiError } from '../../../src/api/client';

/**
 * ==========================================================================
 *  QUOTATION  (Phase P C3, P14, P16)
 * ==========================================================================
 *
 * ACCEPTING THIS CREATES AN ORDER AT THE QUOTED PRICE.
 *
 * That makes it the most consequential button in the buyer app, and three
 * things follow from it:
 *
 *   1. `canAccept` comes from the SERVER. Whether this version is still the
 *      current one, still inside its validity window, and still acceptable is
 *      a decision with a single owner. A client that compared version numbers
 *      could accept a superseded quotation — an order at a price nobody agreed.
 *
 *   2. The button DISABLES on the first tap and the mutation never retries. A
 *      retried acceptance is a second wholesale order: a second stock hold and
 *      a second thing to pay for. Phase O proved the server yields one order
 *      either way; this is the client not testing that in production.
 *
 *   3. The total shown is the SERVER's. Nothing on this screen multiplies a
 *      quantity by a unit price.
 */
export default function QuotationDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();

  const quotation = useQuotation(id);
  const addresses = useAddresses();
  const accept = useAcceptQuotation();
  const reject = useRejectQuotation();

  /**
   * The address is DERIVED, with an explicit choice layered on top.
   *
   * This used to be one state plus an effect that filled it in once the
   * addresses loaded. That paints the screen once with no address selected and
   * again with one, and for the moment in between a fast tap on "place order"
   * reads `null`. Deriving it during render means it is never briefly absent.
   */
  const [chosenAddressId, setChosenAddressId] = useState<string | null>(null);
  const addressList = addresses.data?.addresses ?? [];
  const defaultAddress = addressList.find((a) => a.isDefault) ?? addressList[0];
  const addressId = chosenAddressId ?? defaultAddress?.id ?? null;


  if (quotation.isPending) return <Loading label="Loading quotation…" />;

  if (quotation.isError) {
    const error = quotation.error as ApiError;
    return (
      <ErrorState
        title={error.status === 404 ? 'Quotation not found' : 'Could not load this quotation'}
        message={
          error.status === 404
            ? 'This quotation does not exist, or it was not sent to you.'
            : error.message
        }
        onRetry={error.isRetryable ? () => void quotation.refetch() : undefined}
      />
    );
  }

  const detail = quotation.data;
  if (!detail) return <ErrorState title="Quotation not found" />;

  const { quotation: item, versions, canAccept, canReject } = detail;
  const busy = accept.isPending || reject.isPending;
  const actionError = (accept.error ?? reject.error) as ApiError | null;

  return (
    <>
      <Stack.Screen options={{ title: item.quotationNumber }} />

      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        <Card>
          <Row justify="space-between">
            <AppText variant="heading">{item.quotationNumber}</AppText>
            <Badge
              label={item.status.replace(/_/g, ' ')}
              tone={item.status === 'ACCEPTED' ? 'success' : 'info'}
            />
          </Row>
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
            Version {item.version}
            {versions?.length ? ` of ${versions.length}` : ''} ·{' '}
            {new Date(item.createdAt).toLocaleDateString()}
          </AppText>
        </Card>

        <Card>
          <AppText variant="heading">Lines</AppText>
          <Divider />
          {item.lines.map((line, index) => (
            <Row
              key={`${line.product}-${index}`}
              justify="space-between"
              align="flex-start"
              style={{ marginBottom: spacing.sm }}
            >
              <View style={{ flex: 1, paddingRight: spacing.md }}>
                <AppText variant="body" numberOfLines={2}>
                  {line.name ?? line.product}
                </AppText>
                <AppText variant="caption" color={colors.muted}>
                  {line.quantity} × {formatMoney(line.unitPrice)}
                </AppText>
              </View>
            </Row>
          ))}

          <Divider />

          {/* The server's totals. Nothing multiplied here. */}
          <Row justify="space-between">
            <AppText variant="caption" color={colors.muted}>
              Subtotal
            </AppText>
            <AppText variant="caption">{formatMoney(item.totals?.subtotal)}</AppText>
          </Row>
          <Row justify="space-between">
            <AppText variant="caption" color={colors.muted}>
              Tax
            </AppText>
            <AppText variant="caption">{formatMoney(item.totals?.tax)}</AppText>
          </Row>
          <Row justify="space-between" style={{ marginTop: spacing.xs }}>
            <AppText variant="bodyStrong">Total</AppText>
            <AppText variant="bodyStrong" testID="quotation-total">
              {formatMoney(item.totals?.grandTotal)}
            </AppText>
          </Row>
        </Card>

        {item.terms ? (
          <Card>
            <AppText variant="heading">Terms</AppText>
            <Divider />
            {item.terms.deliveryDays != null ? (
              <Row justify="space-between">
                <AppText variant="caption" color={colors.muted}>
                  Delivery
                </AppText>
                <AppText variant="caption">{item.terms.deliveryDays} days</AppText>
              </Row>
            ) : null}
            {item.terms.paymentTerms ? (
              <Row justify="space-between">
                <AppText variant="caption" color={colors.muted}>
                  Payment
                </AppText>
                <AppText variant="caption">{item.terms.paymentTerms}</AppText>
              </Row>
            ) : null}
            {item.terms.validUntil ? (
              <Row justify="space-between">
                <AppText variant="caption" color={colors.muted}>
                  Valid until
                </AppText>
                <AppText variant="caption">
                  {new Date(item.terms.validUntil).toLocaleDateString()}
                </AppText>
              </Row>
            ) : null}
          </Card>
        ) : null}

        {actionError ? (
          <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
            {actionError.message}
          </AppText>
        ) : null}

        {/* Rendered because the SERVER said this version is acceptable. */}
        {canAccept ? (
          addressId ? (
            <>
              {/*
                Accepting creates a real wholesale order, so the buyer has to
                see where it is going and be able to change it. Defaulting
                silently is how a pallet reaches the wrong site.
              */}
              <Card>
                <AppText variant="heading">Deliver to</AppText>
                <Divider />
                {addressList.map((address) => {
                  const selected = address.id === addressId;
                  return (
                    <View key={address.id} style={{ marginBottom: spacing.sm }}>
                      <Card
                        onPress={() => setChosenAddressId(address.id)}
                        accessibilityLabel={`Deliver to ${address.recipientName}, ${address.line1}`}
                        accessibilityState={{ selected }}
                        style={{
                          borderColor: selected ? colors.primary : colors.border,
                          borderWidth: selected ? 2 : 1,
                        }}
                        testID={`quotation-address-${address.id}`}
                      >
                        <Row justify="space-between">
                          <AppText variant="bodyStrong">{address.recipientName}</AppText>
                          {address.isDefault ? <Badge label="Default" tone="info" /> : null}
                        </Row>
                        <AppText variant="caption" color={colors.muted}>
                          {address.line1}
                          {address.line2 ? `, ${address.line2}` : ''}, {address.city},{' '}
                          {address.state} {address.pincode}
                        </AppText>
                      </Card>
                    </View>
                  );
                })}
              </Card>

              <Button
                title="Accept and place order"
                onPress={() =>
                  accept.mutate(
                    { quotationId: item.id, shippingAddressId: addressId },
                    {
                      onSuccess: (result) => router.replace(`/order/${result.orderId}`),
                    },
                  )
                }
                loading={accept.isPending}
                disabled={busy}
                testID="accept-quotation"
                accessibilityHint="Creates a wholesale order at this price"
              />
            </>
          ) : (
            <EmptyState
              title="Add a delivery address"
              description="A wholesale order needs somewhere to be delivered."
              actionLabel="Add an address"
              onAction={() => router.push('/account/addresses')}
            />
          )
        ) : null}

        {canReject ? (
          <Button
            title="Decline"
            variant="secondary"
            onPress={() => reject.mutate({ quotationId: item.id })}
            loading={reject.isPending}
            disabled={busy}
            testID="reject-quotation"
          />
        ) : null}
      </ScrollView>
    </>
  );
}
