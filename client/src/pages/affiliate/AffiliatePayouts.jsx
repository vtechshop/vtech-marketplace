import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useAffiliateProfile } from '@/features/affiliate/useAffiliate';
import {
  useAffiliateBalance,
  useAffiliatePayouts,
  useRequestAffiliatePayout,
  useSetAffiliateDestination,
} from '@/features/settlement/useSettlement';
import {
  payoutLabel,
  PAYOUT_TONES,
  destinationLabel,
  DESTINATION_TONES,
  newIdempotencyKey,
} from '@/features/settlement/settlementDisplay';

/**
 * ==========================================================================
 *  THE AFFILIATE'S MONEY.
 * ==========================================================================
 *
 * THE WHOLE COMMISSION LIFECYCLE IS SHOWN, NOT JUST THE PAYABLE PART
 * -----------------------------------------------------------------
 * An affiliate looking at "₹0 available" needs to see the ₹4,000 sitting in
 * `approved` to understand that they have earned it and are waiting for the
 * return window — otherwise the page reads as "you have earned nothing", which
 * is both wrong and the fastest route to a support ticket.
 *
 * So all five states are on the page: pending, approved, payable, paid,
 * reversed. Each with the sentence that explains what it means.
 *
 * SEPARATE FROM SELLER MONEY
 * --------------------------
 * This page never touches the settlement ledger. An affiliate's balance is
 * derived from their commissions; a seller's from ledger entries. An account
 * that is both has two balances, two payouts and two pages — which is the
 * design, not duplication.
 *
 * REUSES THE PHASE H SHAPE. The layout, the tone helpers and the hook
 * conventions are the same as `AffiliateCommissions`, so the payout screen
 * reads as part of the same programme rather than a bolted-on finance module.
 */

/** The destination form. Same contract as the seller's — see VendorSettlements. */
function DestinationForm({ destination, open, onClose }) {
  const [form, setForm] = useState({
    accountHolderName: destination?.accountHolderName ?? '',
    accountNumber: '',
    confirmAccountNumber: '',
    ifsc: destination?.ifsc ?? '',
    bankName: destination?.bankName ?? '',
  });

  const save = useSetAffiliateDestination();
  const set = (field) => (event) =>
    setForm((current) => ({ ...current, [field]: event.target.value }));

  const mismatch =
    form.confirmAccountNumber.length > 0 && form.accountNumber !== form.confirmAccountNumber;

  const ready =
    form.accountHolderName.trim().length > 1 &&
    /^\d{6,20}$/.test(form.accountNumber) &&
    !mismatch &&
    /^[A-Z]{4}0[A-Z0-9]{6}$/.test(form.ifsc.toUpperCase());

  const submit = async () => {
    await save.mutateAsync({
      accountHolderName: form.accountHolderName.trim(),
      accountNumber: form.accountNumber,
      confirmAccountNumber: form.confirmAccountNumber,
      ifsc: form.ifsc.toUpperCase(),
      ...(form.bankName.trim() && { bankName: form.bankName.trim() }),
    });
    setForm((current) => ({ ...current, accountNumber: '', confirmAccountNumber: '' }));
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={destination ? 'Change payout destination' : 'Add payout destination'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!ready} isLoading={save.isPending}>
            Save destination
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Input
          label="Account holder name"
          value={form.accountHolderName}
          onChange={set('accountHolderName')}
        />
        <Input
          label="Account number"
          type="password"
          autoComplete="off"
          value={form.accountNumber}
          onChange={set('accountNumber')}
        />
        <Input
          label="Confirm account number"
          autoComplete="off"
          value={form.confirmAccountNumber}
          onChange={set('confirmAccountNumber')}
          error={mismatch ? 'The account numbers do not match' : undefined}
        />
        <Input
          label="IFSC"
          value={form.ifsc}
          onChange={(event) => setForm((c) => ({ ...c, ifsc: event.target.value.toUpperCase() }))}
        />
        <Input label="Bank name (optional)" value={form.bankName} onChange={set('bankName')} />

        <p className="text-xs text-muted">
          Your account number is sent to our payment partner and is never stored by this platform.
          We keep only the last four digits.
        </p>

        {save.isError && <Alert tone="danger">{save.error.message}</Alert>}
      </div>
    </Modal>
  );
}

function CommissionState({ label, amount, description, tone = 'neutral', emphasis = false }) {
  return (
    <Card className={emphasis ? 'border-brand-200' : undefined}>
      <Card.Body>
        <div className="flex items-center gap-2">
          <span className={emphasis ? 'font-display text-[1.75rem] font-semibold tracking-tight tabular-nums text-ink' : 'font-display text-xl font-semibold tabular-nums text-ink'}>
            {formatMoney(amount)}
          </span>
          {tone !== 'neutral' && <Badge tone={tone}>{label}</Badge>}
        </div>
        {tone === 'neutral' && <p className="mt-1 font-medium text-ink">{label}</p>}
        <p className="mt-1 text-xs text-muted">{description}</p>
      </Card.Body>
    </Card>
  );
}

export function AffiliatePayouts() {
  useDocumentTitle('Affiliate payouts');

  const [showDestination, setShowDestination] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(null);

  const balanceQuery = useAffiliateBalance();
  const payouts = useAffiliatePayouts({ page: 1, limit: 10 });
  const requestPayout = useRequestAffiliatePayout();
  // A suspended affiliate reads this page; only an ACTIVE one may change it.
  const profileQuery = useAffiliateProfile();
  const canChange = profileQuery.data?.affiliate?.status === 'ACTIVE';

  if (balanceQuery.isPending) {
    return (
      <Container>
        <div className="flex items-center gap-2 py-12 text-sm text-muted">
          <Spinner size="sm" /> Loading your commission…
        </div>
      </Container>
    );
  }

  if (balanceQuery.isError) {
    return (
      <Container>
        <Alert tone="danger" title="Could not load your commission">
          <p>{balanceQuery.error.message}</p>
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            onClick={() => balanceQuery.refetch()}
          >
            Try again
          </Button>
        </Alert>
      </Container>
    );
  }

  const { balance, destination } = balanceQuery.data;
  const canRequest = canChange && balance.available > 0 && destination?.isPayable;

  const openPayout = () => {
    setIdempotencyKey(newIdempotencyKey('affiliate'));
    setConfirming(true);
  };

  const submitPayout = async () => {
    await requestPayout.mutateAsync({ idempotencyKey });
    setConfirming(false);
  };

  return (
    <Container className="flex flex-col gap-6">
      {profileQuery.data?.affiliate && !canChange && (
        <Alert tone="warning" title="View only">
          <p>
            Your affiliate account is not active, so payouts cannot be requested and bank details
            cannot be changed. Your earnings and payout history remain available to view.
          </p>
        </Alert>
      )}
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Payouts</h1>
        <p className="mt-1 text-sm text-muted">
          Commission is approved when the order is delivered, and becomes payable once the return
          window closes.
        </p>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <CommissionState
          label="Available now"
          amount={balance.available}
          description="Ready to pay out to your bank."
          tone="success"
          emphasis
        />
        <CommissionState
          label="Approved"
          amount={balance.approved}
          description="Earned, waiting for the return window to close."
          tone="warning"
        />
        <CommissionState
          label="Pending"
          amount={balance.pending}
          description="Orders paid for but not yet delivered."
        />
        <CommissionState
          label="Paid to date"
          amount={balance.paid}
          description="Everything we have sent you."
        />
      </div>

      {balance.processing > 0 && (
        <Alert tone="brand">
          {formatMoney(balance.processing)} is currently being paid out to your bank.
        </Alert>
      )}

      {/*
        Reversed commission is shown rather than quietly netted away. An
        affiliate whose balance dropped is owed the explanation, and hiding it
        makes the figure look like a mistake.
      */}
      {balance.reversed > 0 && (
        <Alert tone="warning" title="Some commission was reversed">
          {formatMoney(balance.reversed)} was taken back because those orders were refunded or
          cancelled.
        </Alert>
      )}

      <Card>
        <Card.Header title="Get paid" />
        <Card.Body className="flex flex-col gap-3">
          {destination ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm text-ink">
                  {destination.bankName ?? 'Bank account'} {destination.maskedAccount}
                </p>
                <p className="text-xs text-muted">
                  {destination.accountHolderName} · {destination.ifsc}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={DESTINATION_TONES[destination.status] ?? 'neutral'}>
                  {destinationLabel(destination.status)}
                </Badge>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!canChange}
                  onClick={() => setShowDestination(true)}
                >
                  Change
                </Button>
              </div>
            </div>
          ) : (
            <Alert tone="warning" title="Add your bank details">
              <p>We need somewhere to send your commission before you can request a payout.</p>
              <Button
                size="sm"
                className="mt-2"
                disabled={!canChange}
                onClick={() => setShowDestination(true)}
              >
                Add bank details
              </Button>
            </Alert>
          )}

          {requestPayout.isError && <Alert tone="danger">{requestPayout.error.message}</Alert>}
        </Card.Body>
        <Card.Footer>
          <Button disabled={!canRequest} onClick={openPayout}>
            Request {formatMoney(balance.available)}
          </Button>
        </Card.Footer>
      </Card>

      <Card>
        <Card.Header title="Payout history" />
        <Card.Body>
          {payouts.isPending && <Spinner size="sm" />}
          {payouts.data?.items.length === 0 && (
            <EmptyState title="No payouts yet" description="Your payouts will be listed here." />
          )}
          <ul className="flex flex-col gap-2">
            {payouts.data?.items.map((payout) => (
              <li
                key={payout.id}
                className="flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-2 last:border-0"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{formatMoney(payout.amount)}</span>
                    <Badge tone={PAYOUT_TONES[payout.status] ?? 'neutral'}>
                      {payoutLabel(payout.status)}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted">
                    {payout.payoutNumber} · {payout.lineCount} commission
                    {payout.lineCount === 1 ? '' : 's'} ·{' '}
                    {new Date(payout.requestedAt).toLocaleDateString()}
                  </p>
                  {payout.failureReason && (
                    <p className="mt-1 text-xs text-danger">{payout.failureReason}</p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card.Body>
      </Card>

      {showDestination && (
        <DestinationForm destination={destination} open onClose={() => setShowDestination(false)} />
      )}

      <Modal
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Request this payout?"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button onClick={submitPayout} isLoading={requestPayout.isPending}>
              Yes, pay me
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          {formatMoney(balance.available)} will be sent to{' '}
          {destination?.bankName ?? 'your bank account'} {destination?.maskedAccount}.
        </p>
      </Modal>
    </Container>
  );
}

export default AffiliatePayouts;
