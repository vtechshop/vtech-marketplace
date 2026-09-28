import { Link } from 'react-router-dom';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { ProductImage } from './ProductImage';
import { StockBadge } from './StockLabel';
import { isOutOfStock } from './availability';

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
 * anything else on a two-column phone grid.
 *
 * A framed tile: the picture on its own light ground, then brand, name and
 * price in a fixed order, the name held to two lines so every price in a row
 * sits on the same line. The whole tile is one link, as it always was.
 */
export function ProductCard({ product, className }) {
  const { b2c } = product;
  const effective = b2c?.offerPrice ?? b2c?.retailPrice ?? null;
  const hasOffer = b2c?.offerPrice != null && b2c.offerPrice < b2c.mrp;
  const discountPercent = hasOffer
    ? Math.round(((b2c.mrp - b2c.offerPrice) / b2c.mrp) * 100)
    : 0;

  const image = product.media?.find((asset) => asset.kind === 'IMAGE');
  const soldOut = isOutOfStock(product.availability);

  return (
    <Link
      to={`/products/${product.id}`}
      className={cn(
        'group flex h-full flex-col gap-3 rounded-2xl border border-border-subtle bg-surface p-2 text-ink no-underline shadow-soft sm:p-2.5',
        'transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-brand-300 hover:no-underline hover:shadow-lift',
        'focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand-600',
        className,
      )}
    >
      <div className="relative aspect-square overflow-hidden rounded-xl bg-surface-sunken">
        <ProductImage
          src={image?.url}
          alt={image?.alt || product.name}
          className={cn(
            'transition-transform duration-500 ease-out group-hover:scale-[1.04]',
            soldOut && 'opacity-60 grayscale-[35%]',
          )}
        />
        <StockBadge
          availability={product.availability}
          className="absolute bottom-2 left-2 max-w-[calc(100%-1rem)] shadow-soft"
        />
      </div>

      <div className="flex flex-1 flex-col gap-1 px-1 pb-1">
        <span className="min-h-4 truncate text-[0.6875rem] leading-4 font-semibold uppercase tracking-[0.08em] text-muted">
          {product.brand}
        </span>
        <h3 className="line-clamp-2 min-h-[2.5rem] font-sans text-sm leading-5 font-medium tracking-normal text-ink group-hover:text-brand-800">
          {product.name}
        </h3>

        <div className="mt-auto flex flex-col gap-1 pt-2">
          <span className="text-lg leading-6 font-bold tabular-nums tracking-tight text-ink">
            {formatMoney(effective)}
          </span>
          {/* Held open without an offer, so every price in a row sits on one line. */}
          <span className="flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1">
            {hasOffer && (
              <>
                <span className="text-xs text-muted line-through tabular-nums">{formatMoney(b2c.mrp)}</span>
                <span className="inline-flex items-center rounded-full bg-accent-400 px-2 py-px text-xs leading-4 font-bold text-ink">
                  {discountPercent}% off
                </span>
              </>
            )}
          </span>
        </div>
      </div>
    </Link>
  );
}

export default ProductCard;
