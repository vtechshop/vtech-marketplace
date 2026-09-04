import { useId } from 'react';
import { cn } from '@/lib/cn';

/**
 * Labelled text input with built-in error and hint handling.
 *
 * Wiring label/error/hint together with generated ids is exactly the kind of
 * accessibility detail that gets skipped when every form does it by hand, so
 * it is done once here: the label is bound to the control, the error is
 * announced, and `aria-describedby` points at whichever text is showing.
 */
export function Input({
  label,
  error,
  hint,
  id,
  type = 'text',
  className,
  containerClassName,
  ...props
}) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;

  return (
    <div className={cn('flex flex-col gap-1.5', containerClassName)}>
      {label && (
        <label htmlFor={inputId} className="text-sm font-medium text-ink">
          {label}
          {props.required && <span className="text-danger ml-0.5">*</span>}
        </label>
      )}

      <input
        id={inputId}
        type={type}
        aria-invalid={Boolean(error) || undefined}
        aria-describedby={cn(error && errorId, !error && hint && hintId) || undefined}
        className={cn(
          'h-10 w-full rounded-lg border bg-white px-3 text-sm text-ink',
          'placeholder:text-muted transition-colors',
          'disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-70',
          error ? 'border-danger' : 'border-border-subtle focus:border-brand-500',
          className,
        )}
        {...props}
      />

      {error ? (
        <p id={errorId} role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : (
        hint && (
          <p id={hintId} className="text-xs text-muted">
            {hint}
          </p>
        )
      )}
    </div>
  );
}

/** Same contract as Input, for a native <select>. */
export function Select({ label, error, hint, id, options = [], className, containerClassName, ...props }) {
  const generatedId = useId();
  const selectId = id ?? generatedId;
  const errorId = `${selectId}-error`;
  const hintId = `${selectId}-hint`;

  return (
    <div className={cn('flex flex-col gap-1.5', containerClassName)}>
      {label && (
        <label htmlFor={selectId} className="text-sm font-medium text-ink">
          {label}
        </label>
      )}

      <select
        id={selectId}
        aria-invalid={Boolean(error) || undefined}
        aria-describedby={cn(error && errorId, !error && hint && hintId) || undefined}
        className={cn(
          'h-10 w-full rounded-lg border bg-white px-3 text-sm text-ink transition-colors',
          error ? 'border-danger' : 'border-border-subtle focus:border-brand-500',
          className,
        )}
        {...props}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>

      {error ? (
        <p id={errorId} role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : (
        hint && (
          <p id={hintId} className="text-xs text-muted">
            {hint}
          </p>
        )
      )}
    </div>
  );
}

export default Input;
