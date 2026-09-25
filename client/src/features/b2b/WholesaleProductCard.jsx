import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { ProductImage } from '@/features/catalog/ProductImage';
import { lowestWholesalePrice, unitLabel } from './wholesale';

/**
 * One wholesale listing in a grid — a spec sheet, not a shop window.
 *
 * The retail card leads with the picture and a price; a buyer sourcing in bulk
 * compares TERMS, so this one gives the supplier's published terms equal
 * weight: the wholesale unit price, the minimum order, the lead time, whether
 * volume tiers exist and whether there is ready stock. Every value is the
 * listing's own; a term the supplier did not publish reads "Not stated", never
 * a guess.
 *
 * THE WHOLE CARD IS ONE LINK TO THE LISTING, and carries no action of its own —
 * the same shape it has always had. Requesting a quote belongs to the product
 * page and the RFQ form, which is where it already lived.
 */
export function WholesaleProductCard({ product, className }) {
  const { b2b } = product;
  const from = lowestWholesalePrice(b2b);
  const tiers = b2b?.tierPrices ?? [];
  const lowestTier = tiers.length > 0 ? tiers.reduce((low, tier) => (tier.unitPrice < low.unitPrice ? tier : low)) : null;
  const image = product.media?.find((asset) => asset.kind === 'IMAGE');

  return (
    <Link
      to={`/b2b/products/${product.id}`}
      className={cn(
        'group flex h-full flex-col gap-3 rounded-2xl border border-trade-200 bg-surface p-3 text-ink no-underline shadow-soft transition-shadow hover:no-underline hover:shadow-lift',
        'focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand-600',
        className,
      )}
    >
      <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-trade-50 ring-1 ring-trade-100">
        <ProductImage
          src={image?.url}
          alt={image?.alt || product.name}
          className="transition-transform duration-500 ease-out group-hover:scale-[1.03]"
        />
        <span className="absolute left-2 top-2 flex flex-wrap gap-1">
          {b2b?.readyStock && (
            <span className="inline-flex items-center gap-1 rounded-md bg-success px-2 py-0.5 text-[0.6875rem] leading-4 font-bold uppercase tracking-[0.06em] text-white shadow-soft">
              Ready stock
            </span>
          )}
          {b2b?.madeToOrder && (
            <span className="inline-flex items-center rounded-md bg-trade-900 px-2 py-0.5 text-[0.6875rem] leading-4 font-bold uppercase tracking-[0.06em] text-white shadow-soft">
              Made to order
            </span>
          )}
        </span>
      </div>

      <div className="flex flex-col gap-0.5 px-0.5">
        <span className="flex flex-wrap gap-x-2 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">
          {product.brand && <span>{product.brand}</span>}
          {product.sku && <span className="font-mono normal-case tracking-normal">{product.sku}</span>}
        </span>
        <h3 className="line-clamp-2 font-sans text-[0.9375rem] leading-snug font-semibold tracking-normal text-ink group-hover:underline group-hover:decoration-ink/30 group-hover:underline-offset-2">
          {product.name}
        </h3>
      </div>

      <div className="mt-auto flex flex-col gap-2 px-0.5">
        {b2b?.wholesalePrice != null && (
          <p className="flex flex-wrap items-baseline gap-x-1.5">
            <span className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-trade-700">Wholesale</span>
            <span className="font-display text-xl font-semibold tabular-nums text-ink">
              {formatMoney(b2b.wholesalePrice)}
            </span>
            <span className="text-xs text-muted">/ {unitLabel(b2b)}</span>
          </p>
        )}

        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-trade-100 bg-trade-100 text-xs">
          <Fact label="MOQ" value={b2b?.moq != null ? `${b2b.moq} ${unitLabel(b2b, b2b.moq)}` : null} />
          <Fact label="Lead time" value={b2b?.leadTimeDays != null ? `${b2b.leadTimeDays} days` : null} />
          <Fact
            label="Tier pricing"
            wide
            value={
              lowestTier
                ? `${tiers.length} ${tiers.length === 1 ? 'band' : 'bands'} · ${formatMoney(lowestTier.unitPrice)} at ${lowestTier.minQuantity}+`
                : from != null
                  ? 'Single price'
                  : null
            }
          />
        </dl>

        {b2b && !b2b.rfqEnabled && (
          <span>
            <Badge tone="neutral">Not taking quote requests</Badge>
          </span>
        )}
      </div>
    </Link>
  );
}

/** One published term. A term the supplier left blank reads "Not stated", never a guess. */
function Fact({ label, value, wide = false }) {
  return (
    <div className={cn('flex flex-col gap-0.5 bg-surface px-2.5 py-1.5', wide && 'col-span-2')}>
      <dt className="font-semibold uppercase tracking-[0.06em] text-[0.625rem] text-muted">{label}</dt>
      <dd className={cn('font-semibold tabular-nums', value ? 'text-ink' : 'font-normal text-muted')}>
        {value ?? 'Not stated'}
      </dd>
    </div>
  );
}

export default WholesaleProductCard;
