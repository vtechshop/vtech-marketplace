import { Badge } from '@/components/ui/Badge';
import { ProductImage } from '@/features/catalog/ProductImage';
import { cn } from '@/lib/cn';
import { attentionLabel } from './rfqDisplay';

/**
 * The small, repeated pieces of the procurement conversation: where it stands,
 * who has to move, and the product it is about. Shared by the buyer's and the
 * supplier's list and detail pages, so both sides read the same signals.
 */

/** The stage, as a badge: "Quote received", "Counter-offer sent". */
export function StageBadge({ progress, className }) {
  if (!progress) return null;
  return (
    <Badge tone={progress.tone ?? 'neutral'} className={className}>
      {progress.label}
    </Badge>
  );
}

/**
 * Who needs to act — in words, with a marker shaped differently for each case
 * so it never depends on colour alone: a filled dot when it is the reader's
 * move, a ring while they wait, a tick once it is over.
 */
export function AttentionPill({ progress, className }) {
  if (!progress) return null;
  const required = progress.attention === 'REQUIRED';
  const done = progress.attention === 'DONE';

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-bold uppercase leading-5 tracking-[0.04em]',
        required && 'bg-brand-600 text-white',
        !required && !done && 'border border-border-strong bg-surface text-ink-soft',
        done && 'bg-surface-sunken text-muted',
        className,
      )}
    >
      {required ? (
        <span aria-hidden="true" className="size-2 rounded-full bg-white" />
      ) : done ? (
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="size-3">
          <path d="m5 12 5 5L20 7" />
        </svg>
      ) : (
        <span aria-hidden="true" className="size-2 rounded-full border-2 border-current" />
      )}
      {attentionLabel(progress)}
    </span>
  );
}

/**
 * The line under the header of a request: what is needed, and from whom.
 * A polite live region, so a change after an action is announced. Not
 * `role="status"`: that role is for transient progress, and a permanent one
 * reads to tooling as a page that never finishes loading.
 */
export function AttentionBanner({ progress }) {
  if (!progress) return null;
  const required = progress.attention === 'REQUIRED';
  const done = progress.attention === 'DONE';

  return (
    <div
      aria-live="polite"
      className={cn(
        'flex flex-col gap-1 rounded-xl border px-4 py-3 sm:flex-row sm:items-center sm:gap-3',
        required && 'border-brand-300 bg-brand-50',
        !required && !done && 'border-border-subtle bg-surface',
        done && 'border-border-subtle bg-surface-muted',
      )}
    >
      <AttentionPill progress={progress} className="self-start sm:self-auto" />
      <p className={cn('text-sm', required ? 'font-medium text-ink' : 'text-ink-soft')}>{progress.message}</p>
    </div>
  );
}

/** The product's picture, small. Decorative: the name beside it is the label. */
export function RfqThumb({ src, className }) {
  return (
    <span
      aria-hidden="true"
      className={cn('relative block shrink-0 overflow-hidden rounded-lg bg-white ring-1 ring-inset ring-ink/5', className)}
    >
      <ProductImage src={src} alt="" compact fit="contain" className="p-1" />
    </span>
  );
}

/**
 * A navigation badge: how many requests are waiting on this person.
 *
 * Drawn only when there is something — a "0" badge is noise. The pill is
 * decorative and goes INSIDE the link; the words are `NavCountText`, placed
 * OUTSIDE it and pointed at with the link's `aria-describedby`. Inside, they
 * would become part of the link's name, and "Procurement" must stay
 * "Procurement" to a screen reader and to voice control.
 */
export function NavCount({ count, className }) {
  if (!count) return null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex min-w-5 items-center justify-center gap-1 rounded-full bg-brand-600 px-1.5 text-[0.6875rem] font-bold leading-5 text-white tabular-nums',
        className,
      )}
    >
      <span className="size-1.5 rounded-full bg-white" />
      {count > 99 ? '99+' : count}
    </span>
  );
}

/** The words for a `NavCount`, for the link's `aria-describedby`. */
export function NavCountText({ count, id }) {
  if (!count) return null;
  return (
    <span id={id} className="sr-only">
      {count} {count === 1 ? 'request needs' : 'requests need'} your action
    </span>
  );
}

/** A dot that says there is something unread, with the words for a screen reader. */
export function UnreadDot({ count, className }) {
  if (!count) return null;
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs font-semibold text-brand-700', className)}>
      <span aria-hidden="true" className="size-2 rounded-full bg-brand-600" />
      {count} new {count === 1 ? 'message' : 'messages'}
    </span>
  );
}
