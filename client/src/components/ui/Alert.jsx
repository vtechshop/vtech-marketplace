import { cn } from '@/lib/cn';

const TONES = {
  info: 'bg-brand-50 border-brand-200 text-brand-900',
  success: 'bg-success/10 border-success/30 text-ink',
  warning: 'bg-warning/10 border-warning/30 text-ink',
  danger: 'bg-danger/10 border-danger/30 text-ink',
};

/**
 * Inline message block.
 *
 * `danger` renders with role="alert" so form submission failures are announced
 * to screen readers the moment they appear; the quieter tones do not interrupt.
 */
export function Alert({ tone = 'info', title, className, children }) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn('rounded-lg border px-4 py-3 text-sm', TONES[tone], className)}
    >
      {title && <p className="font-semibold">{title}</p>}
      {children && <div className={cn(title && 'mt-0.5')}>{children}</div>}
    </div>
  );
}

export default Alert;
