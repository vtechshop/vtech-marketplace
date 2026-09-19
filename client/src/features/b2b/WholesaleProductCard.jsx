import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { ProductImage } from '@/features/catalog/ProductImage';
import { lowestWholesalePrice } from './wholesale';

/** One wholesale listing in a grid. Same shape and weight as the storefront card. */
export function WholesaleProductCard({ product, className }) {
  const { b2b } = product;
  const from = lowestWholesalePrice(b2b);
  const image = product.media?.find((asset) => asset.kind === 'IMAGE');

  return (
    <Link
      to={`/b2b/products/${product.id}`}
      className={cn(
        'group flex h-full flex-col gap-3 rounded-2xl text-ink no-underline hover:no-underline',
        'focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand-600',
        className,
      )}
    >
      <div className="relative aspect-square overflow-hidden rounded-2xl bg-surface-sunken ring-1 ring-ink/5 transition-shadow duration-200 group-hover:shadow-lift">
        <ProductImage
          src={image?.url}
          alt={image?.alt || product.name}
          className="transition-transform duration-500 ease-out group-hover:scale-[1.04]"
        />
        {b2b?.readyStock && (
          <span className="absolute left-2 top-2">
            <Badge tone="success">Ready stock</Badge>
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-1 px-0.5">
        {product.brand && (
          <span className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{product.brand}</span>
        )}
        <h3 className="line-clamp-2 font-sans text-sm leading-snug font-medium tracking-normal text-ink group-hover:underline group-hover:decoration-ink/30 group-hover:underline-offset-2">
          {product.name}
        </h3>

        <div className="mt-auto flex flex-col gap-0.5 pt-1.5">
          {from != null && (
            <span className="text-base font-bold tabular-nums text-ink">
              From {formatMoney(from)}
              <span className="text-xs font-normal text-muted"> / {b2b.moqUnit ?? 'unit'}</span>
            </span>
          )}
          {b2b?.moq != null && (
            <span className="text-xs text-muted">
              Minimum order {b2b.moq} {b2b.moqUnit ?? 'units'}
            </span>
          )}
          {b2b && !b2b.rfqEnabled && (
            <span className="pt-1">
              <Badge tone="neutral">Not taking quote requests</Badge>
            </span>
          )}
        </div>
      </div>
    </Link>
  );
}

export default WholesaleProductCard;
