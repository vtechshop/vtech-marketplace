import { Link } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { ProductImage } from '@/features/catalog/ProductImage';
import { useOrders } from '@/features/orders/useOrders';
import { statusTone, statusLabel } from '@/features/orders/orderStatus';
import { useWishlist } from '@/features/wishlist/useWishlist';
import { useCart } from '@/features/cart/useCart';
import { useUnreadCount } from '@/features/notifications/useNotifications';
import { groupForScope } from '@/features/notifications/notificationDisplay';
import { formatMoney } from '@/lib/money';
import { ROLE_LABELS } from '@/constants/roles';

/**
 * The customer's account home.
 *
 * WHAT THIS PAGE USED TO BE
 * -------------------------
 * A session inspector: name, email, status, and the full resolved permission
 * list as badges. That was the right page while there was nothing else to show
 * — it proved authentication and the role matrix were wired end to end — and
 * its own comment said each module would claim a slot here as it landed. They
 * have all landed, so it now shows the account instead of the token.
 *
 * EVERY NUMBER ON THIS PAGE IS A REAL ONE
 * ---------------------------------------
 * Orders, saved items, the basket and the unread count each come from the
 * query the matching page already uses, so nothing here can disagree with the
 * screen it links to, and no endpoint was added for it:
 *
 *   useOrders({ limit: 3 })   the three most recent, plus the real total
 *   useWishlist()             saved items, with the availability flag
 *   useCart()                 the basket summary
 *   useUnreadCount(...)       the same count the header bell shows
 *
 * There is no revenue figure, no "profile 80% complete", no recommendation
 * strip and no savings total, because this platform stores none of those. A
 * panel with nothing real behind it is a lie that has to be maintained.
 *
 * THE PERMISSION LIST IS STILL HERE
 * ---------------------------------
 * Moved to the bottom and collapsed, not deleted. It is genuinely useful when
 * a role grant is being debugged, and it was the only place in the app that
 * showed it — but it is developer information, and it was the loudest thing on
 * a customer's account page.
 *
 * WHAT IS DELIBERATELY ABSENT
 * ---------------------------
 * No "Security" card. There is no password-change route on the client — the
 * endpoint exists but no page reaches it — and a card pointing at a route that
 * does not exist is the dead end this codebase keeps refusing to ship. It
 * belongs here the day that page does.
 */
export function Dashboard() {
  useDocumentTitle('My account');
  const { user, roles, permissions } = useAuth();

  /**
   * Three, because that is what fits beside the summary column without the
   * card growing its own scrollbar. The real total comes from the same
   * response's pagination, so "View all" can say how many there are.
   */
  const orders = useOrders({ page: 1, limit: 3 });
  const wishlist = useWishlist();
  const cart = useCart();

  /**
   * The same query the header bell runs, so the two cannot disagree.
   * `canUseScope('customer')` is true for every signed-in account, so there is
   * nothing to gate: a customer inbox always exists.
   */
  const unread = useUnreadCount(groupForScope('customer'), 'customer');

  const orderItems = orders.data?.items ?? [];
  const orderTotal = orders.data?.pagination?.total ?? orderItems.length;
  const savedItems = wishlist.data?.items ?? [];
  const basketCount = cart.data?.summary?.totalQuantity ?? 0;

  return (
    <Container className="flex flex-col gap-8">
      {/* --- Header ------------------------------------------------------- */}
      <header className="flex flex-col gap-1">
        <h1 className="text-[1.625rem] font-semibold leading-tight tracking-tight text-ink sm:text-[1.875rem]">
          Welcome back, {user.firstName}
        </h1>
        <p className="text-sm text-muted">
          Track your orders, manage your account, and continue shopping.
        </p>
      </header>

      {/* --- Quick actions ----------------------------------------------- */}
      <section aria-labelledby="quick-actions">
        <h2 id="quick-actions" className="sr-only">
          Quick actions
        </h2>
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <QuickAction
            to="/orders"
            title="Orders"
            description="Track and review what you have bought"
            meta={orders.isPending ? null : countLabel(orderTotal, 'order')}
            icon={<path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5zM4 7.5 12 12l8-4.5M12 12v9" />}
          />
          <QuickAction
            to="/wishlist"
            title="Saved"
            description="Products you kept for later"
            meta={wishlist.isPending ? null : countLabel(savedItems.length, 'item')}
            icon={<path d="M12 20s-7-4.35-7-9.5A4 4 0 0 1 12 7a4 4 0 0 1 7 3.5C19 15.65 12 20 12 20z" />}
          />
          <QuickAction
            to="/cart"
            title="Cart"
            description="Finish checking out"
            meta={cart.isPending ? null : countLabel(basketCount, 'item')}
            icon={<path d="M6 6h15l-1.5 9h-12zM6 6 5 3H3M9 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM18 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2z" />}
          />
          <QuickAction
            to="/account/profile"
            title="Account"
            description="Your details and addresses"
            icon={<path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0" />}
          />
        </ul>
      </section>

      {/* --- Orders + summary column -------------------------------------- */}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <RecentOrders query={orders} items={orderItems} total={orderTotal} />

        <div className="flex flex-col gap-6">
          <ProfileSummary user={user} roles={roles} />
          <NotificationsCard query={unread} />
        </div>
      </div>

      {/* --- Saved for later ---------------------------------------------- */}
      <SavedForLater query={wishlist} items={savedItems} />

      {/* --- Continue shopping -------------------------------------------- */}
      <section aria-labelledby="continue-shopping" className="flex flex-col gap-3">
        <h2 id="continue-shopping" className="text-lg font-semibold tracking-tight text-ink">
          Continue shopping
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <ShoppingLane
            to="/products"
            eyebrow="Retail"
            title="Shop individual products"
            description="Buy single units at the storefront price."
            cta="Browse products"
          />
          {/*
            Wholesale is offered to every signed-in account, because browsing
            it needs only `b2b:catalog:read`. The copy promises BROWSING and
            quotations as a thing suppliers respond to — not a privilege this
            account necessarily holds. Requesting a quote still requires
            `b2b:quote:request`, and the B2B pages say so themselves.
          */}
          <ShoppingLane
            to="/b2b"
            eyebrow="Wholesale"
            title="Buy in business quantities"
            description="Compare wholesale terms and request supplier quotations."
            cta="Explore B2B"
          />
        </div>
      </section>

      {/* --- Account access (de-emphasised) ------------------------------- */}
      <section aria-labelledby="account-access">
        <h2 id="account-access" className="sr-only">
          Account access
        </h2>
        <details className="group rounded-card border border-border-subtle bg-surface">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 text-sm font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600">
            <span>
              Account access
              <span className="ml-2 font-normal text-muted">
                What this account is allowed to do
              </span>
            </span>
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </summary>
          <div className="border-t border-border-subtle px-5 py-4">
            <p className="text-xs text-muted">
              Granted by the server&apos;s role matrix and re-checked on every request. Shown for
              reference; changing what you can do is not done from here.
            </p>
            <ul className="mt-3 flex flex-wrap gap-1.5">
              {permissions.map((permission) => (
                <li key={permission}>
                  <Badge>{permission}</Badge>
                </li>
              ))}
            </ul>
          </div>
        </details>
      </section>
    </Container>
  );
}

/* ========================================================================== *
 * Sections
 * ========================================================================== */

function RecentOrders({ query, items, total }) {
  return (
    <Card>
      <Card.Header
        title="Your orders"
        description="Your most recent purchases."
        action={
          items.length > 0 ? (
            <Link to="/orders" className="text-sm font-semibold">
              View all orders <span aria-hidden="true">→</span>
            </Link>
          ) : null
        }
      />
      <Card.Body>
        {query.isPending ? (
          <ul className="flex flex-col gap-3" aria-label="Loading your orders">
            {[0, 1, 2].map((row) => (
              <li key={row} className="flex items-center gap-3 rounded-xl border border-border-subtle p-3">
                <Skeleton className="size-12 shrink-0 rounded-lg" />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Skeleton className="h-3.5 w-32" />
                  <Skeleton className="h-3 w-24" />
                </div>
                <Skeleton className="h-3.5 w-16 shrink-0" />
              </li>
            ))}
          </ul>
        ) : query.isError ? (
          /*
            A failed read is not an empty account. Saying "no orders yet" here
            would tell somebody their purchase history is gone.
          */
          <div className="flex flex-col gap-3">
            <Alert tone="danger" title="Could not load your orders">
              {query.error?.message ?? 'The server did not return your order history.'}
            </Alert>
            <div>
              <Button variant="secondary" onClick={() => query.refetch()} isLoading={query.isFetching}>
                Try again
              </Button>
            </div>
          </div>
        ) : items.length === 0 ? (
          /*
            Inline rather than the dashed `EmptyState` component: that draws its
            own border, and inside this card it read as a box within a box while
            standing the card tall enough to strand the summary column beside
            it. The card is already the container; this only needs to say what
            is missing and offer the way out.
          */
          <div className="flex flex-col items-start gap-3 py-2">
            <div>
              <p className="text-sm font-semibold text-ink">No orders yet</p>
              <p className="mt-0.5 text-sm text-muted">Your purchases will appear here.</p>
            </div>
            <Link to="/products">
              <Button>Start shopping</Button>
            </Link>
          </div>
        ) : (
          <>
            <ul className="flex flex-col gap-2">
              {items.map((order) => (
                <li key={order.id}>
                  <Link
                    to={`/orders/${order.id}`}
                    className="flex items-center gap-3 rounded-xl border border-border-subtle p-3 no-underline transition-colors hover:border-border-strong hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-ink">{order.orderNumber}</span>
                        <Badge tone={statusTone(order.status)}>{statusLabel(order.status)}</Badge>
                      </div>
                      <p className="mt-1 text-xs text-muted">
                        {new Date(order.placedAt).toLocaleDateString('en-IN', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                        {' · '}
                        {order.itemCount} {order.itemCount === 1 ? 'item' : 'items'}
                      </p>
                    </div>
                    <span className="shrink-0 text-sm font-semibold tabular-nums text-ink">
                      {formatMoney(order.totals?.grandTotal)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            {total > items.length && (
              <p className="mt-3 text-xs text-muted">
                Showing {items.length} of {total} orders.
              </p>
            )}
          </>
        )}
      </Card.Body>
    </Card>
  );
}

function ProfileSummary({ user, roles }) {
  const initial = (user.firstName?.[0] ?? user.email?.[0] ?? '?').toUpperCase();

  return (
    <Card>
      <Card.Body className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          {user.avatar ? (
            <img
              src={user.avatar}
              alt=""
              className="size-12 shrink-0 rounded-full object-cover ring-1 ring-ink/10"
            />
          ) : (
            <span
              aria-hidden="true"
              className="grid size-12 shrink-0 place-items-center rounded-full bg-brand-50 text-lg font-semibold text-brand-800 ring-1 ring-brand-200/70"
            >
              {initial}
            </span>
          )}
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-ink">{user.fullName}</p>
            {/* An email is one unbreakable word; `wrap-anywhere` lets the grid
                cell shrink rather than pushing the card past a 320px screen. */}
            <p className="text-xs text-muted wrap-anywhere">{user.email}</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {roles.map((role) => (
            <Badge key={role} tone="brand">
              {ROLE_LABELS[role] ?? role}
            </Badge>
          ))}
          <Badge tone={user.emailVerified ? 'success' : 'warning'}>
            {user.emailVerified ? 'Email verified' : 'Email not verified'}
          </Badge>
        </div>

        <div className="flex flex-wrap gap-2">
          <Link to="/account/profile">
            <Button variant="secondary">Manage account</Button>
          </Link>
          <Link to="/account/addresses">
            <Button variant="secondary">Addresses</Button>
          </Link>
        </div>
      </Card.Body>
    </Card>
  );
}

function NotificationsCard({ query }) {
  const count = query.data ?? 0;

  return (
    <Card>
      <Card.Body className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-ink">Notifications</p>
          <p className="mt-0.5 text-xs text-muted">
            {query.isPending
              ? 'Checking for updates…'
              : query.isError
                ? 'Could not check for updates just now.'
                : count > 0
                  ? `${count} unread ${count === 1 ? 'message' : 'messages'}`
                  : 'You are all caught up.'}
          </p>
        </div>
        <Link to="/account/notifications" className="shrink-0">
          <Button variant="secondary">View notifications</Button>
        </Link>
      </Card.Body>
    </Card>
  );
}

function SavedForLater({ query, items }) {
  /*
    Four, matching the widest grid track, so the row is always full or the
    section is honest about being short. A saved list is browsing, not a task,
    so a failed read gets a quiet line rather than a red alert.
  */
  const shown = items.slice(0, 4);

  return (
    <section aria-labelledby="saved-for-later" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <h2 id="saved-for-later" className="text-lg font-semibold tracking-tight text-ink">
          Saved for later
        </h2>
        {shown.length > 0 && (
          <Link to="/wishlist" className="text-sm font-semibold">
            View saved items <span aria-hidden="true">→</span>
          </Link>
        )}
      </div>

      {query.isPending ? (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Loading saved items">
          {[0, 1, 2, 3].map((card) => (
            <li key={card} className="overflow-hidden rounded-card border border-border-subtle">
              <Skeleton className="aspect-square w-full rounded-none" />
              <div className="flex flex-col gap-2 p-3">
                <Skeleton className="h-3.5 w-full" />
                <Skeleton className="h-3 w-16" />
              </div>
            </li>
          ))}
        </ul>
      ) : query.isError ? (
        <Card>
          <Card.Body className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <p className="min-w-0 text-sm text-muted">
              Your saved items could not be loaded just now.
            </p>
            <Button
              variant="secondary"
              onClick={() => query.refetch()}
              isLoading={query.isFetching}
              className="shrink-0"
            >
              Try again
            </Button>
          </Card.Body>
        </Card>
      ) : shown.length === 0 ? (
        <EmptyState
          title="Nothing saved yet"
          description="Tap the heart on a product to keep it here for later."
          action={
            <Link to="/products">
              <Button variant="secondary">Browse products</Button>
            </Link>
          }
          className="py-10"
        />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {shown.map((item) => (
            <li key={item.id}>
              <Link
                to={`/products/${item.productId}`}
                className="flex h-full flex-col overflow-hidden rounded-card border border-border-subtle bg-surface no-underline transition-colors hover:border-border-strong hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
              >
                <div className="aspect-square w-full overflow-hidden bg-surface-sunken">
                  <ProductImage src={item.product?.image} alt={item.product?.name ?? ''} compact />
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1 p-3">
                  <p className="line-clamp-2 text-sm font-medium text-ink">{item.product?.name}</p>
                  <div className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1">
                    {item.available ? (
                      <span className="text-sm font-semibold tabular-nums text-ink">
                        {formatMoney(item.product?.price)}
                      </span>
                    ) : (
                      <Badge tone="warning">Unavailable</Badge>
                    )}
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ========================================================================== *
 * Small pieces
 * ========================================================================== */

/** `null` meta renders nothing, so a loading count does not shift the card. */
function countLabel(count, noun) {
  if (count === 0) return `No ${noun}s`;
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

function QuickAction({ to, title, description, meta, icon }) {
  return (
    <li>
      <Link
        to={to}
        className="flex h-full items-start gap-3 rounded-card border border-border-subtle bg-surface p-4 no-underline transition-colors hover:border-border-strong hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
      >
        <span
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-50 text-brand-700"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="size-[1.125rem]"
          >
            {icon}
          </svg>
        </span>

        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-semibold text-ink">{title}</span>
          <span className="mt-0.5 text-xs text-muted">{description}</span>
          {meta && <span className="mt-1 text-xs font-medium text-ink-soft">{meta}</span>}
        </span>

        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          className="mt-0.5 size-4 shrink-0 text-muted"
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
      </Link>
    </li>
  );
}

function ShoppingLane({ to, eyebrow, title, description, cta }) {
  return (
    <Card>
      <Card.Body className="flex h-full flex-col gap-2">
        <p className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">{eyebrow}</p>
        <p className="text-base font-semibold text-ink">{title}</p>
        <p className="text-sm text-muted">{description}</p>
        <div className="mt-auto pt-3">
          <Link to={to}>
            <Button variant="secondary">{cta}</Button>
          </Link>
        </div>
      </Card.Body>
    </Card>
  );
}

export default Dashboard;
