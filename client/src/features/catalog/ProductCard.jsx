import { Link } from 'react-router-dom';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { ProductImage } from './ProductImage';
import { StockBadge } from './StockLabel';
import { isOutOfStock } from './availability';
import { AddToCartButton } from '@/features/cart/AddToCartButton';

/**
 * One product in a grid.
 *
 * Every price here comes straight from the server as integer paise and is
 * formatted, never computed. The discount percentage is the one derived value,
 * and it is derived for DISPLAY only — no total a customer pays is ever
 * calculated in the browser (master spec rule 11).
 *
 * Two layouts of the same card, from the same data:
 *
 *   grid      a tile that is one link — the picture on a white ground, then
 *             brand, name and price in a fixed order, the name held to a fixed
 *             number of lines so every price in a row sits on one line. Stock
 *             shows only when it matters, in the image's bottom corner. Home
 *             and the related-products strip use it.
 *
 *   commerce  the catalogue's card, with actions of its own: Quick view and
 *             Add to cart are BUTTONS, so the card cannot be one link — the
 *             picture and the name link to the product instead, and no control
 *             sits inside another. The discount is on the picture's corner from
 *             `sm` (a phone's two-up card has no room beside the stock band) and
 *             beside the price always. Add to cart is the same one the product
 *             page uses.
 *
 * Photographs are FITTED, never cropped — a product shot on white loses its
 * top or its handle to `cover`.
 */
export function ProductCard({ product, layout = 'grid', onQuickView, className }) {
  const { b2c } = product;
  const effective = b2c?.offerPrice ?? b2c?.retailPrice ?? null;
  const hasOffer = b2c?.offerPrice != null && b2c.offerPrice < b2c.mrp;
  const discountPercent = hasOffer
    ? Math.round(((b2c.mrp - b2c.offerPrice) / b2c.mrp) * 100)
    : 0;

  const image = product.media?.find((asset) => asset.kind === 'IMAGE');
  const soldOut = isOutOfStock(product.availability);

  const picture = <CardPicture image={image} name={product.name} dimmed={soldOut} />;

  const was = hasOffer && (
    <>
      <span className="text-xs text-muted line-through tabular-nums">{formatMoney(b2c.mrp)}</span>
      <span className="inline-flex items-center rounded-full bg-accent-400 px-2 py-px text-xs leading-4 font-bold text-ink-on-light dark:rounded-md dark:px-1.5">
        {discountPercent}% off
      </span>
    </>
  );

  const frame = cn(
    'group rounded-xl border border-border-subtle bg-surface text-ink no-underline',
    'transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-brand-300 hover:no-underline hover:shadow-lift',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600',
    className,
  );

  /**
   * THE DARK THEME'S CARD IS A DIFFERENT COMPOSITION, not a darker one: the
   * photograph fills the top of the card edge to edge on its white ground, the
   * words sit beneath it on the card's own surface, and hover lifts the surface
   * a step instead of raising a shadow. Read only under the system's dark
   * preference — the light theme's padded, floating card is untouched.
   */
  const darkCard = 'dark:overflow-hidden dark:rounded-2xl dark:p-0 sm:dark:p-0 dark:hover:translate-y-0 dark:hover:border-border-strong dark:hover:bg-surface-raised dark:hover:shadow-none';
  const darkPhoto = 'dark:rounded-none dark:ring-0';
  const darkWords = 'dark:px-3.5 dark:pb-4 sm:dark:px-4';
  const darkPrice = 'dark:text-[1.1875rem]';

  if (layout === 'commerce') {
    const href = `/products/${product.id}`;
    return (
      <article
        className={cn(
          'group flex h-full flex-col rounded-xl border border-border-subtle bg-surface p-2 text-ink sm:p-2.5',
          'transition-[border-color,box-shadow,background-color] duration-200 hover:border-brand-300 hover:shadow-lift',
          darkCard,
          className,
        )}
      >
        <CommerceCardMedia href={href} product={product} dimmed={soldOut} onQuickView={onQuickView}>
          <StockBadge
            availability={product.availability}
            className="absolute left-2.5 top-2.5 max-w-[calc(100%-1.25rem)] shadow-soft"
          />
          {hasOffer && (
            <span className="absolute right-2 top-2 hidden items-center rounded-full bg-accent-400 px-2 py-0.5 text-xs leading-4 font-bold text-ink-on-light shadow-soft sm:inline-flex dark:right-2.5 dark:top-2.5 dark:rounded-md dark:shadow-none">
              {discountPercent}% off
            </span>
          )}
        </CommerceCardMedia>

        <div className={cn('flex flex-1 flex-col gap-1 px-1 pt-3', darkWords, 'dark:pt-3.5')}>
          <span className="min-h-4 truncate text-[0.6875rem] leading-4 font-semibold uppercase tracking-[0.08em] text-muted">
            {product.brand}
          </span>
          <h3 className="font-sans text-sm leading-5 font-medium tracking-normal text-ink sm:text-[0.9375rem] dark:font-semibold">
            <Link
              to={href}
              className="break-words text-ink no-underline hover:text-brand-800 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
            >
              {product.name}
            </Link>
          </h3>

          <div className="mt-auto flex flex-col gap-1 pt-2">
            <span className={cn('text-lg leading-6 font-bold tabular-nums tracking-tight text-ink', darkPrice)}>
              {formatMoney(effective)}
            </span>
            <span className="flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1">{was}</span>
          </div>

          <AddToCartButton product={product} className="mt-2" />
        </div>
      </article>
    );
  }

  return (
    <Link to={`/products/${product.id}`} className={cn(frame, 'flex h-full flex-col gap-3 p-2 sm:p-2.5', darkCard)}>
      <div className={cn('relative aspect-square overflow-hidden rounded-lg bg-white ring-1 ring-inset ring-ink/5', darkPhoto)}>
        {picture}
        <StockBadge
          availability={product.availability}
          className="absolute bottom-2 left-2 max-w-[calc(100%-1rem)] shadow-soft"
        />
      </div>

      <div className={cn('flex flex-1 flex-col gap-1 px-1 pb-1', darkWords)}>
        <span className="min-h-4 truncate text-[0.6875rem] leading-4 font-semibold uppercase tracking-[0.08em] text-muted">
          {product.brand}
        </span>
        {/* Three lines on a phone's narrow tile, two from `sm`, and the space
            held either way so the prices below line up across the row. */}
        <h3 className="line-clamp-3 min-h-[3.75rem] font-sans text-sm leading-5 font-medium tracking-normal text-ink group-hover:text-brand-800 sm:line-clamp-2 sm:min-h-10 dark:font-semibold">
          {product.name}
        </h3>

        <div className="mt-auto flex flex-col gap-1 pt-2">
          <span className={cn('text-lg leading-6 font-bold tabular-nums tracking-tight text-ink', darkPrice)}>
            {formatMoney(effective)}
          </span>
          {/* Held open without an offer, so every price in a row sits on one line. */}
          <span className="flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1">{was}</span>
        </div>
      </div>
    </Link>
  );
}

/**
 * Photographs are FITTED, never cropped — a product shot on white loses its
 * top or its handle to `cover`.
 */
function CardPicture({ image, name, dimmed = false }) {
  return (
    <ProductImage
      src={image?.url}
      alt={image?.alt || name}
      fit="contain"
      className={cn(
        'p-2 transition-transform duration-500 ease-out group-hover:scale-[1.04] sm:p-3',
        dimmed && 'opacity-60 grayscale-[35%]',
      )}
    />
  );
}

/**
 * The picture half of a commerce card — the retail card's and the wholesale
 * card's alike: the fitted photograph as a link to the product, whatever
 * badges the caller lays over it (`children`), and the Quick view button.
 *
 * The card holding it must be a `group`: hovering it reveals Quick view.
 */
export function CommerceCardMedia({ href, product, dimmed = false, onQuickView, children }) {
  const image = product.media?.find((asset) => asset.kind === 'IMAGE');
  return (
    <div className="relative">
      {/* The picture opens the product too, but it is the NAME below that
          keyboard and screen-reader users meet: one stop per product, not
          two identical links. */}
      <Link to={href} tabIndex={-1} aria-hidden="true" className="block">
        <div className="relative aspect-square overflow-hidden rounded-lg bg-white ring-1 ring-inset ring-ink/5 dark:rounded-none dark:ring-0">
          <CardPicture image={image} name={product.name} dimmed={dimmed} />
          {children}
        </div>
      </Link>

      {onQuickView && (
        <button
          type="button"
          onClick={() => onQuickView(product)}
          aria-haspopup="dialog"
          aria-label={`Quick view: ${product.name}`}
          className={cn(
            'absolute inset-x-0 bottom-2.5 mx-auto inline-flex h-9 w-max cursor-pointer items-center gap-1.5 rounded-full border border-border-subtle bg-surface/95 px-3.5 text-sm font-semibold text-ink shadow-soft backdrop-blur-sm',
            'transition-[opacity,transform,background-color] duration-200 hover:bg-surface motion-reduce:transition-none',
            // Revealed on hover or keyboard focus where there is a pointer to
            // hover with; always shown on a touch screen, which has none.
            'translate-y-1 opacity-0 group-hover:translate-y-0 group-hover:opacity-100 focus-visible:translate-y-0 focus-visible:opacity-100',
            '[@media(hover:none)]:translate-y-0 [@media(hover:none)]:opacity-100',
            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600',
          )}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className="size-4">
            <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
            <circle cx="12" cy="12" r="2.75" />
          </svg>
          Quick view
        </button>
      )}
    </div>
  );
}

export default ProductCard;
