import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { useMySeller } from '@/features/vendor/useVendor';
import { PERMISSIONS } from '@/constants/roles';
import { accountTypeLabel, workspaceAccess } from '@/lib/accountType';
import { useAffiliateProfile } from '@/features/affiliate/useAffiliate';
import { NotificationBell } from '@/features/notifications/NotificationBell';
import { MessagesMenu } from '@/features/b2b/MessagesMenu';
import { Button } from '@/components/ui/Button';
import { useCartCount } from '@/features/cart/useCart';
import { useRfqSummary } from '@/features/b2b/useB2B';
import { NavCount } from '@/features/b2b/rfq/RfqBits';
import { cn } from '@/lib/cn';
import env from '@/config/env';
import { BrandMark } from './BrandMark';
import { ShoppingModeSwitch } from './ShoppingMode';
import { useShoppingMode } from './useShoppingMode';
import { usePlatformFeatures } from '@/features/platform/usePlatformFeatures';

/**
 * Top navigation.
 *
 * Links are filtered by the permissions the session actually holds, so as
 * business modules land each one adds a single entry here with the permission
 * it needs — no per-role copies of the nav bar.
 */

/**
 * SHOPPING FIRST, WORKSPACES BEHIND ONE BUTTON
 * --------------------------------------------
 * The row a shopper sees is the storefront's: Home, Products, Orders, Saved,
 * Account. Everything that is a WORKSPACE rather than shopping — the account
 * dashboard, procurement, selling, the affiliate programme, earnings, the
 * console — sits in the "Workspaces" menu at the end of the row. Each link
 * keeps its permission check, and the account-type ones (Sell, Affiliate,
 * Earnings, Procurement) also answer to `workspaceAccess`, so an account sees
 * only its own type's workspaces. The menu only appears when at least one
 * passes; a retail header no longer reads like an admin dashboard's.
 */
const NAV_LINKS = [
  { to: '/', label: 'Home', end: true },
  { to: '/products', label: 'Products' },
  { to: '/categories', label: 'Categories' },
  // SaaS S4b. Only while the platform's `stores` AND `storeDirectory` switches are on.
  { to: '/stores', label: 'Stores', features: ['stores', 'storeDirectory'] },
  // Gated on the permission the customer orders API requires (ORDER_READ_OWN,
  // held by CUSTOMER and B2B_BUYER). An account that cannot buy — an affiliate
  // who never signed up as a customer, a legacy VENDOR-only account — was
  // offered this link and then shown a 403.
  { to: '/orders', label: 'Orders', requiresAuth: true, permission: PERMISSIONS.ORDER_READ_OWN },
  { to: '/wishlist', label: 'Saved', requiresAuth: true },
  { to: '/account/profile', label: 'Account', requiresAuth: true },
];

/**
 * The Workspaces menu. Same shape, same gates, as the links above.
 *
 * Two optional keys serve only the menu's trigger, which names the workspace
 * the current page belongs to: `activeLabel` when the trigger should say
 * something other than the item (the item invites — "Sell"; the trigger
 * locates — "Seller"), and `section` when the workspace covers more than the
 * item's own path (the console item opens /admin/dashboard, the console is
 * all of /admin).
 *
 * `workspace` names the key of `workspaceAccess` (lib/accountType.js) that
 * must be true for the item to show: ONE rule, by account type, shared with
 * the app. A Vendor is never offered Affiliate, an Affiliate never Seller or
 * seller Earnings, a Customer neither, a Business buyer only Procurement.
 */
const WORKSPACE_LINKS = [
  { to: '/dashboard', label: 'Dashboard', requiresAuth: true, description: 'Your account at a glance' },
  // Phase F. Shown only to accounts that can actually raise an RFQ, so a retail
  // shopper is not offered a page that would refuse them.
  {
    to: '/b2b',
    label: 'Procurement',
    requiresAuth: true,
    permission: PERMISSIONS.B2B_QUOTE_REQUEST,
    workspace: 'procurement',
    description: 'Wholesale RFQs, quotations and orders',
    // Requests waiting on this buyer, from the procurement summary.
    counts: 'action',
  },
  // A seller account's workspace. Not an invitation: a customer starts selling
  // from Create Account or /vendor, not from this menu.
  {
    to: '/vendor',
    label: 'Sell',
    activeLabel: 'Seller',
    requiresAuth: true,
    workspace: 'seller',
    description: 'Sell on this marketplace',
  },
  // Phase H. An affiliate account's workspace. An applicant follows their
  // application from the account page instead (Profile's status row); nobody
  // joins from here — the one place to apply is the Create Account page.
  {
    to: '/affiliate',
    label: 'Affiliate',
    requiresAuth: true,
    workspace: 'affiliate',
    description: 'Referrals and commission',
  },
  // Phase K. A seller's earnings sit beside their catalogue rather than inside
  // the vendor dashboard: money is what a seller opens the app to check.
  {
    to: '/vendor/settlements',
    label: 'Earnings',
    description: 'Balance, statements and payouts',
    requiresAuth: true,
    permission: PERMISSIONS.SETTLEMENT_READ_OWN,
    // ...and only once the account actually IS a seller. The permission comes
    // from the VENDOR role, which an account can hold with no SellerProfile
    // behind it; offering that account an Earnings tab leads to a page the API
    // refuses. `workspaceAccess().sellerEarnings` asks both, and never for an
    // Affiliate account.
    workspace: 'sellerEarnings',
  },
  // The annual platform fee: status, paid-through and renewal dates, and the
  // Pay/Renew action. Offered to the same sellers as Earnings, and only with
  // the permission the /vendor/platform-fee route itself requires, so nobody
  // is offered a page that would turn them away.
  {
    to: '/vendor/platform-fee',
    label: 'Platform Fee',
    description: 'Annual fee status, renewal and payment',
    requiresAuth: true,
    permission: PERMISSIONS.SELLER_PROFILE_MANAGE,
    workspace: 'sellerEarnings',
  },
  // Phase J. One link into the console; the console has its own navigation.
  // Gated on the same permission the server puts in front of the whole /admin
  // router, so nobody is offered a page that would answer 403.
  {
    to: '/admin/dashboard',
    label: 'Console',
    section: '/admin',
    description: 'Platform administration',
    requiresAuth: true,
    permission: PERMISSIONS.ADMIN_PANEL_ACCESS,
  },
];

function SearchIcon({ className }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

function CartIcon({ className }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M3 4h2l2.4 11.2a1.5 1.5 0 0 0 1.5 1.2h8.6a1.5 1.5 0 0 0 1.5-1.1L21 8H6.2" />
      <circle cx="9.5" cy="20" r="1.2" />
      <circle cx="17" cy="20" r="1.2" />
    </svg>
  );
}

/**
 * Storefront search, in the header.
 *
 * The same search the home page has always had: it goes to the catalogue with
 * `?q=` and nothing else, so the listing page does the searching exactly as it
 * does for a term typed there.
 *
 * The field needs a laptop's row. Below that it is a link to the catalogue,
 * whose own search box is the first thing on it; below 360px it is left out,
 * because the account controls need every pixel of a 320px row and Products,
 * one row down, already goes to the same place.
 *
 * Named "Search products" — not "Search" — so it never collides with a page's
 * own Search button.
 */
function HeaderSearch() {
  const navigate = useNavigate();
  /**
   * In B2B mode the same box searches the WHOLESALE catalogue — the page a
   * buyer is sourcing from — by name, brand or SKU, which is exactly what that
   * listing's search matches. Everywhere else it searches the storefront.
   * Still named "Search products" in both, so it never collides with a
   * page's own, more specific search field.
   */
  const { mode, visible: canSwitch } = useShoppingMode();
  const wholesale = canSwitch && mode === 'b2b';
  const target = wholesale ? '/b2b/products' : '/products';

  const handleSearch = (event) => {
    event.preventDefault();
    const term = new FormData(event.currentTarget).get('q')?.toString().trim();
    navigate(term ? `${target}?q=${encodeURIComponent(term)}` : target);
  };

  return (
    <>
      {/* A white field on the brand band: its own contents read as they do on a page. */}
      <form role="search" onSubmit={handleSearch} className="on-light relative hidden lg:block">
        <label htmlFor="header-search" className="sr-only">
          Search products
        </label>
        <input
          id="header-search"
          name="q"
          type="search"
          placeholder={wholesale ? 'Search wholesale: name, brand, SKU' : 'Search products, brands, SKUs'}
          className={cn(
            'h-10 w-56 rounded-full border bg-surface pl-4 pr-11 text-sm text-ink xl:w-80',
            wholesale ? 'border-trade-300' : 'border-border-strong',
            'placeholder:text-muted transition-[border-color,box-shadow,background-color]',
            'hover:border-ink/30 focus:border-brand-600 focus:bg-surface focus:outline-none focus:ring-4 focus:ring-brand-600/15',
          )}
        />
        {/*
          `type="button"`, submitting the form itself. Enter in the field still
          submits (a form with one text field submits implicitly), but the
          header then carries no SUBMIT button of its own — so on any page, the
          form with a submit button is that page's own form, as it was before
          the header had a search in it. The affiliate join test finds its form
          exactly that way.
        */}
        <button
          type="button"
          aria-label="Search products"
          onClick={(event) => event.currentTarget.form?.requestSubmit()}
          className={cn(
            'absolute right-1 top-1 inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-white transition-colors hover:bg-brand-700',
            wholesale ? 'bg-trade-800' : 'bg-ink',
          )}
        >
          <SearchIcon className="size-4" />
        </button>
      </form>

      <Link
        to={target}
        aria-label="Search products"
        className="hidden size-9 items-center justify-center rounded-full text-ink-soft no-underline transition-colors hover:bg-ink/5 hover:text-ink hover:no-underline min-[22.5rem]:inline-flex lg:hidden"
      >
        <SearchIcon className="size-5" />
      </Link>
    </>
  );
}

/** Room kept spare on a one-row header, so sub-pixel layout cannot tuck the last link under the controls. */
const ROW_SLACK = 8;

/**
 * Whether the brand, every link and the account controls fit side by side.
 *
 * MEASURED, NOT A BREAKPOINT, BECAUSE THE ANSWER DEPENDS ON THE ACCOUNT
 * Signed out the row holds two links and fits a tablet. A B2B buyer who also
 * sells has ten links and two role badges and needs about 1,330px. Any single
 * breakpoint is wrong for one of them: either a laptop shows two lonely links
 * on a row of their own, or the busiest header scrolls sideways inside itself —
 * which is what every signed-in header did, boxed into 1,152px, on a desktop.
 *
 * Every width added up is content-sized — the brand's text, each link, the
 * controls — and none of them changes between the two layouts, so applying the
 * answer cannot flip it. It is re-measured when the header is resized, when the
 * controls change size (a name, a cart count, the bell appearing), when the
 * links change, and once the web fonts have loaded.
 *
 * This decides layout only. Which links exist is still NAV_LINKS and the
 * permission filter below; nothing here hides one.
 */
function useFitsOnOneRow({ navRef, brandRef, linksRef, controlsRef }, layoutKey) {
  const [fits, setFits] = useState(true);

  useLayoutEffect(() => {
    const nav = navRef.current;
    const brand = brandRef.current;
    const links = linksRef.current;
    const controls = controlsRef.current;
    if (!nav || !brand || !links || !controls) return undefined;

    const measure = () => {
      const navStyle = getComputedStyle(nav);
      const items = [...links.children];
      const linkGap = parseFloat(getComputedStyle(links).columnGap) || 0;
      // The brand truncates, so its box can be narrower than its name. The
      // text's own extent is what one row would have to hold.
      const brandText = document.createRange();
      brandText.selectNodeContents(brand);

      const needed =
        brandText.getBoundingClientRect().width +
        items.reduce((sum, item) => sum + item.getBoundingClientRect().width, 0) +
        linkGap * Math.max(items.length - 1, 0) +
        controls.getBoundingClientRect().width +
        (parseFloat(navStyle.columnGap) || 0) * 2 +
        (parseFloat(navStyle.paddingLeft) || 0) +
        (parseFloat(navStyle.paddingRight) || 0);

      setFits(needed + ROW_SLACK <= nav.clientWidth);
    };

    // Before paint, so the first frame already has the right layout.
    measure();

    let active = true;
    document.fonts?.ready.then(() => active && measure()).catch(() => {});

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        active = false;
      };
    }

    // Deferred a frame: changing layout from inside the observer's own callback
    // makes the browser report a ResizeObserver loop error.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(nav);
    observer.observe(controls);
    for (const item of links.children) observer.observe(item);

    return () => {
      active = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [navRef, brandRef, linksRef, controlsRef, layoutKey]);

  return fits;
}

/**
 * Open/closed state for the Workspaces menu, and where its panel goes.
 *
 * Escape closes it and hands focus back to the button; so does a click outside
 * it. Choosing a link, or any change of page, closes it. The panel is placed
 * under the button and kept inside the header's width, so on a phone it can
 * never push the page sideways.
 */
function useWorkspaceMenu() {
  // Open FOR a page: moving to another page closes it without an effect.
  const { pathname } = useLocation();
  const [openOn, setOpenOn] = useState(null);
  const open = openOn === pathname;
  const setOpen = (next) => setOpenOn(next ? pathname : null);
  const [left, setLeft] = useState(16);
  const panelId = useId();
  const headerRef = useRef(null);
  const buttonRef = useRef(null);
  const panelRef = useRef(null);

  useLayoutEffect(() => {
    if (!open) return;
    const header = headerRef.current?.getBoundingClientRect();
    const button = buttonRef.current?.getBoundingClientRect();
    const width = panelRef.current?.offsetWidth ?? 288;
    if (!header || !button) return;
    const gutter = 16;
    setLeft(Math.max(gutter, Math.min(button.left - header.left, header.width - width - gutter)));
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (panelRef.current?.contains(event.target) || buttonRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
    // `setOpen` is rebuilt each render but only ever closes; `open` is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return {
    open,
    left,
    panelId,
    headerRef,
    buttonRef,
    panelRef,
    toggle: () => setOpen(!open),
    close: () => setOpen(false),
  };
}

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
  const { data: features } = usePlatformFeatures();
  const affiliateState = useAffiliateProfile();
  const isSeller = sellerState?.isSeller ?? Boolean(sellerState?.seller);
  // Which workspaces this account type is offered — the one rule, shared with the app.
  const access = workspaceAccess(user, {
    isSeller,
    affiliateRecord: affiliateState.data?.isRegistered ? affiliateState.data.affiliate : null,
  });

  const allowed = (link) =>
    (!link.requiresAuth || isAuthenticated) &&
    (!link.permission || hasPermission(link.permission)) &&
    (!link.workspace || access[link.workspace] === true) &&
    (!link.features || link.features.every((key) => features?.[key] === true));
  const visibleLinks = NAV_LINKS.filter(allowed);
  const workspaceLinks = WORKSPACE_LINKS.filter(allowed);

  /** Requests waiting on this buyer — the Procurement item's badge. */
  const rfqSummary = useRfqSummary('customer', {
    enabled: isAuthenticated && hasPermission(PERMISSIONS.B2B_QUOTE_REQUEST),
  });
  const countFor = (link) => (link.counts ? rfqSummary.data?.[link.counts] ?? 0 : 0);
  const waitingOnMe = workspaceLinks.reduce((sum, link) => sum + countFor(link), 0);

  const { visible: canSwitch, mode } = useShoppingMode();
  const inB2B = canSwitch && mode === 'b2b';
  const {
    headerRef: workspaceHeaderRef,
    buttonRef: workspaceButtonRef,
    panelRef: workspacePanelRef,
    ...workspaces
  } = useWorkspaceMenu();
  const { pathname } = useLocation();
  /**
   * The workspace this page belongs to, read from the URL alone — so a deep
   * link or a refresh names it too, not only a click in the menu. Only
   * workspaces this account is offered count, and the most specific match
   * wins: /vendor/settlements is Earnings, not Seller.
   */
  const activeWorkspace = workspaceLinks
    .filter((link) => {
      const base = link.section ?? link.to;
      return pathname === base || pathname.startsWith(`${base}/`);
    })
    .sort((a, b) => (b.section ?? b.to).length - (a.section ?? a.to).length)[0];
  const inWorkspace = Boolean(activeWorkspace);
  const workspaceLabel = activeWorkspace
    ? (activeWorkspace.activeLabel ?? activeWorkspace.label)
    : 'Workspaces';

  const navRef = useRef(null);
  const brandRef = useRef(null);
  const linksRef = useRef(null);
  const controlsRef = useRef(null);
  // What the row holds, so it is measured again when that changes, not only
  // when the screen does.
  const layoutKey = [
    isLoading ? 'loading' : isAuthenticated ? 'signed-in' : 'signed-out',
    user?.fullName,
    user?.roles?.join(','),
    ...visibleLinks.map((link) => link.to),
    workspaceLinks.length,
    workspaceLabel,
    inB2B ? 'b2b' : 'retail',
  ].join('|');
  const oneRow = useFitsOnOneRow({ navRef, brandRef, linksRef, controlsRef }, layoutKey);

  return (
    <header
      ref={workspaceHeaderRef}
      // The brand band. `on-brand` re-values the neutral tokens for everything in it.
      className="on-brand sticky top-0 z-40 border-b border-brand-900 bg-brand-700"
    >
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

        THE HEADER SPANS THE SCREEN, NOT A 1,152px BOX.

        It used to be `mx-auto max-w-6xl`, like the page content. On a laptop or
        desktop that left the header a strip in the middle of the screen, and the
        links — squeezed between a brand and an account cluster that never shrink
        — scrolled inside it behind a scrollbar. It now takes the full width,
        with side padding that grows with the screen so nothing touches the edge.
        Below `sm` nothing changes: `w-full` and `px-4` are what a phone already
        had.
      */}
      <nav
        ref={navRef}
        className={cn(
          'flex w-full flex-wrap items-center gap-x-3 px-4 sm:gap-x-6 sm:px-6 lg:px-8',
          oneRow && 'sm:h-14 sm:flex-nowrap',
        )}
      >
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
        {/*
          The mark is 32px, so `py-3` keeps this row the same 56px `py-4` with a
          24px line used to give it. The name itself truncates, not the mark.
        */}
        <Link
          ref={brandRef}
          to="/"
          className={cn(
            'flex min-w-0 flex-1 items-center gap-2 py-3 text-ink no-underline hover:no-underline sm:flex-initial sm:gap-2.5',
            oneRow && 'sm:py-0',
          )}
        >
          {/* The mark's own white sticker outline keeps it off the teal band. */}
          {/* A touch shorter on a phone, where the name beside it is already tight. */}
          <BrandMark className="h-8 sm:h-10" />
          <span className="truncate font-display text-lg leading-6 font-bold tracking-tight">
            {env.APP_NAME}
          </span>
          {/* Which side of the marketplace this is, beside the name: said in words, not only in colour. */}
          {inB2B && (
            <span className="hidden shrink-0 rounded-md bg-trade-900 px-1.5 py-0.5 text-[0.6875rem] leading-4 font-bold uppercase tracking-[0.08em] text-white sm:inline">
              B2B
            </span>
          )}
        </Link>

        {/*
          The links scroll sideways ON A PHONE rather than widening the page.

          A flex child will not shrink below its content unless it is told it
          may, so without `min-w-0` this list forces the whole row wider than
          the viewport and every page on the site scrolls horizontally on a
          phone — signed out, with only two links, it already overflowed a
          390px screen by 42px. `overflow-x-auto` is the same answer AdminNav
          already gives to the same problem, so the two navigations behave
          alike.

          BELOW `sm` THEY GET A ROW OF THEIR OWN. Sharing one row with the brand
          and the account buttons left them almost nothing on a phone: signed
          out, 390px showed only "Home" and 320px showed no link at all —
          Products was there, scrolled out of sight, with nothing to say so.
          `order-last` and `w-full` wrap the list under the brand, where the
          whole width is theirs.

          FROM `sm` UP THEY NEVER SCROLL. When brand, links and controls fit
          side by side (`oneRow`), the links sit between them, centred. When they
          do not — the busiest accounts, on a tablet or a small laptop — the links
          keep a full-width row of their own, as on a phone, and wrap rather than
          scroll, so no link is ever out of sight.
        */}
        <ul
          ref={linksRef}
          className={cn(
            'order-last flex min-w-0 items-center gap-1 overflow-x-auto',
            // On a row of their own the links sit on a deeper strip that runs
            // the full width of the band, edge to edge past the row's padding.
            '-mx-4 w-[calc(100%+2rem)] bg-brand-800 px-4 py-1.5',
            oneRow
              ? 'sm:order-none sm:mx-0 sm:w-auto sm:flex-1 sm:justify-center sm:overflow-x-visible sm:bg-transparent sm:p-0'
              : 'sm:-mx-6 sm:w-[calc(100%+3rem)] sm:flex-wrap sm:overflow-x-visible sm:px-6 lg:-mx-8 lg:w-[calc(100%+4rem)] lg:px-8',
          )}
        >
          {visibleLinks.map((link) => (
            <li key={link.to} className="shrink-0">
              <NavLink
                to={link.to}
                end={link.end}
                className={({ isActive }) =>
                  cn(
                    'inline-flex whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium no-underline transition-colors hover:no-underline',
                    // The page you are on: a white tab with the brand's own colour in it.
                    isActive ? 'bg-white text-brand-800' : 'text-ink-soft hover:bg-ink/10 hover:text-ink',
                  )
                }
              >
                {link.label}
              </NavLink>
            </li>
          ))}
          {workspaceLinks.length > 0 && (
            <li className="shrink-0">
              <button
                ref={workspaceButtonRef}
                type="button"
                aria-expanded={workspaces.open}
                aria-controls={workspaces.panelId}
                // Still a "Workspaces" control to a screen reader, and the name
                // carries the visible label, so voice control can say it.
                aria-label={inWorkspace ? `Workspaces: ${workspaceLabel}` : undefined}
                onClick={workspaces.toggle}
                className={cn(
                  'inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition-colors',
                  workspaces.open || inWorkspace
                    ? 'bg-ink/15 text-ink'
                    : 'text-ink-soft hover:bg-ink/10 hover:text-ink',
                )}
              >
                <span className="max-w-[9rem] truncate">{workspaceLabel}</span>
                {/* Something inside is waiting on you. The item itself says what. */}
                {waitingOnMe > 0 && <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-accent-400" />}
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className={cn('size-3.5 transition-transform', workspaces.open && 'rotate-180')}
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            </li>
          )}
        </ul>

        {/* `ml-auto` holds the controls at the right-hand edge when the brand
            no longer stretches — from `sm` up with the links on their own row. */}
        {isLoading ? (
          <span ref={controlsRef} className="ml-auto shrink-0 text-sm text-muted">
            Loading…
          </span>
        ) : isAuthenticated ? (
          <div ref={controlsRef} className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            {/* Retail or B2B, for a buyer who can shop both ways. From `xl` up. */}
            <ShoppingModeSwitch />
            <HeaderSearch />
            {/*
              Who is signed in, and as what. From `lg` up only: on a tablet the
              row is better spent on the links, and the account page still says
              it at every width.
            */}
            <div className="hidden items-center gap-2.5 pl-1 lg:flex">
              <span
                aria-hidden="true"
                className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-50 font-display text-sm font-bold text-brand-800"
              >
                {(user.fullName ?? '?').trim().charAt(0).toUpperCase()}
              </span>
              <div className="text-left">
                <p className="max-w-[11rem] truncate text-sm leading-5 font-semibold text-ink">
                  {user.fullName}
                </p>
                {/* One account type, never a list of roles (`lib/accountType.js`). */}
                <div className="flex gap-1">
                  <span
                    data-testid="account-type"
                    className="inline-flex items-center rounded-full bg-brand-50 px-1.5 text-[0.6875rem] leading-4 font-semibold text-brand-800"
                  >
                    {accountTypeLabel(user)}
                  </span>
                </div>
              </div>
            </div>
            {/*
              Phase L. The bell picks its audience from the ROUTE, so the same
              component shows seller notifications under /vendor and customer
              ones elsewhere. It renders nothing when this account could not
              have notifications on the current surface.
            */}
            <NotificationBell />
            {/*
              Immediately beside the bell, and like it, picks its audience from
              the route and renders nothing for an account without `chat:read`.
              The bell is untouched — this sits next to it, not instead of it.
            */}
            <MessagesMenu />
            {/*
              The count is a pill, but the button's accessible name is still
              "Cart (3)" — the sr-only brackets keep it reading as it always has.
            */}
            <Button variant="secondary" size="sm" onClick={() => navigate('/cart')} className="max-sm:px-2.5">
              <CartIcon className="size-[1.125rem]" />
              {/* Visible from `sm` up; below it the icon and count carry it, and the name stays. */}
              <span className="max-sm:sr-only">Cart</span>
              {cartCount > 0 && (
                <>
                  <span className="sr-only"> (</span>
                  <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-accent-400 px-1.5 text-[0.6875rem] leading-5 font-bold text-brand-950 tabular-nums">
                    {cartCount}
                  </span>
                  <span className="sr-only">)</span>
                </>
              )}
            </Button>
            <Button variant="ghost" size="sm" onClick={handleLogout} className="max-sm:px-2.5">
              Sign out
            </Button>
          </div>
        ) : (
          <div ref={controlsRef} className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <HeaderSearch />
            <Button variant="ghost" size="sm" onClick={() => navigate('/login')} className="max-sm:px-2.5">
              Sign in
            </Button>
            {/* The one filled button on the band is white, so it stands off the teal. */}
            <Button variant="secondary" size="sm" onClick={() => navigate('/register')} className="on-light border-transparent max-sm:px-3">
              Create account
            </Button>
          </div>
        )}
      </nav>

      {/*
        The Workspaces panel sits OUTSIDE the link row: on a phone that row
        scrolls sideways inside itself, and a panel inside it would be clipped
        to it. It is a labelled navigation of its own, placed under its button.
      */}
      {workspaces.open && workspaceLinks.length > 0 && (
        <nav
          ref={workspacePanelRef}
          id={workspaces.panelId}
          aria-label="Workspaces"
          style={{ left: workspaces.left }}
          className="absolute top-full z-50 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-border-subtle bg-surface p-1.5 shadow-lift"
        >
          <ul className="flex flex-col gap-0.5">
            {workspaceLinks.map((link, index) => (
              <li key={link.to}>
                {/* The name is the label alone; the line under it describes. */}
                <NavLink
                  to={link.to}
                  onClick={workspaces.close}
                  aria-describedby={link.description ? `${workspaces.panelId}-${index}` : undefined}
                  className={({ isActive }) =>
                    cn(
                      'flex flex-col rounded-xl px-3 py-2 no-underline transition-colors hover:no-underline',
                      isActive ? 'bg-brand-50' : 'hover:bg-surface-muted',
                    )
                  }
                >
                  <span className="flex items-center justify-between gap-2 text-sm font-semibold text-ink">
                    {link.label}
                    <NavCount count={countFor(link)} />
                  </span>
                  {link.description && (
                    <span id={`${workspaces.panelId}-${index}`} aria-hidden="true" className="text-xs text-muted">
                      {link.description}
                      {countFor(link) > 0 &&
                        ` · ${countFor(link)} ${countFor(link) === 1 ? 'needs' : 'need'} your action`}
                    </span>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </header>
  );
}

export default Navbar;
