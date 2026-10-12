import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import {
  AdminGate,
  AdminScroll,
  QueryError,
  errorMessage,
  fieldError,
  formatDateTime,
  lowerWords,
} from '../../../src/components/admin';
import {
  DISPUTE_OUTCOMES,
  disputeStatusLabel,
  disputeStatusTone,
} from '../../../src/features/admin/core/disputeDisplay';
import { toMinor } from '../../../src/features/admin/core/money';
import {
  useAdminDispute,
  useResolveDispute,
  useReviewDispute,
} from '../../../src/features/admin/core/useAdminCore';
import type { AdminDispute, DisputeOutcome } from '../../../src/features/admin/core/types';
import { PERMISSIONS, useCan } from '../../../src/features/admin/permissions';
import { formatMoney } from '../../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  Input,
  Loading,
  Row,
  Select,
  colors,
  radius,
  spacing,
} from '../../../src/ui';

/**
 * ==========================================================================
 *  ONE DISPUTE — `AdminDisputes.jsx` `DisputeDetail` and `ResolvePanel`
 * ==========================================================================
 *
 * The console's one money-moving screen.
 *
 * SHAPED LIKE A DECISION, NOT A FORM. Resolving in the buyer's favour issues a
 * real refund. So the outcome is chosen explicitly from three named options
 * rather than defaulted, the confirmation states in words what will happen to
 * the money, and the amount field appears only for the outcome that needs one.
 *
 * WHAT THE ADJUDICATOR IS SHOWN. Both sides of the case: the buyer's claim,
 * the correspondence, the evidence list. An adjudicator who can see only one
 * party's account of it is not adjudicating.
 *
 * WHAT THE SERVER DOES REGARDLESS OF THIS SCREEN. Caps the refund at what
 * actually remains refundable, refuses a second refund on a resolved case, and
 * settles a race between two administrators so only one decision lands. None
 * of that is done here — this screen states the consequence clearly and lets
 * the server be right about the arithmetic.
 *
 * Recording a decision needs `PAYMENT_REFUND` as well as `DISPUTE_MANAGE` on
 * the server, because it can move money. An account without it is told so
 * rather than shown a button that would be refused.
 */

/** The decision, written up on the case itself. */
function DecisionPanel({ dispute, onClose, onDecided }: {
  dispute: AdminDispute;
  onClose: () => void;
  onDecided: (alreadyResolved: boolean) => void;
}) {
  const resolve = useResolveDispute();

  const [outcome, setOutcome] = useState<DisputeOutcome | ''>('');
  const [note, setNote] = useState('');
  const [amount, setAmount] = useState('');
  const [restock, setRestock] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const selected = DISPUTE_OUTCOMES.find((option) => option.value === outcome);
  const isPartial = outcome === 'PARTIAL';

  // Rupees in the field, integer paise on the wire. Never a fractional paisa,
  // and no money arithmetic here.
  const amountMinor = isPartial && amount.trim() ? toMinor(amount) : null;
  const amountProblem =
    isPartial && amount.trim() && (amountMinor === null || amountMinor <= 0)
      ? 'Enter an amount in rupees, like 500 or 499.50.'
      : undefined;
  const ready = Boolean(outcome) && (!isPartial || (amountMinor !== null && amountMinor > 0));

  const submit = () => {
    if (!outcome) return;
    resolve.mutate(
      {
        disputeId: dispute.id,
        outcome,
        note: note.trim() || undefined,
        refundAmount: isPartial && amountMinor !== null ? amountMinor : undefined,
        restock,
      },
      {
        onSuccess: (result) => onDecided(Boolean(result?.alreadyResolved)),
        onSettled: () => setConfirming(false),
      },
    );
  };

  const consequence =
    (outcome === 'BUYER_FAVOURED'
      ? 'The buyer will be refunded the full remaining amount on this order. This cannot be undone. Once it is refunded in full the order is closed as Refunded.'
      : isPartial
        ? `${formatMoney(amountMinor ?? 0)} will be refunded to the buyer. This cannot be undone.`
        : outcome === 'SELLER_FAVOURED'
          ? 'The case will be closed in the seller’s favour and no money will move.'
          : '') + (restock ? ' The goods will be returned to sellable stock.' : '');

  const amountError = fieldError(resolve.error, 'refundAmount');

  return (
    <Card style={{ gap: spacing.sm }} testID="admin-dispute-decision">
      <AppText variant="heading" accessibilityRole="header">
        Decide {dispute.disputeNumber}
      </AppText>

      <Select
        label="Outcome"
        value={outcome}
        placeholder="Choose an outcome…"
        options={DISPUTE_OUTCOMES.map((option) => ({ value: option.value, label: option.label }))}
        onChange={(value) => setOutcome(value as DisputeOutcome)}
        testID="admin-dispute-outcome"
      />

      {selected ? (
        <Alert tone="warning" testID="admin-dispute-consequence">
          {selected.consequence}
        </Alert>
      ) : null}

      {isPartial ? (
        <Input
          label="Refund amount (₹)"
          value={amount}
          onChangeText={setAmount}
          keyboardType="decimal-pad"
          hint="Anything above what remains refundable is refused by the server."
          error={amountError ?? amountProblem}
          testID="admin-dispute-amount"
        />
      ) : null}

      <Input
        label="Note (optional)"
        value={note}
        onChangeText={setNote}
        maxLength={2000}
        multiline
        placeholder="Why this decision was reached"
        error={fieldError(resolve.error, 'note')}
        testID="admin-dispute-note"
      />

      {/*
        Opt-in, and off by default. Goods refunded because they arrived damaged
        do not go back on the shelf; a default of "yes" would quietly put them
        back on sale.
      */}
      <Checkbox
        label="Return the goods to stock"
        description="Only if the items came back and can be resold."
        checked={restock}
        onChange={setRestock}
        testID="admin-dispute-restock"
      />

      {resolve.isError && !amountError ? (
        <Alert tone="danger" testID="admin-dispute-resolve-error">
          {errorMessage(resolve.error)}
        </Alert>
      ) : null}

      <Button
        title="Record decision"
        variant="danger"
        disabled={!ready}
        loading={resolve.isPending}
        onPress={() => setConfirming(true)}
        testID="admin-dispute-record"
      />
      <Button
        title="Cancel"
        variant="secondary"
        disabled={resolve.isPending}
        onPress={onClose}
        testID="admin-dispute-decision-cancel"
      />

      {/* The second ask, stating the consequence in money terms. */}
      <ConfirmDialog
        open={confirming}
        title="Confirm this decision"
        message={consequence}
        confirmLabel="Yes, decide it"
        cancelLabel="Go back"
        destructive
        loading={resolve.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={submit}
        testID="admin-dispute-confirm"
      />
    </Card>
  );
}

function Case({ disputeId }: { disputeId: string }) {
  const query = useAdminDispute(disputeId);
  const review = useReviewDispute();
  const canRefund = useCan(PERMISSIONS.PAYMENT_REFUND);

  const [deciding, setDeciding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  if (query.isPending) return <Loading label="Loading case…" />;

  if (query.isError) {
    return (
      <QueryError
        title="Could not load the case"
        error={query.error}
        onRetry={() => query.refetch()}
        testID="admin-dispute-error"
      />
    );
  }

  const dispute = query.data;
  const responses = dispute.responses ?? [];
  const evidence = dispute.evidence ?? [];

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-dispute">
      <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
        <AppText variant="title" accessibilityRole="header" testID="admin-dispute-number">
          {dispute.disputeNumber}
        </AppText>
        <Badge
          tone={disputeStatusTone(dispute.status)}
          label={disputeStatusLabel(dispute.status)}
          testID="admin-dispute-status"
        />
      </Row>

      {notice ? (
        <Alert tone="info" testID="admin-dispute-notice">
          {notice}
        </Alert>
      ) : null}

      <Card style={{ gap: spacing.xs }} testID="admin-dispute-claim">
        <AppText variant="heading" accessibilityRole="header">
          The claim
        </AppText>
        <AppText variant="small" color={colors.muted}>
          {dispute.description}
        </AppText>
        <AppText variant="caption" color={colors.muted}>
          Reason: {lowerWords(dispute.reason)}
          {dispute.claimedAmount != null ? ` · claimed ${formatMoney(dispute.claimedAmount)}` : ''}
        </AppText>
      </Card>

      {responses.length > 0 ? (
        <Card style={{ gap: spacing.sm }} testID="admin-dispute-correspondence">
          <AppText variant="heading" accessibilityRole="header">
            Correspondence
          </AppText>
          {responses.map((response) => (
            <View
              key={response.id}
              style={{ padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surfaceMuted, gap: 2 }}
            >
              <AppText variant="caption" style={{ fontWeight: '600' }}>
                {response.authorType === 'BUYER' ? 'Buyer' : 'Seller'} · {formatDateTime(response.at)}
              </AppText>
              <AppText variant="small" color={colors.muted}>
                {response.body}
              </AppText>
            </View>
          ))}
        </Card>
      ) : null}

      {evidence.length > 0 ? (
        <Card style={{ gap: spacing.xs }} testID="admin-dispute-evidence">
          <AppText variant="heading" accessibilityRole="header">
            Evidence
          </AppText>
          {evidence.map((item) => (
            <AppText key={item.id} variant="caption" color={colors.muted}>
              {item.filename} — added by {item.addedByType === 'BUYER' ? 'the buyer' : 'the seller'}
            </AppText>
          ))}
        </Card>
      ) : null}

      {dispute.resolution ? (
        <Alert tone="success" title="Already decided" testID="admin-dispute-resolution">
          <AppText variant="small" color={colors.inkSoft}>
            {lowerWords(dispute.resolution.outcome)}
            {dispute.resolution.refundAmount
              ? ` · ${formatMoney(dispute.resolution.refundAmount)} refunded`
              : ' · no refund'}
          </AppText>
          {dispute.resolution.note ? (
            <AppText variant="small" color={colors.inkSoft}>
              {dispute.resolution.note}
            </AppText>
          ) : null}
        </Alert>
      ) : null}

      {review.isError ? (
        <Alert tone="danger" testID="admin-dispute-review-error">
          {errorMessage(review.error)}
        </Alert>
      ) : null}

      {/* `isLive` is the server's answer to whether the case can still be decided. */}
      {dispute.isLive && deciding ? (
        <DecisionPanel
          dispute={dispute}
          onClose={() => setDeciding(false)}
          onDecided={(alreadyResolved) => {
            setDeciding(false);
            setNotice(alreadyResolved ? 'This dispute was already decided.' : 'The decision was recorded.');
          }}
        />
      ) : null}

      {dispute.isLive && !deciding ? (
        <View style={{ gap: spacing.sm }}>
          {dispute.status !== 'UNDER_REVIEW' ? (
            <Button
              title="Take for review"
              variant="secondary"
              loading={review.isPending}
              onPress={() => review.mutate({ disputeId: dispute.id })}
              testID="admin-dispute-take-review"
            />
          ) : null}
          {canRefund ? (
            <Button
              title="Decide"
              variant="danger"
              disabled={review.isPending}
              onPress={() => {
                setNotice(null);
                setDeciding(true);
              }}
              testID="admin-dispute-decide"
            />
          ) : (
            <Alert tone="info" title="Read only" testID="admin-dispute-no-refund">
              You can review this case but not decide it. Recording a decision can issue a refund, and
              that needs the payment refund permission.
            </Alert>
          )}
        </View>
      ) : null}
    </AdminScroll>
  );
}

export default function AdminDisputeScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();

  return (
    <>
      <Stack.Screen options={{ title: 'Dispute' }} />
      <AdminGate permission={PERMISSIONS.DISPUTE_MANAGE}>
        <Case disputeId={String(id)} />
      </AdminGate>
    </>
  );
}
