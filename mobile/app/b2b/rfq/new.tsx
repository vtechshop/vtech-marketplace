import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCreateRfq, type CreateRfqInput } from '../../../src/features/b2b/useB2B';
import { B2B_PERMISSIONS, hasPermission, toMinor } from '../../../src/features/b2b/display';
import { useAuth } from '../../../src/auth/AuthProvider';
import { BecomeBusinessBuyer } from '../../../src/components/b2b/BecomeBusinessBuyer';
import { Overline, fieldError } from '../../../src/components/b2b/bits';
import { WholesaleProductPicker } from '../../../src/components/b2b/WholesaleProductPicker';
import { Alert, AppText, Button, Card, Divider, Input, colors, spacing, KeyboardScreen } from '../../../src/ui';
import { ContactDetailsNotice, ContactDetailsErrors } from '../../../src/components/b2b/ContactDetailsNotice';
import { LIMITS, checkCity, checkPincode, checkState } from '../../../src/lib/fieldRules';
import { validateForm } from '../../../src/lib/validateForm';

/**
 * ==========================================================================
 *  REQUEST A QUOTATION
 * ==========================================================================
 *
 * The phone's `/b2b/rfqs/new` — the same fields, sent in the same shape.
 *
 * THE SUPPLIER IS NEVER CHOSEN HERE. The form collects products — chosen from
 * the wholesale catalogue, never typed as ids — and quantities. The server
 * derives the supplier from the products, and refuses a request that spans two
 * of them. The picker narrows later lines to the supplier of the first, so that
 * refusal is not something a buyer has to run into.
 *
 * PRICES ARE ASPIRATIONS. `targetUnitPrice` is what the buyer hopes to pay. It
 * is converted to paise once, at this boundary, and nothing in the system
 * charges from it — it opens a negotiation. The form says so, because a field
 * that looks like a price and is not one will otherwise be read as one.
 *
 * MOQ IS NOT ENFORCED ON THIS FORM. Asking for less than a supplier's published
 * minimum is a legitimate opening position. The server allows it here and
 * enforces MOQ at order conversion, on the quantity that was actually agreed.
 *
 * No attachment field: the website's form has none, and the request schema
 * (`createRfqSchema`) accepts none.
 */

interface Line {
  /** Stable across removals, so a line keeps its own inputs. */
  key: number;
  productId: string;
  sellerId: string | null;
  quantity: string;
  targetPrice: string;
  notes: string;
}

const QUANTITY = /^[1-9]\d{0,6}$/;

export default function CreateRfq() {
  const router = useRouter();
  const { user } = useAuth();
  // The product screen links here with the product, and the quantity if the buyer chose one.
  const params = useLocalSearchParams<{ productId?: string; quantity?: string }>();
  const createRfq = useCreateRfq();

  const [nextKey, setNextKey] = useState(1);
  const [lines, setLines] = useState<Line[]>(() => [
    {
      key: 0,
      productId: params.productId ?? '',
      sellerId: null,
      // Only a whole number above zero is carried over; anything else leaves the box empty.
      quantity: QUANTITY.test(params.quantity ?? '') ? (params.quantity as string) : '',
      targetPrice: '',
      notes: '',
    },
  ]);
  const [requirements, setRequirements] = useState('');
  const [delivery, setDelivery] = useState({ city: '', state: '', pincode: '' });
  // Delivery problems found before sending (src/lib/fieldRules.js), keyed like the server's.
  const [deliveryProblems, setDeliveryProblems] = useState<Record<string, string>>({});
  const [linesError, setLinesError] = useState<string | null>(null);

  const canTransact = hasPermission(user, B2B_PERMISSIONS.quoteRequest);

  const updateLine = (key: number, patch: Partial<Line>) =>
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));

  const addLine = () => {
    setLines((current) => [
      ...current,
      { key: nextKey, productId: '', sellerId: null, quantity: '', targetPrice: '', notes: '' },
    ]);
    setNextKey((key) => key + 1);
  };

  const removeLine = (key: number) =>
    setLines((current) => (current.length === 1 ? current : current.filter((line) => line.key !== key)));

  /** The supplier of any OTHER line that already has a product. */
  const supplierFor = (key: number) =>
    lines.find((line) => line.key !== key && line.productId && line.sellerId)?.sellerId ?? null;

  /**
   * What the buyer can be told at the field, before anything is sent. The
   * server validates all of it again (`createRfqSchema`) and is the authority.
   */
  const problems = lines.map((line) => {
    const target = line.targetPrice.trim() === '' ? null : toMinor(line.targetPrice);
    return {
      quantity:
        line.productId && line.quantity.trim() !== '' && !QUANTITY.test(line.quantity.trim())
          ? 'Enter a whole number of units.'
          : undefined,
      targetPrice:
        line.targetPrice.trim() !== '' && (target == null || target < 0)
          ? 'Enter an amount in rupees, such as 90.00.'
          : undefined,
    };
  });
  const invalid = problems.some((problem) => problem.quantity || problem.targetPrice);

  const submit = () => {
    if (createRfq.isPending) return;
    setLinesError(null);
    if (invalid) return;

    // Delivery details are optional; whatever is typed must be valid.
    const optional = { required: false };
    const deliveryCheck = validateForm({
      'delivery.city': checkCity(delivery.city, { label: 'Delivery city', ...optional }),
      'delivery.state': checkState(delivery.state, optional),
      'delivery.pincode': checkPincode(delivery.pincode, optional),
    });
    setDeliveryProblems(deliveryCheck.errors);
    if (!deliveryCheck.ok) return;

    // The index a sent line has in the payload — which is how the server names it in an error.
    const sent = lines.filter((line) => line.productId.trim() && line.quantity.trim());

    const payload: CreateRfqInput = {
      lines: sent.map((line) => {
        const target = toMinor(line.targetPrice);
        return {
          productId: line.productId.trim(),
          quantity: Number(line.quantity.trim()),
          // Converted to paise ONCE, here. Omitted entirely when blank — an
          // empty target is "no opinion", not "zero".
          ...(target !== null ? { targetUnitPrice: target } : {}),
          ...(line.notes.trim() ? { notes: line.notes.trim() } : {}),
        };
      }),
      ...(requirements.trim() ? { requirements: requirements.trim() } : {}),
      delivery: Object.fromEntries(
        Object.entries(deliveryCheck.values)
          .filter(([, value]) => value)
          .map(([key, value]) => [key.replace('delivery.', ''), value]),
      ),
      submit: true,
    };

    if (payload.lines.length === 0) {
      setLinesError('Choose at least one product and enter a quantity');
      return;
    }

    createRfq.mutate(payload, {
      onSuccess: (result) => router.replace(`/b2b/rfq/${result.rfq.id}`),
    });
  };

  if (!canTransact) {
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        <Stack.Screen options={{ title: 'Request a quotation' }} />
        <Alert tone="info" title="You need a business buyer account">
          You can browse the wholesale catalogue with this account, but requesting quotes and negotiating
          with suppliers are business buyer features.
        </Alert>
        <BecomeBusinessBuyer />
      </ScrollView>
    );
  }

  const error = createRfq.error;
  // Lines are sent in order, skipping the empty ones; an error names a sent line by its index.
  const sentKeys = lines.filter((line) => line.productId.trim() && line.quantity.trim()).map((line) => line.key);
  const lineError = (key: number, field: string) => {
    const index = sentKeys.indexOf(key);
    return index < 0 ? undefined : fieldError(error, `lines.${index}.${field}`);
  };

  return (
    <KeyboardScreen
      style={{ flex: 1, backgroundColor: colors.background }}
    >
      <Stack.Screen options={{ title: 'Request a quotation' }} />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
        keyboardShouldPersistTaps="handled"
        testID="create-rfq"
      >
        <View style={{ gap: spacing.sm }}>
          <AppText variant="small" color={colors.muted}>
            Your request goes to one supplier. Send a separate request for each supplier you want to hear
            from — they negotiate independently and never see each other.
          </AppText>
          <Button
            title="Browse the wholesale catalogue"
            variant="ghost"
            size="sm"
            fullWidth={false}
            onPress={() => router.push('/b2b/products' as never)}
            testID="rfq-browse-catalogue"
          />
        </View>

        {error ? (
          <Alert tone="danger" testID="create-rfq-error">
            {error.message}
          </Alert>
        ) : null}
        {error ? <ContactDetailsErrors error={error} /> : null}

        <Card>
          <AppText variant="heading" accessibilityRole="header">
            What you need
          </AppText>
          <AppText variant="caption" color={colors.muted}>
            Choose products from the wholesale catalogue, and the quantity you want.
          </AppText>
          <View style={{ marginTop: spacing.sm }}>
            <ContactDetailsNotice testID="rfq-lines-contact-warning" />
          </View>

          {linesError || fieldError(error, 'lines') ? (
            <View style={{ marginTop: spacing.md }}>
              <Alert tone="danger">{linesError ?? fieldError(error, 'lines')}</Alert>
            </View>
          ) : null}

          {lines.map((line, index) => (
            <View key={line.key} testID={`rfq-line-${index}`}>
              <Divider />
              <View style={{ gap: spacing.sm }}>
                <Overline>Item {index + 1}</Overline>

                <WholesaleProductPicker
                  value={line.productId}
                  sellerId={supplierFor(line.key)}
                  onSelect={(productId, product) =>
                    updateLine(line.key, { productId: productId ?? '', sellerId: product?.seller ?? null })
                  }
                  onResolved={(product) => updateLine(line.key, { sellerId: product.seller })}
                  testID={`rfq-line-${index}-product`}
                />
                {lineError(line.key, 'productId') ? (
                  <AppText variant="caption" color={colors.danger}>
                    {lineError(line.key, 'productId')}
                  </AppText>
                ) : null}

                <View>
                  <Input
                    label="Quantity"
                    keyboardType="number-pad"
                    value={line.quantity}
                    onChangeText={(quantity) => updateLine(line.key, { quantity })}
                    maxLength={7}
                    error={problems[index].quantity ?? lineError(line.key, 'quantity')}
                    testID={`rfq-line-${index}-quantity`}
                  />
                  <Input
                    label="Target unit price"
                    keyboardType="decimal-pad"
                    placeholder="e.g. 90.00"
                    value={line.targetPrice}
                    onChangeText={(targetPrice) => updateLine(line.key, { targetPrice })}
                    hint="Optional. What you hope to pay — it opens the negotiation, it is not a price."
                    error={problems[index].targetPrice ?? lineError(line.key, 'targetUnitPrice')}
                    testID={`rfq-line-${index}-target`}
                  />
                  <Input
                    label="Notes for this item"
                    value={line.notes}
                    onChangeText={(notes) => updateLine(line.key, { notes })}
                    maxLength={1000}
                    error={lineError(line.key, 'notes')}
                    testID={`rfq-line-${index}-notes`}
                  />
                </View>

                {lines.length > 1 ? (
                  <Button
                    title="Remove item"
                    variant="ghost"
                    size="sm"
                    fullWidth={false}
                    onPress={() => removeLine(line.key)}
                    testID={`rfq-line-${index}-remove`}
                  />
                ) : null}
              </View>
            </View>
          ))}

          <Divider />
          {/* The server takes fifty lines at most. */}
          <Button
            title="Add another item"
            variant="secondary"
            size="sm"
            onPress={addLine}
            disabled={lines.length >= 50}
            testID="rfq-add-line"
          />
        </Card>

        <Card>
          <AppText variant="heading" accessibilityRole="header">
            Requirements and delivery
          </AppText>
          <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.md }}>
            Optional, but suppliers quote better with it.
          </AppText>
          <ContactDetailsNotice testID="rfq-contact-warning" />

          <Input
            label="Requirements"
            value={requirements}
            onChangeText={setRequirements}
            hint="Specification, certification, sampling, packaging."
            multiline
            maxLength={4000}
            error={fieldError(error, 'requirements')}
            testID="rfq-requirements"
          />
          <Input
            label="Delivery city"
            value={delivery.city}
            onChangeText={(city) => setDelivery({ ...delivery, city })}
            textContentType="addressCity"
            maxLength={LIMITS.city.max}
            error={deliveryProblems['delivery.city'] ?? fieldError(error, 'delivery.city')}
            testID="rfq-delivery-city"
          />
          <Input
            label="State"
            value={delivery.state}
            onChangeText={(state) => setDelivery({ ...delivery, state })}
            textContentType="addressState"
            maxLength={LIMITS.state.max}
            error={deliveryProblems['delivery.state'] ?? fieldError(error, 'delivery.state')}
            testID="rfq-delivery-state"
          />
          <Input
            label="PIN code"
            value={delivery.pincode}
            onChangeText={(pincode) => setDelivery({ ...delivery, pincode })}
            keyboardType="number-pad"
            textContentType="postalCode"
            maxLength={6}
            error={deliveryProblems['delivery.pincode'] ?? fieldError(error, 'delivery.pincode')}
            testID="rfq-delivery-pincode"
          />

          <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
            {/* Disabled while in flight: the plain double-tap guard. */}
            <Button
              title="Send request"
              onPress={submit}
              loading={createRfq.isPending}
              disabled={createRfq.isPending || invalid}
              testID="rfq-submit"
            />
            <Button
              title="Cancel"
              variant="ghost"
              onPress={() => router.back()}
              disabled={createRfq.isPending}
              testID="rfq-cancel"
            />
          </View>
        </Card>
      </ScrollView>
    </KeyboardScreen>
  );
}
