import { cn } from '@/lib/cn';

/**
 * The tone is the badge's meaning, and each tone keeps its own text colour
 * (`text-danger`, `text-warning`, `text-success`, `text-muted`) — the payment
 * page's tests read those classes, because "failed" and "cancelled" must not
 * look alike.
 */
const TONES = {
  neutral: 'bg-surface-sunken text-muted border-border-subtle',
  brand: 'bg-brand-50 text-brand-800 border-brand-200/70',
  success: 'bg-success/10 text-success border-success/20',
  warning: 'bg-warning/10 text-warning border-warning/25',
  danger: 'bg-danger/10 text-danger border-danger/20',
};

/**
 * A badge that holds nothing but a number is a COUNT ("10", "99+"), not a
 * status. It takes the badge's shape and tone and no status dot: a dot in front
 * of a figure reads as a bullet, or as part of the number.
 */
const isCount = (children) =>
  typeof children === 'number' || (typeof children === 'string' && /^\d+\+?$/.test(children.trim()));

/** Small status pill - role labels, order states, verification flags. */
export function Badge({ tone = 'neutral', className, children }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold leading-5',
        // Dark theme: a small squared label…
        'dark:gap-1.5 dark:rounded-md dark:px-2',
        // …led by a dot in the tone's own colour, when it states a status.
        !isCount(children) &&
          "dark:before:size-1.5 dark:before:shrink-0 dark:before:rounded-full dark:before:bg-current dark:before:content-['']",
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export default Badge;
