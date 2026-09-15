import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { useMySeller } from '@/features/vendor/useVendor';
import { ROLE_LABELS, PERMISSIONS } from '@/constants/roles';
import { NotificationBell } from '@/features/notifications/NotificationBell';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useCartCount } from '@/features/cart/useCart';
import { cn } from '@/lib/cn';
import env from '@/config/env';

/**
 * Top navigation.
 *
 * Links are filtered by the permissions the session actually holds, so as
 * business modules land each one adds a single entry here with the permission
 * it needs — no per-role copies of the nav bar.
 */

const NAV_LINKS = [
  { to: '/', label: 'Home', end: true },
  { to: '/products', label: 'Products' },
  { to: '/dashboard', label: 'Dashboard', requiresAuth: true },
  // Gated on the permission the customer orders API requires (ORDER_READ_OWN,
  // held by CUSTOMER and B2B_BUYER). An account that cannot buy — an affiliate
  // who never signed up as a customer, a legacy VENDOR-only account — was
  // offered this link and then shown a 403.
  { to: '/orders', label: 'Orders', requiresAuth: true, permission: PERMISSIONS.ORDER_READ_OWN },
  // Phase F. Shown only to accounts that can actually raise an RFQ, so a retail
  // shopper is not offered a page that would refuse them.
  { to: '/b2b', label: 'Procurement', requiresAuth: true, permission: PERMISSIONS.B2B_QUOTE_REQUEST },
  { to: '/wishlist', label: 'Saved', requiresAuth: true },
  { to: '/account/profile', label: 'Account', requiresAuth: true },
  { to: '/vendor', label: 'Sell', requiresAuth: true },
  // Phase H. Shown to everyone signed in, because this is also where you join
  // the programme — a permission gate here would hide the way in.
  { to: '/affiliate', label: 'Affiliate', requiresAuth: true },
  // Phase K. A seller's earnings sit beside their catalogue rather than inside
  // the vendor dashboard: money is what a seller opens the app to check.
  {
    to: '/vendor/settlements',
    label: 'Earnings',
    requiresAuth: true,
    permission: PERMISSIONS.SETTLEMENT_READ_OWN,
    // ...and only once the account actually IS a seller. The permission comes
    // from the VENDOR role, which an account can hold with no SellerProfile
    // behind it; offering that account an Earnings tab leads to a page the API
    // refuses. `Sell` above stays ungated — that is the way in.
    requiresSeller: true,
  },
  // Phase J. One link into the console; the console has its own navigation.
  // Gated on the same permission the server puts in front of the whole /admin
  // router, so nobody is offered a page that would answer 403.
  {
    to: '/admin/dashboard',
    label: 'Console',
    requiresAuth: true,
    permission: PERMISSIONS.ADMIN_PANEL_ACCESS,
  },
];

export function Navbar() {
  const { isAuthenticated, isLoading, user, logout, hasPermission } = useAuth();
  const navigate = useNavigate();
  const cartCount = useCartCount();

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  /**
   * `isSeller` comes from `GET /vendor/me`, the only source that knows whether
   * a SellerProfile exists. A pending or suspended seller still counts: they
   * have a workspace, with fewer things in it. Someone who never registered
   * does not, whatever their token permits.
   */
  const { data: sellerState } = useMySeller();
  const isSeller = sellerState?.isSeller ?? Boolean(sellerState?.seller);

  const visibleLinks = NAV_LINKS.filter(
    (link) =>
      (!link.requiresAuth || isAuthenticated) &&
      (!link.permission || hasPermission(link.permission)) &&
      (!link.requiresSeller || isSeller),
  );

  return (
    <header className="sticky top-0 z-40 border-b border-border-subtle bg-surface/90 backdrop-blur">
      {/*
        THE ROW'S FIXED PARTS HAVE TO FIT A PHONE.

        The links below can shrink to nothing and scroll, but the brand and the
        account cluster are `shrink-0`, so together with these gaps they set a
        floor under the row's width. When that floor is wider than the viewport,
        the whole PAGE scrolls sideways — the defect this layout already fixed
        once for the links themselves.

        The floor is font-dependent, which is how it survived review: on the
        Windows development host it lands around 344px, comfortably under a
        390px phone, while on the CI runner the same words render wider in a
        different sans and it crossed 390px — /orders overflowed by 7px there
        and by nothing here. So the gaps close up below `sm`, where every pixel
        is contested, and open again at the width they were chosen for.
      */}
      <nav className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 px-4 sm:h-14 sm:flex-nowrap sm:gap-x-6">
        {/*
          `min-w-0` so the name may ellipsize rather than force the row wider.
          It is the one element here that can lose characters without losing
          its function: the link still goes home, and the account controls to
          the right stay whole and legible instead.

          Below `sm` it also takes the row's spare width, which keeps the account
          controls at the right-hand edge now that the links sit on a row of
          their own; `py-4` with `leading-6` gives that row the same 56px height
          `h-14` gives the single row above `sm`.
        */}
        <Link
          to="/"
          className="min-w-0 flex-1 truncate py-4 text-base leading-6 font-semibold text-ink no-underline hover:no-underline sm:flex-initial sm:py-0"
        >
          {env.APP_NAME}
        </Link>

        {/*
          The links scroll sideways rather than widening the page.

          A flex child will not shrink below its content unless it is told it
          may, so without `min-w-0` this list forces the whole row wider than
          the viewport and every page on the site scrolls horizontally on a
          phone — signed out, with only two links, it already overflowed a
          390px screen by 42px. `overflow-x-auto` is the same answer AdminNav
          already gives to the same problem, so the two navigations behave
          alike; nothing changes above the width where the links fit.

          BELOW `sm` THEY GET A ROW OF THEIR OWN. Sharing one row with the brand
          and the account buttons left them almost nothing on a phone: signed
          out, 390px showed only "Home" and 320px showed no link at all —
          Products was there, scrolled out of sight, with nothing to say so.
          `order-last` and `w-full` wrap the list under the brand, where the
          whole width is theirs; from `sm` up the row is as it was.
        */}
        <ul className="order-last flex w-full min-w-0 items-center gap-1 overflow-x-auto pb-2 sm:order-none sm:w-auto sm:flex-1 sm:pb-0">
          {visibleLinks.map((link) => (
            <li key={link.to} className="shrink-0">
              <NavLink
                to={link.to}
                end={link.end}
                className={({ isActive }) =>
                  cn(
                    'whitespace-nowrap rounded-md px-3 py-1.5 text-sm no-underline transition-colors hover:no-underline',
                    isActive ? 'bg-brand-50 text-brand-700' : 'text-muted hover:bg-surface-muted',
                  )
                }
              >
                {link.label}
              </NavLink>
            </li>
          ))}
        </ul>

        {isLoading ? (
          <span className="shrink-0 text-sm text-muted">Loading…</span>
        ) : isAuthenticated ? (
          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <div className="hidden text-right sm:block">
              <p className="text-sm font-medium text-ink">{user.fullName}</p>
              <div className="flex justify-end gap-1">
                {user.roles.map((role) => (
                  <Badge key={role} tone="brand">
                    {ROLE_LABELS[role] ?? role}
                  </Badge>
                ))}
              </div>
            </div>
            {/*
              Phase L. The bell picks its audience from the ROUTE, so the same
              component shows seller notifications under /vendor and customer
              ones elsewhere. It renders nothing when this account could not
              have notifications on the current surface.
            */}
            <NotificationBell />
            <Button variant="secondary" size="sm" onClick={() => navigate('/cart')}>
              Cart{cartCount > 0 ? ` (${cartCount})` : ''}
            </Button>
            <Button variant="ghost" size="sm" onClick={handleLogout}>
              Sign out
            </Button>
          </div>
        ) : (
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => navigate('/login')}>
              Sign in
            </Button>
            <Button size="sm" onClick={() => navigate('/register')}>
              Create account
            </Button>
          </div>
        )}
      </nav>
    </header>
  );
}

export default Navbar;
