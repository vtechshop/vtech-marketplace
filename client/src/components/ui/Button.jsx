import { cn } from '@/lib/cn';
import Spinner from './Spinner';

/**
 * The one button in the app.
 *
 * Variants are a closed set rather than a `className` free-for-all, so the
 * hundred buttons the marketplace will grow into stay visually consistent and
 * a design change happens in one file.
 */

const VARIANTS = {
  primary: 'bg-brand-600 text-white hover:bg-brand-700 disabled:hover:bg-brand-600',
  secondary:
    'bg-white text-ink border border-border-subtle hover:bg-surface-muted disabled:hover:bg-white',
  ghost: 'bg-transparent text-ink hover:bg-surface-muted disabled:hover:bg-transparent',
  danger: 'bg-danger text-white hover:opacity-90',
};

const SIZES = {
  sm: 'h-8 px-3 text-sm gap-1.5',
  md: 'h-10 px-4 text-sm gap-2',
  lg: 'h-12 px-6 text-base gap-2',
};

export function Button({
  variant = 'primary',
  size = 'md',
  type = 'button',
  isLoading = false,
  disabled = false,
  fullWidth = false,
  className,
  children,
  ...props
}) {
  return (
    <button
      type={type}
      disabled={disabled || isLoading}
      // Communicates the pending state to screen readers, not just visually.
      aria-busy={isLoading || undefined}
      className={cn(
        'inline-flex items-center justify-center rounded-lg font-medium',
        'transition-colors duration-150 cursor-pointer',
        'disabled:cursor-not-allowed disabled:opacity-60',
        VARIANTS[variant],
        SIZES[size],
        fullWidth && 'w-full',
        className,
      )}
      {...props}
    >
      {isLoading && <Spinner size="sm" />}
      {children}
    </button>
  );
}

export default Button;
