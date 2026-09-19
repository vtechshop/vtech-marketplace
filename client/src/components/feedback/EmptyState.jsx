import { cn } from '@/lib/cn';

/** Placeholder for a list or panel with nothing in it yet. */
export function EmptyState({ title, description, action, className }) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 rounded-card border border-dashed border-border-strong bg-surface px-6 py-14 text-center',
        className,
      )}
    >
      {/* Decorative: an open box. The title says what is empty. */}
      <span
        aria-hidden="true"
        className="mb-2 grid size-14 place-items-center rounded-full bg-brand-50 text-brand-700"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="size-7"
        >
          <path d="M3.5 8.5 12 4l8.5 4.5v7L12 20l-8.5-4.5z" />
          <path d="M3.5 8.5 12 13l8.5-4.5M12 13v7" />
        </svg>
      </span>
      <p className="font-display text-lg font-semibold text-ink">{title}</p>
      {description && <p className="max-w-sm text-sm leading-relaxed text-muted">{description}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export default EmptyState;
