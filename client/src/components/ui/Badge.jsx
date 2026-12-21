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

/** Small status pill - role labels, order states, verification flags. */
export function Badge({ tone = 'neutral', className, children, ...props }) {
  return (
    <span
      {...props}
      className={cn(
        'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-semibold leading-5',
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export default Badge;
