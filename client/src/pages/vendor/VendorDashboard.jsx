import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useVendorDashboard } from '@/features/vendor/useVendor';

/**
 * Vendor dashboard.
 *
 * Shows only what the backend actually reports. There are no order, revenue or
 * payout tiles yet because those modules do not exist — rendering them as zeros
 * would read as "you have no sales" rather than "this is not built", which is
 * exactly the fake-data failure rule 14 forbids.
 *
 * A seller who is not yet approved is redirected here by the portal and gets a
 * clear route back to onboarding rather than a dead end.
 */
export function VendorDashboard() {
  useDocumentTitle('Seller dashboard');

  const { data, isPending, isError, error } = useVendorDashboard();

  if (isPending) {
    return (
      <Container className="flex items-center gap-2 py-16 text-sm text-muted">
        <Spinner size="sm" /> Loading your dashboard…
      </Container>
    );
  }

  if (isError) {
    // 403 here means "not approved yet" — the API says which status, and the
    // right answer is onboarding, not an error page.
    const notApproved = error.status === 403;

    return (
      <Container className="py-8">
        <Alert tone={notApproved ? 'warning' : 'danger'} title={error.message}>
          {notApproved && (
            <Link to="/vendor">
              <Button variant="secondary" size="sm" className="mt-2">
                Go to onboarding
              </Button>
            </Link>
          )}
        </Alert>
      </Container>
    );
  }

  const { seller, onboarding, actionRequired } = data;

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-ink">{seller.businessName}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
            <Badge tone="success">Verified seller</Badge>
            {seller.sellingChannels.map((channel) => (
              <Badge key={channel} tone="brand">
                {channel === 'B2C' ? 'Retail' : 'Wholesale'}
              </Badge>
            ))}
          </p>
        </div>
        <Link to="/vendor">
          <Button variant="secondary" size="sm">
            Account settings
          </Button>
        </Link>
      </header>

      {actionRequired.length > 0 && (
        <Card>
          <Card.Header title="Action required" />
          <Card.Body>
            <ul className="flex flex-col gap-2">
              {actionRequired.map((action) => (
                <li key={action.key} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm text-ink">{action.label}</span>
                  <Link to={action.href}>
                    <Button variant="secondary" size="sm">
                      Resolve
                    </Button>
                  </Link>
                </li>
              ))}
            </ul>
          </Card.Body>
        </Card>
      )}

      <Card>
        <Card.Header title="Setup" description="Where you are in getting ready to sell." />
        <Card.Body>
          <ul className="grid gap-3 sm:grid-cols-2">
            <Step done={onboarding.profileComplete} label="Business profile" />
            <Step done={onboarding.channelsChosen} label="Selling channels chosen" />
            <Step done={onboarding.documentsUploaded} label="Documents uploaded" />
            <Step done={onboarding.verified} label="Verified by our team" />
          </ul>
        </Card.Body>
      </Card>

      <Card>
        <Card.Header title="Catalogue" description="List products and submit them for review." />
        <Card.Body className="flex flex-wrap gap-2">
          <Link to="/vendor/products">
            <Button variant="secondary">Your products</Button>
          </Link>
          <Link to="/vendor/products/new">
            <Button>Add a product</Button>
          </Link>
        </Card.Body>
      </Card>

      <Card>
        <Card.Header
          title="Stock"
          description="What you hold, what live orders are holding, and what is still sellable."
        />
        <Card.Body className="flex flex-wrap gap-2">
          <Link to="/vendor/inventory">
            <Button variant="secondary">Inventory</Button>
          </Link>
        </Card.Body>
      </Card>

      <Card>
        <Card.Header
          title="Retail"
          description="Orders placed from the storefront by shoppers."
        />
        <Card.Body className="flex flex-wrap gap-2">
          {/*
            Linked explicitly, because nothing used to reach it. The retail
            queue is the same screen as wholesale on its other tab, and while
            that tab was component state a paid B2C order was invisible to the
            only person who could ship it.
          */}
          <Link to="/vendor/b2b/orders?channel=B2C">
            <Button variant="secondary">Retail orders</Button>
          </Link>
        </Card.Body>
      </Card>

      <Card>
        <Card.Header
          title="Wholesale"
          description="Quotation requests from business buyers, and the quotes you have sent."
        />
        <Card.Body className="flex flex-wrap gap-2">
          <Link to="/vendor/b2b/rfqs">
            <Button variant="secondary">Quotation requests</Button>
          </Link>
          <Link to="/vendor/b2b/orders">
            <Button variant="secondary">Wholesale orders</Button>
          </Link>
          <Link to="/vendor/b2b/disputes">
            <Button variant="secondary">Disputes</Button>
          </Link>
        </Card.Body>
      </Card>

      <Card>
        <Card.Header
          title="Advertising"
          description="Storefront placements are sold one month at a time, by auction. Bid on a month, and if you win you pay for it and choose what it shows."
        />
        {/*
          THE ENTRY POINT THAT WAS MISSING.
          Both buttons here used to lead to the same screen — "Won placements" —
          because `/vendor/ad-auctions` was an alias for the bookings page. A
          vendor could therefore see that they had won nothing and had no route
          to the auctions that would let them win something.
        */}
        <Card.Body className="flex flex-wrap gap-2">
          <Link to="/vendor/ad-auctions">
            <Button variant="primary">Available auctions</Button>
          </Link>
          <Link to="/vendor/ad-auctions?tab=bids">
            <Button variant="secondary">My bids</Button>
          </Link>
          <Link to="/vendor/ad-bookings">
            <Button variant="secondary">Won placements</Button>
          </Link>
        </Card.Body>
      </Card>

      <EmptyState
        title="Payouts are next"
        description="Settlement and payouts arrive with their own module. Nothing is shown here until it is real."
      />
    </Container>
  );
}

function Step({ done, label }) {
  return (
    <li className="flex items-center gap-2 text-sm">
      <span
        aria-hidden="true"
        className={`flex size-5 shrink-0 items-center justify-center rounded-full text-xs ${
          done ? 'bg-success/15 text-success' : 'bg-surface-muted text-muted'
        }`}
      >
        {done ? '✓' : '•'}
      </span>
      <span className={done ? 'text-ink' : 'text-muted'}>{label}</span>
      <span className="sr-only">{done ? 'complete' : 'not complete'}</span>
    </li>
  );
}

export default VendorDashboard;
