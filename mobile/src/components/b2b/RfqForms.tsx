import React, { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { Alert, AppText, Badge, Button, Card, Input, Loading, Row, colors, spacing } from '../../ui';
import type { ApiError } from '../../api/client';
import { useAddresses } from '../../features/commerce/useCommerce';
import { formatMoney } from '../../lib/money';
import { fromMinor, parsePrice, parseQuantity, unitWord } from '../../features/b2b/display';
import type { CounterInput } from '../../features/b2b/useB2B';
import type { QuotationVersion } from '../../features/b2b/types';
import { FormScreen, LoadError, Overline, fieldError } from './bits';
import { CurrentTerms } from './QuotationTerms';
import { ContactDetailsNotice, CONTACT_DETAILS_CODE } from './ContactDetailsNotice';

/**
 * The forms of the procurement conversation — the phone's `RfqDialogs.jsx`.
 *
 * On the website these are dialogs; here each takes the screen (`FormScreen`),
 * because each has something to type into or to read carefully before a
 * commitment.
 *
 * VALIDATION IS HERE AND ON THE SERVER. These check what they can before a
 * request is sent — a whole number of units, a price above zero — so the
 * person is told at the field. The server checks all of it again and is the
 * authority: nothing here decides whether a counter-offer is allowed.
 *
 * NO MONEY IS COMPUTED. A price is converted once, rupees to paise, at the
 * boundary; totals come back from the server.
 */

/**
 * THE COUNTER-OFFER.
 *
 * The current terms sit above the form, so the buyer never has to remember
 * them. Each line takes a quantity and a unit price, pre-filled from what is on
 * the table: a counter is usually "the same order at a different price", and
 * retyping what they already agree with is how mistakes get in.
 */
export function CounterOfferForm({
  current,
  onSubmit,
  onCancel,
  isPending,
  error,
}: {
  current: QuotationVersion;
  onSubmit: (payload: Omit<CounterInput, 'quotationId'>) => void;
  onCancel: () => void;
  isPending: boolean;
  error: ApiError | null;
}) {
  const [values, setValues] = useState<Record<string, { quantity?: string; unitPrice?: string }>>({});
  const [message, setMessage] = useState('');
  const [touched, setTouched] = useState(false);

  const valueOf = (lineId: string, key: 'quantity' | 'unitPrice', fallback: string) =>
    values[lineId]?.[key] ?? fallback;
  const set = (lineId: string, key: 'quantity' | 'unitPrice', value: string) =>
    setValues((all) => ({ ...all, [lineId]: { ...all[lineId], [key]: value } }));

  const lines = current.lines.map((line) => {
    const quantityText = valueOf(line.id, 'quantity', String(line.quantity));
    const priceText = valueOf(line.id, 'unitPrice', fromMinor(line.unitPrice));
    return {
      line,
      quantityText,
      priceText,
      quantity: parseQuantity(quantityText),
      unitPrice: parsePrice(priceText),
    };
  });
  const valid = lines.every((entry) => entry.quantity != null && entry.unitPrice != null);

  const submit = () => {
    setTouched(true);
    if (!valid) return;
    onSubmit({
      lines: lines.map(({ line, quantity, unitPrice }) => ({
        productId: line.productId,
        ...(line.rfqLine ? { rfqLine: line.rfqLine } : {}),
        quantity: quantity as number,
        unitPrice: unitPrice as number,
      })),
      ...(message.trim() ? { message: message.trim() } : {}),
    });
  };

  return (
    <FormScreen title="Counter offer" testID="counter-offer-form">
      {error && !error.fieldErrors?.length ? <Alert tone="danger">{error.message}</Alert> : null}
      {error?.fieldErrors?.length ? (
        <Alert tone="danger" title={error.message}>
          {error.fieldErrors.map((entry) => entry.message).join(' ')}
        </Alert>
      ) : null}

      <CurrentTerms version={current} title="Current" />

      <Card>
        <Overline>New offer</Overline>
        <View style={{ marginTop: spacing.sm }}>
          {lines.map(({ line, quantityText, priceText, quantity, unitPrice }) => (
            <View key={line.id}>
              {current.lines.length > 1 ? (
                <AppText variant="smallStrong" style={{ marginBottom: spacing.xs }}>
                  {line.name ?? 'Product'}
                </AppText>
              ) : null}
              <Input
                label="Quantity"
                keyboardType="number-pad"
                value={quantityText}
                onChangeText={(value) => set(line.id, 'quantity', value)}
                error={touched && quantity == null ? 'Enter a whole number of units.' : undefined}
                hint={unitWord(line.unit, 2)}
                testID={`counter-quantity-${line.id}`}
              />
              <Input
                label="Proposed unit price (₹)"
                keyboardType="decimal-pad"
                value={priceText}
                onChangeText={(value) => set(line.id, 'unitPrice', value)}
                error={touched && unitPrice == null ? 'Enter a price above zero.' : undefined}
                hint={`Now ${formatMoney(line.unitPrice)}`}
                testID={`counter-price-${line.id}`}
              />
            </View>
          ))}

          <ContactDetailsNotice testID="counter-contact-warning" />
          <Input
            label="Message"
            value={message}
            onChangeText={setMessage}
            placeholder="Can you offer a better price for this quantity?"
            hint="Optional. Explaining your offer usually helps."
            multiline
            maxLength={2000}
            error={fieldError(error, 'message')}
            testID="counter-message"
          />
        </View>

        <AppText variant="caption" color={colors.muted}>
          The supplier can accept your offer, counter it, or decline. Tax and totals are worked out by the
          marketplace from the product’s tax rate.
        </AppText>

        <View style={{ gap: spacing.sm, marginTop: spacing.md }}>
          <Button
            title="Send counter offer"
            onPress={submit}
            loading={isPending}
            disabled={isPending}
            testID="counter-submit"
          />
          <Button title="Cancel" variant="ghost" onPress={onCancel} disabled={isPending} testID="counter-cancel" />
        </View>
      </Card>
    </FormScreen>
  );
}

/**
 * Accepting creates an order, so it needs a delivery address and says plainly
 * what it will do. The server is idempotent behind the button anyway, and
 * reports `alreadyAccepted` rather than erroring.
 *
 * The address is DERIVED, with an explicit choice layered on top: the default
 * (or the first) until the buyer picks another, so it is never briefly absent.
 */
export function AcceptQuoteForm({
  version,
  onAccept,
  onCancel,
  isPending,
  error,
}: {
  version: QuotationVersion;
  onAccept: (shippingAddressId: string) => void;
  onCancel: () => void;
  isPending: boolean;
  error: ApiError | null;
}) {
  const router = useRouter();
  const addresses = useAddresses();
  const [chosen, setChosen] = useState<string | null>(null);

  const list = addresses.data?.addresses ?? [];
  const selected = chosen ?? list.find((address) => address.isDefault)?.id ?? list[0]?.id ?? '';

  return (
    <FormScreen title="Accept this quote?" testID="accept-quote-form">
      {error ? <Alert tone="danger">{error.message}</Alert> : null}

      <CurrentTerms version={version} title="You are accepting" />

      <AppText variant="small" color={colors.inkSoft}>
        Accepting creates your order at these terms, reserves the stock and closes the request. The agreed
        prices are fixed from then on.
      </AppText>

      {addresses.isPending ? (
        <Loading label="Loading your addresses…" />
      ) : addresses.isError ? (
        <LoadError
          title="Could not load your addresses"
          error={addresses.error as ApiError}
          onRetry={() => void addresses.refetch()}
        />
      ) : list.length === 0 ? (
        <Alert tone="warning">
          <AppText variant="small" color={colors.inkSoft}>
            You need a delivery address before you can order.
          </AppText>
          <View style={{ marginTop: spacing.sm }}>
            <Button
              title="Add an address"
              variant="secondary"
              size="sm"
              fullWidth={false}
              onPress={() => router.push('/account/addresses')}
              testID="accept-add-address"
            />
          </View>
        </Alert>
      ) : (
        <View style={{ gap: spacing.sm }}>
          <AppText variant="smallStrong">Deliver to</AppText>
          {list.map((address) => {
            const isSelected = address.id === selected;
            return (
              <Card
                key={address.id}
                onPress={() => setChosen(address.id)}
                accessibilityLabel={`Deliver to ${address.recipientName}, ${address.line1}`}
                accessibilityState={{ selected: isSelected }}
                style={{
                  borderColor: isSelected ? colors.primary : colors.border,
                  borderWidth: isSelected ? 2 : 1,
                }}
                testID={`quotation-address-${address.id}`}
              >
                <Row justify="space-between">
                  <AppText variant="bodyStrong" style={{ flex: 1 }}>
                    {address.recipientName}
                  </AppText>
                  {address.isDefault ? <Badge label="Default" tone="info" /> : null}
                </Row>
                <AppText variant="caption" color={colors.muted}>
                  {[address.line1, address.line2, address.city, address.state, address.pincode]
                    .filter(Boolean)
                    .join(', ')}
                </AppText>
              </Card>
            );
          })}
        </View>
      )}

      <View style={{ gap: spacing.sm }}>
        <Button
          title="Accept and create order"
          onPress={() => onAccept(selected)}
          loading={isPending}
          // Disabled on the first tap: a second acceptance is not something to send.
          disabled={isPending || !selected}
          testID="accept-quotation-confirm"
          accessibilityHint="Creates a wholesale order at these terms"
        />
        <Button title="Cancel" variant="ghost" onPress={onCancel} disabled={isPending} testID="accept-cancel" />
      </View>
    </FormScreen>
  );
}

/** Reject, withdraw: a confirmation with an optional reason for the other side. */
export function ReasonForm({
  title,
  description,
  confirmLabel,
  reasonLabel = 'Reason (optional)',
  onConfirm,
  onCancel,
  isPending,
  error,
  testID,
  contactWarning = false,
}: {
  title: string;
  description?: string;
  confirmLabel: string;
  reasonLabel?: string;
  /** The buyer's reason reaches the supplier before any order: warn about contact details. */
  contactWarning?: boolean;
  onConfirm: (reason: string | undefined) => void;
  onCancel: () => void;
  isPending: boolean;
  error: ApiError | null;
  testID?: string;
}) {
  const [reason, setReason] = useState('');

  return (
    <FormScreen title={title} testID={testID}>
      {error && (!fieldError(error, 'reason') || error.code === CONTACT_DETAILS_CODE) ? (
        <Alert tone="danger">{error.message}</Alert>
      ) : null}
      <Card>
        {description ? (
          <AppText variant="small" color={colors.inkSoft} style={{ marginBottom: spacing.md }}>
            {description}
          </AppText>
        ) : null}
        {contactWarning ? <ContactDetailsNotice testID={testID ? `${testID}-contact-warning` : undefined} /> : null}
        <Input
          label={reasonLabel}
          value={reason}
          onChangeText={setReason}
          multiline
          maxLength={500}
          error={fieldError(error, 'reason')}
          testID={testID ? `${testID}-reason` : undefined}
        />
        <View style={{ gap: spacing.sm }}>
          <Button
            title={confirmLabel}
            variant="danger"
            onPress={() => onConfirm(reason.trim() || undefined)}
            loading={isPending}
            disabled={isPending}
            testID={testID ? `${testID}-confirm` : undefined}
          />
          <Button
            title="Cancel"
            variant="ghost"
            onPress={onCancel}
            disabled={isPending}
            testID={testID ? `${testID}-cancel` : undefined}
          />
        </View>
      </Card>
    </FormScreen>
  );
}
