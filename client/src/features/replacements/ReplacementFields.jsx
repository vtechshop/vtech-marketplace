import { useId } from 'react';
import { cn } from '@/lib/cn';

/**
 * A multi-line text box with the same label, hint and error wiring as `Input`.
 * Shared by the request form and the seller/admin status dialog.
 */
export function TextAreaField({
  label,
  hint,
  error,
  value,
  onChange,
  rows = 4,
  maxLength,
  required,
  showCount = false,
  ...props
}) {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold text-ink">
        {label}
        {required && <span className="ml-0.5 text-danger">*</span>}
      </label>
      <textarea
        id={id}
        rows={rows}
        value={value}
        maxLength={maxLength}
        aria-invalid={error ? true : undefined}
        aria-describedby={cn(error && errorId, !error && hint && hintId) || undefined}
        onChange={(event) => onChange(event.target.value)}
        className={cn(
          'w-full resize-y rounded-xl border bg-surface px-3.5 py-2.5 text-sm leading-relaxed text-ink',
          'placeholder:text-muted/80 transition-[border-color,box-shadow] focus:outline-none focus:ring-4',
          error
            ? 'border-danger focus:ring-danger/15'
            : 'border-border-strong hover:border-ink/30 focus:border-brand-600 focus:ring-brand-600/15',
        )}
        {...props}
      />
      <div className="flex items-start justify-between gap-3 text-xs">
        {error ? (
          <p id={errorId} role="alert" className="text-danger">
            {error}
          </p>
        ) : (
          <p id={hintId} className="text-muted">
            {hint}
          </p>
        )}
        {showCount && maxLength && (
          <span className="shrink-0 tabular-nums text-muted">
            {String(value ?? '').trim().length} / {maxLength}
          </span>
        )}
      </div>
    </div>
  );
}

export default TextAreaField;
