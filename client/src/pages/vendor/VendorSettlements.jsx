import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useScrollToHash } from '@/hooks/useScrollToHash';
import { EasySplitOnboarding } from '@/features/settlement/EasySplitOnboarding';
import { formatMoney } from '@/lib/money';
import {
  useSellerBalance,
  useSellerGatewaySettlements,
  useSellerStatement,
  useSellerPayouts,
  useRequestSellerPayout,
  useSetSellerDestination,
} from '@/features/settlement/useSettlement';
import {
  entryLabel,
  ENTRY_TONES,
  payoutLabel,
  PAYOUT_TONES,
  destinationLabel,
  DESTINATION_TONES,
  newIdempotencyKey,
} from '@/features/settlement/settlementDisplay';

/**
 * ==========================================================================
 *  THE SELLER'S MONEY — Cashfree Easy Split.
 * ==========================================================================
 *
 * HOW A SELLER IS PAID FOR A PRODUCT SALE
 * ---------------------------------------
 * The buyer pays once through Cashfree, and Cashfree Easy Split allocates each
 * seller's share directly to that seller's bank account. The platform takes a
 * 0% product commission and does not hold, release or pay out that money. A
 * seller's share is their goods after their share of any discount, plus their
 * tax and delivery charge, less any affiliate commission; Cashfree's charges
 * are the seller's. So this page leads with what Cashfree settled, sale by
 * sale (`GET /vendor/settlements/gateway`, models/GatewaySettlement.js), and
 * says nothing about holds, release dates or "paying out".
 *
 * SALES NOT SETTLED BY CASHFREE
 * -----------------------------
 * Sales paid before Cashfree Easy Split, or by another method, were recorded
 * in the seller ledger, and that balance is still withdrawn on request. It is
 * shown in its own section, only when the seller has any of it, and is never
 * presented as how Cashfree sales are paid. Its figures and payouts are the
 * server's; the wording avoids "on hold", "next release" and "paying out".
 *
 * EVERY FIGURE COMES FROM THE SERVER
 * ----------------------------------
 * Nothing on this page adds two amounts together. `formatMoney` renders paise;
 * it does not calculate.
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
 * The fields are cleared on success and the account number is never rendered
 * back: what returns from the server is the masked form, and that is all this
 * component ever displays afterwards.
 */
function DestinationForm({ destination, open, onClose }) {
  const [form, setForm] = useState({
    accountHolderName: destination?.accountHolderName ?? '',
    accountNumber: '',
    confirmAccountNumber: '',
    ifsc: destination?.ifsc ?? '',
    bankName: destination?.bankName ?? '',
  });

  const save = useSetSellerDestination();
  const set = (field) => (event) => setForm((current) => ({ ...current, [field]: event.target.value }));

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

    // Drop the number from memory the moment it is no longer needed.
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
        {destination && (
          <Alert tone="warning" title="Payouts pause briefly after a change">
            Changing where your money goes puts a short hold on payouts, so you have time to notice
            if it was not you who changed it.
          </Alert>
        )}

        <Input
          label="Account holder name"
          value={form.accountHolderName}
          onChange={set('accountHolderName')}
          hint="Exactly as it appears on the bank account."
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
          We keep only the last four digits so you can recognise the account.
        </p>

        {save.isError && <Alert tone="danger">{save.error.message}</Alert>}
      </div>
    </Modal>
  );
}

/* ========================================================================== *
 * The page
 * ========================================================================== */

/** A Cashfree-settled sale's state, as the server records it. */
const GATEWAY_STATUS = Object.freeze({
  CAPTURED: { label: 'Settled by Cashfree', tone: 'success' },
  PARTIALLY_REFUNDED: { label: 'Partly refunded', tone: 'warning' },
  REFUNDED: { label: 'Refunded', tone: 'neutral' },
});

/**
 * The states of a ledger line for a sale NOT settled by Cashfree, in this
 * page's own words — not "on hold" or "paying out", which describe a hold and
 * payout model Cashfree sales do not use.
 */
const LEGACY_STATE = Object.freeze({
  HELD: { label: 'Not yet available', tone: 'neutral' },
  PAYABLE: { label: 'Available', tone: 'success' },
  PROCESSING: { label: 'Withdrawal in progress', tone: 'brand' },
  PAID: { label: 'Withdrawn', tone: 'neutral' },
});
const legacyState = (state) => LEGACY_STATE[state] ?? { label: state ?? '', tone: 'neutral' };

/** Statement filters: the server's enums, labelled as above. */
const STATE_FILTERS = [
  { value: '', label: 'Any state' },
  ...['HELD', 'PAYABLE', 'PROCESSING', 'PAID'].map((value) => ({ value, label: legacyState(value).label })),
];

const TYPE_FILTERS = [
  { value: '', label: 'Any kind' },
  ...[
    'SELLER_EARNING',
    'SELLER_REVERSAL',
    'AFFILIATE_DEDUCTION',
    'AFFILIATE_DEDUCTION_REVERSAL',
    'PLATFORM_FEE',
    'PLATFORM_FEE_REVERSAL',
  ].map((value) => ({ value, label: entryLabel(value) })),
];

const EARNINGS_COPY = Object.freeze({
  INTRO:
    'Buyers pay through Cashfree, and Cashfree Easy Split settles your share of each sale directly to your bank account. There is no commission on your product sales, and the platform does not hold this money. Your share includes your delivery charge and tax; Cashfree’s charges are borne by you, and any affiliate commission is deducted from your share.',
  GATEWAY_TITLE: 'Cashfree settlements',
  GATEWAY_DESCRIPTION: 'Each sale Cashfree Easy Split settled to you, with what it was made of.',
  GROSS_LABEL: 'Settled by Cashfree',
  GROSS_DESCRIPTION: 'Your share of every sale, as sent to Cashfree to settle to you.',
  AFFILIATE_LABEL: 'Affiliate commission',
  AFFILIATE_DESCRIPTION: 'Deducted from your share and paid to the referring affiliate.',
  REFUNDED_LABEL: 'Refunded',
  REFUNDED_DESCRIPTION: 'Refunds to buyers, taken from your share by Cashfree.',
  NET_LABEL: 'Net',
  NET_DESCRIPTION: 'After refunds and the Cashfree charges reported so far.',
  FEE_UNKNOWN: 'Not reported yet',
  EMPTY_TITLE: 'No Cashfree settlements yet',
  EMPTY_DESCRIPTION: 'Sales paid through Cashfree Easy Split are listed here once they are paid.',
  LEGACY_TITLE: 'Sales not settled by Cashfree',
  LEGACY_DESCRIPTION:
    'Sales paid before Cashfree Easy Split, or by another payment method, were recorded here by the platform, and their balance is sent to your bank account when you request it. Cashfree Easy Split sales are not part of this balance.',
  AVAILABLE_LABEL: 'Available to withdraw',
  AVAILABLE_DESCRIPTION: 'Can be sent to your bank account on request.',
  PENDING_LABEL: 'Not yet available',
  PENDING_DESCRIPTION: 'Recorded, and not yet available to withdraw.',
  PROCESSING_LABEL: 'Withdrawal in progress',
  PROCESSING_DESCRIPTION: 'Requested, and being transferred to your bank.',
  PAID_LABEL: 'Withdrawn to date',
  PAID_DESCRIPTION: 'Everything withdrawn to your bank so far.',
});

function MoneyCard({ label, amount, value, description, tone = 'neutral', emphasis = false }) {
  return (
    <Card className={emphasis ? 'border-brand-200' : undefined}>
      <Card.Body>
        <div className="flex items-center gap-2">
          <span className={emphasis ? 'font-display text-[1.75rem] font-semibold tracking-tight tabular-nums text-ink' : 'font-display text-xl font-semibold tabular-nums text-ink'}>
            {value ?? formatMoney(amount)}
          </span>
          {tone !== 'neutral' && <Badge tone={tone}>{label}</Badge>}
        </div>
        {tone === 'neutral' && <p className="mt-1 font-medium text-ink">{label}</p>}
        <p className="mt-1 text-xs text-muted">{description}</p>
      </Card.Body>
    </Card>
  );
}

/** One line of a sale's breakdown. A deduction is shown with a minus sign. */
function Part({ label, amount, minus = false, text }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className="tabular-nums text-ink">{text ?? `${minus && amount > 0 ? '−' : ''}${formatMoney(amount)}`}</dd>
    </div>
  );
}

function Pager({ label, pagination, onPage }) {
  if (!pagination || pagination.totalPages <= 1) return null;
  return (
    <nav aria-label={label} className="mt-3 flex items-center justify-between gap-3">
      <Button variant="secondary" size="sm" disabled={!pagination.hasPrevPage} onClick={() => onPage(-1)}>
        Previous
      </Button>
      <span className="text-sm tabular-nums text-muted">
        Page {pagination.page} of {pagination.totalPages}
      </span>
      <Button variant="secondary" size="sm" disabled={!pagination.hasNextPage} onClick={() => onPage(1)}>
        Next
      </Button>
    </nav>
  );
}

/* --- Cashfree settlements -------------------------------------------------- */

function CashfreeSettlements() {
  const [page, setPage] = useState(1);
  const settlements = useSellerGatewaySettlements({ page, limit: 10 });
  const totals = settlements.data?.totals;

  return (
    <section className="flex flex-col gap-3" aria-labelledby="cashfree-settlements" data-testid="cashfree-settlements">
      {totals && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MoneyCard
            label={EARNINGS_COPY.GROSS_LABEL}
            amount={totals.grossSettled}
            description={EARNINGS_COPY.GROSS_DESCRIPTION}
            tone="success"
            emphasis
          />
          <MoneyCard
            label={EARNINGS_COPY.AFFILIATE_LABEL}
            amount={totals.affiliateDeduction}
            description={EARNINGS_COPY.AFFILIATE_DESCRIPTION}
          />
          <MoneyCard
            label={EARNINGS_COPY.REFUNDED_LABEL}
            amount={totals.refundedAmount}
            description={EARNINGS_COPY.REFUNDED_DESCRIPTION}
          />
          <MoneyCard label={EARNINGS_COPY.NET_LABEL} amount={totals.netSettled} description={EARNINGS_COPY.NET_DESCRIPTION} />
        </div>
      )}

      <Card>
        <Card.Header title={<span id="cashfree-settlements">{EARNINGS_COPY.GATEWAY_TITLE}</span>} description={EARNINGS_COPY.GATEWAY_DESCRIPTION} />
        <Card.Body>
          {settlements.isPending && <Spinner size="sm" />}

          {settlements.isError && (
            <Alert tone="danger" title="Could not load your Cashfree settlements">
              <p>{settlements.error.message}</p>
              <Button variant="secondary" size="sm" className="mt-2" onClick={() => settlements.refetch()}>
                Try again
              </Button>
            </Alert>
          )}

          {!settlements.isError && settlements.data?.items.length === 0 && (
            <EmptyState title={EARNINGS_COPY.EMPTY_TITLE} description={EARNINGS_COPY.EMPTY_DESCRIPTION} />
          )}

          <ul className="flex flex-col gap-3">
            {!settlements.isError &&
              settlements.data?.items.map((sale) => {
                const status = GATEWAY_STATUS[sale.status] ?? { label: sale.status, tone: 'neutral' };
                return (
                  <li key={sale.id} className="border-b border-border-subtle pb-3 text-sm last:border-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-ink">{sale.orderNumber ?? '—'}</span>
                        <Badge tone={status.tone}>{status.label}</Badge>
                      </div>
                      <span className="font-medium tabular-nums text-ink">{formatMoney(sale.netSettled)}</span>
                    </div>
                    {sale.capturedAt && (
                      <p className="mt-0.5 text-xs text-muted">{new Date(sale.capturedAt).toLocaleDateString()}</p>
                    )}
                    <dl className="mt-2 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
                      <Part label="Goods" amount={sale.goods} />
                      {sale.discount > 0 && <Part label="Your share of the discount" amount={sale.discount} minus />}
                      <Part label="Tax" amount={sale.tax} />
                      <Part label="Delivery charge" amount={sale.delivery} />
                      {sale.affiliateDeduction > 0 && (
                        <Part label="Affiliate commission" amount={sale.affiliateDeduction} minus />
                      )}
                      <Part label="Product commission" amount={sale.productCommission} />
                      <Part label="Settled by Cashfree" amount={sale.grossSettled} />
                      <Part
                        label="Cashfree charges"
                        amount={sale.gatewayFee ?? 0}
                        minus
                        text={sale.gatewayFee === null || sale.gatewayFee === undefined ? EARNINGS_COPY.FEE_UNKNOWN : undefined}
                      />
                      {sale.refundedAmount > 0 && <Part label="Refunded" amount={sale.refundedAmount} minus />}
                      {sale.pendingRefundAmount > 0 && (
                        <Part label="Refund being processed" amount={sale.pendingRefundAmount} minus />
                      )}
                    </dl>
                  </li>
                );
              })}
          </ul>

          <Pager
            label="Cashfree settlements pagination"
            pagination={settlements.data?.pagination}
            onPage={(step) => setPage((current) => current + step)}
          />
        </Card.Body>
      </Card>
    </section>
  );
}

/* --- The page ------------------------------------------------------------ */

export function VendorSettlements() {
  useDocumentTitle('Earnings');

  const [showDestination, setShowDestination] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /**
   * ONE key per attempt, generated when the dialog opens, reused for every
   * press inside it, so a double-click resolves to the same request.
   */
  const [idempotencyKey, setIdempotencyKey] = useState(null);

  const balanceQuery = useSellerBalance();
  /** Paged and filtered on the server; nothing is filtered in the browser. */
  const [statementPage, setStatementPage] = useState(1);
  const [entryState, setEntryState] = useState('');
  const [entryType, setEntryType] = useState('');

  const statement = useSellerStatement({
    page: statementPage,
    limit: 20,
    ...(entryState && { state: entryState }),
    ...(entryType && { type: entryType }),
  });
  const payouts = useSellerPayouts({ page: 1, limit: 10 });
  const requestPayout = useRequestSellerPayout();

  // "Bank Details" on the Orders page links to #get-paid; land on that card once it exists.
  useScrollToHash('get-paid', balanceQuery.isSuccess);

  if (balanceQuery.isPending) {
    return (
      <Container>
        <div className="flex items-center gap-2 py-12 text-sm text-muted">
          <Spinner size="sm" /> Loading your earnings…
        </div>
      </Container>
    );
  }

  if (balanceQuery.isError) {
    return (
      <Container>
        <Alert tone="danger" title="Could not load your earnings">
          <p>{balanceQuery.error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => balanceQuery.refetch()}>
            Try again
          </Button>
        </Alert>
      </Container>
    );
  }

  const { balance, terms, destination } = balanceQuery.data;

  /**
   * Shown only to a seller who has a balance or payouts from sales not settled
   * by Cashfree. A failed payout read keeps it, so the failure is said.
   */
  const hasLegacy =
    balance.lifetime.net !== 0 ||
    balance.lifetime.paid > 0 ||
    balance.available !== 0 ||
    balance.held > 0 ||
    balance.processing > 0 ||
    balance.recoverable > 0 ||
    payouts.isError ||
    (payouts.data?.items.length ?? 0) > 0;

  const canRequest =
    balance.available > 0 &&
    balance.available >= terms.minimumPayoutAmount &&
    destination?.isPayable &&
    terms.payoutRequestsOpen;

  const openPayout = () => {
    setIdempotencyKey(newIdempotencyKey('seller'));
    setConfirming(true);
  };

  const submitPayout = async () => {
    await requestPayout.mutateAsync({ idempotencyKey });
    setConfirming(false);
  };

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Earnings</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">{EARNINGS_COPY.INTRO}</p>
      </header>

      <CashfreeSettlements />

      {/* --- Bank details and Cashfree Easy Split registration ------------- */}
      <Card
        id="get-paid"
        tabIndex={-1}
        className="scroll-mt-24 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
        data-testid="get-paid"
      >
        <Card.Header
          title="Get paid"
          description="Cashfree Easy Split settles your share of each sale to the bank account you register with Cashfree below."
        />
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
                <Button variant="secondary" size="sm" onClick={() => setShowDestination(true)}>
                  Change
                </Button>
              </div>
            </div>
          ) : (
            <Alert tone="warning" title="Add your bank details">
              <p>The bank account any balance from sales not settled by Cashfree is sent to.</p>
              <Button size="sm" className="mt-2" onClick={() => setShowDestination(true)}>
                Add bank details
              </Button>
            </Alert>
          )}

          {/* Cashfree Easy Split registration; renders nothing where Easy Split is off. */}
          <EasySplitOnboarding />
        </Card.Body>
      </Card>

      {/* --- Sales not settled by Cashfree (the seller ledger) ------------- */}
      {hasLegacy && (
        <section className="flex flex-col gap-3" aria-labelledby="legacy-sales" data-testid="legacy-sales">
          <div>
            <h2 id="legacy-sales" className="text-lg font-semibold text-ink">
              {EARNINGS_COPY.LEGACY_TITLE}
            </h2>
            <p className="mt-1 max-w-3xl text-sm text-muted">{EARNINGS_COPY.LEGACY_DESCRIPTION}</p>
          </div>

          {/* The debt case, stated plainly rather than hidden behind a zero. */}
          {balance.recoverable > 0 && (
            <Alert tone="warning" title="Refunds exceed this balance">
              {formatMoney(balance.recoverable)} will be recovered from later sales recorded here. This
              happens when an order is refunded after it was withdrawn — nothing has been taken from
              your bank account.
            </Alert>
          )}

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <MoneyCard
              label={EARNINGS_COPY.AVAILABLE_LABEL}
              amount={balance.available}
              description={EARNINGS_COPY.AVAILABLE_DESCRIPTION}
              tone="success"
              emphasis
            />
            <MoneyCard
              label={EARNINGS_COPY.PENDING_LABEL}
              amount={balance.held}
              description={EARNINGS_COPY.PENDING_DESCRIPTION}
            />
            <MoneyCard
              label={EARNINGS_COPY.PROCESSING_LABEL}
              amount={balance.processing}
              description={EARNINGS_COPY.PROCESSING_DESCRIPTION}
            />
            <MoneyCard label={EARNINGS_COPY.PAID_LABEL} amount={balance.lifetime.paid} description={EARNINGS_COPY.PAID_DESCRIPTION} />
          </div>

          <Card>
            <Card.Header title="Withdraw this balance" />
            <Card.Body className="flex flex-col gap-2">
              {/* Every reason the button is disabled, said out loud. */}
              {!canRequest && (
                <p className="text-xs text-muted">
                  {!destination && 'Bank details are needed first: add them under Get paid above. '}
                  {destination && !terms.payoutRequestsOpen && 'Withdrawals are paused at the moment. '}
                  {destination && !destination.isPayable && 'This account is not verified yet. '}
                  {balance.available <= 0 && 'There is nothing available to withdraw. '}
                  {balance.available > 0 &&
                    balance.available < terms.minimumPayoutAmount &&
                    `The minimum withdrawal is ${formatMoney(terms.minimumPayoutAmount)}.`}
                </p>
              )}
              {requestPayout.isError && <Alert tone="danger">{requestPayout.error.message}</Alert>}
            </Card.Body>
            <Card.Footer>
              <Button disabled={!canRequest} onClick={openPayout}>
                Request {formatMoney(balance.available)}
              </Button>
            </Card.Footer>
          </Card>

          {/* --- Payout history ------------------------------------------- */}
          <Card>
            <Card.Header title="Payouts" description="Withdrawals of this balance to your bank account." />
            <Card.Body>
              {payouts.isPending && <Spinner size="sm" />}

              {/* A failed read is not an empty list. */}
              {payouts.isError && (
                <Alert tone="danger" title="Could not load your payouts">
                  <p>{payouts.error.message}</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-2"
                    isLoading={payouts.isFetching}
                    onClick={() => payouts.refetch()}
                  >
                    Try again
                  </Button>
                </Alert>
              )}

              {!payouts.isError && payouts.data?.items.length === 0 && (
                <EmptyState title="No payouts yet" description="Your payouts will be listed here." />
              )}
              <ul className="flex flex-col gap-2">
                {!payouts.isError &&
                  payouts.data?.items.map((payout) => (
                    <li
                      key={payout.id}
                      className="flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-2 last:border-0"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-ink">{formatMoney(payout.amount)}</span>
                          <Badge tone={PAYOUT_TONES[payout.status] ?? 'neutral'}>{payoutLabel(payout.status)}</Badge>
                        </div>
                        <p className="text-xs text-muted">
                          {payout.payoutNumber} · {new Date(payout.requestedAt).toLocaleDateString()}
                          {payout.destination?.last4 && ` · ••••${payout.destination.last4}`}
                        </p>
                        {payout.failureReason && <p className="mt-1 text-xs text-danger">{payout.failureReason}</p>}
                        {payout.status === 'UNKNOWN' && (
                          <p className="mt-1 text-xs text-muted">
                            We are confirming this with our payment partner. Your money is still reserved for it.
                          </p>
                        )}
                      </div>
                    </li>
                  ))}
              </ul>
            </Card.Body>
          </Card>

          {/* --- Statement ------------------------------------------------- */}
          <Card>
            <Card.Header title="Statement" description="Every sale, deduction and refund recorded in this balance." />
            <Card.Body>
              <div className="mb-3 flex flex-wrap gap-3">
                <Select
                  label="State"
                  value={entryState}
                  onChange={(event) => {
                    setEntryState(event.target.value);
                    setStatementPage(1);
                  }}
                  options={STATE_FILTERS}
                  containerClassName="w-full sm:w-56"
                />
                <Select
                  label="Kind"
                  value={entryType}
                  onChange={(event) => {
                    setEntryType(event.target.value);
                    setStatementPage(1);
                  }}
                  options={TYPE_FILTERS}
                  containerClassName="w-full sm:w-56"
                />
              </div>

              {statement.isPending && <Spinner size="sm" />}

              {statement.isError && (
                <Alert tone="danger" title="Could not load your statement">
                  <p>{statement.error.message}</p>
                  <Button variant="secondary" size="sm" className="mt-2" onClick={() => statement.refetch()}>
                    Try again
                  </Button>
                </Alert>
              )}

              {statement.data?.items.length === 0 && (
                <EmptyState
                  title={entryState || entryType ? 'Nothing matches' : 'Nothing yet'}
                  description={
                    entryState || entryType
                      ? 'No entries match these filters. Clear them to see everything.'
                      : 'Nothing has been recorded in this balance.'
                  }
                />
              )}
              <ul className="flex flex-col gap-2">
                {statement.data?.items.map((entry) => {
                  const state = legacyState(entry.state);
                  return (
                    <li
                      key={entry.id}
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2 text-sm last:border-0"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone={ENTRY_TONES[entry.type] ?? 'neutral'}>{entryLabel(entry.type)}</Badge>
                          <Badge tone={state.tone}>{state.label}</Badge>
                        </div>
                        <p className="mt-1 text-xs text-muted">
                          {entry.orderNumber ?? '—'} · {new Date(entry.createdAt).toLocaleDateString()}
                        </p>
                      </div>
                      <span className={entry.signedAmount < 0 ? 'font-medium text-danger' : 'font-medium text-ink'}>
                        {entry.signedAmount < 0 ? '−' : '+'}
                        {formatMoney(Math.abs(entry.signedAmount))}
                      </span>
                    </li>
                  );
                })}
              </ul>

              <Pager
                label="Statement pagination"
                pagination={statement.data?.pagination}
                onPage={(step) => setStatementPage((current) => current + step)}
              />
            </Card.Body>
          </Card>
        </section>
      )}

      {showDestination && (
        <DestinationForm destination={destination} open onClose={() => setShowDestination(false)} />
      )}

      {/* The confirmation names the amount and the account. */}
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
          {formatMoney(balance.available)} will be sent to {destination?.bankName ?? 'your bank account'}{' '}
          {destination?.maskedAccount}. Bank transfers usually arrive within a working day.
        </p>
      </Modal>
    </Container>
  );
}

export default VendorSettlements;
