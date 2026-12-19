import React, { useRef, useState } from 'react';
import { ScrollView, View, type TextInput } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCreateRfq } from '../../../src/features/b2b/useB2B';
import { B2B_PERMISSIONS, hasPermission, unitLabel } from '../../../src/features/b2b/display';
import type { WholesaleProduct, WholesaleTerms } from '../../../src/features/b2b/types';
import type { ApiError } from '../../../src/api/client';
import { useAuth } from '../../../src/auth/AuthProvider';
import { BecomeBusinessBuyer } from '../../../src/components/b2b/BecomeBusinessBuyer';
import { Overline } from '../../../src/components/b2b/bits';
import { WholesaleProductPicker } from '../../../src/components/b2b/WholesaleProductPicker';
import { Alert, AppText, Button, Card, Divider, Input, Select, colors, spacing, KeyboardScreen } from '../../../src/ui';
import { ContactDetailsNotice, ContactDetailsErrors } from '../../../src/components/b2b/ContactDetailsNotice';
import { LIMITS, findCountry, regionsFor } from '../../../src/lib/fieldRules';
import {
  COUNTRY_NAMES,
  MAX_RFQ_LINES,
  QUANTITY_DIGITS,
  checkLineProduct,
  checkQuantity,
  checkTargetPrice,
  deliveryChecks,
  digitsOnly,
  emptyDelivery,
  emptyLine,
  firstInvalid,
  postalLength,
  quantityForProduct,
  recheck,
  reindexErrors,
  supplierOf,
  validateRfq,
  type RfqDelivery,
  type RfqErrors,
  type RfqLine,
} from '../../../src/features/b2b/rfqForm';

/**
 * ==========================================================================
 *  REQUEST A QUOTATION
 * ==========================================================================
 *
 * The phone's `/b2b/rfqs/new` — the same fields, the same rules
 * (`src/features/b2b/rfqForm.ts`, the website's `rfqForm.js`), sent in the same
 * shape.
 *
 * ONE SUPPLIER, NEVER CHOSEN HERE. The form collects products — chosen from the
 * wholesale catalogue, never typed as ids — and quantities. The server derives
 * the supplier from the products and refuses a request that spans two of them.
 * Once any item has a product, every search on the screen (a new item's, or
 * "Change product") is narrowed to that supplier, and the screen says a product
 * from another supplier needs a separate request.
 *
 * WHAT IS REQUIRED. Every item: a product and a whole quantity within the
 * listing's minimum (and maximum) order. Delivery: city, a state from the list,
 * a valid PIN code; the country is India, the only one offered. Target price,
 * item notes and requirements are optional. A field shows its own message in
 * red, the message goes as soon as the value is right, and Send takes the buyer
 * to the first problem. Nothing invalid is sent.
 *
 * PRICES ARE ASPIRATIONS. `targetUnitPrice` is what the buyer hopes to pay. It
 * is converted to paise once, at this boundary, and nothing in the system
 * charges from it — it opens a negotiation.
 *
 * No attachment field: the website's form has none, and the request schema
 * (`createRfqSchema`) accepts none.
 */

const QUANTITY = /^[1-9]\d{0,6}$/;

/** "Minimum order 50 pieces" (and the maximum, when the listing has one). */
function quantityHint(b2b: WholesaleTerms | null | undefined): string | undefined {
  if (b2b?.moq == null) return undefined;
  const max = b2b.maxOrderQuantity != null ? `, maximum ${b2b.maxOrderQuantity}` : '';
  return `Minimum order ${b2b.moq} ${unitLabel(b2b, b2b.moq)}${max}.`;
}

export default function CreateRfq() {
  const router = useRouter();
  const { user } = useAuth();
  // The product screen links here with the product, and the quantity if the buyer chose one.
  const params = useLocalSearchParams<{ productId?: string; quantity?: string }>();
  const createRfq = useCreateRfq();

  const nextKey = useRef(1);
  const [lines, setLines] = useState<RfqLine[]>(() => [
    emptyLine(0, {
      productId: params.productId ?? '',
      // Only a whole number above zero is carried over; anything else leaves the box empty.
      quantity: QUANTITY.test(params.quantity ?? '') ? (params.quantity as string) : '',
    }),
  ]);
  const [requirements, setRequirements] = useState('');
  const [delivery, setDelivery] = useState<RfqDelivery>(emptyDelivery);
  // Problems found here or by the server, keyed as the server names them.
  const [errors, setErrors] = useState<RfqErrors>({});

  // Where each field is, so Send can take the buyer to the first problem.
  const scroll = useRef<ScrollView>(null);
  const content = useRef<View>(null);
  // Registries filled by callback refs; read only when Send finds a problem.
  const [places] = useState(() => new Map<string, View | null>());
  const [inputs] = useState(() => new Map<string, TextInput | null>());
  const placeOf = (name: string) => (view: View | null) => {
    places.set(name, view);
  };
  const inputOf = (name: string) => (input: TextInput | null) => {
    inputs.set(name, input);
  };

  const canTransact = hasPermission(user, B2B_PERMISSIONS.quoteRequest);
  const supplierId = supplierOf(lines);
  const country = findCountry(delivery.country);
  const states: readonly string[] = regionsFor(delivery.country);

  /** Shows these errors, and takes the buyer to the first of them. */
  const showErrors = (found: RfqErrors) => {
    setErrors(found);
    const first = firstInvalid(found, lines);
    if (!first) return;
    requestAnimationFrame(() => {
      const place = places.get(first);
      if (place && content.current) {
        place.measureLayout(
          content.current,
          (_x, y) => scroll.current?.scrollTo({ y: Math.max(0, y - spacing.lg), animated: true }),
          () => undefined,
        );
      }
      inputs.get(first)?.focus();
    });
  };

  /** Change one item, and re-check whichever of its fields is showing an error. */
  const updateLine = (key: number, patch: Partial<RfqLine>) => {
    const index = lines.findIndex((line) => line.key === key);
    if (index < 0) return;
    const next = lines.map((line) => (line.key === key ? { ...line, ...patch } : line));
    const line = next[index];
    setLines(next);
    setErrors((current) => {
      let updated = current;
      updated = recheck(updated, `lines.${index}.productId`, checkLineProduct(line));
      updated = recheck(
        updated,
        `lines.${index}.quantity`,
        line.productId ? checkQuantity(line.quantity, line.product?.b2b) : null,
      );
      updated = recheck(updated, `lines.${index}.targetUnitPrice`, checkTargetPrice(line.targetPrice));
      updated = recheck(updated, `lines.${index}.notes`, null);
      return updated;
    });
  };

  /**
   * A product chosen for an item — a first choice or a change. The item keeps
   * its target price and notes; a quantity below the new minimum is raised to it.
   */
  const chooseProduct = (line: RfqLine, productId: string | null, product: WholesaleProduct | null) =>
    updateLine(line.key, {
      productId: productId ?? '',
      product,
      // Never silently move the request to another supplier: the picker only
      // offers this supplier's products.
      sellerId: product?.seller ?? (productId ? line.sellerId : null),
      quantity: product ? quantityForProduct(line.quantity, product.b2b) : line.quantity,
    });

  const addLine = () => {
    if (lines.length >= MAX_RFQ_LINES) return;
    const key = nextKey.current;
    nextKey.current += 1;
    setLines((current) => [...current, emptyLine(key)]);
  };

  const removeLine = (key: number) => {
    if (lines.length === 1) return;
    const index = lines.findIndex((line) => line.key === key);
    setLines((current) => current.filter((line) => line.key !== key));
    setErrors((current) => reindexErrors(current, index));
  };

  const setDeliveryField = (name: keyof RfqDelivery, raw: string) => {
    const next = { ...delivery };
    if (name === 'pincode') next.pincode = digitsOnly(raw, postalLength(delivery.country));
    else next[name] = raw;
    // A new country clears the state: its list is another country's.
    if (name === 'country' && raw !== delivery.country) {
      next.state = '';
      next.pincode = digitsOnly(next.pincode, postalLength(raw));
    }
    setDelivery(next);
    const checks = deliveryChecks(next);
    setErrors((current) => {
      let updated = current;
      for (const key of ['city', 'state', 'pincode', 'country']) {
        updated = recheck(updated, `delivery.${key}`, checks[`delivery.${key}`]);
      }
      return updated;
    });
  };

  const submit = () => {
    if (createRfq.isPending) return;
    const { errors: found, payload } = validateRfq({ lines, requirements, delivery });
    if (!payload) {
      showErrors(found);
      return;
    }
    setErrors({});
    createRfq.mutate(payload, {
      onSuccess: (result) => router.replace(`/b2b/rfq/${result.rfq.id}`),
      // The server's refusals, under the same fields.
      onError: (failure: ApiError) =>
        showErrors(
          Object.fromEntries(
            (failure.fieldErrors ?? []).map((entry) => [entry.field.replace(/^body\./, ''), entry.message]),
          ),
        ),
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
  const lineError = (index: number, field: string) => errors[`lines.${index}.${field}`];

  return (
    <KeyboardScreen style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen options={{ title: 'Request a quotation' }} />
      <ScrollView
        ref={scroll}
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxxl }}
        keyboardShouldPersistTaps="handled"
        testID="create-rfq"
      >
        <View ref={content} style={{ gap: spacing.lg }}>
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
              Choose products from the wholesale catalogue, and the quantity you want. Every item in a request
              comes from the same supplier.
            </AppText>
            <View style={{ marginTop: spacing.sm }}>
              <ContactDetailsNotice testID="rfq-lines-contact-warning" />
            </View>

            {errors.lines ? (
              <View style={{ marginTop: spacing.md }} ref={placeOf('lines')}>
                <Alert tone="danger">{errors.lines}</Alert>
              </View>
            ) : null}

            {lines.map((line, index) => (
              <View key={line.key} testID={`rfq-line-${index}`}>
                <Divider />
                <View style={{ gap: spacing.sm }}>
                  <Overline>Item {index + 1}</Overline>

                  <View ref={placeOf(`lines.${index}.productId`)}>
                    <WholesaleProductPicker
                      value={line.productId}
                      sellerId={supplierId}
                      excludeIds={lines
                        .filter((other) => other.key !== line.key)
                        .map((other) => other.productId)
                        .filter(Boolean)}
                      error={lineError(index, 'productId')}
                      inputRef={inputOf(`lines.${index}.productId`)}
                      onSelect={(productId, product) => chooseProduct(line, productId, product)}
                      onResolved={(product) => updateLine(line.key, { product, sellerId: product.seller })}
                      testID={`rfq-line-${index}-product`}
                    />
                  </View>

                  <View ref={placeOf(`lines.${index}.quantity`)}>
                    <Input
                      label="Quantity"
                      keyboardType="number-pad"
                      value={line.quantity}
                      onChangeText={(quantity) =>
                        updateLine(line.key, { quantity: digitsOnly(quantity, QUANTITY_DIGITS) })
                      }
                      maxLength={QUANTITY_DIGITS}
                      hint={quantityHint(line.product?.b2b)}
                      error={lineError(index, 'quantity')}
                      inputRef={inputOf(`lines.${index}.quantity`)}
                      testID={`rfq-line-${index}-quantity`}
                    />
                  </View>
                  <View ref={placeOf(`lines.${index}.targetUnitPrice`)}>
                    <Input
                      label="Target unit price"
                      keyboardType="decimal-pad"
                      placeholder="e.g. 90.00"
                      value={line.targetPrice}
                      onChangeText={(targetPrice) => updateLine(line.key, { targetPrice })}
                      maxLength={16}
                      hint="Optional. What you hope to pay — it opens the negotiation, it is not a price."
                      error={lineError(index, 'targetUnitPrice')}
                      inputRef={inputOf(`lines.${index}.targetUnitPrice`)}
                      testID={`rfq-line-${index}-target`}
                    />
                  </View>
                  <View ref={placeOf(`lines.${index}.notes`)}>
                    <Input
                      label="Notes for this item"
                      value={line.notes}
                      onChangeText={(notes) => updateLine(line.key, { notes })}
                      maxLength={1000}
                      hint="Optional."
                      error={lineError(index, 'notes')}
                      inputRef={inputOf(`lines.${index}.notes`)}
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
            {/* The server takes fifty items at most. */}
            <Button
              title="Add another item"
              variant="secondary"
              size="sm"
              onPress={addLine}
              disabled={lines.length >= MAX_RFQ_LINES}
              testID="rfq-add-line"
            />
            {supplierId ? (
              <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
                Further items come from the same supplier. To ask another supplier, send a separate request.
              </AppText>
            ) : null}
          </Card>

          <Card>
            <AppText variant="heading" accessibilityRole="header">
              Requirements and delivery
            </AppText>
            <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.md }}>
              Delivery city, state and PIN code are required. Requirements are optional, but suppliers quote
              better with them.
            </AppText>
            <ContactDetailsNotice testID="rfq-contact-warning" />

            <View ref={placeOf('requirements')}>
              <Input
                label="Requirements"
                value={requirements}
                onChangeText={setRequirements}
                hint="Optional. Specification, certification, sampling, packaging."
                multiline
                maxLength={4000}
                error={errors.requirements}
                inputRef={inputOf('requirements')}
                testID="rfq-requirements"
              />
            </View>
            <View ref={placeOf('delivery.city')}>
              <Input
                label="Delivery city"
                value={delivery.city}
                onChangeText={(city) => setDeliveryField('city', city)}
                textContentType="addressCity"
                autoComplete="postal-address-locality"
                maxLength={LIMITS.city.max}
                error={errors['delivery.city']}
                inputRef={inputOf('delivery.city')}
                testID="rfq-delivery-city"
              />
            </View>
            <View ref={placeOf('delivery.state')}>
              <Select
                label={country?.regionLabel ?? 'State'}
                value={delivery.state}
                options={states.map((name) => ({ value: name, label: name }))}
                onChange={(state) => setDeliveryField('state', state)}
                placeholder={country ? `Select ${country.regionLabel.toLowerCase()}` : 'Select a country first'}
                disabled={!country}
                error={errors['delivery.state']}
                testID="rfq-delivery-state"
              />
            </View>
            <View ref={placeOf('delivery.pincode')}>
              <Input
                label={country?.postalLabel ?? 'PIN code'}
                value={delivery.pincode}
                onChangeText={(pincode) => setDeliveryField('pincode', pincode)}
                keyboardType="number-pad"
                textContentType="postalCode"
                autoComplete="postal-code"
                maxLength={postalLength(delivery.country)}
                placeholder={country ? `${country.postalLength} digits` : undefined}
                error={errors['delivery.pincode']}
                inputRef={inputOf('delivery.pincode')}
                testID="rfq-delivery-pincode"
              />
            </View>
            <View ref={placeOf('delivery.country')}>
              <Select
                label="Country"
                value={delivery.country}
                options={COUNTRY_NAMES.map((name: string) => ({ value: name, label: name }))}
                onChange={(next) => setDeliveryField('country', next)}
                hint={COUNTRY_NAMES.length === 1 ? `We deliver within ${COUNTRY_NAMES[0]} only.` : undefined}
                error={errors['delivery.country']}
                testID="rfq-delivery-country"
              />
            </View>

            <View style={{ gap: spacing.sm, marginTop: spacing.sm }}>
              {/* Disabled while in flight: the plain double-tap guard. */}
              <Button
                title="Send request"
                onPress={submit}
                loading={createRfq.isPending}
                disabled={createRfq.isPending}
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
        </View>
      </ScrollView>
    </KeyboardScreen>
  );
}
