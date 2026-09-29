import Spinner from './Spinner';
import { buttonClassName } from './buttonStyles';

/**
 * The one button in the app. Its variants and sizes live in `buttonStyles.js`,
 * shared with the links that have to look like one.
 */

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
      className={buttonClassName({ variant, size, fullWidth, className })}
      {...props}
    >
      {isLoading && <Spinner size="sm" />}
      {children}
    </button>
  );
}

export default Button;
