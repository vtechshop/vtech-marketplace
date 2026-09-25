import { Link } from 'react-router-dom';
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
 *
 * Image first: the picture is the card, and the words sit under it on the
 * page rather than in a box. The whole tile is one link, as it always was.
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
        {hasOffer && (
          <span className="absolute left-2 top-2">
            <span className="inline-flex items-center rounded-full bg-accent-400 px-2.5 py-0.5 text-xs font-bold leading-5 text-ink shadow-soft">
              {discountPercent}% off
            </span>
          </span>
        )}
        <StockBadge
          availability={product.availability}
          className="absolute bottom-2 left-2 max-w-[calc(100%-1rem)] shadow-soft"
        />
      </div>

      <div className="flex flex-1 flex-col gap-1 px-0.5">
        {product.brand && (
          <span className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">
            {product.brand}
          </span>
        )}
        <h3 className="line-clamp-2 font-sans text-sm leading-snug font-medium tracking-normal text-ink group-hover:underline group-hover:decoration-ink/30 group-hover:underline-offset-2">
          {product.name}
        </h3>

        <div className="mt-auto flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pt-1.5">
          <span className="text-base font-bold tabular-nums text-ink">{formatMoney(effective)}</span>
          {hasOffer && (
            <span className="text-xs text-muted line-through tabular-nums">{formatMoney(b2c.mrp)}</span>
          )}
        </div>
      </div>
    </Link>
  );
}

export default ProductCard;
