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
  trailing,
  ...props
}) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;

  const field = (
    <input
      id={inputId}
      type={type}
      aria-invalid={Boolean(error) || undefined}
      aria-describedby={cn(error && errorId, !error && hint && hintId) || undefined}
      className={cn(
        'h-11 w-full rounded-xl border bg-surface px-3.5 text-sm text-ink',
        'placeholder:text-muted/80 transition-[border-color,box-shadow]',
        'focus:outline-none focus-visible:outline-none focus:ring-4',
        'disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-70',
        error
          ? 'border-danger focus:ring-danger/15'
          : 'border-border-strong hover:border-ink/30 focus:border-brand-600 focus:ring-brand-600/15',
        // Room for whatever sits inside the field's right edge.
        trailing && 'pr-11',
        className,
      )}
      {...props}
    />
  );

  return (
    <div className={cn('flex flex-col gap-1.5', containerClassName)}>
      {label && (
        <label htmlFor={inputId} className="text-sm font-semibold text-ink">
          {label}
          {props.required && <span className="text-danger ml-0.5">*</span>}
        </label>
      )}

      {/*
        `trailing` is a control that belongs INSIDE the field — a password
        reveal, so far. It sits in the input's own box rather than beside it so
        the field keeps its full width at 320px, where a button in the row would
        have taken a third of it.

        The input keeps every accessibility wire it had: the id, the label
        binding, aria-invalid and aria-describedby are on the input itself, not
        on this wrapper.
      */}
      {trailing ? (
        <div className="relative">
          {field}
          <div className="absolute inset-y-0 right-1 flex items-center">{trailing}</div>
        </div>
      ) : (
        field
      )}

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
        <label htmlFor={selectId} className="text-sm font-semibold text-ink">
          {label}
          {props.required && <span className="text-danger ml-0.5">*</span>}
        </label>
      )}

      <select
        id={selectId}
        aria-invalid={Boolean(error) || undefined}
        aria-describedby={cn(error && errorId, !error && hint && hintId) || undefined}
        className={cn(
          'field-select h-11 w-full cursor-pointer rounded-xl border bg-surface pl-3.5 text-sm text-ink',
          'transition-[border-color,box-shadow] focus:outline-none focus-visible:outline-none focus:ring-4',
          'disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-70',
          error
            ? 'border-danger focus:ring-danger/15'
            : 'border-border-strong hover:border-ink/30 focus:border-brand-600 focus:ring-brand-600/15',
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
