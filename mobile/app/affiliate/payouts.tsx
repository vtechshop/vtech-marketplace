import React, { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { Stack } from 'expo-router';
import {
  useAffiliateBalance,
  useAffiliatePayouts,
  useAffiliateProfile,
  useRequestAffiliatePayout,
  useSetAffiliateDestination,
} from '../../src/features/affiliate/useAffiliate';
import {
  destinationLabel,
  destinationTone,
  formatDate,
  newPayoutIdempotencyKey,
  payoutLabel,
  payoutTone,
} from '../../src/features/affiliate/affiliateDisplay';
import type { PayoutDestination } from '../../src/features/affiliate/types';
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Divider,
  ErrorState,
  Input,
  Loading,
  PageHeader,
  Row,
  colors,
  spacing,
  KeyboardScreen,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  THE AFFILIATE'S MONEY — `pages/affiliate/AffiliatePayouts.jsx`
 * ==========================================================================
 *
 * THE WHOLE COMMISSION LIFECYCLE IS SHOWN, NOT JUST THE PAYABLE PART. An
 * affiliate looking at "₹0 available" needs to see what is sitting in
 * `approved` to understand that they have earned it and are waiting for the
 * return window — otherwise the screen reads as "you have earned nothing".
 *
 * A PAYOUT IS A REQUEST, AND ONLY A REQUEST. The app sends an idempotency key.
 * The amount, the commissions included and whether this account may be paid at
 * all (an active profile, a verified destination) are the server's, and a
 * refusal is shown in the server's words.
 *
 * THE ACCOUNT NUMBER IS TYPED, SENT ONCE, AND FORGOTTEN. It goes to the payout
 * provider and is never stored by the platform; only the last four digits come
 * back. The form holds it no longer than the request takes.
 *
 * SEPARATE FROM SELLER MONEY. An account that both sells and refers has two
 * balances, two payouts and two screens — which is the design.
 */

const ACCOUNT_NUMBER = /^\d{6,20}$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;

/** The destination form. The same contract as the seller's — `upsertPayoutProfileSchema`. */
function DestinationForm({
  destination,
  onDone,
}: {
  destination: PayoutDestination | null;
  onDone: () => void;
}) {
  const save = useSetAffiliateDestination();
  const [form, setForm] = useState({
    accountHolderName: destination?.accountHolderName ?? '',
    // Never pre-filled: the platform does not hold the number to fill it with.
    accountNumber: '',
    confirmAccountNumber: '',
    ifsc: destination?.ifsc ?? '',
    bankName: destination?.bankName ?? '',
  });

  const set = (key: keyof typeof form) => (value: string) =>
    setForm((previous) => ({ ...previous, [key]: value }));

  const error = save.error as ApiError | null;
  const serverField = (field: string) =>
    error?.fieldErrors?.find((entry) => entry.field.replace('body.', '') === field)?.message;

  const mismatch =
    form.confirmAccountNumber.length > 0 && form.accountNumber !== form.confirmAccountNumber;

  const ready =
    form.accountHolderName.trim().length > 1 &&
    ACCOUNT_NUMBER.test(form.accountNumber) &&
    form.accountNumber === form.confirmAccountNumber &&
    IFSC.test(form.ifsc.toUpperCase());

  const submit = () => {
    const bankName = form.bankName.trim();
    save.mutate(
      {
        accountHolderName: form.accountHolderName.trim(),
        accountNumber: form.accountNumber,
        confirmAccountNumber: form.confirmAccountNumber,
        ifsc: form.ifsc.toUpperCase(),
        ...(bankName ? { bankName } : {}),
      },
      { onSuccess: onDone },
    );
  };

  return (
    <KeyboardScreen
      style={{ flex: 1, backgroundColor: colors.background }}
    >
      <Stack.Screen
        options={{ title: destination ? 'Change payout destination' : 'Add payout destination' }}
      />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
        keyboardShouldPersistTaps="handled"
      >
        <Card>
          <Input
            label="Account holder name"
            value={form.accountHolderName}
            onChangeText={set('accountHolderName')}
            textContentType="name"
            maxLength={140}
            error={serverField('accountHolderName')}
            testID="destination-holder-name"
          />
          <Input
            label="Account number"
            value={form.accountNumber}
            onChangeText={set('accountNumber')}
            // Hidden as it is typed, as on the website; the confirmation below
            // is shown, so a mistake can be seen before it is sent.
            secureTextEntry
            keyboardType="number-pad"
            autoComplete="off"
            autoCorrect={false}
            maxLength={20}
            error={serverField('accountNumber')}
            testID="destination-account-number"
          />
          <Input
            label="Confirm account number"
            value={form.confirmAccountNumber}
            onChangeText={set('confirmAccountNumber')}
            keyboardType="number-pad"
            autoComplete="off"
            autoCorrect={false}
            maxLength={20}
            error={
              serverField('confirmAccountNumber') ??
              (mismatch ? 'The account numbers do not match' : undefined)
            }
            testID="destination-confirm-account-number"
          />
          <Input
            label="IFSC"
            value={form.ifsc}
            onChangeText={(value) => set('ifsc')(value.toUpperCase())}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={11}
            error={serverField('ifsc')}
            testID="destination-ifsc"
          />
          <Input
            label="Bank name (optional)"
            value={form.bankName}
            onChangeText={set('bankName')}
            maxLength={140}
            error={serverField('bankName')}
            testID="destination-bank-name"
          />

          <AppText variant="caption" color={colors.muted}>
            Your account number is sent to our payment partner and is never stored by this platform.
            We keep only the last four digits.
          </AppText>
        </Card>

        {error ? (
          <Alert tone="danger" testID="destination-error">
            {error.message}
          </Alert>
        ) : null}

        <View style={{ gap: spacing.sm }}>
          <Button
            title="Save destination"
            onPress={submit}
            loading={save.isPending}
            disabled={!ready}
            testID="destination-save"
          />
          <Button
            title="Cancel"
            variant="secondary"
            onPress={onDone}
            disabled={save.isPending}
            testID="destination-cancel"
          />
        </View>
      </ScrollView>
    </KeyboardScreen>
  );
}

/** One state of the commission's life, with the sentence that explains it. */
function CommissionState({
  label,
  amount,
  description,
  tone,
  emphasis = false,
  testID,
}: {
  label: string;
  amount: number;
  description: string;
  tone?: 'success' | 'warning';
  emphasis?: boolean;
  testID?: string;
}) {
  return (
    <Card style={emphasis ? { borderColor: colors.brandBorder } : undefined}>
      <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
        <AppText
          variant={emphasis ? 'display' : 'title'}
          testID={testID}
          style={{ fontVariant: ['tabular-nums'] }}
        >
          {formatMoney(amount)}
        </AppText>
        {tone ? <Badge label={label} tone={tone} /> : null}
      </Row>
      {tone ? null : <AppText variant="smallStrong">{label}</AppText>}
      <AppText variant="caption" color={colors.muted}>
        {description}
      </AppText>
    </Card>
  );
}

export default function AffiliatePayouts() {
  const balanceQuery = useAffiliateBalance();
  const payouts = useAffiliatePayouts();
  const requestPayout = useRequestAffiliatePayout();
  // A suspended affiliate reads this screen; only an ACTIVE one may change it.
  const profileQuery = useAffiliateProfile();
  const canChange = profileQuery.data?.affiliate?.status === 'ACTIVE';

  const [showDestination, setShowDestination] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /**
   * One key per deliberate request. It is kept across a failure that says
   * nothing about whether the request arrived — a dropped connection, a 5xx —
   * so that trying again asks for the SAME payout rather than a second one.
   * It is replaced once the server has answered, either way.
   */
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);

  if (balanceQuery.isPending) return <Loading label="Loading your commission…" />;

  if (balanceQuery.isError) {
    const error = balanceQuery.error as ApiError;
    return (
      <ErrorState
        error={error}
        title="Could not load your commission"
        message={error.message}
        onRetry={error.isRetryable ? () => void balanceQuery.refetch() : undefined}
        testID="payouts-error"
      />
    );
  }

  const { balance, destination } = balanceQuery.data;

  if (showDestination) {
    return <DestinationForm destination={destination} onDone={() => setShowDestination(false)} />;
  }

  // What the website offers the button on. Whether the request is honoured is
  // the server's rule; this only avoids offering one that cannot succeed.
  const canRequest = canChange && balance.available > 0 && Boolean(destination?.isPayable);

  const openPayout = () => {
    if (!idempotencyKey) setIdempotencyKey(newPayoutIdempotencyKey());
    requestPayout.reset();
    setConfirming(true);
  };

  const submitPayout = () => {
    if (!idempotencyKey) return;
    requestPayout.mutate(
      { idempotencyKey },
      {
        onSuccess: () => {
          setIdempotencyKey(null);
          setConfirming(false);
        },
        onError: (error) => {
          if (!(error as ApiError).isRetryable) setIdempotencyKey(null);
          setConfirming(false);
        },
      },
    );
  };

  const payoutItems = payouts.data?.pages.flatMap((page) => page.data) ?? [];
  const payoutsError = payouts.error as ApiError | null;
  const requestError = requestPayout.error as ApiError | null;
  const destinationName = destination?.bankName ?? 'your bank account';

  return (
    <ScrollView
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
      refreshControl={
        <RefreshControl
          refreshing={balanceQuery.isRefetching || (payouts.isRefetching && !payouts.isFetchingNextPage)}
          onRefresh={() => {
            void balanceQuery.refetch();
            void payouts.refetch();
          }}
          tintColor={colors.primary}
        />
      }
    >
      <Stack.Screen options={{ title: 'Payouts' }} />

      {profileQuery.data?.affiliate && !canChange ? (
        <Alert tone="warning" title="View only" testID="payouts-view-only">
          Your affiliate account is not active, so payouts cannot be requested and bank details cannot be changed. Your earnings and payout history remain available to view.
        </Alert>
      ) : null}

      <PageHeader
        title="Payouts"
        description="Commission is approved when the order is delivered, and becomes payable once the return window closes."
      />

      <View style={{ gap: spacing.md }}>
        <CommissionState
          label="Available now"
          amount={balance.available}
          description="Ready to pay out to your bank."
          tone="success"
          emphasis
          testID="payout-available"
        />
        <CommissionState
          label="Approved"
          amount={balance.approved}
          description="Earned, waiting for the return window to close."
          tone="warning"
          testID="payout-approved"
        />
        <CommissionState
          label="Pending"
          amount={balance.pending}
          description="Orders paid for but not yet delivered."
          testID="payout-pending"
        />
        <CommissionState
          label="Paid to date"
          amount={balance.paid}
          description="Everything we have sent you."
          testID="payout-paid"
        />
      </View>

      {balance.processing > 0 ? (
        <Alert tone="info" testID="payout-processing">
          {`${formatMoney(balance.processing)} is currently being paid out to your bank.`}
        </Alert>
      ) : null}

      {/*
        Reversed commission is shown rather than quietly netted away. An
        affiliate whose balance dropped is owed the explanation, and hiding it
        makes the figure look like a mistake.
      */}
      {balance.reversed > 0 ? (
        <Alert tone="warning" title="Some commission was reversed" testID="payout-reversed">
          {`${formatMoney(balance.reversed)} was taken back because those orders were refunded or cancelled.`}
        </Alert>
      ) : null}

      <Card testID="payout-get-paid">
        <AppText variant="heading" accessibilityRole="header">
          Get paid
        </AppText>
        <Divider />

        {destination ? (
          <View style={{ gap: spacing.sm }}>
            <Row justify="space-between" align="flex-start">
              <View style={{ flex: 1 }}>
                <AppText variant="small" testID="payout-destination">
                  {destination.bankName ?? 'Bank account'} {destination.maskedAccount}
                </AppText>
                <AppText variant="caption" color={colors.muted}>
                  {destination.accountHolderName} · {destination.ifsc}
                </AppText>
              </View>
              <Badge
                label={destinationLabel(destination.status)}
                tone={destinationTone(destination.status)}
                testID="payout-destination-status"
              />
            </Row>
            {destination.rejectionReason ? (
              <AppText variant="caption" color={colors.danger}>
                {destination.rejectionReason}
              </AppText>
            ) : null}
            <Button
              title="Change"
              variant="secondary"
              size="sm"
              fullWidth={false}
              disabled={!canChange}
              onPress={() => setShowDestination(true)}
              testID="payout-destination-change"
            />
          </View>
        ) : (
          <View style={{ gap: spacing.sm }}>
            <Alert tone="warning" title="Add your bank details">
              We need somewhere to send your commission before you can request a payout.
            </Alert>
            <Button
              title="Add bank details"
              variant="secondary"
              disabled={!canChange}
              onPress={() => setShowDestination(true)}
              testID="payout-destination-add"
            />
          </View>
        )}

        {requestError ? (
          <View style={{ marginTop: spacing.md }}>
            <Alert tone="danger" testID="payout-request-error">
              {`${requestError.message}${
                requestError.isRetryable ? ' You can try again: a repeated request is not paid twice.' : ''
              }`}
            </Alert>
          </View>
        ) : null}

        {requestPayout.isSuccess ? (
          <View style={{ marginTop: spacing.md }}>
            <Alert tone="success" testID="payout-request-success">
              {requestPayout.data.duplicate
                ? `This payout was already requested (${requestPayout.data.payout.payoutNumber}).`
                : `Payout requested (${requestPayout.data.payout.payoutNumber}).`}
            </Alert>
          </View>
        ) : null}

        <View style={{ marginTop: spacing.lg }}>
          <Button
            title={`Request ${formatMoney(balance.available)}`}
            onPress={openPayout}
            disabled={!canRequest}
            loading={requestPayout.isPending}
            testID="payout-request"
          />
        </View>
      </Card>

      <Card testID="payout-history">
        <AppText variant="heading" accessibilityRole="header">
          Payout history
        </AppText>
        <Divider />

        {payouts.isPending ? <Loading label="Loading your payouts…" /> : null}

        {payoutsError && payoutItems.length === 0 ? (
          <ErrorState
            error={payoutsError}
            title="Could not load your payouts"
            message={payoutsError.message}
            onRetry={payoutsError.isRetryable ? () => void payouts.refetch() : undefined}
            testID="payout-history-error"
          />
        ) : null}

        {payouts.isSuccess && payoutItems.length === 0 ? (
          <View style={{ paddingVertical: spacing.sm }}>
            <AppText variant="smallStrong">No payouts yet</AppText>
            <AppText variant="caption" color={colors.muted}>
              Your payouts will be listed here.
            </AppText>
          </View>
        ) : null}

        <View style={{ gap: spacing.md }}>
          {payoutItems.map((payout) => (
            <View key={payout.id} testID={`payout-${payout.id}`} style={{ gap: 2 }}>
              <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                <AppText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
                  {formatMoney(payout.amount)}
                </AppText>
                <Badge label={payoutLabel(payout.status)} tone={payoutTone(payout.status)} />
              </Row>
              <AppText variant="caption" color={colors.muted}>
                {payout.payoutNumber} · {payout.lineCount} commission{payout.lineCount === 1 ? '' : 's'} ·{' '}
                {formatDate(payout.requestedAt)}
              </AppText>
              {payout.failureReason ? (
                <AppText variant="caption" color={colors.danger}>
                  {payout.failureReason}
                </AppText>
              ) : null}
            </View>
          ))}
        </View>

        {payouts.hasNextPage ? (
          <View style={{ marginTop: spacing.lg, gap: spacing.sm }}>
            {payouts.isFetchNextPageError && payoutsError ? (
              <AppText variant="caption" color={colors.danger}>
                {payoutsError.message}
              </AppText>
            ) : null}
            <Button
              title="Show more"
              variant="secondary"
              onPress={() => void payouts.fetchNextPage()}
              loading={payouts.isFetchingNextPage}
              testID="payout-history-more"
            />
          </View>
        ) : null}
      </Card>

      <ConfirmDialog
        open={confirming}
        title="Request this payout?"
        message={`${formatMoney(balance.available)} will be sent to ${destinationName} ${
          destination?.maskedAccount ?? ''
        }.`}
        confirmLabel="Yes, pay me"
        loading={requestPayout.isPending}
        onConfirm={submitPayout}
        onCancel={() => setConfirming(false)}
        testID="payout-confirm"
      />
    </ScrollView>
  );
}
