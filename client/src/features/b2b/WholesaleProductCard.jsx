import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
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
        'group flex h-full flex-col overflow-hidden rounded-card border border-border-subtle',
        'bg-surface no-underline transition-shadow hover:no-underline hover:shadow-md',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600',
        className,
      )}
    >
      <div className="relative aspect-square overflow-hidden bg-surface-muted">
        {image ? (
          <img
            src={image.url}
            alt={image.alt || product.name}
            loading="lazy"
            className="size-full object-cover transition-transform duration-300 group-hover:scale-105"
          />
        ) : (
          <div className="flex size-full items-center justify-center text-xs text-muted">
            No image
          </div>
        )}
        {b2b?.readyStock && (
          <span className="absolute left-2 top-2">
            <Badge tone="success">Ready stock</Badge>
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-1 p-3">
        {product.brand && (
          <span className="text-xs uppercase tracking-wide text-muted">{product.brand}</span>
        )}
        <h3 className="line-clamp-2 text-sm font-medium text-ink">{product.name}</h3>

        <div className="mt-auto flex flex-col gap-0.5 pt-2">
          {from != null && (
            <span className="text-base font-semibold text-ink">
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
