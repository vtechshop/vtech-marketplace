import { useId } from 'react';
import { cn } from '@/lib/cn';

/**
 * ==========================================================================
 *  CHECKBOXES, AND THE SETTINGS ROWS BUILT FROM THEM
 * ==========================================================================
 *
 * Ten places in this app rendered a bare `<input type="checkbox">` next to
 * styled inputs, styled buttons and styled cards. A browser default checkbox
 * beside a designed form is the single loudest "unfinished" signal a page can
 * give — and next to a `disabled` styled input it does not even look disabled.
 *
 * WHAT THIS IS NOT
 * ----------------
 * Not a div pretending to be a checkbox. It is a real `<input type="checkbox">`
 * with `accent-color` and a focus ring: it keeps the keyboard behaviour, the
 * form semantics, the indeterminate state and the screen-reader announcement
 * that a re-implementation would have to earn back. Styling a native control is
 * cheaper and more correct than replacing it.
 */
export function Checkbox({ label, description, className, containerClassName, id, ...props }) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const describedById = description ? `${inputId}-description` : undefined;

  return (
    <div className={cn('flex items-start gap-2.5', containerClassName)}>
      <input
        id={inputId}
        type="checkbox"
        aria-describedby={describedById}
        className={cn(
          'mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border-subtle accent-brand-600',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500',
          'disabled:cursor-not-allowed disabled:opacity-60',
          className,
        )}
        {...props}
      />

      {(label || description) && (
        <div className="min-w-0">
          {label && (
            <label
              htmlFor={inputId}
              className={cn(
                'cursor-pointer text-sm text-ink',
                props.disabled && 'cursor-not-allowed opacity-70',
              )}
            >
              {label}
            </label>
          )}
          {description && (
            <p id={describedById} className="text-xs text-muted">
              {description}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * One switchable policy on a settings page: what it is on the left, the control
 * on the right, a rule between it and the next one.
 *
 * The control is at the END of the row rather than beside the label because
 * these rows are read as a list of policies — an operator scanning "is seller
 * registration open?" wants the answers in a column, not wherever each label
 * happened to stop.
 */
export function ToggleRow({ label, description, checked, onChange, disabled, id }) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const describedById = description ? `${inputId}-description` : undefined;

  return (
    <div className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <label
          htmlFor={inputId}
          className={cn(
            'cursor-pointer text-sm font-medium text-ink',
            disabled && 'cursor-not-allowed opacity-70',
          )}
        >
          {label}
        </label>
        {description && (
          <p id={describedById} className="mt-0.5 text-xs text-muted">
            {description}
          </p>
        )}
      </div>

      <input
        id={inputId}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        aria-describedby={describedById}
        className={cn(
          'mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border-subtle accent-brand-600',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500',
          'disabled:cursor-not-allowed disabled:opacity-60',
        )}
      />
    </div>
  );
}

export default Checkbox;
