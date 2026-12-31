import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useCashfreeCheckout, isUsableCashfreeCheckout } from '@/features/payments/useCashfreeCheckout';
import {
  FEE_STATE_LABEL,
  FEE_STATE_TONE,
  feeDate,
  useMyPlatformFee,
  usePayPlatformFee,
  useVerifyPlatformFee,
} from '@/features/vendor/usePlatformFee';
import { vendorKeys } from '@/features/vendor/useVendor';

/**
 * The annual platform fee, for the seller.
 *
 * WHAT THIS PAGE DOES NOT DO
 * --------------------------
 * It never sends an amount, a period or a split: the server reads the fee from
 * its settings, and the payment is never split — it is VTECH's own revenue.
 *
 * It never declares a payment successful. Finishing in Cashfree asks the
 * SERVER to confirm with Cashfree; the server's webhook and its sweep do the
 * same independently. Until one of them has, the page says "confirming".
 */

const PAYMENT_STATUS_LABEL = {
  INITIATED: 'Started',
  PENDING: 'Awaiting payment',
  PAID: 'Paid',
  FAILED: 'Not completed',
  CANCELLED: 'Cancelled',
  REFUNDED: 'Refunded',
};

function stateDetail(fee) {
  switch (fee.state) {
    case 'ACTIVE':
      return `Paid through ${feeDate(fee.paidThrough)}. Renewal opens on ${feeDate(fee.renewalOpensAt)}.`;
    case 'RENEWAL_DUE':
      return `Paid through ${feeDate(fee.paidThrough)}. Renew now: the new period starts when the current one ends, so no paid time is lost.`;
    case 'DUE':
      return fee.dueAt
        ? `Your first payment is due on ${feeDate(fee.dueAt)}.`
        : 'No due date has been set for you yet. You can pay now; your period starts on the day you pay.';
    case 'GRACE':
      return `Overdue since ${feeDate(fee.dueAt)}. You can keep selling until ${feeDate(fee.graceEndsAt)}.`;
    case 'LAPSED':
      return 'New selling is paused until the fee is paid. Your existing orders, refunds, replacements and payouts are not affected.';
    case 'WAIVED':
      return `Waived until ${feeDate(fee.waivedUntil)}.`;
    default:
      return 'The annual platform fee does not apply to your account right now.';
  }
}

export function VendorPlatformFee() {
  useDocumentTitle('Annual platform fee');
  const overview = useMyPlatformFee();
  const pay = usePayPlatformFee();
  const verify = useVerifyPlatformFee();
  const cashfree = useCashfreeCheckout();
  const [accepted, setAccepted] = useState(false);
  const [notice, setNotice] = useState(null);
  // One "Pay" at a time: a double click must not open two attempts.
  const starting = useRef(false);
  // Back from the gateway (or a refresh): ask the server once per attempt.
  const returnVerified = useRef(new Set());

  const data = overview.data;
  const fee = data?.fee;
  const open = data?.openPayment ?? null;

  const verifyMutate = verify.mutate;
  useEffect(() => {
    if (!open || returnVerified.current.has(open.id)) return;
    returnVerified.current.add(open.id);
    verifyMutate({ paymentId: open.id }, { onSettled: () => overview.refetch() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open?.id, verifyMutate]);

  // While an attempt is open, keep asking: the webhook may land at any moment.
  const refetch = overview.refetch;
  useEffect(() => {
    if (!open) return undefined;
    const timer = setInterval(() => refetch(), 5_000);
    return () => clearInterval(timer);
  }, [open, refetch]);

  /**
   * The attempt that was open has gone (paid, failed or expired). The read that
   * showed it gone can straddle the webhook — the state read before it, the
   * payments after — so ask once more for a consistent answer, and refresh
   * `/vendor/me`, whose fee block the selling-paused banner reads.
   */
  const queryClient = useQueryClient();
  const lastOpenId = useRef(null);
  const openId = open?.id ?? null;
  useEffect(() => {
    const closed = lastOpenId.current !== null && openId === null;
    lastOpenId.current = openId;
    if (!closed) return;
    refetch();
    queryClient.invalidateQueries({ queryKey: vendorKeys.me });
  }, [openId, refetch, queryClient]);

  if (overview.isLoading) {
    return (
      <Container className="flex items-center gap-2 py-16 text-sm text-muted">
        <Spinner size="sm" /> Loading your platform fee…
      </Container>
    );
  }

  if (overview.isError || !fee) {
    return (
      <Container className="py-8">
        <Alert tone="danger" title="The platform fee could not be loaded">
          {overview.error?.message ?? 'Please try again.'}
        </Alert>
      </Container>
    );
  }

  const openCheckout = (payment, checkout) => {
    setNotice(null);
    if (isUsableCashfreeCheckout(checkout)) {
      cashfree.open(checkout, {
        onSuccess: (providerPayload) =>
          verify.mutate(
            { paymentId: payment.id, providerPayload },
            {
              onSuccess: (result) => {
                if (result?.payment?.status === 'PAID') setNotice('paid');
                else setNotice('confirming');
              },
              onError: () => setNotice('confirming'),
            },
          ),
        onDismiss: () => {
          setNotice('dismissed');
          overview.refetch();
        },
      });
      return;
    }
    if (checkout?.redirectUrl) {
      window.location.assign(checkout.redirectUrl);
      return;
    }
    setNotice('confirming');
  };

  const startPayment = () => {
    if (starting.current || !accepted) return;
    starting.current = true;
    pay.mutate(
      { termsVersion: fee.termsVersion },
      {
        onSuccess: (result) => openCheckout(result.payment, result.checkout),
        onSettled: () => {
          starting.current = false;
        },
      },
    );
  };

  const busy = pay.isPending || cashfree.busy || verify.isPending;

  return (
    <Container className="flex max-w-3xl flex-col gap-6 py-8">
      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Seller workspace</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Annual platform fee</h1>
        <p className="mt-2 text-sm text-muted">
          A yearly fee you pay to the platform for selling access. It is separate from your sales:
          there is no commission on your products, and the fee is never deducted from your earnings.
        </p>
      </header>

      {!fee.enabled ? (
        <Alert tone="info" title="Not being collected">
          The annual platform fee is not being collected at the moment. Nothing is due.
        </Alert>
      ) : (
        <Card className="flex flex-col gap-4 p-6" data-fee-state={fee.state}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm text-muted">Status</p>
              <Badge tone={FEE_STATE_TONE[fee.state] ?? 'neutral'} data-testid="fee-state">
                {FEE_STATE_LABEL[fee.state] ?? fee.state}
              </Badge>
            </div>
            <div className="text-right">
              <p className="text-sm text-muted">Annual fee</p>
              <p className="text-xl font-semibold" data-testid="fee-amount">
                {formatMoney(fee.amount)}
              </p>
            </div>
          </div>
          <p className="text-sm" data-testid="fee-detail">
            {stateDetail(fee)}
          </p>

          {notice === 'paid' && (
            <Alert tone="success" title="Payment received">
              Thank you. Your selling access is up to date.
            </Alert>
          )}
          {notice === 'confirming' && (
            <Alert tone="info" title="Confirming your payment">
              We are confirming your payment with the payment gateway. This page updates by itself.
            </Alert>
          )}
          {notice === 'dismissed' && (
            <Alert tone="info" title="Payment not finished">
              The payment window was closed. Nothing was charged; you can try again.
            </Alert>
          )}
          {pay.isError && (
            <Alert tone="danger" title="The payment could not be started">
              {pay.error?.message ?? 'Please try again.'}
            </Alert>
          )}
          {cashfree.loadError && (
            <Alert tone="danger" title="The payment window could not be opened">
              {cashfree.loadError.message}
            </Alert>
          )}

          {open ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm">
                A payment of {formatMoney(open.amount)} is in progress ({PAYMENT_STATUS_LABEL[open.status]}).
              </p>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                isLoading={cashfree.busy}
                onClick={() => openCheckout(open, data.checkout)}
              >
                Continue payment
              </Button>
            </div>
          ) : (
            fee.canPay && (
              <div className="flex flex-col gap-3 border-t border-border-subtle pt-4">
                {fee.nextPeriod && (
                  <p className="text-sm">
                    This payment covers {fee.periodMonths} months:{' '}
                    <strong>
                      {feeDate(fee.nextPeriod.from)} to {feeDate(fee.nextPeriod.to)}
                    </strong>
                    .
                  </p>
                )}
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={accepted}
                    onChange={(event) => setAccepted(event.target.checked)}
                    data-testid="fee-accept-terms"
                  />
                  <span>
                    I accept the{' '}
                    <Link to="/seller-terms" className="underline" target="_blank" rel="noreferrer">
                      Seller Terms
                    </Link>{' '}
                    (version {fee.termsVersion}), including the annual platform fee.
                  </span>
                </label>
                <div>
                  <Button onClick={startPayment} disabled={!accepted || busy} isLoading={pay.isPending}>
                    Pay {formatMoney(fee.amount)}
                  </Button>
                </div>
              </div>
            )
          )}
        </Card>
      )}

      <Card className="p-6">
        <h2 className="text-base font-semibold">Payment history</h2>
        {data.payments.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No platform fee payments yet.</p>
        ) : (
          <table className="mt-3 w-full text-left text-sm" data-testid="fee-history">
            <thead className="text-muted">
              <tr>
                <th className="py-1 font-medium">Date</th>
                <th className="py-1 font-medium">Amount</th>
                <th className="py-1 font-medium">Status</th>
                <th className="py-1 font-medium">Period</th>
              </tr>
            </thead>
            <tbody>
              {data.payments.map((payment) => (
                <tr key={payment.id} className="border-t border-border-subtle">
                  <td className="py-1.5">{feeDate(payment.paidAt ?? payment.createdAt)}</td>
                  <td className="py-1.5">{formatMoney(payment.amount)}</td>
                  <td className="py-1.5">
                    {PAYMENT_STATUS_LABEL[payment.status] ?? payment.status}
                    {payment.duplicateCapture ? ' (duplicate, refunded)' : ''}
                  </td>
                  <td className="py-1.5">
                    {payment.periodFrom ? `${feeDate(payment.periodFrom)} – ${feeDate(payment.periodTo)}` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </Container>
  );
}

export default VendorPlatformFee;
