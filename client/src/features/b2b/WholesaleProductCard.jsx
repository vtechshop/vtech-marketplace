import { useId } from 'react';
import { Link } from 'react-router-dom';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { CommerceCardMedia } from '@/features/catalog/ProductCard';
import { RequestQuoteAction } from './RequestQuoteAction';
import { lowestWholesalePrice, unitLabel } from './wholesale';

/**
 * One wholesale listing in the catalogue grid — the retail listing's commerce
 * card, carrying wholesale terms.
 *
 * The picture, its badges and Quick view are the retail card's own
 * (`CommerceCardMedia`); below them, the brand, the name, the supplier's
 * published unit price, and the terms a buyer sourcing in bulk compares: the
 * minimum order, the lead time and whether volume tiers exist. Every value is
 * the listing's own; a term the supplier did not publish reads "Not stated",
 * never a guess.
 *
 * On the catalogue (`quoteAction`) its action is "Request a quote", where
 * retail has Add to cart — wholesale buying goes through a quotation, and there
 * is no cart for it. Elsewhere (the Wholesale Home's listings) it leads into
 * the listing as it always has, and says only when quotes are not taken. Like
 * the retail card, the picture and the name link to the listing, and no
 * control sits inside another.
 */
export function WholesaleProductCard({ product, onQuickView, quoteAction = false, className }) {
  const { b2b } = product;
  const nameId = useId();
  const href = `/b2b/products/${product.id}`;
  const from = lowestWholesalePrice(b2b);
  const tiers = b2b?.tierPrices ?? [];
  const lowestTier = tiers.length > 0 ? tiers.reduce((low, tier) => (tier.unitPrice < low.unitPrice ? tier : low)) : null;

  return (
    <article
      className={cn(
        'group flex h-full flex-col rounded-xl border border-border-subtle bg-surface p-2 text-ink sm:p-2.5',
        // Dark theme: the same edge-to-edge composition as the retail card.
        'dark:overflow-hidden dark:rounded-2xl dark:p-0 sm:dark:p-0 dark:hover:translate-y-0 dark:hover:border-border-strong dark:hover:bg-surface-raised dark:hover:shadow-none',
        'transition-[border-color,box-shadow] duration-200 hover:border-brand-300 hover:shadow-lift',
        className,
      )}
    >
      <CommerceCardMedia href={href} product={product} onQuickView={onQuickView}>
        <WholesaleBadges b2b={b2b} className="absolute left-2.5 top-2.5 max-w-[calc(100%-1.25rem)]" />
      </CommerceCardMedia>

      <div className="flex flex-1 flex-col gap-1 px-1 pt-3 dark:px-3.5 dark:pb-4 dark:pt-3.5 sm:dark:px-4">
        <span className="min-h-4 truncate text-[0.6875rem] leading-4 font-semibold uppercase tracking-[0.08em] text-muted">
          {product.brand}
        </span>
        <h3 className="font-sans text-sm leading-5 font-medium tracking-normal text-ink sm:text-[0.9375rem]">
          <Link
            id={nameId}
            to={href}
            className="break-words text-ink no-underline hover:text-brand-800 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
          >
            {product.name}
          </Link>
        </h3>

        <div className="mt-auto flex flex-col gap-2 pt-2">
          <p className="flex flex-wrap items-baseline gap-x-1.5">
            <span className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-trade-700">Wholesale</span>
            {b2b?.wholesalePrice != null ? (
              <>
                <span className="text-lg leading-6 font-bold tabular-nums tracking-tight text-ink">
                  {formatMoney(b2b.wholesalePrice)}
                </span>
                <span className="text-xs text-muted">/ {unitLabel(b2b)}</span>
              </>
            ) : (
              <span className="text-sm leading-6 text-muted">Price on request</span>
            )}
          </p>

          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-trade-100 bg-trade-100 text-xs">
            <WholesaleTerm label="MOQ" value={b2b?.moq != null ? `${b2b.moq} ${unitLabel(b2b, b2b.moq)}` : null} />
            <WholesaleTerm label="Lead time" value={b2b?.leadTimeDays != null ? `${b2b.leadTimeDays} days` : null} />
          </dl>

          <p className="min-h-4 text-xs leading-4 text-muted">
            {lowestTier
              ? `${tiers.length} price ${tiers.length === 1 ? 'band' : 'bands'} · ${formatMoney(lowestTier.unitPrice)} at ${lowestTier.minQuantity}+`
              : from != null && 'Single price'}
          </p>
        </div>

        {quoteAction ? (
          <RequestQuoteAction product={product} compact describedBy={nameId} className="mt-1" />
        ) : (
          b2b && !b2b.rfqEnabled && <p className="text-xs leading-5 text-muted">Not taking quote requests</p>
        )}
      </div>
    </article>
  );
}

/**
 * Ready stock and made to order — the wholesale listing's own availability,
 * in the corner the retail card gives its stock band.
 */
export function WholesaleBadges({ b2b, className }) {
  if (!b2b?.readyStock && !b2b?.madeToOrder) return null;
  return (
    <span className={cn('flex flex-wrap gap-1', className)}>
      {b2b.readyStock && (
        <span className="inline-flex items-center rounded-md bg-success px-2 py-0.5 text-[0.6875rem] leading-4 font-bold uppercase tracking-[0.06em] text-white shadow-soft">
          Ready stock
        </span>
      )}
      {b2b.madeToOrder && (
        <span className="inline-flex items-center rounded-md bg-trade-900 px-2 py-0.5 text-[0.6875rem] leading-4 font-bold uppercase tracking-[0.06em] text-white shadow-soft">
          Made to order
        </span>
      )}
    </span>
  );
}

/** One published term. A term the supplier left blank reads "Not stated", never a guess. */
export function WholesaleTerm({ label, value, wide = false }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-0.5 bg-surface px-2.5 py-1.5', wide && 'col-span-2')}>
      <dt className="font-semibold uppercase tracking-[0.06em] text-[0.625rem] text-muted">{label}</dt>
      <dd className={cn('break-words font-semibold tabular-nums', value ? 'text-ink' : 'font-normal text-muted')}>
        {value ?? 'Not stated'}
      </dd>
    </div>
  );
}

export default WholesaleProductCard;
