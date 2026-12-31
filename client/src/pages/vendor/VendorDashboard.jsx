import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useVendorDashboard } from '@/features/vendor/useVendor';
import { useFeatureOn } from '@/features/platform/usePlatformFeatures';
import { PlatformFeeBanner } from '@/features/vendor/PlatformFeeBanner';

/**
 * Vendor dashboard.
 *
 * Shows only what the backend actually reports. There are no order or revenue
 * figures here: a number this page worked out for itself would be a second
 * answer to a question the earnings page already answers from the ledger. So
 * earnings are LINKED, not summarised.
 *
 * A seller who is not yet approved is redirected here by the portal and gets a
 * clear route back to onboarding rather than a dead end.
 */

/**
 * The seller's standing, as the server reports it in `seller.status`.
 *
 * The same six states, tones and words the seller home page shows
 * (`VendorOnboarding`): "Approved seller" for APPROVED, and for anything else
 * the state's own name. The pill used to read "Verified seller" whatever the
 * status was. It was only ever true because the server refuses this page to a
 * seller who is not approved — a claim that happened to be right, not one that
 * was read from anything.
 */
const STATUS_PILL = {
  APPROVED: { text: 'text-success', dot: 'bg-success' },
  PENDING: { text: 'text-warning', dot: 'bg-warning' },
  CHANGES_REQUIRED: { text: 'text-warning', dot: 'bg-warning' },
  UNDER_REVIEW: { text: 'text-brand-700', dot: 'bg-brand-600' },
  REJECTED: { text: 'text-danger', dot: 'bg-danger' },
  SUSPENDED: { text: 'text-danger', dot: 'bg-danger' },
};
const UNKNOWN_PILL = { text: 'text-muted', dot: 'bg-muted' };

/** "Approved seller", "Under review", "Changes required" — never a status the server did not send. */
function sellerStatusLabel(status) {
  if (status === 'APPROVED') return 'Approved seller';
  if (!status) return 'Status unavailable';
  return String(status)
    .toLowerCase()
    .split('_')
    .map((word, index) => (index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(' ');
}
export function VendorDashboard() {
  useDocumentTitle('Seller dashboard');

  const { data, isPending, isError, error } = useVendorDashboard();
  const storesOn = useFeatureOn('stores');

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
  const pill = STATUS_PILL[seller.status] ?? UNKNOWN_PILL;
  const setupDone = [
    onboarding.profileComplete,
    onboarding.channelsChosen,
    onboarding.documentsUploaded,
    onboarding.verified,
  ].filter(Boolean).length;

  return (
    <Container className="flex flex-col gap-6">
      <header className="relative overflow-hidden rounded-card bg-brand-900 px-6 py-7 text-white sm:px-8">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-20 -right-10 size-64 rounded-full bg-brand-600/50 blur-2xl"
        />
        <div className="relative flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.08em] text-accent-300">
              Seller workspace
            </p>
            <h1 className="mt-1.5 text-[1.75rem] font-semibold leading-tight tracking-tight sm:text-[2rem]">
              {seller.businessName}
            </h1>
            <p className="mt-2.5 flex flex-wrap items-center gap-2 text-sm">
              {/* Pills drawn for the dark band, rather than a Badge re-coloured
                  by overriding its tone classes. */}
              <span
                data-seller-status={seller.status}
                className={`inline-flex items-center gap-1.5 rounded-full bg-surface px-2.5 py-0.5 text-xs leading-5 font-semibold ${pill.text}`}
              >
                <span aria-hidden="true" className={`size-1.5 rounded-full ${pill.dot}`} />
                {sellerStatusLabel(seller.status)}
              </span>
              {seller.sellingChannels.map((channel) => (
                <span
                  key={channel}
                  className="inline-flex items-center rounded-full border border-white/20 bg-white/10 px-2.5 py-0.5 text-xs leading-5 font-semibold text-white"
                >
                  {channel === 'B2C' ? 'Retail' : 'Wholesale'}
                </span>
              ))}
            </p>
          </div>
          <Link to="/vendor">
            <Button variant="secondary" size="sm">
              Account settings
            </Button>
          </Link>
        </div>
      </header>

      <PlatformFeeBanner />

      {actionRequired.length > 0 && (
        <Card className="border-warning/30">
          <Card.Header title="Action required" />
          <Card.Body>
            <ul className="flex flex-col divide-y divide-border-subtle">
              {actionRequired.map((action) => (
                <li
                  key={action.key}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
                >
                  <span className="flex items-center gap-2.5 text-sm font-medium text-ink">
                    <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-warning" />
                    {action.label}
                  </span>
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
        <Card.Body className="flex flex-col gap-4">
          <div
            aria-hidden="true"
            className="h-2 w-full overflow-hidden rounded-full bg-surface-sunken"
          >
            <div
              className="h-full rounded-full bg-brand-600 transition-[width]"
              style={{ width: `${(setupDone / 4) * 100}%` }}
            />
          </div>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Step done={onboarding.profileComplete} label="Business profile" />
            <Step done={onboarding.channelsChosen} label="Selling channels chosen" />
            <Step done={onboarding.documentsUploaded} label="Documents uploaded" />
            <Step done={onboarding.verified} label="Verified by our team" />
          </ul>
        </Card.Body>
      </Card>

      <div className="grid gap-6 md:grid-cols-2">
        <HubCard
          title="Catalogue"
          description="List products and submit them for review."
          icon={<path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5zM4 7.5 12 12l8-4.5M12 12v9" />}
        >
          <Link to="/vendor/products">
            <Button variant="secondary">Your products</Button>
          </Link>
          <Link to="/vendor/products/new">
            <Button>Add a product</Button>
          </Link>
        </HubCard>

        <HubCard
          title="Stock"
          description="What you hold, what live orders are holding, and what is still sellable."
          icon={<path d="M3 9h18M3 15h18M8 4v16M16 4v16" />}
        >
          <Link to="/vendor/inventory">
            <Button variant="secondary">Inventory</Button>
          </Link>
        </HubCard>

        <HubCard
          title="Retail"
          description="Orders placed from the storefront by shoppers."
          icon={<path d="M6 2 3 6v14h18V6l-3-4zM3 6h18M16 10a4 4 0 0 1-8 0" />}
        >
          {/*
            Linked explicitly, because nothing used to reach it. The retail
            queue is the same screen as wholesale on its other tab, and while
            that tab was component state a paid B2C order was invisible to the
            only person who could ship it.
          */}
          <Link to="/vendor/b2b/orders?channel=B2C">
            <Button variant="secondary">Retail orders</Button>
          </Link>
          {/* Customers' 7-day replacement requests on delivered retail orders. */}
          <Link to="/vendor/replacements">
            <Button variant="secondary">Replacements</Button>
          </Link>
        </HubCard>

        <HubCard
          title="Wholesale"
          description="Quotation requests from business buyers, and the quotes you have sent."
          icon={<path d="M4 20V9l8-5 8 5v11M9 20v-6h6v6M4 20h16" />}
        >
          <Link to="/vendor/b2b/rfqs">
            <Button variant="secondary">Quotation requests</Button>
          </Link>
          <Link to="/vendor/b2b/orders">
            <Button variant="secondary">Wholesale orders</Button>
          </Link>
          <Link to="/vendor/b2b/disputes">
            <Button variant="secondary">Disputes</Button>
          </Link>
        </HubCard>

        <HubCard
          title="Advertising"
          description="Pay for placement on the storefront for products you already list."
          icon={<path d="M4 10v4h3l6 4V6L7 10zM17 9a4 4 0 0 1 0 6" />}
        >
          <Link to="/vendor/ads">
            <Button variant="secondary">Sponsored ads</Button>
          </Link>
          {/* The monthly fixed-placement product, beside the campaigns. */}
          <Link to="/vendor/ad-bookings">
            <Button variant="secondary">Sponsored placements</Button>
          </Link>
          <Link to="/vendor/ad-auctions">
            <Button variant="secondary">Placement auctions</Button>
          </Link>
          <Link to="/vendor/ad-auctions?tab=bids">
            <Button variant="secondary">My bids</Button>
          </Link>
        </HubCard>

        <HubCard
          title="Earnings"
          description="What your orders have earned, what is still on hold, and your payouts."
          icon={<path d="M3 7h18v10H3zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6.5 10v4M17.5 10v4" />}
        >
          {/* The figures live on the earnings page, read from the ledger. None are repeated here. */}
          <Link to="/vendor/settlements">
            <Button variant="secondary">Earnings and payouts</Button>
          </Link>
        </HubCard>

        <HubCard
          title="Billing & invoice details"
          description="Your legal name, billing address, logo and signature — what your invoices print."
          icon={<path d="M6 3h9l3 3v15H6zM9 9h6M9 13h6M9 17h4" />}
        >
          <Link to="/vendor/billing">
            <Button variant="secondary">Billing details</Button>
          </Link>
        </HubCard>

        {/* SaaS S3. Only while the platform's `stores` switch is on. */}
        {storesOn && (
          <HubCard
            title="Your store"
            description="Your own store page: its name, address, contact details, logo and banner."
            icon={<path d="M4 10v10h16V10M3 10l2-6h14l2 6M3 10h18M9 20v-6h6v6" />}
          >
            <Link to="/vendor/store" data-testid="vendor-store-link">
              <Button variant="secondary">Store settings</Button>
            </Link>
          </HubCard>
        )}
      </div>
    </Container>
  );
}

/** One area of the seller's work: what it is, and the ways into it. */
function HubCard({ title, description, icon, children }) {
  return (
    <Card className="flex flex-col">
      <Card.Body className="flex flex-1 flex-col gap-4">
        <div className="flex items-start gap-4">
          <span
            aria-hidden="true"
            className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="size-5"
            >
              {icon}
            </svg>
          </span>
          <div className="min-w-0">
            <h2 className="text-[1.0625rem] font-semibold leading-snug text-ink">{title}</h2>
            <p className="mt-1 text-sm text-muted">{description}</p>
          </div>
        </div>
        <div className="mt-auto flex flex-wrap gap-2">{children}</div>
      </Card.Body>
    </Card>
  );
}

function Step({ done, label }) {
  return (
    <li
      className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-3 text-sm ${
        done ? 'border-success/25 bg-success/[0.06]' : 'border-border-subtle bg-surface-muted'
      }`}
    >
      <span
        aria-hidden="true"
        className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
          done ? 'bg-success text-white' : 'bg-surface-sunken text-muted'
        }`}
      >
        {done ? '✓' : '•'}
      </span>
      <span className={done ? 'font-medium text-ink' : 'text-muted'}>{label}</span>
      <span className="sr-only">{done ? 'complete' : 'not complete'}</span>
    </li>
  );
}

export default VendorDashboard;
