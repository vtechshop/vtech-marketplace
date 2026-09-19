import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { useShoppingMode, SHOPPING_DESTINATION as DESTINATION } from './useShoppingMode';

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
 * Only a signed-in account holding `B2B_QUOTE_REQUEST` — the permission every
 * `/b2b` route already requires (app/router.jsx). Anyone else has one mode, so
 * there is nothing to switch, and the router's guard, not this component,
 * remains what keeps them out of `/b2b`. It stays out of the seller, affiliate
 * and admin workspaces, which are not shopping.
 *
 * WHERE IT GOES
 * -------------
 * Retail opens the retail catalogue (`/products`); B2B opens the wholesale
 * catalogue (`/b2b/products`). Both routes already exist.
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
          'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-semibold no-underline transition-colors hover:no-underline',
          active ? 'bg-ink text-white shadow-soft' : 'text-ink-soft hover:bg-ink/5 hover:text-ink',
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
      <div className="flex items-center gap-0.5 rounded-full border border-border-strong bg-surface-muted p-0.5">
        {segment('retail', 'Retail', RetailIcon)}
        {segment('b2b', 'B2B', WholesaleIcon)}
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
        <span className="font-semibold text-ink">{mode === 'b2b' ? 'B2B' : 'Retail'}</span>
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
            {option('b2b', 'B2B Wholesale', 'Bulk pricing • RFQ • Negotiation', WholesaleIcon)}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * The wholesale side's own sections — every one an existing `/b2b` route — so a
 * buyer in B2B mode can move around it without going back to the procurement
 * page each time.
 */
const B2B_SECTIONS = [
  {
    to: '/b2b',
    label: 'RFQs & quotations',
    match: (path) => path === '/b2b' || path.startsWith('/b2b/rfqs') || path.startsWith('/b2b/quotations'),
  },
  { to: '/b2b/products', label: 'Catalogue', match: (path) => path.startsWith('/b2b/products') },
  { to: '/b2b/orders', label: 'B2B orders', match: (path) => path.startsWith('/b2b/orders') },
  { to: '/b2b/disputes', label: 'Disputes', match: (path) => path.startsWith('/b2b/disputes') },
];

/**
 * The strip under the header for a buyer who can shop both ways.
 *
 * Below `xl` it holds the mode control (the header has no room for it there).
 * In B2B mode it also carries the B2B sections. In Retail mode on a wide
 * screen it has nothing to add — the header's switch and links cover it — so it
 * is not drawn.
 */
export function ShoppingBar() {
  const { visible, mode, pathname } = useShoppingMode();
  if (!visible) return null;

  const b2b = mode === 'b2b';

  return (
    <div className={cn('border-b border-border-subtle bg-surface', !b2b && 'xl:hidden')}>
      <div className="mx-auto flex w-full max-w-7xl items-center gap-3 px-4 py-2 sm:px-6 lg:px-8">
        <ModeDisclosure mode={mode} />

        {b2b && (
          <>
            <p className="hidden shrink-0 items-center gap-2 text-sm xl:flex">
              <WholesaleIcon className="size-4 text-brand-700" />
              <span className="font-semibold text-ink">B2B Wholesale</span>
              <span className="text-muted">Bulk pricing • RFQ • Negotiation</span>
            </p>
            <span aria-hidden="true" className="h-5 w-px shrink-0 bg-border-subtle" />
            <nav aria-label="B2B sections" className="min-w-0 flex-1 overflow-x-auto">
              <ul className="flex items-center gap-1">
                {B2B_SECTIONS.map((section) => {
                  const active = section.match(pathname);
                  return (
                    <li key={section.to} className="shrink-0">
                      <Link
                        to={section.to}
                        aria-current={active ? 'page' : undefined}
                        className={cn(
                          'inline-block whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium no-underline transition-colors hover:no-underline',
                          active ? 'bg-brand-600 text-white' : 'text-ink-soft hover:bg-ink/5 hover:text-ink',
                        )}
                      >
                        {section.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </nav>
          </>
        )}
      </div>
    </div>
  );
}

export default ShoppingModeSwitch;
