import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { ProductImage } from './ProductImage';
import { StockBadge } from './StockLabel';

/**
 * One product in a grid.
 *
 * Every price here comes straight from the server as integer paise and is
 * formatted, never computed. The discount percentage is the one derived value,
 * and it is derived for DISPLAY only — no total a customer pays is ever
 * calculated in the browser (master spec rule 11).
 *
 * Stock shows only when it matters — "Out of stock" or "Only a few left" — in
 * the image's bottom corner, where it neither moves the price nor collides with
 * the discount in the top corner on a two-column phone grid.
 */
export function ProductCard({ product, className }) {
  const { b2c } = product;
  const effective = b2c?.offerPrice ?? b2c?.retailPrice ?? null;
  const hasOffer = b2c?.offerPrice != null && b2c.offerPrice < b2c.mrp;
  const discountPercent = hasOffer
    ? Math.round(((b2c.mrp - b2c.offerPrice) / b2c.mrp) * 100)
    : 0;

  const image = product.media?.find((asset) => asset.kind === 'IMAGE');

  return (
    <Link
      to={`/products/${product.id}`}
      className={cn(
        'group flex h-full flex-col overflow-hidden rounded-card border border-border-subtle',
        'bg-surface no-underline transition-shadow hover:no-underline hover:shadow-md',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600',
        className,
      )}
    >
      <div className="relative aspect-square overflow-hidden bg-surface-muted">
        <ProductImage
          src={image?.url}
          alt={image?.alt || product.name}
          className="transition-transform duration-300 group-hover:scale-105"
        />
        {hasOffer && (
          <span className="absolute left-2 top-2">
            <Badge tone="danger">{discountPercent}% off</Badge>
          </span>
        )}
        <StockBadge
          availability={product.availability}
          className="absolute bottom-2 left-2 max-w-[calc(100%-1rem)] shadow-sm"
        />
      </div>

      <div className="flex flex-1 flex-col gap-1 p-3">
        {product.brand && (
          <span className="text-xs uppercase tracking-wide text-muted">{product.brand}</span>
        )}
        <h3 className="line-clamp-2 text-sm font-medium text-ink">{product.name}</h3>

        <div className="mt-auto flex flex-wrap items-baseline gap-2 pt-2">
          <span className="text-base font-semibold text-ink">{formatMoney(effective)}</span>
          {hasOffer && (
            <span className="text-xs text-muted line-through">{formatMoney(b2c.mrp)}</span>
          )}
        </div>
      </div>
    </Link>
  );
}

export default ProductCard;
