import { cn } from '@/lib/cn';

const TONES = {
  info: 'bg-brand-50 border-brand-200 text-brand-950',
  success: 'bg-success/[0.07] border-success/25 text-ink',
  warning: 'bg-warning/[0.08] border-warning/30 text-ink',
  danger: 'bg-danger/[0.07] border-danger/25 text-ink',
};

const ICON_TONES = {
  info: 'text-brand-700',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
};

/** A small glyph per tone. Decorative: the words carry the meaning. */
function ToneIcon({ tone }) {
  const paths = {
    info: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v5M12 8h.01" />
      </>
    ),
    success: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="m8.5 12.5 2.3 2.3 4.7-5.1" />
      </>
    ),
    warning: (
      <>
        <path d="M10.3 4.2 2.9 17.1A2 2 0 0 0 4.6 20h14.8a2 2 0 0 0 1.7-2.9L13.7 4.2a2 2 0 0 0-3.4 0Z" />
        <path d="M12 9.5v4M12 16.5h.01" />
      </>
    ),
    danger: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7.5v5.5M12 16.5h.01" />
      </>
    ),
  };

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn('mt-px size-[1.125rem] shrink-0', ICON_TONES[tone])}
    >
      {paths[tone]}
    </svg>
  );
}

/**
 * Inline message block.
 *
 * `danger` renders with role="alert" so form submission failures are announced
 * to screen readers the moment they appear; the quieter tones do not interrupt.
 */
export function Alert({ tone = 'info', title, className, children, ...props }) {
  return (
    <div
      {...props}
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn('flex gap-3 rounded-xl border px-4 py-3 text-sm', TONES[tone], className)}
    >
      <ToneIcon tone={tone} />
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className={cn(title && 'mt-0.5')}>{children}</div>}
      </div>
    </div>
  );
}

export default Alert;
