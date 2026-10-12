import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';
import { Alert, AppText, Badge, Button, Card, ConfirmDialog, Divider, Input, Row, colors, spacing } from '../../ui';
import type { ApiError } from '../../api/client';
import { formatMoney } from '../../lib/money';
import { errorLines, fieldError, newIdempotencyKey, shortDate } from '../../features/vendor/sellerFormat';
import {
  DESTINATION_TONES,
  PAYOUT_TONES,
  destinationLabel,
  payoutLabel,
  useRequestSellerPayout,
  useSetSellerDestination,
  type PayoutDestination,
  type SellerEarnings,
  type SellerPayout,
} from '../../features/vendor/sellerPayouts';

/**
 * ==========================================================================
 *  GETTING PAID — the payout half of `pages/vendor/VendorSettlements.jsx`
 * ==========================================================================
 *
 * Where the money goes, and asking for it.
 *
 * THE REQUEST NAMES NO FIGURE. It carries one idempotency key; the server
 * claims whatever is payable and addresses it to the verified destination it
 * already holds.
 *
 * THE BUTTON IS A HINT, THE SERVER IS THE RULE. The button is disabled when the
 * response already says a request would be refused — nothing available, under
 * the minimum, destination not verified, requests paused — and every reason is
 * said out loud beside it. The server checks all of that again, and one thing
 * the response does not carry: the cooling-off period after the destination was
 * changed. That refusal arrives in the server's own words and is shown as they
 * are; nothing here tries the request a different way.
 */

/* ========================================================================== *
 * Bank details
 * ========================================================================== */

/**
 * The destination form.
 *
 * The account number is entered TWICE and must match. A transposed digit sends
 * real money to a stranger and there is no recall, so the second entry is the
 * cheapest defence available — the server enforces it too.
 *
 * The number is never shown back and never kept: this form holds it only while
 * it is open, and what returns from the server is the masked form.
 */
export function PayoutDestinationForm({
  destination,
  onDone,
}: {
  /** The destination being replaced, or null when there is none yet. */
  destination: PayoutDestination | null;
  onDone: () => void;
}) {
  const save = useSetSellerDestination();

  const [accountHolderName, setAccountHolderName] = useState(destination?.accountHolderName ?? '');
  const [accountNumber, setAccountNumber] = useState('');
  const [confirmAccountNumber, setConfirmAccountNumber] = useState('');
  const [ifsc, setIfsc] = useState(destination?.ifsc ?? '');
  const [bankName, setBankName] = useState(destination?.bankName ?? '');

  const error = save.error as ApiError | null;
  const mismatch = confirmAccountNumber.length > 0 && accountNumber !== confirmAccountNumber;

  // The server's own patterns (`upsertPayoutProfileSchema`). They save a round trip; it still decides.
  const ready =
    accountHolderName.trim().length > 1 &&
    /^\d{6,20}$/.test(accountNumber) &&
    accountNumber === confirmAccountNumber &&
    /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc.toUpperCase());

  const submit = () =>
    save.mutate(
      {
        accountHolderName: accountHolderName.trim(),
        accountNumber,
        confirmAccountNumber,
        ifsc: ifsc.toUpperCase(),
        ...(bankName.trim() ? { bankName: bankName.trim() } : {}),
      },
      // Leaving the form drops the number from memory the moment it is no longer needed.
      { onSuccess: onDone },
    );

  const shown = ['accountHolderName', 'accountNumber', 'confirmAccountNumber', 'ifsc', 'bankName'];

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: destination ? 'Change payout destination' : 'Add payout destination' }} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }} keyboardShouldPersistTaps="handled">
        {destination ? (
          <Alert tone="warning" title="Payouts pause briefly after a change">
            Changing where your money goes puts a short hold on payouts, so you have time to notice if it was
            not you who changed it.
          </Alert>
        ) : null}

        <Card>
          <Input
            label="Account holder name"
            value={accountHolderName}
            onChangeText={setAccountHolderName}
            maxLength={140}
            autoCapitalize="words"
            hint="Exactly as it appears on the bank account."
            error={fieldError(error, 'accountHolderName')}
            testID="payout-destination-holder"
          />
          <Input
            label="Account number"
            value={accountNumber}
            onChangeText={setAccountNumber}
            keyboardType="number-pad"
            secureTextEntry
            autoComplete="off"
            textContentType="none"
            importantForAutofill="no"
            autoCorrect={false}
            maxLength={20}
            error={fieldError(error, 'accountNumber')}
            testID="payout-destination-account"
          />
          <Input
            label="Confirm account number"
            value={confirmAccountNumber}
            onChangeText={setConfirmAccountNumber}
            keyboardType="number-pad"
            autoComplete="off"
            textContentType="none"
            importantForAutofill="no"
            autoCorrect={false}
            maxLength={20}
            error={
              fieldError(error, 'confirmAccountNumber') ??
              (mismatch ? 'The account numbers do not match' : undefined)
            }
            testID="payout-destination-account-confirm"
          />
          <Input
            label="IFSC"
            value={ifsc}
            onChangeText={(value) => setIfsc(value.toUpperCase())}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={11}
            error={fieldError(error, 'ifsc')}
            testID="payout-destination-ifsc"
          />
          <Input
            label="Bank name (optional)"
            value={bankName}
            onChangeText={setBankName}
            maxLength={140}
            error={fieldError(error, 'bankName')}
            testID="payout-destination-bank"
          />

          <AppText variant="caption" color={colors.muted}>
            Your account number is sent to our payment partner and is never stored by this platform. We keep
            only the last four digits so you can recognise the account.
          </AppText>
        </Card>

        {error ? (
          <Alert tone="danger" testID="payout-destination-error">
            {errorLines(error, shown).join('\n')}
          </Alert>
        ) : null}

        <View style={{ gap: spacing.sm }}>
          <Button
            title="Save destination"
            onPress={submit}
            disabled={!ready}
            loading={save.isPending}
            testID="payout-destination-save"
          />
          <Button
            title="Cancel"
            variant="secondary"
            onPress={onDone}
            disabled={save.isPending}
            testID="payout-destination-cancel"
          />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/* ========================================================================== *
 * Get paid
 * ========================================================================== */

/**
 * The destination, the request button, and every reason the button is disabled.
 *
 * ONE KEY PER ATTEMPT. It is made when the confirmation opens and reused for
 * every press inside it, so a double tap or a retry after a lost answer
 * resolves to the same payout on the server. A refusal keeps the confirmation
 * open, with the server's reason in it, so trying again is the same attempt;
 * closing it and starting over is a new one.
 */
export function PayoutGetPaidCard({
  earnings,
  onEditDestination,
}: {
  earnings: SellerEarnings;
  onEditDestination: () => void;
}) {
  const { balance, terms, destination } = earnings;
  const requestPayout = useRequestSellerPayout();

  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);

  const canRequest =
    balance.available > 0 &&
    balance.available >= terms.minimumPayoutAmount &&
    Boolean(destination?.isPayable) &&
    terms.payoutRequestsOpen;

  const error = requestPayout.error as ApiError | null;
  const result = requestPayout.data;

  const openPayout = () => {
    requestPayout.reset();
    setIdempotencyKey(newIdempotencyKey('seller'));
  };

  const account = `${destination?.bankName ?? 'your bank account'} ${destination?.maskedAccount ?? ''}`.trim();

  return (
    <Card testID="payout-get-paid" style={{ gap: spacing.md }}>
      <AppText variant="heading" accessibilityRole="header">
        Get paid
      </AppText>

      {destination ? (
        <View style={{ gap: spacing.sm }}>
          <View>
            <AppText variant="small" testID="payout-destination-account-masked">
              {destination.bankName ?? 'Bank account'} {destination.maskedAccount}
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              {destination.accountHolderName} · {destination.ifsc}
            </AppText>
          </View>
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            <Badge
              label={destinationLabel(destination.status)}
              tone={DESTINATION_TONES[destination.status] ?? 'neutral'}
              testID="payout-destination-status"
            />
            <Button
              title="Change"
              variant="secondary"
              size="sm"
              fullWidth={false}
              onPress={onEditDestination}
              accessibilityHint="Change the bank account your payouts are sent to"
              testID="payout-destination-change"
            />
          </Row>
          {destination.rejectionReason ? (
            <AppText variant="caption" color={colors.danger}>
              {destination.rejectionReason}
            </AppText>
          ) : null}
        </View>
      ) : (
        <Alert tone="warning" title="Add your bank details">
          <AppText variant="small" color={colors.inkSoft}>
            We need somewhere to send your money before you can request a payout.
          </AppText>
          <View style={{ marginTop: spacing.sm }}>
            <Button
              title="Add bank details"
              size="sm"
              fullWidth={false}
              onPress={onEditDestination}
              testID="payout-destination-add"
            />
          </View>
        </Alert>
      )}

      {/* Every reason the button is disabled, said out loud. */}
      {destination && !canRequest ? (
        <AppText variant="caption" color={colors.muted} testID="payout-blocked-reason">
          {!terms.payoutRequestsOpen ? 'Payout requests are paused at the moment. ' : ''}
          {!destination.isPayable ? 'This account is not verified yet. ' : ''}
          {balance.available === 0 ? 'You have nothing available to pay out yet. ' : ''}
          {balance.available > 0 && balance.available < terms.minimumPayoutAmount
            ? `The minimum payout is ${formatMoney(terms.minimumPayoutAmount)}.`
            : ''}
        </AppText>
      ) : null}

      {/* The server's refusal, in its own words — the cooling-off period among them. */}
      {error && idempotencyKey === null ? (
        <Alert tone="danger" testID="payout-request-error">
          {errorLines(error).join('\n')}
        </Alert>
      ) : null}

      {result && idempotencyKey === null ? (
        <Alert tone="success" testID="payout-request-result">
          {result.duplicate
            ? `This payout was already requested: ${result.payout.payoutNumber}, ${formatMoney(result.payout.amount)}.`
            : `Payout requested: ${result.payout.payoutNumber}, ${formatMoney(result.payout.amount)}.`}
        </Alert>
      ) : null}

      <Button
        title={`Request ${formatMoney(balance.available)}`}
        disabled={!canRequest}
        onPress={openPayout}
        testID="payout-request"
      />

      {/* The confirmation names the amount and the account. */}
      <ConfirmDialog
        open={idempotencyKey !== null}
        title="Request this payout?"
        message={`${error ? `${errorLines(error).join('\n')}\n\n` : ''}${formatMoney(
          balance.available,
        )} will be sent to ${account}. Bank transfers usually arrive within a working day.`}
        confirmLabel="Yes, pay me"
        loading={requestPayout.isPending}
        onCancel={() => setIdempotencyKey(null)}
        onConfirm={() => {
          if (!idempotencyKey) return;
          requestPayout.mutate({ idempotencyKey }, { onSuccess: () => setIdempotencyKey(null) });
        }}
        testID="payout-request-dialog"
      />
    </Card>
  );
}

/* ========================================================================== *
 * One payout
 * ========================================================================== */

export function PayoutRow({ payout, last = false }: { payout: SellerPayout; last?: boolean }) {
  return (
    <View testID={`payout-${payout.id}`}>
      <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
        <AppText variant="bodyStrong" style={styles.figures}>
          {formatMoney(payout.amount)}
        </AppText>
        <Badge label={payoutLabel(payout.status)} tone={PAYOUT_TONES[payout.status] ?? 'neutral'} />
      </Row>
      <AppText variant="caption" color={colors.muted}>
        {payout.payoutNumber} · {shortDate(payout.requestedAt)}
        {payout.destination?.last4 ? ` · ••••${payout.destination.last4}` : ''}
      </AppText>
      {payout.failureReason ? (
        <AppText variant="caption" color={colors.danger} style={{ marginTop: spacing.xs }}>
          {payout.failureReason}
        </AppText>
      ) : null}
      {payout.status === 'UNKNOWN' ? (
        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
          We are confirming this with our payment partner. Your money is still reserved for it.
        </AppText>
      ) : null}
      {last ? null : <Divider />}
    </View>
  );
}

const styles = StyleSheet.create({
  figures: { fontVariant: ['tabular-nums'] },
});
