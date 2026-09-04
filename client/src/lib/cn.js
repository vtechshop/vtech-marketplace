/**
 * Joins class names, dropping falsy values.
 *
 *   cn('btn', isActive && 'btn-active', className)
 *
 * A tiny local helper rather than the clsx dependency — this is all we use.
 */
export function cn(...classes) {
  return classes.filter(Boolean).join(' ');
}

export default cn;
