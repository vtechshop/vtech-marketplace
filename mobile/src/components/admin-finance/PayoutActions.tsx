import React, { useState } from 'react';
import { View } from 'react-native';
import { payoutLabel } from '../../features/admin/finance/display';
import { fieldErrorsOf, messageOf } from '../../features/admin/finance/shared';
import {
  useCancelPayout,
  useRetryPayout,
  type AdminPayout,
} from '../../features/admin/finance/useSettlement';
import { formatMoney } from '../../lib/money';
import { Alert, AppText, Button, ConfirmDialog, Input, Row, Sheet, colors, spacing } from '../../ui';

/**
 * What an operator can do to one payout: retry it, or cancel it before it is
 * sent. Used by the payout list and by a payout's own screen, so the two cannot
 * come to offer different things.
 *
 * RETRY IS OFFERED ONLY WHERE IT IS SAFE AND MEANINGFUL — a payout that is
 * REQUESTED or whose outcome is UNKNOWN. A FAILED payout already returned its
 * funds, so retrying it would send a payout that owns nothing; the server
 * refuses, and the button does not tempt anybody into finding that out.
 *
 * CANCEL IS OFFERED ONLY BEFORE THE PAYOUT HAS BEEN SENT, needs a reason — the
 * server requires one — and returns the amount to the payee's payable balance.
 *
 * BOTH ASK FIRST, and say what will happen in money terms. The server decides
 * either way: these controls are drawn from the status it sent, and it checks
 * the status again when the request arrives.
 */
export function PayoutActions({ payout }: { payout: AdminPayout }) {
  const retry = useRetryPayout();
  const cancel = useCancelPayout();

  const [confirmingRetry, setConfirmingRetry] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');

  const canRetry = ['REQUESTED', 'UNKNOWN'].includes(payout.status);
  const canCancel = payout.status === 'REQUESTED';
  const reasonError = fieldErrorsOf(cancel.error).reason;

  if (!canRetry && !canCancel && !retry.isSuccess) return null;

  const closeCancel = () => {
    if (cancel.isPending) return;
    setCancelling(false);
    setReason('');
    cancel.reset();
  };

  return (
    <View style={{ gap: spacing.sm }}>
      {retry.isError ? (
        <Alert tone="danger" testID={`payout-retry-error-${payout.id}`}>
          {messageOf(retry.error)}
        </Alert>
      ) : null}
      {retry.isSuccess ? (
        <Alert tone="info" testID={`payout-retry-done-${payout.id}`}>
          {`Payout retried. It is now: ${payoutLabel(retry.data.status ?? retry.data.payout.status)}.`}
        </Alert>
      ) : null}

      <Row gap={spacing.sm}>
        {canRetry ? (
          <View style={{ flex: 1 }}>
            <Button
              title="Retry"
              variant="secondary"
              size="sm"
              loading={retry.isPending}
              disabled={cancel.isPending}
              onPress={() => setConfirmingRetry(true)}
              testID={`payout-retry-${payout.id}`}
            />
          </View>
        ) : null}
        {canCancel ? (
          <View style={{ flex: 1 }}>
            <Button
              title="Cancel"
              variant="danger"
              size="sm"
              disabled={retry.isPending}
              onPress={() => setCancelling(true)}
              testID={`payout-cancel-${payout.id}`}
            />
          </View>
        ) : null}
      </Row>

      <ConfirmDialog
        open={confirmingRetry}
        title="Retry this payout?"
        message={`${formatMoney(payout.amount)} (${payout.payoutNumber}) will be submitted to the payment provider again.${
          payout.status === 'UNKNOWN'
            ? ' Its outcome is unknown. It is re-sent under the same provider key, so a transfer that already landed is returned rather than made again.'
            : ''
        }`}
        confirmLabel="Retry payout"
        cancelLabel="Not now"
        loading={retry.isPending}
        onCancel={() => setConfirmingRetry(false)}
        onConfirm={() =>
          retry.mutate({ payoutId: payout.id }, { onSettled: () => setConfirmingRetry(false) })
        }
        testID={`payout-retry-confirm-${payout.id}`}
      />

      <Sheet
        open={cancelling}
        onClose={closeCancel}
        title="Cancel this payout?"
        testID={`payout-cancel-sheet-${payout.id}`}
        footer={
          <>
            <Button
              title="Cancel payout"
              variant="danger"
              disabled={!reason.trim()}
              loading={cancel.isPending}
              onPress={() =>
                cancel.mutate(
                  { payoutId: payout.id, reason: reason.trim() },
                  {
                    onSuccess: () => {
                      setCancelling(false);
                      setReason('');
                    },
                  },
                )
              }
              testID={`payout-cancel-confirm-${payout.id}`}
            />
            <Button title="Keep it" variant="secondary" onPress={closeCancel} disabled={cancel.isPending} />
          </>
        }
      >
        <View style={{ gap: spacing.md }}>
          <AppText variant="small" color={colors.muted}>
            {formatMoney(payout.amount)} will return to the payee&apos;s payable balance. This only works
            before the payout has been sent to the provider.
          </AppText>
          {cancel.isError && !reasonError ? <Alert tone="danger">{messageOf(cancel.error)}</Alert> : null}
          <Input
            label="Reason"
            value={reason}
            onChangeText={setReason}
            maxLength={300}
            error={reasonError}
            editable={!cancel.isPending}
            testID={`payout-cancel-reason-${payout.id}`}
          />
        </View>
      </Sheet>
    </View>
  );
}
