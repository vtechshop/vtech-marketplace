import { cn } from '@/lib/cn';

/**
 * ==========================================================================
 *  LOADING PLACEHOLDERS
 * ==========================================================================
 *
 * A spinner says "something is happening". A skeleton says "a list of orders is
 * about to be here, roughly this shape" — which is the difference between a
 * page that feels like it is working and one that feels like it is stuck.
 *
 * WHERE EACH BELONGS
 * ------------------
 * Spinner: a button mid-submit, or a whole route that has nothing to draw yet.
 * Skeleton: a region whose SHAPE is already known — the rows of a table, the
 * cards in a grid — because matching the real layout is what stops the content
 * landing with a jump when it arrives.
 *
 * ACCESSIBILITY
 * -------------
 * The placeholders are `aria-hidden`, and the region announces itself once
 * through `role="status"` with a real sentence. Twelve grey rectangles read out
 * one by one is worse than silence.
 */
export function Skeleton({ className }) {
  return (
    <span
      aria-hidden="true"
      className={cn('block animate-pulse rounded-md bg-ink/[0.06]', className)}
    />
  );
}

/** A loading stand-in for a list of rows. */
export function SkeletonRows({ rows = 4, label = 'Loading…', className }) {
  return (
    <div role="status" aria-live="polite" className={cn('flex flex-col gap-3', className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="flex items-center gap-3 rounded-card border border-border-subtle bg-surface p-4"
        >
          <Skeleton className="h-10 w-10 shrink-0 rounded-lg" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
          <Skeleton className="h-3.5 w-16 shrink-0" />
        </div>
      ))}
    </div>
  );
}

/**
 * A loading stand-in for a grid of product cards.
 *
 * `className` carries the SAME grid classes as the real list it stands in for.
 * The point of a skeleton is that the content lands where its placeholder was,
 * and a placeholder grid with different breakpoints to the real one reflows the
 * page at exactly the moment it is supposed to be steady — so the caller passes
 * its own grid rather than this guessing.
 */
export function SkeletonProductGrid({ items = 8, className, grid, label = 'Loading products…' }) {
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      {/* `grid` REPLACES the default columns rather than adding to them — `cn`
          only joins, so two column rules would both apply. */}
      <ul className={cn(grid ?? 'grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4', className)}>
        {Array.from({ length: items }, (_, index) => (
          <li
            key={index}
            aria-hidden="true"
            className="flex flex-col gap-3 rounded-xl border border-border-subtle bg-surface p-2 sm:p-2.5"
          >
            <Skeleton className="aspect-square w-full rounded-lg" />
            <div className="flex flex-col gap-2 px-1 pb-1">
              <Skeleton className="h-3 w-1/3" />
              <Skeleton className="h-3.5 w-4/5" />
              <Skeleton className="mt-2 h-5 w-2/5" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A loading stand-in for a grid of cards — products, KPIs. */
export function SkeletonCards({ cards = 4, label = 'Loading…', className }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn('grid gap-4 sm:grid-cols-2 lg:grid-cols-4', className)}
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: cards }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="flex flex-col gap-3 rounded-card border border-border-subtle bg-surface p-5"
        >
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-6 w-16" />
          <Skeleton className="h-3 w-full" />
        </div>
      ))}
    </div>
  );
}

export default Skeleton;
