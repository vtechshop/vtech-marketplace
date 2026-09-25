import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useVendorAuctions, useMyBids } from '@/features/spaces/useSpaces';

/**
 * ==========================================================================
 *  AVAILABLE AUCTIONS, AND THIS VENDOR'S OWN BIDS
 * ==========================================================================
 *
 * The screen that was missing. The bidding API has existed since the auction
 * shipped, but nothing on the client called it: `/vendor/ad-auctions` rendered
 * the BOOKINGS page, so every route in the advertising section answered "you
 * have not won a placement yet" and there was no way to win one.
 *
 * WHAT A BIDDER IS SHOWN, AND WHAT THEY ARE NOT
 * ---------------------------------------------
 * The leading AMOUNT, because nobody can bid sensibly without it, and the
 * minimum the next bid must clear. Never who is leading, never who else bid,
 * never how those bids were spaced. `toVendorJSON` on the server is what
 * guarantees that — this page could not display a rival's identity because the
 * API does not send one.
 *
 * `bidCount` is shown as a count only. "Six bids" is market depth; "six bids,
 * one of them Acme Ltd" is somebody's commercial position.
 *
 * THE MINIMUM COMES FROM THE SERVER
 * ---------------------------------
 * `minimumNextBid` is computed by the same expression `placeBid` enforces. This
 * page never derives it from `highestBidAmount` plus an increment of its own —
 * that would be the client holding a second copy of a pricing rule, and the two
 * would drift the first time an administrator changed the increment.
 */

const STATUS_TONES = {
  OPEN: 'success',
  CLOSED: 'warning',
  AWARDED: 'brand',
  UNSOLD: 'neutral',
  CANCELLED: 'danger',
  SCHEDULED: 'neutral',
};

const STATUS_LABELS = {
  OPEN: 'Bidding open',
  CLOSED: 'Bidding closed',
  AWARDED: 'Awarded',
  UNSOLD: 'Unsold',
  CANCELLED: 'Cancelled',
  SCHEDULED: 'Not yet open',
};

const PLACEMENT_LABELS = {
  HOME: 'Home page',
  CATEGORY: 'Category page',
};

/** `2099-08` -> `August 2099`, in the timezone the auction months are cut in. */
function monthLabel(period, periodStart) {
  if (periodStart) {
    try {
      return new Date(periodStart).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        month: 'long',
        year: 'numeric',
      });
    } catch {
      /* fall through to the raw period */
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

function AuctionRow({ auction }) {
  const tone = STATUS_TONES[auction.status] ?? 'neutral';
  const label = STATUS_LABELS[auction.status] ?? auction.status;

  return (
    <li
      className="flex flex-col gap-3 border-b border-line py-4 last:border-b-0 sm:flex-row sm:items-start sm:justify-between"
      data-testid="auction-row"
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-medium text-ink">{auction.space?.name ?? 'Sponsored space'}</h3>
          <Badge tone={tone}>{label}</Badge>
          {auction.youAreHighestBidder && <Badge tone="success">You lead</Badge>}
          {auction.youWon && <Badge tone="brand">You won</Badge>}
        </div>

        <p className="mt-1 text-sm text-muted">
          {PLACEMENT_LABELS[auction.space?.placement] ?? auction.space?.placement ?? '—'}
          {' · '}
          {monthLabel(auction.period, auction.periodStart)}
        </p>

        <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-muted">Highest bid</dt>
            <dd className="font-medium text-ink" data-testid="highest-bid">
              {auction.highestBidAmount === null ? 'No bids yet' : formatMoney(auction.highestBidAmount)}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Minimum next bid</dt>
            <dd className="font-medium text-ink" data-testid="minimum-next-bid">
              {auction.minimumNextBid === null || auction.minimumNextBid === undefined
                ? '—'
                : formatMoney(auction.minimumNextBid)}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Bidding ends</dt>
            <dd className="text-ink">{dateTimeLabel(auction.bidsCloseAt)}</dd>
          </div>
          <div>
            <dt className="text-muted">Bids</dt>
            {/* A COUNT, never who placed them. */}
            <dd className="text-ink">{auction.bidCount ?? 0}</dd>
          </div>
        </dl>
      </div>

      <div className="shrink-0">
        <Link to={`/vendor/ad-auctions/${auction.id}`}>
          <Button variant={auction.isBiddable ? 'primary' : 'secondary'}>
            {auction.isBiddable ? 'Place bid' : 'View auction'}
          </Button>
        </Link>
      </div>
    </li>
  );
}

function BidRow({ bid }) {
  return (
    <li className="flex items-center justify-between border-b border-line py-3 last:border-b-0">
      <div>
        <p className="text-sm font-medium text-ink">{formatMoney(bid.amount)}</p>
        <p className="text-xs text-muted">
          {bid.period ?? '—'} · placed {dateTimeLabel(bid.placedAt)}
        </p>
      </div>
      <Badge tone={bid.status === 'WON' ? 'success' : bid.status === 'PLACED' ? 'brand' : 'neutral'}>
        {bid.status}
      </Badge>
    </li>
  );
}

export function VendorAdAuctions() {
  useDocumentTitle('Sponsored placement auctions');

  /**
   * The tab lives in the URL.
   *
   * The dashboard links straight to "My bids", so the tab has to be something a
   * link can express — component state alone would make that link land on the
   * wrong list. It also means a vendor can bookmark or share either view.
   */
  const [search, setSearch] = useSearchParams();
  const tab = search.get('tab') === 'bids' ? 'bids' : 'auctions';
  const setTab = (next) =>
    setSearch(next === 'bids' ? { tab: 'bids' } : {}, { replace: true });

  const [params] = useState({ page: 1, limit: 20 });

  const auctions = useVendorAuctions(params);
  /**
   * The SAME params object either way, and laziness expressed through `enabled`.
   *
   * Passing a freshly built object on one branch would change the query key on
   * every render, which React Query reads as a different query — an endless
   * refetch rather than a cached list.
   */
  const bids = useMyBids(params, tab === 'bids');

  const active = tab === 'auctions' ? auctions : bids;

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold text-ink">Sponsored placements</h1>
        <p className="mt-1 text-sm text-muted">
          Each placement is sold one month at a time, by auction. Bid on a month, and if you win you
          pay for it and choose what it shows.
        </p>
      </header>

      <nav className="flex gap-2" aria-label="Sponsored placements">
        <Button
          variant={tab === 'auctions' ? 'primary' : 'secondary'}
          onClick={() => setTab('auctions')}
        >
          Available auctions
        </Button>
        <Button variant={tab === 'bids' ? 'primary' : 'secondary'} onClick={() => setTab('bids')}>
          My bids
        </Button>
        <Link to="/vendor/ad-bookings">
          <Button variant="secondary">Won placements</Button>
        </Link>
      </nav>

      <Card>
        <Card.Body>
          {active.isPending && (
            <div className="flex items-center gap-2 py-6 text-sm text-muted">
              <Spinner size="sm" /> Loading…
            </div>
          )}

          {/*
            Checked before anything reads `data`. React Query sets `isPending`
            false on an error too, so testing it alone would render a failure as
            an empty list.
          */}
          {!active.isPending && active.isError && (
            <Alert tone="danger" title="Could not load auctions">
              <p className="text-sm">{active.error?.message}</p>
              <Button variant="secondary" className="mt-3" onClick={() => active.refetch()}>
                Try again
              </Button>
            </Alert>
          )}

          {!active.isPending && !active.isError && tab === 'auctions' && (
            <>
              {auctions.data.items.length === 0 ? (
                <EmptyState
                  title="No auctions are running"
                  description="Monthly auctions open a few months ahead. Check back once an administrator has opened the next round."
                />
              ) : (
                <ul data-testid="auction-list">
                  {auctions.data.items.map((auction) => (
                    <AuctionRow key={auction.id} auction={auction} />
                  ))}
                </ul>
              )}
            </>
          )}

          {!active.isPending && !active.isError && tab === 'bids' && (
            <>
              {bids.data.items.length === 0 ? (
                <EmptyState
                  title="You have not bid yet"
                  description="Open an auction from Available auctions to place your first bid."
                />
              ) : (
                <ul data-testid="bid-list">
                  {bids.data.items.map((bid) => (
                    <BidRow key={bid.id} bid={bid} />
                  ))}
                </ul>
              )}
            </>
          )}
        </Card.Body>
      </Card>
    </Container>
  );
}

export default VendorAdAuctions;
