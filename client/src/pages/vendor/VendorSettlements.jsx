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
import { formatMoney, formatRate } from '@/lib/money';
import {
  useSellerBalance,
  useSellerStatement,
  useSellerPayouts,
  useRequestSellerPayout,
  useSetSellerDestination,
} from '@/features/settlement/useSettlement';
import {
  entryLabel,
  ENTRY_TONES,
  stateLabel,
  STATE_TONES,
  payoutLabel,
  PAYOUT_TONES,
  destinationLabel,
  DESTINATION_TONES,
  newIdempotencyKey,
} from '@/features/settlement/settlementDisplay';
import {
  HOLD_COPY,
  heldDescription,
  holdSplit,
  introText,
  nextReleaseText,
  splitDescription,
  statementHoldText,
} from '@/features/settlement/holdDisplay';

/**
 * ==========================================================================
 *  THE SELLER'S MONEY.
 * ==========================================================================
 *
 * FOUR FIGURES, NOT ONE
 * ---------------------
 * "Balance: ₹40,000" is the display this page refuses to be. A seller needs to
 * know which part they can have today, which is held until the customer's
 * replacement window closes, and which is already on its way to their bank —
 * different answers that one number hides. So each gets its own card, with the
 * reason underneath it.
 *
 * WHY MONEY IS HELD, AND UNTIL WHEN, IS THE SERVER'S ANSWER
 * ---------------------------------------------------------
 * Retail earnings stay on hold until the 7-day replacement window has closed,
 * and while a replacement request is in progress. The server sends the held
 * amount split by reason, the next release and each entry's expected release;
 * `holdDisplay` only words and formats them. An older server sends none of it,
 * and the page then shows only the figures it always did.
 *
 * EVERY FIGURE COMES FROM THE SERVER
 * ----------------------------------
 * Nothing on this page adds two amounts together. `formatMoney` renders paise;
 * it does not calculate. A browser that recomputes a balance will eventually
 * disagree with the server that pays it, and the seller will believe the
 * browser.
 *
 * THE TERMS ARE SHOWN WHERE THE MONEY IS
 * --------------------------------------
 * The fee rate, the hold period and the minimum payout sit on this page rather
 * than in a help article. A seller looking at a held figure needs to know how
 * long it is held for, and one whose payout button is disabled needs to know
 * the minimum — otherwise the refusal is inexplicable and generates a support
 * ticket.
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

/**
 * Statement filters.
 *
 * The values are the server's own enums (`LEDGER_STATE`, `LEDGER_ENTRY_TYPE`)
 * and the labels come from `settlementDisplay`, so a rename there moves this
 * control and every badge on the page together.
 */
const STATE_FILTERS = [
  { value: '', label: 'Any state' },
  ...['HELD', 'PAYABLE', 'PROCESSING', 'PAID'].map((value) => ({
    value,
    label: stateLabel(value),
  })),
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

export function VendorSettlements() {
  useDocumentTitle('Earnings');

  const [showDestination, setShowDestination] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /**
   * ONE key per attempt, generated when the dialog opens.
   *
   * Reused for every press of the button inside that dialog, so a double-click
   * or an impatient retry resolves to the same request. A key generated per
   * click would defeat the mechanism entirely.
   */
  const [idempotencyKey, setIdempotencyKey] = useState(null);

  const balanceQuery = useSellerBalance();
  /**
   * The statement is PAGED and FILTERED on the server.
   *
   * It was pinned to page 1 with no filters, so a seller with more than twenty
   * entries could not reach the twenty-first: the history existed and was
   * unreachable. Neither filter is applied in the browser.
   */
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

  const { balance, terms, destination, hold } = balanceQuery.data;
  /** Absent from an older server: then neither the next release nor the split is shown. */
  const split = hold ? holdSplit(hold) : [];
  const splitNote = hold ? splitDescription(terms) : null;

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
        <p className="mt-1 text-sm text-muted">
          {introText(terms, formatRate(terms.platformFeeBasisPoints))}
        </p>
      </header>

      {/* The debt case, stated plainly rather than hidden behind a zero. */}
      {balance.recoverable > 0 && (
        <Alert tone="warning" title="Refunds exceed your current earnings">
          {formatMoney(balance.recoverable)} will be recovered from your next sales. This happens
          when an order is refunded after you have already been paid for it — nothing has been taken
          from your bank account.
        </Alert>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <MoneyCard
          label={HOLD_COPY.TOTAL_LABEL}
          amount={balance.lifetime.net}
          description={HOLD_COPY.TOTAL_DESCRIPTION}
        />
        <MoneyCard
          label={HOLD_COPY.AVAILABLE_LABEL}
          amount={balance.available}
          description={HOLD_COPY.AVAILABLE_DESCRIPTION}
          tone="success"
          emphasis
        />
        <MoneyCard
          label={HOLD_COPY.HELD_LABEL}
          amount={balance.held}
          description={heldDescription(terms)}
          tone="warning"
        />
        {hold && (
          <MoneyCard
            label={HOLD_COPY.NEXT_RELEASE_LABEL}
            value={nextReleaseText(hold)}
            description={HOLD_COPY.NEXT_RELEASE_DESCRIPTION}
          />
        )}
        <MoneyCard
          label="Paying out"
          amount={balance.processing}
          description="On its way to your bank."
          tone="brand"
        />
        <MoneyCard
          label="Paid to date"
          amount={balance.lifetime.paid}
          description="Everything we have sent you."
        />
      </div>

      {/* --- Why money is on hold (only what the server listed) ------------- */}
      {split.length > 0 && (
        <Card>
          <Card.Header title={HOLD_COPY.SPLIT_TITLE} description={splitNote ?? undefined} />
          <Card.Body>
            <ul className="flex flex-col gap-2" aria-label={HOLD_COPY.SPLIT_TITLE}>
              {split.map((row) => (
                <li
                  key={row.reason}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2 text-sm last:border-0"
                >
                  <span className="text-ink">{row.label}</span>
                  <span className="font-medium tabular-nums text-ink">{formatMoney(row.amount)}</span>
                </li>
              ))}
            </ul>
          </Card.Body>
        </Card>
      )}

      {/* --- Payout --------------------------------------------------------- */}
      <Card
        id="get-paid"
        tabIndex={-1}
        className="scroll-mt-24 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
        data-testid="get-paid"
      >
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
                <Button variant="secondary" size="sm" onClick={() => setShowDestination(true)}>
                  Change
                </Button>
              </div>
            </div>
          ) : (
            <Alert tone="warning" title="Add your bank details">
              <p>We need somewhere to send your money before you can request a payout.</p>
              <Button size="sm" className="mt-2" onClick={() => setShowDestination(true)}>
                Add bank details
              </Button>
            </Alert>
          )}

          {/* Every reason the button is disabled, said out loud. */}
          {destination && !canRequest && (
            <p className="text-xs text-muted">
              {!terms.payoutRequestsOpen && 'Payout requests are paused at the moment. '}
              {!destination.isPayable && 'This account is not verified yet. '}
              {balance.available === 0 && 'You have nothing available to pay out yet. '}
              {balance.available > 0 &&
                balance.available < terms.minimumPayoutAmount &&
                `The minimum payout is ${formatMoney(terms.minimumPayoutAmount)}.`}
            </p>
          )}

          {requestPayout.isError && <Alert tone="danger">{requestPayout.error.message}</Alert>}

          {/* Cashfree Easy Split registration; renders nothing where Easy Split is off. */}
          <EasySplitOnboarding />
        </Card.Body>
        <Card.Footer>
          <Button disabled={!canRequest} onClick={openPayout}>
            Request {formatMoney(balance.available)}
          </Button>
        </Card.Footer>
      </Card>

      {/* --- Payout history -------------------------------------------------- */}
      <Card>
        <Card.Header title="Payouts" />
        <Card.Body>
          {payouts.isPending && <Spinner size="sm" />}

          {/*
            A failed read is not an empty list. This card used to render nothing
            at all when the request failed, which read as "you have no payouts".
          */}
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
            {!payouts.isError && payouts.data?.items.map((payout) => (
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
                    {payout.payoutNumber} · {new Date(payout.requestedAt).toLocaleDateString()}
                    {payout.destination?.last4 && ` · ••••${payout.destination.last4}`}
                  </p>
                  {payout.failureReason && (
                    <p className="mt-1 text-xs text-danger">{payout.failureReason}</p>
                  )}
                  {payout.status === 'UNKNOWN' && (
                    <p className="mt-1 text-xs text-muted">
                      We are confirming this with our payment partner. Your money is still reserved
                      for it.
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card.Body>
      </Card>

      {/* --- Statement ------------------------------------------------------- */}
      <Card>
        <Card.Header
          title="Statement"
          description="Every sale, fee and refund that makes up your balance."
        />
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
              <Button
                variant="secondary"
                size="sm"
                className="mt-2"
                onClick={() => statement.refetch()}
              >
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
                  : 'Entries appear here when your orders are delivered.'
              }
            />
          )}
          <ul className="flex flex-col gap-2">
            {statement.data?.items.map((entry) => {
              const holdText = statementHoldText(entry);
              return (
                <li
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2 text-sm last:border-0"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={ENTRY_TONES[entry.type] ?? 'neutral'}>{entryLabel(entry.type)}</Badge>
                      <Badge tone={STATE_TONES[entry.state] ?? 'neutral'}>
                        {stateLabel(entry.state)}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      {entry.orderNumber ?? '—'} · {new Date(entry.createdAt).toLocaleDateString()}
                    </p>
                    {holdText && <p className="mt-1 text-xs text-warning">{holdText}</p>}
                  </div>
                  <span
                    className={
                      entry.signedAmount < 0 ? 'font-medium text-danger' : 'font-medium text-ink'
                    }
                  >
                    {entry.signedAmount < 0 ? '−' : '+'}
                    {formatMoney(Math.abs(entry.signedAmount))}
                  </span>
                </li>
              );
            })}
          </ul>

          {statement.data?.pagination && statement.data.pagination.totalPages > 1 && (
            <nav
              aria-label="Statement pagination"
              className="mt-3 flex items-center justify-between gap-3"
            >
              <Button
                variant="secondary"
                size="sm"
                disabled={!statement.data.pagination.hasPrevPage}
                onClick={() => setStatementPage((current) => current - 1)}
              >
                Previous
              </Button>
              <span className="text-sm tabular-nums text-muted">
                Page {statement.data.pagination.page} of {statement.data.pagination.totalPages}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={!statement.data.pagination.hasNextPage}
                onClick={() => setStatementPage((current) => current + 1)}
              >
                Next
              </Button>
            </nav>
          )}
        </Card.Body>
      </Card>

      {showDestination && (
        <DestinationForm
          destination={destination}
          open
          onClose={() => setShowDestination(false)}
        />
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
          {formatMoney(balance.available)} will be sent to{' '}
          {destination?.bankName ?? 'your bank account'} {destination?.maskedAccount}. Bank
          transfers usually arrive within a working day.
        </p>
      </Modal>
    </Container>
  );
}

export default VendorSettlements;
