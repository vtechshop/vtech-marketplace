import { cn } from '@/lib/cn';
import { STOCK, STOCK_LABELS, stockState } from './availability';

/**
 * The stock band as words, with a coloured dot beside them.
 *
 * The words carry the meaning; the dot is decoration and hidden from assistive
 * technology. The text stays in ink rather than the tone colour because the
 * amber warning token is too faint to read at this size on white.
 */
const DOT = {
  [STOCK.OUT_OF_STOCK]: 'bg-danger',
  [STOCK.LOW]: 'bg-warning',
  [STOCK.IN_STOCK]: 'bg-success',
};

/**
 * A pill for a product card or a cart line. Quiet by default: plentiful stock
 * shows nothing unless `showInStock` asks for it.
 */
export function StockBadge({ availability, showInStock = false, className }) {
  const state = stockState(availability);
  if (!state || (state === STOCK.IN_STOCK && !showInStock)) return null;

  return (
    <span
      data-stock={state}
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-border-subtle',
        'bg-surface/95 px-2.5 py-0.5 text-xs leading-5 font-semibold text-ink backdrop-blur-sm',
        className,
      )}
    >
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', DOT[state])} />
      {STOCK_LABELS[state]}
    </span>
  );
}

/** The larger line on a product page, beside the quantity and Add to cart. */
export function StockStatus({ availability, id, className }) {
  const state = stockState(availability);
  if (!state) return null;

  return (
    <p
      id={id}
      data-stock={state}
      className={cn('flex items-center gap-2 text-sm font-semibold text-ink', className)}
    >
      <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-full', DOT[state])} />
      {STOCK_LABELS[state]}
    </p>
  );
}

export default StockBadge;
