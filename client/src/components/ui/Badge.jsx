import { cn } from '@/lib/cn';

const TONES = {
  neutral: 'bg-surface-muted text-muted border-border-subtle',
  brand: 'bg-brand-50 text-brand-700 border-brand-100',
  success: 'bg-success/10 text-success border-success/20',
  warning: 'bg-warning/10 text-warning border-warning/25',
  danger: 'bg-danger/10 text-danger border-danger/20',
};

/** Small status pill - role labels, order states, verification flags. */
export function Badge({ tone = 'neutral', className, children }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium',
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export default Badge;
