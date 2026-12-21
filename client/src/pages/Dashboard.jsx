import { Link } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Container } from '@/components/layout/Container';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Skeleton } from '@/components/ui/Skeleton';
import { ProductImage } from '@/features/catalog/ProductImage';
import { useOrders } from '@/features/orders/useOrders';
import { statusTone, statusLabel } from '@/features/orders/orderStatus';
import { useWishlist } from '@/features/wishlist/useWishlist';
import { useCart } from '@/features/cart/useCart';
import { useUnreadCount } from '@/features/notifications/useNotifications';
import { groupForScope } from '@/features/notifications/notificationDisplay';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { PERMISSIONS } from '@/constants/roles';
import { accountTypeLabel } from '@/lib/accountType';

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
 * HOW IT IS LAID OUT
 * ------------------
 * A shopping home, not a settings page. Recent orders are the heaviest block
 * because they are what people come here to check; saved items sit under
 * them. The narrow column holds the basket and the account utilities, which
 * are useful but secondary, so they are drawn quieter. Every empty state is a
 * single compact row with a way out, so an account with no history still
 * reads as a designed page rather than a column of blank boxes.
 *
 * EVERY NUMBER ON THIS PAGE IS A REAL ONE
 * ---------------------------------------
 * Orders, saved items, the basket and the unread count each come from the
 * query the matching page already uses, so nothing here can disagree with the
 * screen it links to, and no endpoint was added for it:
 *
 *   useOrders({ limit: 3 })   the three most recent, plus the real total
 *   useWishlist()             saved items, with the availability flag
 *   useCart()                 the basket lines and summary
 *   useUnreadCount(...)       the same count the header bell shows
 *
 * There is no revenue figure, no "profile 80% complete", no recommendation
 * strip, no delivery estimate and no savings total, because this platform
 * stores none of those. A panel with nothing real behind it is a lie that has
 * to be maintained.
 *
 * THE PERMISSION LIST IS STILL HERE
 * ---------------------------------
 * At the bottom and collapsed, not deleted. It is genuinely useful when a role
 * grant is being debugged, and it is the only place in the app that shows it —
 * but it is developer information, and it must not be the loudest thing on a
 * customer's account page.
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
  const { user, permissions, hasPermission } = useAuth();

  /**
   * Order history is a permission, not a given. The customer orders API is
   * guarded by ORDER_READ_OWN, and an account can be signed in without it —
   * an account holding only the VENDOR role, for one. For that account the
   * orders shortcut and panel are not rendered, and because the query lives
   * inside them, the request that would only answer 403 is never made. The
   * same rule the navbar applies to its own Orders link.
   */
  const canReadOrders = hasPermission(PERMISSIONS.ORDER_READ_OWN);
  const wishlist = useWishlist();
  const cart = useCart();

  /**
   * The same query the header bell runs, so the two cannot disagree.
   * `canUseScope('customer')` is true for every signed-in account, so there is
   * nothing to gate: a customer inbox always exists.
   */
  const unread = useUnreadCount(groupForScope('customer'), 'customer');

  const savedItems = wishlist.data?.items ?? [];
  const basketCount = cart.data?.summary?.totalQuantity ?? 0;

  return (
    <Container className="flex flex-col gap-6 sm:gap-7">
      <AccountHeader user={user} />

      {/* --- Quick access ------------------------------------------------- */}
      <nav aria-label="Account shortcuts">
        <ul
          className={cn(
            'grid gap-px overflow-hidden rounded-card border border-border-subtle bg-border-subtle shadow-soft',
            // Three tiles without Orders: one row of three, not a grid with a hole.
            canReadOrders ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-1 sm:grid-cols-3',
          )}
        >
          {canReadOrders && <OrdersShortcut />}
          <QuickAccess
            to="/wishlist"
            title="Saved"
            description="Products kept for later"
            meta={metaFor(wishlist, () =>
              countLabel(savedItems.length, 'saved item', 'Nothing saved yet'),
            )}
            icon={ICONS.heart}
          />
          <QuickAccess
            to="/cart"
            title="Cart"
            description="Review and check out"
            meta={metaFor(cart, () => countLabel(basketCount, 'item', 'Cart is empty'))}
            icon={ICONS.cart}
          />
          <QuickAccess
            to="/account/profile"
            title="Account"
            description="Details and preferences"
            meta="Manage details"
            icon={ICONS.user}
          />
        </ul>
      </nav>

      {/* --- Shopping modes ----------------------------------------------- */}
      <section aria-labelledby="shopping-modes">
        <h2 id="shopping-modes" className="sr-only">
          Shopping modes
        </h2>
        <ul className="grid gap-3 sm:grid-cols-2">
          <ShoppingMode
            to="/"
            tone="retail"
            eyebrow="Retail"
            title="Retail shopping"
            description="Browse products and everyday purchases."
            cta="Shop retail"
            icon={ICONS.bag}
          />
          {/*
            Wholesale is offered to every signed-in account, because browsing
            it needs only `b2b:catalog:read`. The copy promises BROWSING and
            business purchasing as a thing suppliers respond to — not a
            privilege this account necessarily holds. Requesting a quote still
            requires `b2b:quote:request`, and the B2B pages say so themselves.
          */}
          <ShoppingMode
            to="/b2b"
            tone="wholesale"
            eyebrow="Wholesale / B2B"
            title="Business purchasing"
            description="Browse wholesale products and buy in business quantities."
            cta="Explore wholesale"
            icon={ICONS.boxes}
          />
        </ul>
      </section>

      {/* --- Activity + supporting column --------------------------------- */}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,21rem)]">
        <div className="flex min-w-0 flex-col gap-6">
          {canReadOrders && <RecentOrders />}
          <SavedItems query={wishlist} items={savedItems} />
        </div>

        <aside aria-label="Cart and account" className="flex min-w-0 flex-col gap-6">
          <CartSummary query={cart} />
          <AccountUtilities unread={unread} />
        </aside>
      </div>

      {/* --- Account access (de-emphasised) ------------------------------- */}
      <section aria-labelledby="account-access">
        <h2 id="account-access" className="sr-only">
          Account access
        </h2>
        <details className="group rounded-card border border-border-subtle bg-surface">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-card px-5 py-3.5 text-sm font-medium text-ink-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600">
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

function AccountHeader({ user }) {
  const initial = (user.firstName?.[0] ?? user.email?.[0] ?? '?').toUpperCase();

  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-[1.5rem] font-semibold leading-tight tracking-tight text-ink sm:text-[1.75rem]">
          Welcome back, <span className="capitalize">{user.firstName}</span>
        </h1>
        <p className="mt-1 text-sm text-muted">Your shopping activity at a glance.</p>
      </div>

      <div className="flex min-w-0 items-center gap-3 rounded-card border border-border-subtle bg-surface px-3.5 py-2.5 shadow-soft sm:max-w-sm">
        {user.avatar ? (
          <img
            src={user.avatar}
            alt=""
            className="size-10 shrink-0 rounded-full object-cover ring-1 ring-ink/10"
          />
        ) : (
          <span
            aria-hidden="true"
            className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-600 text-base font-semibold text-white"
          >
            {initial}
          </span>
        )}
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink">{user.fullName}</p>
          {/* An email is one unbreakable word; `wrap-anywhere` lets it wrap
              rather than pushing the header past a 320px screen. */}
          <p className="text-xs text-muted wrap-anywhere">{user.email}</p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {/* One account type, never a list of roles (`lib/accountType.js`). */}
            <Badge tone="brand" className="px-2 py-0 text-[0.6875rem]" data-testid="account-type">
              {accountTypeLabel(user)}
            </Badge>
            <Badge
              tone={user.emailVerified ? 'success' : 'warning'}
              className="px-2 py-0 text-[0.6875rem]"
            >
              {user.emailVerified ? 'Email verified' : 'Email not verified'}
            </Badge>
          </div>
        </div>
      </div>
    </header>
  );
}

/**
 * Three, because that is what the orders panel shows without growing its own
 * scrollbar. The real total comes from the same response's pagination, so
 * "View all" can say how many there are. The shortcut and the panel ask with
 * these same parameters, so the two share one cached request.
 */
const RECENT_ORDERS = { page: 1, limit: 3 };

function OrdersShortcut() {
  const orders = useOrders(RECENT_ORDERS);
  const items = orders.data?.items ?? [];
  const total = orders.data?.pagination?.total ?? items.length;

  return (
    <QuickAccess
      to="/orders"
      title="Orders"
      description="Track and review purchases"
      meta={metaFor(orders, () => countLabel(total, 'order', 'No orders yet'))}
      icon={ICONS.orders}
    />
  );
}

function RecentOrders() {
  const query = useOrders(RECENT_ORDERS);
  const items = query.data?.items ?? [];
  const total = query.data?.pagination?.total ?? items.length;

  return (
    <Panel
      id="recent-orders"
      title="Recent orders"
      action={
        items.length > 0 ? (
          <Link to="/orders" className="text-sm font-semibold">
            View all{total > items.length ? ` ${total}` : ''} orders{' '}
            <span aria-hidden="true">→</span>
          </Link>
        ) : null
      }
    >
      {query.isPending ? (
        <ul className="divide-y divide-border-subtle" aria-label="Loading your orders">
          {[0, 1, 2].map((row) => (
            <li key={row} className="flex items-center gap-3 px-4 py-4 sm:px-5">
              <Skeleton className="size-14 shrink-0 rounded-lg" />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <Skeleton className="h-3.5 w-32" />
                <Skeleton className="h-3 w-48 max-w-full" />
                <Skeleton className="h-3 w-24" />
              </div>
            </li>
          ))}
        </ul>
      ) : query.isError ? (
        /*
          A failed read is not an empty account. Saying "no orders yet" here
          would tell somebody their purchase history is gone.
        */
        <div className="flex flex-col gap-3 px-4 py-4 sm:px-5">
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
        <InlineEmpty
          icon={ICONS.orders}
          title="No orders yet"
          description="Your purchases will appear here."
          action={
            <Link to="/products" className={LINK_BUTTON.primary}>
              Start shopping
            </Link>
          }
        />
      ) : (
        <ul className="divide-y divide-border-subtle">
          {items.map((order) => (
            <li key={order.id}>
              <OrderRow order={order} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function OrderRow({ order }) {
  const lines = order.items ?? [];
  const first = lines[0];
  const count = order.itemCount ?? lines.length;
  const placed = new Date(order.placedAt).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  return (
    <Link
      to={`/orders/${order.id}`}
      className="group flex items-start gap-3 px-4 py-4 no-underline transition-colors hover:bg-surface-muted hover:no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600 sm:gap-4 sm:px-5"
    >
      <span className="relative size-14 shrink-0 overflow-hidden rounded-lg border border-border-subtle bg-surface-sunken">
        <ProductImage src={first?.image} alt="" compact />
        {count > 1 && (
          <span className="absolute right-0.5 bottom-0.5 rounded-md bg-ink/80 px-1 text-[0.625rem] font-semibold leading-4 text-white">
            +{count - 1}
          </span>
        )}
      </span>

      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-semibold text-ink">{order.orderNumber}</span>
          <Badge tone={statusTone(order.status)}>{statusLabel(order.status)}</Badge>
        </span>
        {first?.name && (
          <span className="line-clamp-1 text-sm text-ink-soft">
            {first.name}
            {count > 1 && <span className="text-muted"> and {count - 1} more</span>}
          </span>
        )}
        <span className="text-xs text-muted">
          Placed {placed}
          {' · '}
          {count} {count === 1 ? 'item' : 'items'}
          {/* On a phone the total rides on this line; wider, it gets its own column. */}
          <span className="sm:hidden">
            {' · '}
            <span className="font-semibold tabular-nums text-ink">
              {formatMoney(order.totals?.grandTotal)}
            </span>
          </span>
        </span>
      </span>

      <span className="hidden shrink-0 flex-col items-end gap-1.5 sm:flex">
        <span className="text-sm font-semibold tabular-nums text-ink">
          {formatMoney(order.totals?.grandTotal)}
        </span>
        <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-brand-700 group-hover:underline">
          View order
          <Chevron className="size-3.5" />
        </span>
      </span>
    </Link>
  );
}

function SavedItems({ query, items }) {
  /*
    Four: two rows of two on a wide screen, which keeps the panel shorter than
    the orders above it. A saved list is browsing, not a task, so a failed read
    gets a quiet line rather than a red alert.
  */
  const shown = items.slice(0, 4);

  return (
    <Panel
      id="saved-items"
      title="Saved items"
      action={
        shown.length > 0 ? (
          <Link to="/wishlist" className="text-sm font-semibold">
            View all{items.length > shown.length ? ` ${items.length}` : ''}{' '}
            <span aria-hidden="true">→</span>
          </Link>
        ) : null
      }
    >
      {query.isPending ? (
        <ul className="grid gap-3 p-4 sm:grid-cols-2 sm:px-5" aria-label="Loading saved items">
          {[0, 1].map((card) => (
            <li key={card} className="flex items-center gap-3 rounded-xl border border-border-subtle p-2.5">
              <Skeleton className="size-16 shrink-0 rounded-lg" />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <Skeleton className="h-3.5 w-full" />
                <Skeleton className="h-3 w-16" />
              </div>
            </li>
          ))}
        </ul>
      ) : query.isError ? (
        <QuietRetry query={query} message="Your saved items could not be loaded just now." />
      ) : shown.length === 0 ? (
        <InlineEmpty
          icon={ICONS.heart}
          title="Nothing saved yet"
          description="Tap the heart on a product to keep it here for later."
          action={
            <Link to="/products" className={LINK_BUTTON.secondary}>
              Browse products
            </Link>
          }
        />
      ) : (
        <ul className="grid gap-3 p-4 sm:grid-cols-2 sm:px-5">
          {shown.map((item) => (
            <li key={item.id} className="min-w-0">
              <Link
                to={`/products/${item.productId}`}
                className="flex h-full items-center gap-3 rounded-xl border border-border-subtle p-2.5 no-underline transition-colors hover:border-border-strong hover:bg-surface-muted hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
              >
                <span className="size-16 shrink-0 overflow-hidden rounded-lg bg-surface-sunken">
                  <ProductImage src={item.product?.image} alt="" compact />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  {item.product?.brand && (
                    <span className="truncate text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">
                      {item.product.brand}
                    </span>
                  )}
                  <span className="line-clamp-2 text-sm font-medium text-ink">
                    {item.product?.name ?? 'No longer listed'}
                  </span>
                  {item.available ? (
                    <span className="text-sm font-semibold tabular-nums text-ink">
                      {formatMoney(item.product?.price)}
                    </span>
                  ) : (
                    <span>
                      <Badge tone="warning">Unavailable</Badge>
                    </span>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function CartSummary({ query }) {
  const lines = query.data?.lines ?? [];
  const summary = query.data?.summary;
  const quantity = summary?.totalQuantity ?? 0;

  return (
    <Panel id="cart-summary" title="Your cart">
      {query.isPending ? (
        <div className="flex flex-col gap-3 px-4 py-4 sm:px-5" aria-label="Loading your cart">
          <div className="flex gap-2">
            {[0, 1, 2].map((thumb) => (
              <Skeleton key={thumb} className="size-12 rounded-lg" />
            ))}
          </div>
          <Skeleton className="h-3.5 w-40" />
        </div>
      ) : query.isError ? (
        <QuietRetry query={query} message="Your cart could not be loaded just now." />
      ) : lines.length === 0 ? (
        /*
          An empty basket is the moment to point somewhere, so this is where
          the two shopping sides are offered again — as quiet rows, since the
          prominent pair already sits above the fold.
        */
        <div className="flex flex-col gap-3 px-4 py-4 sm:px-5">
          <div className="flex items-center gap-3">
            <IconTile icon={ICONS.cart} className="bg-surface-sunken text-muted" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink">Your cart is empty</p>
              <p className="text-xs text-muted">Continue shopping where you left off.</p>
            </div>
          </div>
          <ul className="flex flex-col gap-2">
            <li>
              <ContinueRow to="/" label="Retail" hint="Everyday products" />
            </li>
            <li>
              <ContinueRow to="/b2b" label="Wholesale / B2B" hint="Business quantities" />
            </li>
          </ul>
        </div>
      ) : (
        <div className="flex flex-col gap-4 px-4 py-4 sm:px-5">
          <ul className="flex gap-2" aria-label="Items in your cart">
            {lines.slice(0, 4).map((line) => (
              <li
                key={line.id ?? line.product?.id}
                className="size-12 shrink-0 overflow-hidden rounded-lg border border-border-subtle bg-surface-sunken"
              >
                <ProductImage src={line.product?.image} alt={line.product?.name ?? ''} compact />
              </li>
            ))}
            {lines.length > 4 && (
              <li className="grid size-12 shrink-0 place-items-center rounded-lg border border-border-subtle bg-surface-muted text-xs font-semibold text-ink-soft">
                +{lines.length - 4}
              </li>
            )}
          </ul>

          <dl className="flex flex-col gap-1.5 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-muted">
                {quantity} {quantity === 1 ? 'item' : 'items'}
              </dt>
              <dd className="font-semibold tabular-nums text-ink">
                {formatMoney(summary?.subtotal)}
              </dd>
            </div>
            {summary?.unavailableCount > 0 && (
              <div className="text-xs text-warning">
                {summary.unavailableCount}{' '}
                {summary.unavailableCount === 1 ? 'item needs' : 'items need'} attention before
                checkout
              </div>
            )}
          </dl>

          <Link to="/cart" className={cn(LINK_BUTTON.primary, 'w-full')}>
            View cart
          </Link>
        </div>
      )}
    </Panel>
  );
}

function AccountUtilities({ unread }) {
  const count = unread.data ?? 0;
  const notificationHint = unread.isPending
    ? 'Checking for updates…'
    : unread.isError
      ? 'Could not check for updates just now'
      : count > 0
        ? `${count} unread ${count === 1 ? 'message' : 'messages'}`
        : 'You are all caught up';

  return (
    <Panel id="account-utilities" title="Account" quiet>
      <ul className="divide-y divide-border-subtle">
        <li>
          <UtilityRow
            to="/account/profile"
            title="Account"
            hint="Manage account details"
            icon={ICONS.user}
          />
        </li>
        <li>
          <UtilityRow
            to="/account/addresses"
            title="Addresses"
            hint="Manage saved addresses"
            icon={ICONS.pin}
          />
        </li>
        <li>
          <UtilityRow
            to="/account/notifications"
            title="Notifications"
            hint={notificationHint}
            icon={ICONS.bell}
            badge={
              !unread.isPending && !unread.isError && count > 0 ? (
                <Badge tone="brand">{count > 99 ? '99+' : count}</Badge>
              ) : null
            }
          />
        </li>
      </ul>
    </Panel>
  );
}

/* ========================================================================== *
 * Small pieces
 * ========================================================================== */

/**
 * The styles of `Button`, for a `Link`. Nesting a `<button>` inside an `<a>`
 * puts one interactive element inside another, which assistive technology
 * announces twice and HTML does not allow; a styled link is one control.
 */
const LINK_BASE =
  'inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-4 text-sm font-semibold leading-tight no-underline transition-colors hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600';

const LINK_BUTTON = {
  primary: `${LINK_BASE} bg-brand-600 text-white shadow-soft hover:bg-brand-700 hover:text-white`,
  secondary: `${LINK_BASE} border border-border-strong bg-surface text-ink hover:border-ink/35 hover:bg-surface-muted hover:text-ink`,
};

/** Nothing while loading (the caller draws a skeleton), a plain label on error. */
function metaFor(query, label) {
  if (query.isPending) return undefined;
  if (query.isError) return null;
  return label();
}

function countLabel(count, noun, none) {
  if (count === 0) return none;
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

function Panel({ id, title, action, quiet = false, children }) {
  return (
    <section
      aria-labelledby={id}
      className={cn(
        'min-w-0 overflow-hidden rounded-card border border-border-subtle bg-surface',
        !quiet && 'shadow-soft',
      )}
    >
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border-subtle px-4 py-3 sm:px-5',
          quiet && 'bg-surface-muted',
        )}
      >
        <h2
          id={id}
          className={cn(
            'font-semibold tracking-tight text-ink',
            quiet ? 'text-sm' : 'text-base',
          )}
        >
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function InlineEmpty({ icon, title, description, action }) {
  return (
    <div className="flex flex-col gap-3 px-4 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
      <div className="flex min-w-0 items-center gap-3">
        <IconTile icon={icon} className="bg-surface-sunken text-muted" />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-ink">{title}</p>
          <p className="text-sm text-muted">{description}</p>
        </div>
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  );
}

function QuietRetry({ query, message }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-4 sm:px-5">
      <p className="min-w-0 text-sm text-muted">{message}</p>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => query.refetch()}
        isLoading={query.isFetching}
        className="shrink-0"
      >
        Try again
      </Button>
    </div>
  );
}

function QuickAccess({ to, title, description, meta, icon }) {
  return (
    <li className="min-w-0 bg-surface">
      <Link
        to={to}
        className="group flex h-full flex-col gap-3 p-3.5 no-underline transition-colors hover:bg-surface-muted hover:no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600 sm:p-4"
      >
        <span className="flex items-start justify-between gap-2">
          <IconTile icon={icon} className="bg-brand-50 text-brand-700 ring-1 ring-brand-200/60" />
          <Chevron className="mt-1 size-4 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-ink" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="text-[0.9375rem] font-semibold text-ink">{title}</span>
          {meta === undefined ? (
            <Skeleton className="mt-1.5 h-3 w-20" />
          ) : (
            /* A failed count falls back to the description, which wider
               screens already show underneath — so only phones need it here. */
            <span
              className={cn(
                'mt-0.5 text-sm font-medium text-ink-soft',
                meta === null && 'sm:hidden',
              )}
            >
              {meta ?? description}
            </span>
          )}
          <span className="mt-0.5 hidden text-xs text-muted sm:block">{description}</span>
        </span>
      </Link>
    </li>
  );
}

const MODE_TONES = {
  retail: {
    card: 'border-brand-200/70 bg-brand-50 hover:border-brand-300',
    tile: 'bg-surface text-brand-700 ring-1 ring-brand-200/70',
    eyebrow: 'text-brand-700',
    cta: 'text-brand-800',
  },
  wholesale: {
    card: 'border-trade-200 bg-trade-50 hover:border-trade-300',
    tile: 'bg-surface text-trade-700 ring-1 ring-trade-200',
    eyebrow: 'text-trade-700',
    cta: 'text-trade-900',
  },
};

function ShoppingMode({ to, tone, eyebrow, title, description, cta, icon }) {
  const styles = MODE_TONES[tone];

  return (
    <li className="min-w-0">
      <Link
        to={to}
        className={cn(
          'group flex h-full items-center gap-4 rounded-card border px-4 py-4 no-underline transition-colors hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 sm:px-5',
          styles.card,
        )}
      >
        <IconTile icon={icon} className={cn('size-11', styles.tile)} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={cn('text-[0.6875rem] font-semibold uppercase tracking-[0.1em]', styles.eyebrow)}>
            {eyebrow}
          </span>
          <span className="text-base font-semibold text-ink">{title}</span>
          <span className="text-sm text-ink-soft">{description}</span>
          <span
            className={cn(
              'mt-2 inline-flex items-center gap-1 text-sm font-semibold group-hover:underline',
              styles.cta,
            )}
          >
            {cta}
            <Chevron className="size-4 transition-transform group-hover:translate-x-0.5" />
          </span>
        </span>
      </Link>
    </li>
  );
}

function ContinueRow({ to, label, hint }) {
  return (
    <Link
      to={to}
      className="flex items-center justify-between gap-3 rounded-xl border border-border-subtle px-3 py-2.5 no-underline transition-colors hover:border-border-strong hover:bg-surface-muted hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
    >
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-ink">{label}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
      <Chevron className="size-4 shrink-0 text-muted" />
    </Link>
  );
}

function UtilityRow({ to, title, hint, icon, badge }) {
  return (
    <Link
      to={to}
      className="flex items-center gap-3 px-4 py-3 no-underline transition-colors hover:bg-surface-muted hover:no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600 sm:px-5"
    >
      <IconTile icon={icon} className="size-8 bg-surface-sunken text-ink-soft" iconClassName="size-4" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-semibold text-ink">{title}</span>
        <span className="text-xs text-muted">{hint}</span>
      </span>
      {badge}
      <Chevron className="size-4 shrink-0 text-muted" />
    </Link>
  );
}

function IconTile({ icon, className, iconClassName = 'size-[1.125rem]' }) {
  return (
    <span
      aria-hidden="true"
      className={cn('grid size-10 shrink-0 place-items-center rounded-xl', className)}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={iconClassName}
      >
        {icon}
      </svg>
    </span>
  );
}

function Chevron({ className }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('shrink-0', className)}
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

const ICONS = {
  orders: <path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5zM4 7.5 12 12l8-4.5M12 12v9" />,
  heart: <path d="M12 20s-7-4.35-7-9.5A4 4 0 0 1 12 7a4 4 0 0 1 7 3.5C19 15.65 12 20 12 20z" />,
  cart: (
    <path d="M6 6h15l-1.5 9h-12zM6 6 5 3H3M9 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM18 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2z" />
  ),
  user: <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0" />,
  bag: <path d="M5 8h14l-1 12H6zM9 8V6a3 3 0 0 1 6 0v2" />,
  boxes: <path d="M3 13h8v8H3zM13 13h8v8h-8zM8 3h8v8H8z" />,
  pin: <path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z" />,
  bell: <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0" />,
};

export default Dashboard;
