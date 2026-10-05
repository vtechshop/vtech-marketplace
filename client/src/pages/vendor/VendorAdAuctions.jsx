import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Input } from '@/components/ui/Input';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney, toMinor } from '@/lib/money';
import { cn } from '@/lib/cn';
import { useCategories } from '@/features/catalog/useCatalog';
import { useVendorAuctions, useMyAdBids, usePlaceAdBid } from '@/features/spaces/useSpaces';

/**
 * Bidding in the monthly sponsored-space auctions.
 *
 * WHAT THIS SCREEN SHOWS, AND WHERE IT COMES FROM
 * -----------------------------------------------
 * Only what the vendor auction API returns (`toVendorJSON`): the space, the
 * month, the bidding window, the reserve, the highest bid's AMOUNT, how many
 * bids there are, and this vendor's own standing and outcome. It never shows
 * who else is bidding — the API does not send it, and nothing here asks.
 *
 * WHAT IT LEAVES TO THE SERVER
 * ----------------------------
 * The rules. The bid increment is a platform setting the vendor view does not
 * expose, so this page does not guess a "minimum next bid": it sends the
 * amount and, if the server refuses it — below the reserve, not enough above
 * the leader, the window closed, the account not in good standing — shows the
 * server's own reason. A form that pre-judged a bid would sooner or later
 * disagree with the rule it was imitating.
 *
 * Winning is paid for under Sponsored placements, not here; a won auction
 * links there with its amount and deadline.
 */

const STATUS = {
  SCHEDULED: { label: 'Not open yet', tone: 'neutral' },
  OPEN: { label: 'Open for bidding', tone: 'brand' },
  CLOSED: { label: 'Bidding closed', tone: 'neutral' },
  AWARDED: { label: 'Awarded', tone: 'success' },
  UNSOLD: { label: 'Unsold', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'danger' },
};

const BID_STATUS = {
  PLACED: { label: 'Leading', tone: 'brand' },
  OUTBID: { label: 'Outbid', tone: 'warning' },
  WON: { label: 'Won', tone: 'success' },
  LOST: { label: 'Lost', tone: 'neutral' },
  EXPIRED_UNPAID: { label: 'Expired — not paid in time', tone: 'danger' },
};

const VIEWS = [
  { key: 'open', label: 'Open for bidding', status: 'OPEN' },
  { key: 'all', label: 'Recent results', status: undefined },
  // Only this vendor's own bids — `?tab=bids` opens it directly.
  { key: 'bids', label: 'My bids', status: undefined },
];

/** `2026-11` -> "November 2026", in the month's own terms. */
function monthLabel(period) {
  const [year, month] = String(period).split('-').map(Number);
  if (!year || !month) return period;
  return new Date(Date.UTC(year, month - 1, 15)).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function when(value) {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function VendorAdAuctions() {
  useDocumentTitle('Placement auctions');

  // The tab lives in the URL, so "My bids" can be linked to (`?tab=bids`).
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get('tab');
  const view = VIEWS.some((entry) => entry.key === requested) ? requested : 'open';
  const setView = (key) =>
    setSearchParams(key === 'open' ? {} : { tab: key }, { replace: true });
  const [page, setPage] = useState(1);
  const status = VIEWS.find((entry) => entry.key === view)?.status;
  const params = { page, limit: 20, ...(status && { status }) };

  const auctions = useVendorAuctions(params);
  const myBids = useMyAdBids();
  const { data: categories } = useCategories();

  const categoryName = (id) => categories?.find((category) => category.id === id)?.name;

  // Your own highest bid per auction, from your own bid history — the list
  // endpoint reports whether you lead, not the figure you last offered.
  const myHighest = new Map();
  for (const bid of myBids.data?.items ?? []) {
    if ((myHighest.get(bid.auctionId) ?? 0) < bid.amount) myHighest.set(bid.auctionId, bid.amount);
  }

  const items = auctions.data?.items ?? [];
  const pagination = auctions.data?.pagination;

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-ink">Placement auctions</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Bid for a sponsored space for one month. The highest bid when bidding closes wins the
            month; you then pay for it under Sponsored placements.
          </p>
        </div>
        <Link to="/vendor/ad-bookings" className="text-sm font-semibold">
          Your placements <span aria-hidden="true">→</span>
        </Link>
      </header>

      <div
        role="tablist"
        aria-label="Auctions"
        className="flex w-fit gap-1 rounded-full border border-border-subtle bg-surface p-1 shadow-soft"
      >
        {VIEWS.map((entry) => (
          <button
            key={entry.key}
            type="button"
            role="tab"
            aria-selected={view === entry.key}
            onClick={() => {
              setView(entry.key);
              setPage(1);
            }}
            className={cn(
              'cursor-pointer rounded-full px-4 py-1.5 text-sm font-semibold transition-colors',
              view === entry.key ? 'bg-ink text-surface' : 'text-ink-soft hover:bg-ink/5 hover:text-ink',
            )}
          >
            {entry.label}
          </button>
        ))}
      </div>

      {view !== 'bids' && (
      <Card>
        <Card.Body>
          {auctions.isPending && (
            <div className="flex items-center gap-2 py-6 text-sm text-muted">
              <Spinner size="sm" /> Loading auctions…
            </div>
          )}

          {!auctions.isPending && auctions.isError && (
            <Alert tone="danger" title="Could not load the auctions">
              <p className="text-sm">{auctions.error?.message}</p>
              <Button variant="secondary" className="mt-3" onClick={() => auctions.refetch()}>
                Try again
              </Button>
            </Alert>
          )}

          {!auctions.isPending && !auctions.isError && items.length === 0 && (
            <EmptyState
              title={view === 'open' ? 'No auctions are open right now' : 'No auctions to show yet'}
              description={
                view === 'open'
                  ? 'Monthly auctions open ahead of each month. Check back soon.'
                  : 'Auctions appear here once bidding has opened.'
              }
            />
          )}

          {!auctions.isPending && !auctions.isError && items.length > 0 && (
            <ul className="divide-y divide-border-subtle">
              {items.map((auction) => (
                <AuctionRow
                  key={auction.id}
                  auction={auction}
                  categoryName={categoryName(auction.space?.categoryId)}
                  myHighest={myHighest.get(auction.id) ?? null}
                />
              ))}
            </ul>
          )}

          {!auctions.isPending && !auctions.isError && pagination && pagination.totalPages > 1 && (
            <nav aria-label="Pagination" className="mt-4 flex items-center justify-between gap-3">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <span className="text-sm text-muted">
                Page {pagination.page} of {pagination.totalPages}
              </span>
              <Button
                variant="secondary"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </nav>
          )}
        </Card.Body>
      </Card>
      )}

      <MyBids query={myBids} />
    </Container>
  );
}

/* -------------------------------------------------------------------------- */

/**
 * Where this vendor stands, from the API's own flags about THIS caller —
 * `youAreHighestBidder`, `youWon` — and this vendor's own bid history. Never a
 * judgement about anybody else: the API does not say who leads or who won, and
 * the winner is the server's decision, read here, not made here.
 */
function standingOf(auction, myHighest) {
  const hasBid = myHighest != null;

  if (auction.status === 'OPEN') {
    if (auction.youAreHighestBidder) return { label: "You're leading", tone: 'success' };
    if (hasBid) return { label: "You've been outbid", tone: 'warning' };
    return null;
  }
  if (auction.youWon) return { label: 'You won this month', tone: 'success' };
  if (!hasBid) return null;
  if (auction.status === 'CLOSED') return { label: 'Bidding closed — result pending', tone: 'neutral' };
  return { label: 'You did not win', tone: 'neutral' };
}

/**
 * The closed-and-lost explanation. No winning amount for a vendor who lost:
 * the API returns `winningAmount` only to the winner, deliberately, and this
 * page does not reconstruct it from anywhere else.
 */
function outcomeOf(auction, myHighest) {
  if (myHighest == null || auction.youWon) return null;

  if (auction.status === 'UNSOLD') {
    return {
      tone: 'neutral',
      title: 'Auction closed — no bid reached the reserve',
      body: 'This month was not sold, so there is no placement to pay for.',
    };
  }
  if (auction.status === 'AWARDED') {
    return {
      tone: 'neutral',
      title: 'Auction closed — you did not win',
      body: 'Another bid was higher when bidding closed. The placement goes to the winning bidder only.',
    };
  }
  if (auction.status === 'CANCELLED') {
    return {
      tone: 'neutral',
      title: 'Auction cancelled',
      body: 'This auction was cancelled, so no placement was awarded.',
    };
  }
  return null;
}

function AuctionRow({ auction, categoryName, myHighest }) {
  const status = STATUS[auction.status] ?? { label: auction.status, tone: 'neutral' };
  const standing = standingOf(auction, myHighest);
  const outcome = outcomeOf(auction, myHighest);
  const where =
    auction.space?.placement === 'CATEGORY'
      ? `Category page${categoryName ? ` — ${categoryName}` : ''}`
      : auction.space?.placement === 'HOME'
        ? 'Home page'
        : null;

  return (
    <li className="flex flex-col gap-4 py-4 first:pt-0 last:pb-0 lg:flex-row lg:items-start lg:justify-between">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold text-ink">
            <Link to={`/vendor/ad-auctions/${auction.id}`} className="text-ink hover:text-brand-700">
              {auction.space?.name ?? 'Sponsored space'}
            </Link>
          </h2>
          <Badge tone={status.tone}>{status.label}</Badge>
          {standing && <Badge tone={standing.tone}>{standing.label}</Badge>}
        </div>
        <p className="mt-1 text-sm text-muted">
          {monthLabel(auction.period)}
          {where && ` · ${where}`}
        </p>

        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
          <Fact label="Reserve" value={auction.reservePrice > 0 ? formatMoney(auction.reservePrice) : 'None'} />
          <Fact
            label="Highest bid"
            value={auction.highestBidAmount != null ? formatMoney(auction.highestBidAmount) : 'No bids yet'}
          />
          <Fact label="Bids" value={String(auction.bidCount ?? 0)} />
          <Fact
            label={auction.status === 'OPEN' ? 'Bidding closes' : 'Bidding closed'}
            value={when(auction.bidsCloseAt)}
          />
          {myHighest != null && <Fact label="Your highest bid" value={formatMoney(myHighest)} />}
        </dl>

        {outcome && (
          <Alert tone={outcome.tone} className="mt-3" title={outcome.title}>
            <p className="text-sm">{outcome.body}</p>
          </Alert>
        )}

        {auction.youWon && (
          <Alert tone="success" className="mt-3" title={`You won ${monthLabel(auction.period)}`}>
            <p className="text-sm">
              Winning bid {formatMoney(auction.winningAmount ?? 0)}
              {auction.paymentDeadlineAt && ` — pay by ${when(auction.paymentDeadlineAt)}`}.{' '}
              <Link to="/vendor/ad-bookings" className="font-semibold">
                Pay for this placement
              </Link>
            </p>
          </Alert>
        )}
      </div>

      {auction.isBiddable && <BidForm auction={auction} />}
    </li>
  );
}

function Fact({ label, value }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="font-semibold tabular-nums text-ink">{value}</dd>
    </div>
  );
}

/**
 * One bid. The amount is typed in rupees and sent as integer paise — the unit
 * every money field on the platform uses. Only a malformed or non-positive
 * amount is stopped here; every business rule is the server's to decide.
 */
function BidForm({ auction }) {
  const placeBid = usePlaceAdBid();
  const [amount, setAmount] = useState('');
  const [problem, setProblem] = useState(null);
  const [placed, setPlaced] = useState(null);

  const submit = async (event) => {
    event.preventDefault();
    setProblem(null);
    setPlaced(null);

    const minor = toMinor(amount);
    if (minor === null || minor <= 0) {
      setProblem('Enter an amount in rupees, for example 2500 or 2500.50.');
      return;
    }

    try {
      const result = await placeBid.mutateAsync({ auctionId: auction.id, amount: minor });
      setPlaced(result?.bid?.amount ?? minor);
      setAmount('');
    } catch (error) {
      setProblem(error?.message ?? 'The bid was not accepted.');
    }
  };

  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex w-full flex-col gap-2 rounded-xl border border-border-subtle bg-surface-muted p-3 lg:w-72"
      aria-label={`Bid on ${auction.space?.name ?? 'this space'} for ${monthLabel(auction.period)}`}
    >
      <Input
        label="Your bid (₹)"
        name="amount"
        inputMode="decimal"
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
        // `minimumNextBid` is the server's own figure (reserve, or the leader
        // plus the increment) — displayed, never computed here.
        hint={
          auction.minimumNextBid != null
            ? `Minimum bid ${formatMoney(auction.minimumNextBid)}.`
            : auction.highestBidAmount != null
              ? `Must beat ${formatMoney(auction.highestBidAmount)}.`
              : auction.reservePrice > 0
                ? `At least the reserve, ${formatMoney(auction.reservePrice)}.`
                : undefined
        }
      />
      <Button type="submit" isLoading={placeBid.isPending}>
        Place bid
      </Button>
      {problem && (
        <Alert tone="danger" className="w-full">
          {problem}
        </Alert>
      )}
      {placed != null && !problem && (
        <p role="status" className="text-sm font-medium text-success">
          Bid of {formatMoney(placed)} placed.
        </p>
      )}
    </form>
  );
}

function MyBids({ query }) {
  const items = query.data?.items ?? [];

  return (
    <Card>
      <Card.Header title="Your bids" description="Every bid you have placed, newest first." />
      <Card.Body>
        {query.isPending ? (
          <div className="flex items-center gap-2 text-sm text-muted">
            <Spinner size="sm" /> Loading your bids…
          </div>
        ) : query.isError ? (
          <p className="text-sm text-muted">Your bids could not be loaded just now.</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-muted">You have not placed a bid yet.</p>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {items.map((bid) => {
              const state = BID_STATUS[bid.status] ?? { label: bid.status, tone: 'neutral' };
              return (
                <li key={bid.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                  <span className="min-w-0 text-sm text-ink-soft">
                    {monthLabel(bid.period)} · {when(bid.placedAt)}
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="text-sm font-semibold tabular-nums text-ink">{formatMoney(bid.amount)}</span>
                    <Badge tone={state.tone}>{state.label}</Badge>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Card.Body>
    </Card>
  );
}

export default VendorAdAuctions;
