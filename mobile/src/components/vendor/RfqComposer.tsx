import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';
import { Alert, AppText, Button, Card, Checkbox, Chip, Input, Row, colors, radius, spacing } from '../../ui';
import type { ApiError } from '../../api/client';
import { formatMoney } from '../../lib/money';
import {
  daysFromToday,
  endOfDay,
  errorLines,
  fieldError,
  rupees,
  toDateField,
  toMinor,
} from '../../features/vendor/sellerFormat';
import {
  totalQuantity,
  unitWord,
  type QuoteInput,
  type QuotationVersion,
} from '../../features/vendor/sellerQuotations';

/**
 * ==========================================================================
 *  WRITING TO THE BUYER — `features/b2b/rfq/RfqDialogs.jsx`
 * ==========================================================================
 *
 * The website's procurement dialogs, as full screens: a quotation, a question,
 * and a reason for rejecting or declining. A phone's keyboard takes half the
 * display, so a form with several fields gets the whole of it rather than a
 * sheet the keyboard would cover.
 *
 * VALIDATION IS HERE AND ON THE SERVER. These check what they can before a
 * request is sent — a whole number of units, a price above zero — so the person
 * is told at the field. The server checks all of it again and is the authority:
 * whether a revision or a final offer is allowed is its decision, and its
 * refusal is shown in its own words.
 *
 * NO MONEY IS COMPUTED. A price is converted once, rupees to paise, at the
 * boundary; tax and totals come back from the server.
 */

/** Whole units, one or more. */
const parseQuantity = (text: string): number | null =>
  /^[1-9]\d{0,6}$/.test(text.trim()) ? Number(text.trim()) : null;

/** Rupees to paise; null when it is not a price above zero. */
const parsePrice = (text: string): number | null => {
  const minor = toMinor(text);
  return minor != null && minor > 0 ? minor : null;
};

/** The frame every form here shares: a titled screen that moves clear of the keyboard. */
function FormScreen({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title }} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }} keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** What the server refused, in its own words, less whatever is already beside a field. */
function Refusal({ error, shown = [] }: { error: ApiError | null; shown?: string[] }) {
  const lines = errorLines(error, shown);
  if (lines.length === 0) return null;
  return (
    <Alert tone="danger" testID="rfq-form-error">
      {lines.join('\n')}
    </Alert>
  );
}

/** "₹92.00 / piece · 100 pieces · ₹10,856.00 total" — the terms a form is answering. */
function CurrentTerms({ version, title }: { version: QuotationVersion; title: string }) {
  const first = version.lines[0];
  const quantity = totalQuantity(version.lines);

  return (
    <View style={styles.current}>
      <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
        {title}
      </AppText>
      {version.lines.length === 1 ? (
        <AppText variant="bodyStrong" style={styles.figures}>
          {formatMoney(first.unitPrice)}
          <AppText variant="small" color={colors.muted}>
            {' '}
            / {unitWord(first.unit, 1)}
          </AppText>
        </AppText>
      ) : (
        <AppText variant="small">{version.lines.length} products</AppText>
      )}
      <AppText variant="small" color={colors.inkSoft} style={styles.figures}>
        Quantity: {quantity} {unitWord(first.unit, quantity)} · Total: {formatMoney(version.totals.grandTotal)}
      </AppText>
    </View>
  );
}

/* ========================================================================== *
 * The quotation
 * ========================================================================== */

/** One line a quotation form starts from. `unitPrice` is null on a first quote — no price is assumed. */
export interface QuoteSeedLine {
  id: string;
  productId: string;
  name: string | null;
  unit: string | null;
  quantity: number;
  unitPrice: number | null;
  targetUnitPrice?: number | null;
}

export interface QuoteSeed {
  lines: QuoteSeedLine[];
  terms: {
    deliveryDays?: number | null;
    validUntil?: string | null;
    paymentTerms?: string | null;
    deliveryTerms?: string | null;
  };
  totals: { deliveryTotal?: number };
}

export type QuoteMode = 'create' | 'counter' | 'revise';

/**
 * The supplier's quotation: a first quote, a revision, or a counter to the
 * buyer's counter-offer. One form for all three, because they collect the same
 * thing — prices, quantities and terms.
 *
 * `seed` is what it starts from: the request's own lines for a first quote, the
 * terms on the table (with the supplier's own last terms) otherwise.
 *
 * `final` is offered on a revision or a counter only. A first quotation cannot
 * be final, and the server would not read the field there.
 */
export function RfqQuoteForm({
  mode,
  seed,
  answering,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  mode: QuoteMode;
  seed: QuoteSeed;
  /** The version being answered, shown above the form so nobody has to remember it. */
  answering?: QuotationVersion | null;
  pending: boolean;
  error: ApiError | null;
  onSubmit: (payload: QuoteInput & { final: boolean }) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<Record<string, { quantity?: string; unitPrice?: string }>>({});
  const [terms, setTerms] = useState({
    deliveryDays: seed.terms.deliveryDays != null ? String(seed.terms.deliveryDays) : '',
    validUntil: toDateField(seed.terms.validUntil),
    paymentTerms: seed.terms.paymentTerms ?? '',
    deliveryTerms: seed.terms.deliveryTerms ?? '',
    shipping: seed.totals.deliveryTotal ? rupees(seed.totals.deliveryTotal) : '',
  });
  const [message, setMessage] = useState('');
  const [final, setFinal] = useState(false);
  const [touched, setTouched] = useState(false);
  // Read from the clock once, when the form opens: today, and the three usual validities.
  const [dates] = useState(() => ({
    today: daysFromToday(0),
    presets: [7, 15, 30].map((days) => ({ days, value: daysFromToday(days) })),
  }));

  const setTerm = (key: keyof typeof terms) => (value: string) => setTerms((all) => ({ ...all, [key]: value }));

  const valueOf = (line: QuoteSeedLine, key: 'quantity' | 'unitPrice') =>
    values[line.id]?.[key] ??
    (key === 'quantity' ? String(line.quantity) : line.unitPrice != null ? rupees(line.unitPrice) : '');
  const set = (line: QuoteSeedLine, key: 'quantity' | 'unitPrice', value: string) =>
    setValues((all) => ({ ...all, [line.id]: { ...all[line.id], [key]: value } }));

  const lines = seed.lines.map((line) => ({
    line,
    quantity: parseQuantity(valueOf(line, 'quantity')),
    unitPrice: parsePrice(valueOf(line, 'unitPrice')),
  }));

  // Empty is "not stated"; otherwise a whole number of days, zero included.
  const leadText = terms.deliveryDays.trim();
  const leadTime = leadText === '' ? undefined : /^\d{1,4}$/.test(leadText) ? Number(leadText) : null;
  const shipping = terms.shipping.trim() === '' ? 0 : toMinor(terms.shipping);

  // Empty is "not stated"; otherwise a real date, today or later — the web's `min`.
  const validText = terms.validUntil.trim();
  const validUntil = validText === '' ? undefined : endOfDay(validText);
  // `YYYY-MM-DD` sorts as text the way it sorts as a date.
  const validUntilOk = validUntil === undefined || (validUntil !== null && validText >= dates.today);

  const valid =
    lines.every((entry) => entry.quantity != null && entry.unitPrice != null) &&
    leadTime !== null &&
    shipping != null &&
    shipping >= 0 &&
    validUntilOk;

  const submit = () => {
    setTouched(true);
    if (!valid || shipping == null) return;

    onSubmit({
      lines: lines.map(({ line, quantity, unitPrice }) => ({
        productId: line.productId,
        // A first quote answers the request's own lines.
        ...(mode === 'create' ? { rfqLine: line.id } : {}),
        quantity: quantity as number,
        unitPrice: unitPrice as number,
      })),
      terms: {
        ...(typeof leadTime === 'number' ? { deliveryDays: leadTime } : {}),
        ...(validUntil ? { validUntil: validUntil.toISOString() } : {}),
        ...(terms.paymentTerms.trim() ? { paymentTerms: terms.paymentTerms.trim() } : {}),
        ...(terms.deliveryTerms.trim() ? { deliveryTerms: terms.deliveryTerms.trim() } : {}),
      },
      deliveryTotal: shipping,
      ...(message.trim() ? { message: message.trim() } : {}),
      final: mode !== 'create' && final,
    });
  };

  const title = mode === 'create' ? 'Send quotation' : mode === 'counter' ? 'Counter offer' : 'Revise quotation';
  const submitLabel =
    mode === 'create'
      ? 'Send quotation'
      : final
        ? 'Send final offer'
        : mode === 'counter'
          ? 'Send counter offer'
          : 'Send revised quote';

  // The fields that have an input here, so their server errors sit beside them.
  const shown = [
    ...seed.lines.flatMap((_line, index) => [`lines.${index}.quantity`, `lines.${index}.unitPrice`]),
    'terms.deliveryDays',
    'terms.validUntil',
    'terms.paymentTerms',
    'terms.deliveryTerms',
    'deliveryTotal',
    'message',
  ];

  return (
    <FormScreen title={title}>
      {answering ? <CurrentTerms version={answering} title={mode === 'counter' ? 'Buyer proposed' : 'Current'} /> : null}

      <Card>
        <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase', marginBottom: spacing.sm }}>
          {mode === 'create' ? 'Your prices' : 'Your new offer'}
        </AppText>
        {lines.map(({ line, quantity, unitPrice }, index) => (
          <View key={line.id}>
            <AppText variant="smallStrong" style={{ marginBottom: spacing.sm }}>
              {line.name ?? 'Product'}
              {line.targetUnitPrice != null ? (
                <AppText variant="small" color={colors.muted}>
                  {' '}
                  · buyer’s target {formatMoney(line.targetUnitPrice)}
                </AppText>
              ) : null}
            </AppText>
            <Row align="flex-start" gap={spacing.md}>
              <View style={{ flex: 1 }}>
                <Input
                  label="Quantity"
                  keyboardType="number-pad"
                  value={valueOf(line, 'quantity')}
                  onChangeText={(value) => set(line, 'quantity', value)}
                  maxLength={7}
                  hint={unitWord(line.unit, 2)}
                  error={
                    fieldError(error, `lines.${index}.quantity`) ??
                    (touched && quantity == null ? 'Enter a whole number of units.' : undefined)
                  }
                  testID={`quote-quantity-${index}`}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Input
                  label="Unit price (₹)"
                  keyboardType="decimal-pad"
                  value={valueOf(line, 'unitPrice')}
                  onChangeText={(value) => set(line, 'unitPrice', value)}
                  maxLength={14}
                  error={
                    fieldError(error, `lines.${index}.unitPrice`) ??
                    (touched && unitPrice == null ? 'Enter a price above zero.' : undefined)
                  }
                  testID={`quote-unit-price-${index}`}
                />
              </View>
            </Row>
          </View>
        ))}
      </Card>

      <Card>
        <Input
          label="Lead time (days)"
          keyboardType="number-pad"
          value={terms.deliveryDays}
          onChangeText={setTerm('deliveryDays')}
          maxLength={4}
          error={
            fieldError(error, 'terms.deliveryDays') ??
            (touched && leadTime === null ? 'Enter a whole number of days.' : undefined)
          }
          testID="quote-lead-time"
        />
        <Input
          label="Valid until"
          value={terms.validUntil}
          onChangeText={setTerm('validUntil')}
          placeholder="YYYY-MM-DD"
          keyboardType="numbers-and-punctuation"
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={10}
          hint="The last day the buyer can accept these terms. Leave empty for no date."
          error={
            fieldError(error, 'terms.validUntil') ??
            (touched && !validUntilOk ? 'Enter a date as YYYY-MM-DD, today or later.' : undefined)
          }
          testID="quote-valid-until"
        />
        <Row gap={spacing.sm} style={{ flexWrap: 'wrap', marginBottom: spacing.md }}>
          {dates.presets.map(({ days, value }) => (
            <Chip
              key={days}
              label={`${days} days`}
              selected={terms.validUntil === value}
              onPress={() => setTerm('validUntil')(value)}
              accessibilityLabel={`Valid for ${days} days`}
              testID={`quote-valid-${days}`}
            />
          ))}
        </Row>
        <Input
          label="Shipping charge (₹)"
          keyboardType="decimal-pad"
          value={terms.shipping}
          onChangeText={setTerm('shipping')}
          maxLength={14}
          hint="Leave empty if shipping is included."
          error={
            fieldError(error, 'deliveryTotal') ??
            (touched && (shipping == null || shipping < 0) ? 'Enter an amount, or leave it empty.' : undefined)
          }
          testID="quote-shipping"
        />
        <Input
          label="Payment terms"
          value={terms.paymentTerms}
          onChangeText={setTerm('paymentTerms')}
          placeholder="e.g. 30 days net"
          maxLength={2000}
          error={fieldError(error, 'terms.paymentTerms')}
          testID="quote-payment-terms"
        />
        <Input
          label="Delivery terms"
          value={terms.deliveryTerms}
          onChangeText={setTerm('deliveryTerms')}
          placeholder="e.g. FOB Chennai"
          maxLength={2000}
          error={fieldError(error, 'terms.deliveryTerms')}
          testID="quote-delivery-terms"
        />
        <Input
          label="Message to the buyer"
          value={message}
          onChangeText={setMessage}
          multiline
          maxLength={2000}
          error={fieldError(error, 'message')}
          testID="quote-message"
        />

        {mode !== 'create' ? (
          <Checkbox
            label="This is my final offer"
            description="The buyer can accept or reject it, but not counter again."
            checked={final}
            onChange={setFinal}
            testID="quote-final"
          />
        ) : null}

        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
          Tax is added from your listing’s tax rate, and totals are worked out by the marketplace.
        </AppText>
      </Card>

      <Refusal error={error} shown={shown} />

      <View style={{ gap: spacing.sm }}>
        <Button title={submitLabel} onPress={submit} loading={pending} testID="quote-submit" />
        <Button title="Cancel" variant="secondary" onPress={onCancel} disabled={pending} testID="quote-cancel" />
      </View>
    </FormScreen>
  );
}

/* ========================================================================== *
 * A question, and a reason
 * ========================================================================== */

/** One question to the buyer, for when the request cannot be priced as it stands. */
export function RfqQuestionForm({
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  pending: boolean;
  error: ApiError | null;
  onSubmit: (question: string) => void;
  onCancel: () => void;
}) {
  const [question, setQuestion] = useState('');

  return (
    <FormScreen title="Ask for clarification">
      <Card>
        <Input
          label="Your question"
          value={question}
          onChangeText={setQuestion}
          multiline
          maxLength={2000}
          placeholder="For example: which certification do you need?"
          hint="Use this when you cannot price the request as it stands. The buyer is notified."
          error={fieldError(error, 'question')}
          testID="rfq-question"
        />
      </Card>

      <Refusal error={error} shown={['question']} />

      <View style={{ gap: spacing.sm }}>
        <Button
          title="Send question"
          onPress={() => onSubmit(question.trim())}
          disabled={!question.trim()}
          loading={pending}
          testID="rfq-question-submit"
        />
        <Button title="Cancel" variant="secondary" onPress={onCancel} disabled={pending} testID="rfq-question-cancel" />
      </View>
    </FormScreen>
  );
}

/** Reject, decline, discard: a confirmation with an optional reason for the other side. */
export function RfqReasonForm({
  title,
  description,
  confirmLabel,
  pending,
  error,
  onConfirm,
  onCancel,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  pending: boolean;
  error: ApiError | null;
  onConfirm: (reason: string | undefined) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState('');

  return (
    <FormScreen title={title}>
      <Card>
        <AppText variant="small" color={colors.inkSoft} style={{ marginBottom: spacing.md }}>
          {description}
        </AppText>
        <Input
          label="Reason (optional)"
          value={reason}
          onChangeText={setReason}
          multiline
          maxLength={500}
          error={fieldError(error, 'reason')}
          testID="rfq-reason"
        />
      </Card>

      <Refusal error={error} shown={['reason']} />

      <View style={{ gap: spacing.sm }}>
        <Button
          title={confirmLabel}
          variant="danger"
          onPress={() => onConfirm(reason.trim() || undefined)}
          loading={pending}
          testID="rfq-reason-confirm"
        />
        <Button title="Cancel" variant="secondary" onPress={onCancel} disabled={pending} testID="rfq-reason-cancel" />
      </View>
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  figures: { fontVariant: ['tabular-nums'] },
  current: {
    gap: 2,
    padding: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
});
