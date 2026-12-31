import { useState } from 'react';
import { Link } from 'react-router-dom';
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
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { formatMoney } from '@/lib/money';
import {
  useSettlementOverview,
  useAdminGatewaySettlements,
  usePlatformRevenue,
  useSellerBalances,
  useAdminPayouts,
  useAdminCreatePayout,
  useRetryPayout,
  useCancelPayout,
  useReconciliation,
  useReconcilePayout,
  useRunSweep,
} from '@/features/settlement/useSettlement';
import {
  payoutLabel,
  PAYOUT_TONES,
  newIdempotencyKey,
} from '@/features/settlement/settlementDisplay';

/**
 * ==========================================================================
 *  THE PLATFORM'S MONEY.
 * ==========================================================================
 *
 * THERE IS NO CONTROL ON THIS PAGE THAT SETS A BALANCE.
 *
 * Not a field, not a dialog, not an "adjust" button. An operator cannot type a
 * figure and have it be so, because no such endpoint exists — a balance is the
 * sum of immutable ledger entries and the only way to change one is to record
 * another entry. The absence is the feature.
 *
 * WHAT AN OPERATOR CAN DO
 * -----------------------
 * Read everything. Pay somebody on their behalf, through the same claim and the
 * same idempotency as a self-service request. Retry a payout whose outcome is
 * unknown. Cancel one that has not been sent. Ask the provider what happened.
 *
 * EVERY MONEY-MOVING ACTION CONFIRMS FIRST, and the confirmation states the
 * consequence in money terms — the amount and the payee — rather than asking
 * "are you sure?".
 *
 * NOTHING IS COMPUTED HERE. Every figure arrives already aggregated by the
 * database; see the note in `useSettlement.js`.
 */

/* ========================================================================== *
 * Overview
 *
 * THREE KINDS OF MONEY, KEPT APART
 * --------------------------------
 *   1. Cashfree Easy Split settlements. The buyer pays Cashfree, and Cashfree
 *      settles each vendor's share to the vendor directly. The platform does
 *      not hold or pay out this money, so none of it is shown as on hold,
 *      payable or paid. Vendors bear Cashfree's charges; affiliate commission
 *      is deducted from the vendor's share; refunds come from the vendor's share.
 *   2. Platform revenue: 0% commission on product sales, the annual platform
 *      fees and paid sponsored placements. Affiliate commission is NOT revenue.
 *   3. Legacy / historical settlements: the old seller ledger and its payouts,
 *      for Razorpay, COD and earlier orders. Every record is kept and shown.
 * ========================================================================== */

const GATEWAY_STATUS = Object.freeze({
  CAPTURED: { label: 'Settled', tone: 'success' },
  PARTIALLY_REFUNDED: { label: 'Partly refunded', tone: 'warning' },
  REFUNDED: { label: 'Refunded', tone: 'neutral' },
});

const GATEWAY_FILTERS = [
  { value: '', label: 'Any status' },
  ...Object.entries(GATEWAY_STATUS).map(([value, { label }]) => ({ value, label })),
];

const LEGACY_NOTE = 'These records belong to older payment flows and do not apply to Cashfree Easy Split sales.';

function Figure({ label, amount, value, hint, tone }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`text-lg font-medium ${tone === 'danger' ? 'text-danger' : 'text-ink'}`}>
        {value ?? formatMoney(amount ?? 0)}
      </dd>
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
  );
}

function Part({ label, amount, minus = false, text }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className="tabular-nums text-ink">{text ?? `${minus && amount > 0 ? '−' : ''}${formatMoney(amount)}`}</dd>
    </div>
  );
}

function SectionHeading({ id, title, description }) {
  return (
    <div>
      <h2 id={id} className="text-xl font-semibold text-ink">
        {title}
      </h2>
      {description && <p className="mt-1 max-w-3xl text-sm text-muted">{description}</p>}
    </div>
  );
}

/* --- 1. Cashfree Easy Split ------------------------------------------------ */

function CashfreeSettlements() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const query = useAdminGatewaySettlements({ page, limit: 20, ...(status && { status }) });
  const totals = query.data?.totals;
  const pagination = query.data?.pagination;

  return (
    <section className="flex flex-col gap-3" aria-labelledby="cashfree-settlements" data-testid="admin-cashfree-settlements">
      <SectionHeading
        id="cashfree-settlements"
        title="Cashfree Easy Split settlements"
        description="Buyers pay Cashfree, and Cashfree settles each vendor's share directly to the vendor. The platform does not hold or pay out this money. Vendors bear Cashfree's charges, affiliate commission is deducted from the vendor's share, and refunds come from the vendor's share."
      />

      {query.isError && (
        <Alert tone="danger" title="Could not load Cashfree settlements">
          <p>{query.error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => query.refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {totals && (
        <Card>
          <Card.Body>
            <dl className="grid grid-cols-2 gap-4 lg:grid-cols-3">
              <Figure
                label="Total settled by Cashfree"
                amount={totals.collected}
                hint="What buyers paid for these items: goods − discount + tax + delivery"
              />
              <Figure label="Vendor share" amount={totals.grossSettled} hint="Settled by Cashfree to the vendors' banks" />
              <Figure
                label="Affiliate commission"
                amount={totals.affiliateDeduction}
                hint="Deducted from vendor shares and paid to affiliates; not platform revenue"
              />
              <Figure
                label="Refunds"
                amount={totals.refundedAmount}
                tone={totals.refundedAmount > 0 ? 'danger' : undefined}
                hint={
                  totals.pendingRefundAmount > 0
                    ? `From vendor shares · ${formatMoney(totals.pendingRefundAmount)} still processing`
                    : 'From vendor shares'
                }
              />
              <Figure
                label="Cashfree charges"
                amount={totals.gatewayFee}
                hint={
                  totals.feesUnreported > 0
                    ? `Borne by vendors · not reported yet for ${totals.feesUnreported} sale(s)`
                    : 'Borne by vendors'
                }
              />
              <Figure label="Net" amount={totals.netSettled} hint="Vendor share after refunds and reported charges" />
            </dl>
            <p className="mt-3 text-xs text-muted">
              {totals.records} sale(s) across {totals.sellers} vendor(s).
            </p>
          </Card.Body>
        </Card>
      )}

      <Card>
        <Card.Header title="Vendor settlements" description="One record per vendor per Cashfree payment, newest first." />
        <Card.Body>
          <div className="mb-3">
            <Select
              label="Status"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setPage(1);
              }}
              options={GATEWAY_FILTERS}
              containerClassName="w-full sm:w-56"
            />
          </div>

          {query.isPending && <Spinner size="sm" />}

          {!query.isError && query.data?.items.length === 0 && (
            <EmptyState
              title={status ? 'Nothing matches' : 'No Cashfree settlements yet'}
              description={
                status
                  ? 'No settlements have this status.'
                  : 'Sales paid through Cashfree Easy Split appear here once they are paid.'
              }
            />
          )}

          <ul className="flex flex-col gap-3">
            {!query.isError &&
              query.data?.items.map((sale) => {
                const badge = GATEWAY_STATUS[sale.status] ?? { label: sale.status, tone: 'neutral' };
                const feeUnknown = sale.gatewayFee === null || sale.gatewayFee === undefined;
                return (
                  <li key={sale.id} className="border-b border-border-subtle pb-3 text-sm last:border-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="font-medium text-ink">{sale.seller?.businessName ?? sale.seller?.id}</span>
                        <span className="text-muted">{sale.orderNumber ?? '—'}</span>
                        <Badge tone={badge.tone}>{badge.label}</Badge>
                      </div>
                      <span className="font-medium tabular-nums text-ink">{formatMoney(sale.netSettled)}</span>
                    </div>
                    {sale.capturedAt && (
                      <p className="mt-0.5 text-xs text-muted">{new Date(sale.capturedAt).toLocaleDateString()}</p>
                    )}
                    <dl className="mt-2 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
                      <Part label="Goods" amount={sale.goods} />
                      {sale.discount > 0 && <Part label="Discount" amount={sale.discount} minus />}
                      <Part label="Tax" amount={sale.tax} />
                      <Part label="Delivery" amount={sale.delivery} />
                      {sale.affiliateDeduction > 0 && (
                        <Part label="Affiliate commission" amount={sale.affiliateDeduction} minus />
                      )}
                      <Part label="Product commission" amount={sale.productCommission} />
                      <Part label="Vendor share" amount={sale.grossSettled} />
                      <Part
                        label="Cashfree charges"
                        amount={sale.gatewayFee ?? 0}
                        minus
                        text={feeUnknown ? 'Not reported yet' : undefined}
                      />
                      {sale.refundedAmount > 0 && <Part label="Refunded" amount={sale.refundedAmount} minus />}
                      {sale.pendingRefundAmount > 0 && (
                        <Part label="Refund processing" amount={sale.pendingRefundAmount} minus />
                      )}
                    </dl>
                  </li>
                );
              })}
          </ul>

          {pagination && pagination.totalPages > 1 && (
            <nav aria-label="Cashfree settlements pagination" className="mt-3 flex items-center justify-between gap-3">
              <Button variant="secondary" size="sm" disabled={!pagination.hasPrevPage} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <span className="text-sm tabular-nums text-muted">
                Page {pagination.page} of {pagination.totalPages}
              </span>
              <Button variant="secondary" size="sm" disabled={!pagination.hasNextPage} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </nav>
          )}
        </Card.Body>
      </Card>
    </section>
  );
}

/* --- 2. Platform revenue --------------------------------------------------- */

function PlatformRevenue({ canRead }) {
  const revenue = usePlatformRevenue({ enabled: canRead });
  const data = revenue.data;

  return (
    <section className="flex flex-col gap-3" aria-labelledby="platform-revenue" data-testid="admin-platform-revenue">
      <SectionHeading
        id="platform-revenue"
        title="Platform revenue"
        description="The platform's own revenue, kept apart from vendor money."
      />
      <Card>
        <Card.Body>
          {!canRead && <p className="text-sm text-muted">Platform revenue needs permission to read payments.</p>}
          {canRead && revenue.isPending && <Spinner size="sm" />}
          {canRead && revenue.isError && (
            <Alert tone="danger" title="Could not load platform revenue">
              <p>{revenue.error.message}</p>
              <Button variant="secondary" size="sm" className="mt-2" onClick={() => revenue.refetch()}>
                Try again
              </Button>
            </Alert>
          )}
          {data && (
            <>
              <dl className="grid grid-cols-2 gap-4 lg:grid-cols-3">
                <Figure
                  label="Product commission"
                  value={`${(data.productCommission.rateBasisPoints / 100).toFixed(0)}%`}
                  hint="On new product sales"
                />
                <Figure
                  label="Annual platform fees"
                  amount={data.platformFees.net}
                  hint={`${data.platformFees.payments} payment(s) · ${formatMoney(data.platformFees.refunded)} refunded`}
                />
                <Figure
                  label="Advertising / sponsor revenue"
                  amount={data.advertising.sponsoredPlacements.net}
                  hint={`${data.advertising.sponsoredPlacements.bookings} paid sponsored placement(s) · ${formatMoney(data.advertising.sponsoredPlacements.refunded)} refunded`}
                />
              </dl>
              <p className="mt-3 text-xs text-muted">
                Affiliate commission ({formatMoney(data.affiliateCommission.deductedFromVendorShares)} on Cashfree sales) is
                deducted from vendor shares to pay affiliates and is not platform revenue. Annual fee details are on{' '}
                <Link to="/admin/platform-fee" className="underline">
                  Platform fee
                </Link>
                .
              </p>
            </>
          )}
        </Card.Body>
      </Card>
    </section>
  );
}

/* --- The page ---------------------------------------------------------------- */

export function AdminSettlementOverview() {
  useDocumentTitle('Settlement');

  const { hasPermission } = useAuth();
  const { data, isPending, isError, error, refetch } = useSettlementOverview();
  const balances = useSellerBalances({ page: 1, limit: 20 });
  const sweep = useRunSweep();

  const canManage = hasPermission(PERMISSIONS.PAYOUT_MANAGE);
  const canReadRevenue = hasPermission(PERMISSIONS.PAYMENT_READ_ANY);

  return (
    <Container className="flex flex-col gap-8">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Settlement</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Product sales carry 0% commission and are settled to vendors by Cashfree Easy Split. The platform&apos;s
          own revenue is the annual platform fee and advertising. Older settlement records are kept below.
        </p>
      </header>

      <CashfreeSettlements />

      <PlatformRevenue canRead={canReadRevenue} />

      {data && (
        <section className="flex flex-col gap-3" aria-labelledby="affiliate-payouts" data-testid="admin-affiliate-payouts">
          <SectionHeading
            id="affiliate-payouts"
            title="Affiliate payouts"
            description="Affiliate commission is deducted from vendor shares and paid out to affiliates by the platform. It is not platform revenue."
          />
          <Card>
            <Card.Body>
              <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <Figure label="Paid" amount={data.payouts.AFFILIATE.paid} />
                <Figure label="In progress" amount={data.payouts.AFFILIATE.processing} />
                <Figure label="Failed" amount={data.payouts.AFFILIATE.failed} tone="danger" />
                <Figure label="Unknown" amount={data.payouts.AFFILIATE.unknown} tone="danger" />
              </dl>
            </Card.Body>
          </Card>
        </section>
      )}

      {/* --- 3. Legacy / historical --------------------------------------- */}
      <section className="flex flex-col gap-3" aria-labelledby="legacy-settlements" data-testid="admin-legacy-settlements">
        <SectionHeading id="legacy-settlements" title="Legacy / Historical Settlements" description={LEGACY_NOTE} />

        {isPending && (
          <div className="flex items-center gap-2 py-6 text-sm text-muted">
            <Spinner size="sm" /> Loading historical settlements…
          </div>
        )}

        {isError && (
          <Alert tone="danger" title="Could not load historical settlements">
            <p>{error.message}</p>
            <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
              Try again
            </Button>
          </Alert>
        )}

        {data && (
          <>
            {/*
              An operator should learn that payouts are unwired from a dashboard, not
              from the first payee who tries to request one.
            */}
            {!data.payoutsConfigured && (
              <Alert tone="danger" title="No payout provider is configured">
                Seller payouts from the older ledger, and affiliate payouts, cannot be sent until a real provider is set in
                the server environment.
              </Alert>
            )}

            {data.exceptions > 0 && (
              <Alert tone="warning" title={`${data.exceptions} payout(s) need checking`}>
                A payout whose outcome is unknown still holds the payee&apos;s money. Resolve it on the
                reconciliation screen.
              </Alert>
            )}

            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <Card.Header title="Seller ledger" description="Earnings recorded for older payment flows." />
                <Card.Body>
                  <dl className="grid grid-cols-2 gap-4">
                    <Figure label="On hold" amount={data.settlement.seller.held} hint="Inside the replacement window or hold period" />
                    <Figure label="Payable" amount={data.settlement.seller.payable} hint="Claimable now" />
                    <Figure label="Paying out" amount={data.settlement.seller.processing} />
                    <Figure label="Paid" amount={data.settlement.seller.paid} />
                  </dl>
                </Card.Body>
              </Card>

              <Card>
                <Card.Header title="Historical commission" />
                <Card.Body>
                  <dl className="grid grid-cols-2 gap-4">
                    <Figure
                      label="Product commission"
                      amount={data.settlement.platform.feesEarned}
                      hint="Recorded on earlier orders, net of refunds"
                    />
                    <Figure label="Gross settled" amount={data.settlement.platform.grossSettled} />
                    <Figure label="Reversed" amount={data.settlement.platform.reversed} tone="danger" />
                  </dl>
                  <p className="mt-3 text-xs text-muted">
                    {data.settlement.sellersOwed} seller(s) are owed money
                    {data.settlement.sellersInDebt > 0 &&
                      `, ${data.settlement.sellersInDebt} carry a balance to recover`}
                    .
                  </p>
                </Card.Body>
              </Card>

              <Card>
                <Card.Header title="Seller payouts" />
                <Card.Body>
                  <dl className="grid grid-cols-2 gap-4">
                    <Figure label="Paid" amount={data.payouts.SELLER.paid} />
                    <Figure label="In progress" amount={data.payouts.SELLER.processing} />
                    <Figure label="Failed" amount={data.payouts.SELLER.failed} tone="danger" />
                    <Figure label="Unknown" amount={data.payouts.SELLER.unknown} tone="danger" />
                  </dl>
                </Card.Body>
              </Card>

            </div>

            <Card>
              <Card.Header
                title="Seller balances"
                description="Older-ledger balances, largest first."
                action={
                  canManage ? (
                    <Button variant="secondary" size="sm" isLoading={sweep.isPending} onClick={() => sweep.mutate({})}>
                      Release due earnings
                    </Button>
                  ) : null
                }
              />
              <Card.Body>
                {balances.isPending && <Spinner size="sm" />}
                {balances.data?.items.length === 0 && (
                  <EmptyState title="No balances yet" description="Sellers appear here once the older ledger records earnings." />
                )}
                <ul className="flex flex-col gap-2">
                  {balances.data?.items.map((balance) => (
                    <li
                      key={balance.sellerId}
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2 text-sm last:border-0"
                    >
                      <div className="min-w-0">
                        <p className="font-mono text-xs text-muted">{balance.sellerId}</p>
                        <p className="text-xs text-muted">
                          held {formatMoney(balance.held)} · processing {formatMoney(balance.processing)} ·
                          paid {formatMoney(balance.lifetime.paid)}
                        </p>
                      </div>
                      <span className={balance.payable < 0 ? 'font-medium text-danger' : 'font-medium text-ink'}>
                        {formatMoney(balance.payable)}
                      </span>
                    </li>
                  ))}
                </ul>
              </Card.Body>
            </Card>

            {sweep.isError && <Alert tone="danger">{sweep.error.message}</Alert>}
          </>
        )}
      </section>
    </Container>
  );
}

/* ========================================================================== *
 * Payout queue
 * ========================================================================== */

const PAYOUT_FILTERS = [
  { value: '', label: 'All payouts' },
  { value: 'REQUESTED', label: 'Requested' },
  { value: 'PROCESSING', label: 'In progress' },
  { value: 'UNKNOWN', label: 'Needs checking' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'PAID', label: 'Paid' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export function AdminPayouts() {
  useDocumentTitle('Payouts');

  const { hasPermission } = useAuth();
  const [status, setStatus] = useState('');
  const [payeeType, setPayeeType] = useState('');
  const [page, setPage] = useState(1);
  const [cancelling, setCancelling] = useState(null);
  const [reason, setReason] = useState('');
  const [manual, setManual] = useState(false);

  const query = useAdminPayouts({
    page,
    limit: 20,
    ...(status && { status }),
    ...(payeeType && { payeeType }),
  });

  const retry = useRetryPayout();
  const cancel = useCancelPayout();
  const canManage = hasPermission(PERMISSIONS.PAYOUT_MANAGE);

  const confirmCancel = async () => {
    await cancel.mutateAsync({ payoutId: cancelling.id, reason });
    setCancelling(null);
    setReason('');
  };

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Payouts</h1>
          <p className="mt-1 text-sm text-muted">
            Money leaving the business. Amounts are computed from the payable balance — nobody
            types one.
          </p>
        </div>
        {canManage && <Button onClick={() => setManual(true)}>Pay a seller</Button>}
      </header>

      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          label="Status"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
          options={PAYOUT_FILTERS}
        />
        <Select
          label="Payee"
          value={payeeType}
          onChange={(event) => {
            setPayeeType(event.target.value);
            setPage(1);
          }}
          options={[
            { value: '', label: 'Everyone' },
            { value: 'SELLER', label: 'Sellers' },
            { value: 'AFFILIATE', label: 'Affiliates' },
          ]}
        />
      </div>

      {(retry.isError || cancel.isError) && (
        <Alert tone="danger">{(retry.error ?? cancel.error).message}</Alert>
      )}

      {query.isPending && <Spinner size="sm" />}
      {query.data?.items.length === 0 && (
        <EmptyState title="No payouts" description="Payouts appear here as they are requested." />
      )}

      {query.data?.items.map((payout) => (
        <Card key={payout.id}>
          <Card.Body className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink">{formatMoney(payout.amount)}</span>
                <Badge tone={PAYOUT_TONES[payout.status] ?? 'neutral'}>
                  {payoutLabel(payout.status)}
                </Badge>
                <Badge tone="neutral">{payout.payeeType === 'SELLER' ? 'Seller' : 'Affiliate'}</Badge>
                {payout.initiatedByAdmin && <Badge tone="brand">manual</Badge>}
              </div>
              <p className="mt-1 text-xs text-muted">
                {payout.payoutNumber} · {payout.lineCount} item{payout.lineCount === 1 ? '' : 's'} ·{' '}
                {new Date(payout.requestedAt).toLocaleString()}
              </p>
              <p className="text-xs text-muted">
                {payout.destination?.accountHolderName} ••••{payout.destination?.last4} · via{' '}
                {payout.provider}
                {payout.providerReference && ` · ${payout.providerReference}`}
              </p>
              {payout.failureReason && (
                <p className="mt-1 text-xs text-danger">{payout.failureReason}</p>
              )}
              {payout.attempts > 1 && (
                <p className="text-xs text-muted">{payout.attempts} attempts</p>
              )}
            </div>

            {canManage && (
              <div className="flex flex-wrap items-center gap-2">
                {/*
                  Retry is offered only where it is safe and meaningful. A FAILED
                  payout already returned its funds, so retrying it would send a
                  payout that owns nothing — the server refuses, and the button
                  does not tempt anybody into finding that out.
                */}
                {['REQUESTED', 'UNKNOWN'].includes(payout.status) && (
                  <Button
                    variant="secondary"
                    size="sm"
                    isLoading={retry.isPending}
                    onClick={() => retry.mutate({ payoutId: payout.id })}
                  >
                    Retry
                  </Button>
                )}
                {payout.status === 'REQUESTED' && (
                  <Button variant="danger" size="sm" onClick={() => setCancelling(payout)}>
                    Cancel
                  </Button>
                )}
              </div>
            )}
          </Card.Body>
        </Card>
      ))}

      {query.data?.pagination && query.data.pagination.totalPages > 1 && (
        <div className="flex items-center justify-between text-sm text-muted">
          <Button
            variant="secondary"
            size="sm"
            disabled={!query.data.pagination.hasPrevPage}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </Button>
          <span>
            Page {query.data.pagination.page} of {query.data.pagination.totalPages}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={!query.data.pagination.hasNextPage}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </div>
      )}

      <Modal
        open={Boolean(cancelling)}
        onClose={() => setCancelling(null)}
        title="Cancel this payout?"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCancelling(null)}>
              Keep it
            </Button>
            <Button
              variant="danger"
              onClick={confirmCancel}
              disabled={!reason.trim()}
              isLoading={cancel.isPending}
            >
              Cancel payout
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted">
            {cancelling && formatMoney(cancelling.amount)} will return to the payee&apos;s payable
            balance. This only works before the payout has been sent to the provider.
          </p>
          <Input
            label="Reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
      </Modal>

      {manual && <ManualPayoutDialog onClose={() => setManual(false)} />}
    </Container>
  );
}

/**
 * Paying somebody on their behalf.
 *
 * Takes a payee and nothing else. There is deliberately no amount field: the
 * server claims whatever is payable and computes the total, so an administrator
 * cannot decide what a seller is owed any more than the seller can.
 */
function ManualPayoutDialog({ onClose }) {
  const [payeeType, setPayeeType] = useState('SELLER');
  const [payeeId, setPayeeId] = useState('');
  const [idempotencyKey] = useState(() => newIdempotencyKey('admin'));

  const create = useAdminCreatePayout();
  const valid = /^[0-9a-fA-F]{24}$/.test(payeeId.trim());

  const submit = async () => {
    await create.mutateAsync({
      payeeType,
      ...(payeeType === 'SELLER'
        ? { sellerId: payeeId.trim() }
        : { affiliateId: payeeId.trim() }),
      idempotencyKey,
    });
    onClose();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Pay a payee"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={submit} disabled={!valid} isLoading={create.isPending}>
            Send payout
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Alert tone="warning">
          This sends the payee&apos;s entire payable balance to their verified bank account. The
          amount is computed by the server; it cannot be set here.
        </Alert>

        <Select
          label="Payee type"
          value={payeeType}
          onChange={(event) => setPayeeType(event.target.value)}
          options={[
            { value: 'SELLER', label: 'Seller' },
            { value: 'AFFILIATE', label: 'Affiliate' },
          ]}
        />

        <Input
          label={payeeType === 'SELLER' ? 'Seller id' : 'Affiliate id'}
          value={payeeId}
          onChange={(event) => setPayeeId(event.target.value)}
          hint="Copy it from the balances list."
        />

        {create.isError && <Alert tone="danger">{create.error.message}</Alert>}
      </div>
    </Modal>
  );
}

/* ========================================================================== *
 * Reconciliation
 * ========================================================================== */

export function AdminReconciliation() {
  useDocumentTitle('Reconciliation');

  const { data, isPending, isError, error, refetch } = useReconciliation({});
  const reconcile = useReconcilePayout();

  if (isPending) {
    return (
      <Container>
        <div className="flex items-center gap-2 py-12 text-sm text-muted">
          <Spinner size="sm" /> Checking…
        </div>
      </Container>
    );
  }

  if (isError) {
    return (
      <Container>
        <Alert tone="danger" title="Could not load reconciliation">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      </Container>
    );
  }

  const { unknown, stuck, balanceDrift, healthy } = data;

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Reconciliation</h1>
        <p className="mt-1 text-sm text-muted">
          Payouts whose outcome we are not sure about, and any disagreement between a cached balance
          and the ledger behind it.
        </p>
      </header>

      {healthy && (
        <Alert tone="success" title="Everything reconciles">
          No unknown payouts, nothing stuck, and every cached balance matches its ledger.
        </Alert>
      )}

      {balanceDrift.length > 0 && (
        <Alert tone="danger" title="A cached balance disagrees with the ledger">
          <p className="mb-2">
            This should never happen. The ledger is authoritative — these balances need
            recomputing.
          </p>
          <ul className="text-xs">
            {balanceDrift.map((row) => (
              <li key={row.sellerId} className="font-mono">
                {row.sellerId}: cached {JSON.stringify(row.cached)} vs ledger{' '}
                {JSON.stringify(row.ledger)}
              </li>
            ))}
          </ul>
        </Alert>
      )}

      {reconcile.isError && <Alert tone="danger">{reconcile.error.message}</Alert>}

      {unknown.length > 0 && (
        <Card>
          <Card.Header
            title="Unknown outcome"
            description="The provider did not tell us whether the money moved. The payee's balance is still reserved for these."
          />
          <Card.Body className="flex flex-col gap-3">
            {unknown.map((payout) => (
              <div
                key={payout.id}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2 last:border-0"
              >
                <div className="min-w-0">
                  <p className="font-medium text-ink">{formatMoney(payout.amount)}</p>
                  <p className="text-xs text-muted">
                    {payout.payoutNumber} · {payout.provider}
                    {payout.providerStatus && ` · reported "${payout.providerStatus}"`}
                  </p>
                </div>
                <Button
                  size="sm"
                  isLoading={reconcile.isPending}
                  onClick={() => reconcile.mutate({ payoutId: payout.id })}
                >
                  Ask the provider
                </Button>
              </div>
            ))}
          </Card.Body>
        </Card>
      )}

      {stuck.length > 0 && (
        <Card>
          <Card.Header
            title="Stuck in progress"
            description="Sent to the provider but never resolved — usually a process that died mid-call."
          />
          <Card.Body className="flex flex-col gap-3">
            {stuck.map((payout) => (
              <div
                key={payout.id}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2 last:border-0"
              >
                <div className="min-w-0">
                  <p className="font-medium text-ink">{formatMoney(payout.amount)}</p>
                  <p className="text-xs text-muted">
                    {payout.payoutNumber} · started{' '}
                    {new Date(payout.processedAt).toLocaleString()}
                  </p>
                </div>
                <Button
                  size="sm"
                  isLoading={reconcile.isPending}
                  onClick={() => reconcile.mutate({ payoutId: payout.id })}
                >
                  Ask the provider
                </Button>
              </div>
            ))}
          </Card.Body>
        </Card>
      )}

      <p className="text-xs text-muted">
        Resolving an exception asks the payment provider what actually happened. There is no
        &quot;mark as paid&quot; here on purpose: an operator&apos;s belief about an unknown
        transfer is not evidence, and the two ways of being wrong are paying twice and never paying
        at all.
      </p>
    </Container>
  );
}

export default AdminSettlementOverview;
