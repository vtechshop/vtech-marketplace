import { useEffect, useId, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { useShoppingMode, SHOPPING_DESTINATION as DESTINATION } from './useShoppingMode';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { useRfqSummary } from '@/features/b2b/useB2B';
import { useB2BHistoryAccess } from '@/features/b2b/useBusinessBuyerApplication';
import { NavCount, NavCountText } from '@/features/b2b/rfq/RfqBits';

/**
 * ==========================================================================
 *  RETAIL OR B2B — WHERE THE BUYER IS SHOPPING, NOT WHO THEY ARE
 * ==========================================================================
 *
 * One account can shop the retail storefront and, if it may raise requests for
 * quotation, the wholesale side too. This tells the buyer which of the two they
 * are looking at and takes them to the other. It is NAVIGATION: the account,
 * its roles, its permissions, its session and its cart are untouched by it.
 *
 * THE ROUTE IS THE SOURCE OF TRUTH
 * --------------------------------
 * `/b2b…` is B2B; every other buyer page is Retail. Nothing is stored: a pasted
 * link, a refresh and the back button all land on the right mode because the
 * URL already says it.
 *
 * WHO SEES IT
 * -----------
 * Every signed-in account, whatever its roles — see `useShoppingMode`, which
 * owns that decision. Showing the switch grants nothing: `/b2b` is guarded by
 * the router on `B2B_QUOTE_REQUEST` and every B2B endpoint authorises on the
 * server, so an account without it that follows this link is sent to
 * `/forbidden` exactly as it was before. It stays out of the seller, affiliate
 * and admin workspaces, which are not shopping.
 *
 * WHERE IT GOES
 * -------------
 * Each mode's HOME: Retail `/`, B2B `/b2b` (`SHOPPING_DESTINATION`). Both
 * routes already exist.
 */

function RetailIcon({ className }) {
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
      <path d="M5 8h14l-1.2 11.2a1.5 1.5 0 0 1-1.5 1.3H7.7a1.5 1.5 0 0 1-1.5-1.3z" />
      <path d="M9 10.5V7a3 3 0 0 1 6 0v3.5" />
    </svg>
  );
}

function WholesaleIcon({ className }) {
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
      <path d="M4 20.5V9l8-5 8 5v11.5M4 20.5h16M9 20.5v-6h6v6" />
    </svg>
  );
}

/**
 * The header's segmented control, from `xl` up.
 *
 * Two links in a labelled group — the selected one is marked `aria-current`
 * and drawn filled, so the state is said to a screen reader and shown by more
 * than colour. Links, not buttons, because choosing a mode goes somewhere.
 */
export function ShoppingModeSwitch() {
  const { visible, mode } = useShoppingMode();
  if (!visible) return null;

  const segment = (value, label, Icon) => {
    const active = mode === value;
    return (
      <Link
        to={DESTINATION[value]}
        aria-current={active ? 'true' : undefined}
        className={cn(
          // One fixed height for both, so the selected one is never taller than
          // its neighbour; the corner is the track's corner less its padding.
          'inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm leading-none font-semibold no-underline transition-colors hover:no-underline',
          active ? 'bg-white text-brand-800 shadow-soft' : 'text-ink-soft hover:bg-ink/10 hover:text-ink',
        )}
      >
        <Icon className="size-4" />
        {label}
      </Link>
    );
  };

  return (
    <div role="group" aria-label="Shopping mode" className="hidden items-center gap-2 xl:flex">
      <span aria-hidden="true" className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">
        Shopping
      </span>
      {/* The track. It shares the control corner with its segments (it was a
          pill around squared segments, which is what left them floating in it),
          and the segments meet edge to edge inside an even 2px inset. */}
      <div className="flex items-stretch rounded-lg border border-border-strong bg-surface-muted p-0.5">
        {segment('retail', 'Retail', RetailIcon)}
        {segment('b2b', 'Wholesale', WholesaleIcon)}
      </div>
    </div>
  );
}

/**
 * Below `xl`: "Shopping: Retail ▾", opening to the two modes.
 *
 * A disclosure — a real button that shows and hides a short list of real
 * links — rather than a custom menu or a `<select>` that navigates the moment
 * an arrow key changes it. Escape closes it and returns focus to the button;
 * so does a tap outside it.
 */
function ModeDisclosure({ mode }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const rootRef = useRef(null);
  const buttonRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    const onPointerDown = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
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
  }, [open]);

  const option = (value, title, description, Icon) => {
    const active = mode === value;
    return (
      <li>
        <Link
          to={DESTINATION[value]}
          aria-current={active ? 'true' : undefined}
          onClick={() => setOpen(false)}
          className={cn(
            'flex items-start gap-3 rounded-xl px-3 py-2.5 no-underline transition-colors hover:no-underline',
            active ? 'bg-brand-50' : 'hover:bg-surface-muted',
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'grid size-9 shrink-0 place-items-center rounded-full',
              active ? 'bg-brand-600 text-white' : 'bg-surface-sunken text-ink-soft',
            )}
          >
            <Icon className="size-[1.125rem]" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center justify-between gap-2 text-sm font-semibold text-ink">
              {title}
              {active && (
                <span className="text-xs font-semibold uppercase tracking-[0.08em] text-brand-700">
                  Current
                </span>
              )}
            </span>
            {description && <span className="mt-0.5 block text-xs text-muted">{description}</span>}
          </span>
        </Link>
      </li>
    );
  };

  return (
    <div ref={rootRef} className="relative shrink-0 xl:hidden">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
        className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-full border border-border-strong bg-surface pl-3 pr-2.5 text-sm transition-colors hover:border-ink/35"
      >
        {mode === 'b2b' ? (
          <WholesaleIcon className="size-4 text-brand-700" />
        ) : (
          <RetailIcon className="size-4 text-brand-700" />
        )}
        <span className="text-muted">Shopping:</span>
        <span className="font-semibold text-ink">{mode === 'b2b' ? 'Wholesale' : 'Retail'}</span>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={cn('size-4 text-muted transition-transform', open && 'rotate-180')}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div
          id={panelId}
          className="absolute left-0 top-full z-40 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-border-subtle bg-surface p-1.5 shadow-lift"
        >
          <ul className="flex flex-col gap-0.5">
            {option('retail', 'Retail', 'The storefront: cart, checkout and your orders', RetailIcon)}
            {option('b2b', 'Wholesale', 'Bulk pricing • RFQ • Negotiation', WholesaleIcon)}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The procurement hub's tabs that are about requests and quotations. */
const WORKFLOW_TABS = ['rfqs', 'quotations', 'counter', 'accepted'];

/**
 * The wholesale side's own navigation — every entry an existing `/b2b` route.
 * The RFQ, quotation and comparison lists are TABS of the existing procurement
 * page (`/b2b?tab=…`), not routes of their own: there is no separate list page
 * for any of them, and this does not invent one.
 *
 * `permission` is the one the destination's ROUTE requires (`router.jsx`), and
 * an entry carrying one is drawn only for an account that holds it. Orders and
 * disputes are "doing business" pages behind `b2b:quote:request`; every
 * signed-in account may browse wholesale, so without this a retail shopper was
 * shown two links that led straight to /forbidden. Hiding a link grants
 * nothing and removes nothing: the route guard and the API still decide.
 */
const B2B_SECTIONS = [
  { to: '/b2b', label: 'Wholesale Home', match: (path, tab) => path === '/b2b' && !tab },
  { to: '/b2b/products', label: 'Catalogue', match: (path) => path.startsWith('/b2b/products') },
  {
    to: '/b2b?tab=rfqs',
    label: 'RFQs & quotations',
    // How many requests are waiting on the buyer — see `NavCount`.
    counts: 'action',
    match: (path, tab) =>
      (path === '/b2b' && WORKFLOW_TABS.includes(tab)) ||
      (path.startsWith('/b2b/rfqs/') && !path.endsWith('/compare') && path !== '/b2b/rfqs/new') ||
      path.startsWith('/b2b/quotations'),
  },
  {
    to: '/b2b?tab=compare',
    label: 'Compare',
    match: (path, tab) => (path === '/b2b' && tab === 'compare') || /^\/b2b\/rfqs\/[^/]+\/compare$/.test(path),
  },
  {
    to: '/b2b/orders',
    label: 'Wholesale Orders',
    // Phase 3: your own orders stay reachable while your access is under review
    // — for an account with a business buyer application (useB2BHistoryAccess).
    history: true,
    match: (path) => path.startsWith('/b2b/orders'),
  },
  {
    to: '/b2b/disputes',
    label: 'Disputes',
    history: true,
    match: (path) => path.startsWith('/b2b/disputes'),
  },
];

/**
 * The strip under the header for a buyer who can shop both ways.
 *
 * Below `xl` it holds the mode control (the header has no room for it there).
 * In B2B mode it is the wholesale side's own navigation bar, drawn in trade
 * steel so the two modes cannot be mistaken for each other at a glance. It is
 * navigation between the wholesale side's existing pages and nothing more. In
 * Retail mode on a wide screen it has nothing to add, so it is not drawn.
 */
export function ShoppingBar() {
  const { visible, mode, pathname } = useShoppingMode();
  const [searchParams] = useSearchParams();
  const { hasPermission } = useAuth();
  const history = useB2BHistoryAccess();
  const countId = useId();
  // Asked only on the wholesale side, and only by an account that can hold requests.
  const summary = useRfqSummary('customer', {
    enabled: visible && mode === 'b2b' && hasPermission(PERMISSIONS.B2B_QUOTE_REQUEST),
  });
  if (!visible) return null;

  const b2b = mode === 'b2b';
  const tab = pathname === '/b2b' ? searchParams.get('tab') : null;

  if (!b2b) {
    return (
      <div className="border-b border-border-subtle bg-surface xl:hidden">
        <div className="mx-auto flex w-full max-w-7xl items-center gap-3 px-4 py-2 sm:px-6 lg:px-8">
          <ModeDisclosure mode={mode} />
        </div>
      </div>
    );
  }

  return (
    // The second row under the brand band is white: the band stays the one
    // strong colour at the top of the page, and the section you are in is
    // marked with the brand accent.
    <div className="border-b border-border-subtle bg-surface">
      <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 sm:px-6 lg:px-8">
        <ModeDisclosure mode={mode} />

        <p className="hidden shrink-0 items-center gap-2 text-sm xl:flex">
          <WholesaleIcon className="size-4 text-brand-700" />
          <span className="font-semibold text-ink">Wholesale</span>
          <span className="text-muted">Bulk pricing • RFQ • Negotiation</span>
        </p>
        <span aria-hidden="true" className="hidden h-5 w-px shrink-0 bg-border-strong xl:block" />

        <nav
          aria-label="B2B sections"
          className="scroll-row order-last -mx-4 w-[calc(100%+2rem)] min-w-0 overflow-x-auto px-4 md:order-none md:mx-0 md:w-auto md:flex-1 md:px-0"
        >
          <ul className="flex items-center gap-1">
            {B2B_SECTIONS.filter(
              (section) =>
                (!section.permission || hasPermission(section.permission)) && (!section.history || history.allowed),
            ).map((section) => {
              const active = section.match(pathname, tab);
              const count = section.counts ? summary.data?.[section.counts] : 0;
              return (
                // `relative` keeps the sr-only description inside this scrolling
                // row; absolutely positioned against the page, it widened it.
                <li key={section.to} className="relative shrink-0">
                  <Link
                    to={section.to}
                    aria-current={active ? 'page' : undefined}
                    aria-describedby={count ? countId : undefined}
                    className={cn(
                      'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium no-underline transition-colors hover:no-underline',
                      active ? 'bg-brand-700 text-white hover:text-white' : 'text-ink-soft hover:bg-ink/5 hover:text-ink',
                    )}
                  >
                    {section.label}
                    <NavCount count={count} />
                  </Link>
                  <NavCountText count={count} id={countId} />
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
    </div>
  );
}

export default ShoppingModeSwitch;
