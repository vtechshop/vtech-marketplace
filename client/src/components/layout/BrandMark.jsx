import { cn } from '@/lib/cn';

/**
 * The brand mark: a "V" on a teal tile, with a marigold spark.
 *
 * Always decorative — wherever it appears, the platform's name is beside it
 * as text, and that text is what a screen reader hears.
 */
export function BrandMark({ className }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={cn('size-8 shrink-0', className)}>
      <rect width="32" height="32" rx="9" className="fill-brand-600" />
      <path
        d="M9.5 10.5 16 22.5l6.5-12"
        fill="none"
        stroke="#fff"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="24.6" cy="8" r="2.5" className="fill-accent-400" />
    </svg>
  );
}

export default BrandMark;
