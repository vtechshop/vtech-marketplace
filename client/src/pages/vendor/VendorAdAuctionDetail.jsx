import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Input } from '@/components/ui/Input';
import { Spinner } from '@/components/ui/Spinner';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney, fromMinor, toMinor } from '@/lib/money';
import { useVendorAuction, usePlaceAdBid } from '@/features/spaces/useSpaces';

/**
 * ==========================================================================
 *  ONE AUCTION, AND THE BID FORM
 * ==========================================================================
 *
 * WHAT THIS SCREEN DECIDES: NOTHING
 * ---------------------------------
 * The reserve, the increment, the bidding window and the seller's standing are
 * all applied by `placeBid` on the server. This form checks one thing before
 * sending — that the figure typed is a valid amount — and otherwise lets the
 * server refuse. A client-side copy of the bidding rules would be a second
 * implementation to keep in step with the first, and the moment they disagreed
 * a vendor would be blocked from a bid the server would have accepted, or
 * encouraged into one it rejects.
 *
 * `minimumNextBid` is DISPLAYED, not computed. It arrives already worked out by
 * the same expression the server enforces.
 *
 * RE-BIDDING IS ORDINARY
 * ----------------------
 * A vendor may bid again whether or not they currently lead; the server
 * requires the new amount to clear the increment either way and says so
 * plainly when it is their own bid they are failing to beat
 * (`ALREADY_HIGHEST_BIDDER`). The form stays open after a successful bid for
 * exactly that reason.
 *
 * THE OUTBID RACE IS REPORTED, NOT HIDDEN
 * ---------------------------------------
 * Two vendors can bid within the same instant. The loser gets a 409 whose field
 * error is `OUTBID`; the fresh figures are already on screen by then, because
 * the mutation invalidates the auction query on the way past.
 *
 * NO RIVAL IS EVER NAMED. The payload carries `highestBidAmount` and no bidder,
 * so there is nothing here to leak even by accident.
 */

/** The same words the auctions list uses for each status. */
const STATUS_LABELS = {
  SCHEDULED: 'Not open yet',
  OPEN: 'Open for bidding',
  CLOSED: 'Bidding closed',
  AWARDED: 'Awarded',
  UNSOLD: 'Unsold',
  CANCELLED: 'Cancelled',
};

const STATUS_TONES = {
  OPEN: 'success',
  CLOSED: 'warning',
  AWARDED: 'brand',
  UNSOLD: 'neutral',
  CANCELLED: 'danger',
  SCHEDULED: 'neutral',
};

const PLACEMENT_LABELS = {
  HOME: 'Home page',
  CATEGORY: 'Category page',
};

function monthLabel(period, periodStart) {
  if (periodStart) {
    try {
      return new Date(periodStart).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        month: 'long',
        year: 'numeric',
      });
    } catch {
      /* fall through */
    }
  }
  return period ?? '—';
}

function dateTimeLabel(value) {
  if (!value) return '—';
  try {
    return new Date(value).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return '—';
  }
}

function Figure({ label, children, testId }) {
  return (
    <div>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="text-base font-medium text-ink" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}

export function VendorAdAuctionDetail() {
  const { auctionId } = useParams();
  const { data: auction, isPending, isError, error, refetch } = useVendorAuction(auctionId);
  const placeBid = usePlaceAdBid();

  useDocumentTitle(auction ? `Auction — ${auction.space?.name ?? 'placement'}` : 'Auction');

  const [amount, setAmount] = useState('');
  const [fieldError, setFieldError] = useState(null);
  const [placed, setPlaced] = useState(null);

  if (isPending) {
    return (
      <Container>
        <div className="flex items-center gap-2 py-10 text-sm text-muted">
          <Spinner size="sm" /> Loading auction…
        </div>
      </Container>
    );
  }

  if (isError) {
    return (
      <Container className="flex flex-col gap-4">
        <Alert tone="danger" title="Could not load this auction">
          <p className="text-sm">{error?.message}</p>
          <Button variant="secondary" className="mt-3" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
        <Link to="/vendor/ad-auctions" className="text-sm text-muted underline">
          Back to auctions
        </Link>
      </Container>
    );
  }

  const minimum = auction.minimumNextBid ?? auction.reservePrice ?? null;

  async function submit(event) {
    event.preventDefault();
    setFieldError(null);
    setPlaced(null);

    /**
     * The ONLY client-side check: is this a positive figure at all.
     *
     * `toMinor` answers null for anything that is not a clean amount — a
     * formatting question rather than a pricing rule. Whether the amount is
     * high enough is the server's to answer.
     */
    const minor = toMinor(amount);
    if (minor === null || minor <= 0) {
      setFieldError('Enter an amount, for example 2500.00');
      return;
    }

    try {
      const result = await placeBid.mutateAsync({ auctionId, amount: minor });
      setPlaced(result?.bid ?? null);
      setAmount('');
    } catch (err) {
      // The server's own words. It knows why, and it says so specifically.
      setFieldError(err?.message ?? 'That bid was not accepted.');
    }
  }

  return (
    <Container className="flex flex-col gap-6">
      <div>
        <Link to="/vendor/ad-auctions" className="text-sm text-muted underline">
          ← Back to auctions
        </Link>
      </div>

      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold text-ink">
          {auction.space?.name ?? 'Sponsored placement'}
        </h1>
        <Badge tone={STATUS_TONES[auction.status] ?? 'neutral'}>
          {STATUS_LABELS[auction.status] ?? auction.status}
        </Badge>
        {/* The same wording as the auctions list: this vendor's own standing, never anybody else's. */}
        {auction.status === 'OPEN' && auction.youAreHighestBidder && <Badge tone="success">You&apos;re leading</Badge>}
        {auction.status === 'OPEN' && !auction.youAreHighestBidder && auction.yourHighestBid != null && (
          <Badge tone="warning">You&apos;ve been outbid</Badge>
        )}
        {auction.status === 'AWARDED' && !auction.youWon && auction.yourHighestBid != null && (
          <Badge tone="neutral">You did not win</Badge>
        )}
      </header>

      <Card>
        <Card.Body>
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Figure label="Placement">
              {PLACEMENT_LABELS[auction.space?.placement] ?? auction.space?.placement ?? '—'}
            </Figure>
            <Figure label="Month" testId="auction-month">
              {monthLabel(auction.period, auction.periodStart)}
            </Figure>
            <Figure label="Bidding ends">{dateTimeLabel(auction.bidsCloseAt)}</Figure>

            <Figure label="Highest bid" testId="highest-bid">
              {auction.highestBidAmount === null
                ? 'No bids yet'
                : formatMoney(auction.highestBidAmount)}
            </Figure>
            <Figure label="Minimum next bid" testId="minimum-next-bid">
              {minimum === null ? '—' : formatMoney(minimum)}
            </Figure>
            <Figure label="Your highest bid" testId="your-highest-bid">
              {auction.yourHighestBid != null ? formatMoney(auction.yourHighestBid) : 'None yet'}
            </Figure>
          </dl>

          {/* Depth, not identity. */}
          <p className="mt-4 text-sm text-muted">
            {auction.bidCount ?? 0} bid{(auction.bidCount ?? 0) === 1 ? '' : 's'} so far. Bidders are
            not named — you can see the leading amount, never who placed it.
          </p>
        </Card.Body>
      </Card>

      {auction.youWon && (
        <Alert tone="success" title="You won this placement">
          <p className="text-sm">
            {auction.winningAmount !== null && `Your winning bid was ${formatMoney(auction.winningAmount)}. `}
            {auction.paymentDeadlineAt &&
              `Pay by ${dateTimeLabel(auction.paymentDeadlineAt)} to keep it.`}
          </p>
          <Link to="/vendor/ad-bookings">
            <Button variant="primary" className="mt-3">
              Go to payment
            </Button>
          </Link>
        </Alert>
      )}

      <Card>
        <Card.Body>
          <h2 className="text-lg font-medium text-ink">Place a bid</h2>

          {!auction.isBiddable ? (
            <Alert tone="info" className="mt-3">
              <p className="text-sm" data-testid="bidding-closed">
                {auction.status === 'OPEN'
                  ? 'Bidding on this placement is not open right now.'
                  : `This auction is ${auction.status.toLowerCase()} and is not accepting bids.`}
              </p>
            </Alert>
          ) : (
            <form onSubmit={submit} className="mt-3 flex flex-col gap-3" data-testid="bid-form">
              <Input
                label="Your bid"
                name="amount"
                inputMode="decimal"
                placeholder={minimum === null ? '0.00' : fromMinor(minimum)}
                value={amount}
                onChange={(event) => {
                  setAmount(event.target.value);
                  setFieldError(null);
                }}
                error={fieldError}
                hint={
                  minimum === null
                    ? 'Enter the amount you want to bid.'
                    : `Must be at least ${formatMoney(minimum)}.`
                }
              />

              <div>
                <Button type="submit" disabled={placeBid.isPending}>
                  {placeBid.isPending ? 'Placing…' : 'Place bid'}
                </Button>
              </div>

              {placed && (
                <Alert tone="success">
                  <p className="text-sm" data-testid="bid-placed">
                    Bid of {formatMoney(placed.amount)} placed. You can bid again if somebody
                    outbids you.
                  </p>
                </Alert>
              )}
            </form>
          )}
        </Card.Body>
      </Card>
    </Container>
  );
}

export default VendorAdAuctionDetail;
