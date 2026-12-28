import { useId, useRef } from 'react';
import { Link } from 'react-router-dom';
import { formatMoney } from '@/lib/money';
import { useDialog } from '@/hooks/useDialog';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { ProductActions } from '@/features/cart/ProductActions';
import { useStoreTheme } from '@/features/stores/storeThemeContext';
import { themeStyle } from '@/features/stores/storeTheme';
import { ProductImage } from './ProductImage';

/**
 * A product's essentials without leaving the catalogue.
 *
 * Everything shown is the listing's own product object — the one the card was
 * drawn from — so opening it costs no request and cannot disagree with the
 * card. Stock, quantity and Add to cart are `ProductActions`, the product
 * page's own controls: the same sign-in redirect, the same sold-out guard, the
 * same cart mutation and the same "Added to your cart" confirmation.
 *
 * A centred dialog from `sm`; below that a sheet from the bottom edge, picture
 * first. Focus, Escape, Tab wrapping and the page's scroll are `useDialog`'s.
 * There is no entrance animation, so reduced motion has nothing to reduce.
 *
 * Inside a store (SaaS S6b) it wears the store's theme on its own root, and
 * "View details" goes to the store's own product address (`detailsHref`).
 */
export function QuickView({ product, onClose, detailsHref }) {
  const { b2c } = product;
  const effective = b2c?.offerPrice ?? b2c?.retailPrice ?? null;
  const hasOffer = b2c?.offerPrice != null && b2c.offerPrice < b2c.mrp;
  // For display only, exactly as the card derives it.
  const discountPercent = hasOffer ? Math.round(((b2c.mrp - b2c.offerPrice) / b2c.mrp) * 100) : 0;
  // The seller's short description when there is one, otherwise their full
  // description — shortened for the view, never written for them.
  const summary = product.shortDescription || product.description;

  return (
    <QuickViewShell product={product} onClose={onClose}>
      <div className="flex flex-col gap-1">
        <span className="text-2xl font-bold tabular-nums tracking-tight text-ink">{formatMoney(effective)}</span>
        {hasOffer && (
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted line-through tabular-nums">MRP {formatMoney(b2c.mrp)}</span>
            <span className="inline-flex items-center rounded-full bg-accent-400 px-2 py-px text-xs leading-4 font-bold text-ink">
              {discountPercent}% off
            </span>
          </span>
        )}
      </div>

      {product.sku && (
        <p className="text-xs text-muted">
          SKU <span className="font-mono text-ink-soft">{product.sku}</span>
        </p>
      )}

      {summary && <p className="line-clamp-4 text-sm leading-relaxed text-ink-soft">{summary}</p>}

      <ProductActions product={product} />

      <QuickViewDetailsLink to={detailsHref ?? `/products/${product.id}`} />
    </QuickViewShell>
  );
}

/**
 * The quick view's frame, shared by the retail and the wholesale views: the
 * dialog, its backdrop and close button, the picture, the brand and the name.
 * What follows the name — prices, terms, actions — is the caller's.
 */
export function QuickViewShell({ product, onClose, children }) {
  const panelRef = useRef(null);
  const titleId = useId();
  useDialog(panelRef, onClose);

  const image = product.media?.find((asset) => asset.kind === 'IMAGE');
  // A store page's theme (S6b), on the dialog's own root: it holds wherever
  // the dialog is drawn. Null outside a store: the marketplace's look.
  const storeTheme = useStoreTheme();

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6"
      style={themeStyle(storeTheme)}
      data-store-theme={storeTheme?.preset ?? undefined}
      data-testid="quick-view"
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close quick view"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-ink/45"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-border-subtle bg-surface shadow-lift focus:outline-none sm:max-h-[min(46rem,calc(100dvh-3rem))] sm:max-w-4xl sm:rounded-2xl"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close quick view"
          className="absolute right-3 top-3 z-10 grid size-10 cursor-pointer place-items-center rounded-full border border-border-subtle bg-surface/95 text-ink-soft shadow-soft transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-brand-600"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="size-5">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>

        <div className="min-h-0 overflow-y-auto overscroll-contain">
          <div className="grid sm:grid-cols-2">
            <div className="border-b border-border-subtle bg-white p-4 sm:border-b-0 sm:border-r sm:p-6">
              <div className="relative mx-auto h-[min(40dvh,20rem)] w-full sm:aspect-square sm:h-auto">
                <ProductImage
                  src={image?.url}
                  alt={image?.alt || product.name}
                  fit="contain"
                  loading="eager"
                  sizes="(min-width: 640px) 50vw, 100vw"
                />
              </div>
            </div>

            <div className="flex min-w-0 flex-col gap-4 p-5 sm:p-7">
              <div className="flex flex-col gap-1.5 pr-10">
                {product.brand && (
                  <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">{product.brand}</p>
                )}
                <h2 id={titleId} className="break-words font-sans text-xl leading-snug font-semibold tracking-tight text-ink sm:text-2xl">
                  {product.name}
                </h2>
              </div>

              {children}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** "View details →", the quick view's way on to the full product page. */
export function QuickViewDetailsLink({ to }) {
  return (
    <Link
      to={to}
      className={buttonClassName({
        variant: 'secondary',
        size: 'lg',
        fullWidth: true,
        className: 'no-underline hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600',
      })}
    >
      View details <span aria-hidden="true">→</span>
    </Link>
  );
}

export default QuickView;
