import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import {
  useMyAdBookings,
  useBookingPayments,
  usePayBooking,
  useVendorAuction,
} from '@/features/spaces/useSpaces';
import {
  awaitsPayment,
  isReleased,
  placementBadge,
  paymentBadge,
  paymentWindow,
  remainingLabel,
  dateTimeLabel,
  monthLabel,
} from '@/features/spaces/bookingDisplay';
import { AdContentEditor } from '@/features/spaces/AdContentEditor';

/**
 * The placements this vendor won, and paying for them.
 *
 * WHAT THIS SCREEN DOES NOT DO
 * ----------------------------
 * It never sends an amount. The price is the winning bid, the server reads it
 * from the booking, and there is no field on this page — or in the request
 * schema behind it — through which a different figure could travel.
 *
 * It also never declares a payment successful. Pressing Pay opens an attempt at
 * the gateway; what settles it is a signature-verified webhook the server
 * receives directly. This page POLLS the outcome. A browser returning from a
 * checkout page saying "it worked" is not evidence, and is not treated as any.
 *
 * Choosing what to SHOW opens once the placement is paid for. The booking
 * carries `canAssignContent` and the reason it is false, so this page states
 * the position rather than working it out for itself — and the editor it
 * reveals is a courtesy, since every content route refuses an unpaid booking
 * server-side regardless of what was rendered.
 *
 * WHAT EACH ROW SAYS
 * ------------------
 * Two things, kept apart: where the PAYMENT stands and where the PLACEMENT
 * stands (`bookingDisplay.js`). "Pay now" is offered only while the booking
 * still asks for payment and its window is open. The deadline is the auction's
 * own `paymentDeadlineAt`, read from the vendor's auction endpoint for the rows
 * that are still payable — the booking does not carry it, and it is never
 * estimated here. Hiding the button protects nothing: the payment endpoint
 * refuses a released placement itself.
 */

export function VendorAdBookings() {
  useDocumentTitle('Sponsored placements');

  const [params, setParams] = useState({ page: 1, limit: 20 });
  const { data, isPending, isError, error, refetch } = useMyAdBookings(params);

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold text-ink">Sponsored placements</h1>
        <p className="mt-1 text-sm text-muted">
          The placements you have won. Each runs for one month, in the space you bid on, once it
          is paid for and approved.
        </p>
      </header>

      <Card>
        <Card.Body>
          {isPending && (
            <div className="flex items-center gap-2 py-6 text-sm text-muted">
              <Spinner size="sm" /> Loading…
            </div>
          )}

          {/*
            Guarded before anything reads `data` — `isPending` goes false on an
            error too, so checking it alone would treat a failure as a success.
          */}
          {!isPending && isError && (
            <Alert tone="danger" title="Could not load your placements">
              <p className="text-sm">{error?.message}</p>
              <Button variant="secondary" className="mt-3" onClick={() => refetch()}>
                Try again
              </Button>
            </Alert>
          )}

          {!isPending && !isError && data.items.length === 0 && (
            <EmptyState
              title="You have not won a placement yet"
              description="Win a monthly auction and it will appear here, ready to pay for."
            />
          )}

          {!isPending && !isError && data.items.length > 0 && (
            <ul className="divide-y divide-border">
              {data.items.map((booking) => (
                <BookingRow key={booking.id} booking={booking} />
              ))}
            </ul>
          )}

          {!isPending && !isError && data.pagination && data.pagination.totalPages > 1 && (
            <nav aria-label="Pagination" className="mt-4 flex items-center justify-between gap-3">
              <Button
                variant="secondary"
                disabled={params.page <= 1}
                onClick={() => setParams((p) => ({ ...p, page: p.page - 1 }))}
              >
                Previous
              </Button>
              <span className="text-sm text-muted">
                Page {data.pagination.page} of {data.pagination.totalPages}
              </span>
              <Button
                variant="secondary"
                disabled={params.page >= data.pagination.totalPages}
                onClick={() => setParams((p) => ({ ...p, page: p.page + 1 }))}
              >
                Next
              </Button>
            </nav>
          )}
        </Card.Body>
      </Card>
    </Container>
  );
}

function BookingRow({ booking }) {
  const [open, setOpen] = useState(false);
  /**
   * Only ever reachable for a PAID booking — and that is a courtesy, not the
   * control. Every content route refuses an unpaid booking server-side.
   */
  const [editing, setEditing] = useState(false);
  const pay = usePayBooking();
  const payments = useBookingPayments(booking.id, open);

  const placement = placementBadge(booking);
  const payment = paymentBadge(booking);
  const released = isReleased(booking);
  const due = awaitsPayment(booking);

  // The deadline lives on the auction. Asked for only while payment is due —
  // a paid, ended or cancelled row has no deadline worth a request.
  const auction = useVendorAuction(due ? booking.auctionId : null);
  const payWindow = due ? paymentWindow(auction.data) : { state: 'unknown', deadline: null };
  const payable = due && payWindow.state !== 'closed';

  const handlePay = async () => {
    const result = await pay.mutateAsync({ bookingId: booking.id });

    /**
     * A hosted checkout is where the money is actually taken. Sending the
     * vendor there is all this page can do — the outcome comes back to the
     * SERVER as a signed webhook, never through this tab.
     */
    if (result?.payment?.redirectUrl) {
      window.location.assign(result.payment.redirectUrl);
      return;
    }

    setOpen(true);
  };

  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">{booking.space?.name ?? 'Placement'}</span>
            <Badge tone="neutral">{booking.period}</Badge>
          </div>
          <p className="mt-0.5 font-mono text-xs text-muted">{booking.space?.key}</p>

          {/* The two axes, each named, so neither is mistaken for the other. */}
          <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-muted">
            <div className="flex items-center gap-1.5">
              <dt>Placement</dt>
              <dd>
                <Badge tone={placement.tone}>{placement.label}</Badge>
              </dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt>Payment</dt>
              <dd>
                <Badge tone={payment.tone}>{payment.label}</Badge>
              </dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt>Runs</dt>
              <dd className="text-ink">{monthLabel(booking.period, booking.periodStart)}</dd>
            </div>
          </dl>

          {due && payWindow.state === 'open' && (
            <p className="mt-2 text-sm text-ink">
              Pay by <span className="font-semibold">{dateTimeLabel(payWindow.deadline)}</span> to keep this
              placement <span className="text-muted">({remainingLabel(payWindow.deadline)} left)</span>.
            </p>
          )}
          {due && payWindow.state === 'closed' && (
            <p className="mt-2 text-sm text-danger">
              The payment window closed on {dateTimeLabel(payWindow.deadline)}. This placement can no longer be
              paid for.
            </p>
          )}

          {booking.displayStatus === 'CANCELLED' && (
            <p className="mt-2 text-sm text-muted">
              This placement was cancelled and can no longer be paid for.
            </p>
          )}
          {booking.displayStatus === 'ENDED' && (
            <p className="mt-2 text-sm text-muted">This placement has ended.</p>
          )}
          {!released && !booking.canAssignContent && booking.contentBlockedReason && (
            <p className="mt-1 text-sm text-muted">{booking.contentBlockedReason}</p>
          )}
          {booking.canAssignContent && booking.approvalStatus && (
            <p className="mt-1 text-sm text-muted">
              Paid. Choose the product and copy for this placement below.
            </p>
          )}
        </div>

        <div className="text-right text-sm">
          <div className="text-xs uppercase tracking-wide text-muted">Winning bid</div>
          <div className="text-ink">{formatMoney(booking.winningAmount)}</div>
        </div>

        {payable && (
          <Button isLoading={pay.isPending} disabled={pay.isPending} onClick={handlePay}>
            Pay now
          </Button>
        )}

        {booking.canAssignContent && (
          <Button variant="secondary" onClick={() => setEditing((current) => !current)}>
            {editing ? 'Close' : 'Add product / ad content'}
          </Button>
        )}

        <Button variant="secondary" onClick={() => setOpen((current) => !current)}>
          {open ? 'Hide' : 'Payments'}
        </Button>
      </div>

      {pay.isError && (
        <Alert tone="danger" className="mt-2">
          {pay.error.message}
        </Alert>
      )}

      {editing && booking.canAssignContent && <AdContentEditor booking={booking} />}

      {open && (
        <div className="mt-3 rounded-lg bg-surface-muted p-3">
          {payments.isPending && (
            <div className="flex items-center gap-2 text-sm text-muted">
              <Spinner size="sm" /> Loading…
            </div>
          )}
          {!payments.isPending && payments.isError && (
            <Alert tone="danger">{payments.error?.message}</Alert>
          )}
          {!payments.isPending && !payments.isError && payments.data.length === 0 && (
            <p className="text-sm text-muted">No payment attempts yet.</p>
          )}
          {!payments.isPending && !payments.isError && payments.data.length > 0 && (
            <ul className="divide-y divide-border text-sm">
              {payments.data.map((payment) => (
                <li key={payment.id} className="flex flex-wrap items-center gap-3 py-2">
                  <span className="flex-1 text-ink">{formatMoney(payment.amount)}</span>
                  <Badge tone={payment.status === 'PAID' ? 'success' : 'neutral'}>
                    {payment.status}
                  </Badge>
                  <span className="text-xs text-muted">
                    {new Date(payment.createdAt).toLocaleString()}
                  </span>
                  {payment.failure?.message && (
                    <span className="w-full text-xs text-danger">{payment.failure.message}</span>
                  )}
                </li>
              ))}
            </ul>
          )}

          {/*
            The outcome arrives at the SERVER, not here. Refreshing is how this
            page learns about it; nothing it could send would settle anything.
          */}
          <Button
            variant="secondary"
            className="mt-3"
            onClick={() => payments.refetch()}
            disabled={payments.isFetching}
          >
            Refresh status
          </Button>
        </div>
      )}
    </li>
  );
}

export default VendorAdBookings;
