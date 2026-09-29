import { cn } from '@/lib/cn';

/**
 * The button's classes, in a module of their own so `Button` and anything that
 * must look like one (a link that navigates) share a single definition.
 *
 * Variants are a closed set rather than a `className` free-for-all, so the
 * hundred buttons the marketplace will grow into stay visually consistent and
 * a design change happens in one file.
 */

const VARIANTS = {
  primary:
    'bg-brand-600 text-white shadow-soft hover:bg-brand-700 active:bg-brand-800 disabled:hover:bg-brand-600',
  secondary:
    'bg-surface text-ink border border-border-strong hover:border-ink/35 hover:bg-surface-muted disabled:hover:border-border-strong disabled:hover:bg-surface',
  ghost: 'bg-transparent text-ink hover:bg-ink/5 disabled:hover:bg-transparent',
  danger: 'bg-danger text-white shadow-soft hover:bg-danger/90',
};

const SIZES = {
  sm: 'h-9 px-4 text-sm gap-1.5',
  md: 'h-11 px-5 text-sm gap-2',
  lg: 'h-12 px-7 text-[0.9375rem] gap-2',
};

/**
 * The button's look, for an element that is not a `<button>`.
 *
 * A link that navigates should BE a link. Wrapping `<Button>` in `<Link>` puts
 * one interactive element inside another, which assistive technology reads as
 * two controls; styling the link itself keeps one, looking the same.
 */
export function buttonClassName({ variant = 'primary', size = 'md', fullWidth = false, className } = {}) {
  return cn(
    'inline-flex items-center justify-center rounded-full font-semibold leading-tight text-center',
    'transition-[background-color,border-color,color,box-shadow] duration-150 cursor-pointer',
    'disabled:cursor-not-allowed disabled:opacity-60',
    VARIANTS[variant],
    SIZES[size],
    fullWidth && 'w-full',
    className,
  );
}
