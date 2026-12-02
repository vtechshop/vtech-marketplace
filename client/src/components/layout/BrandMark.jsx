import { cn } from '@/lib/cn';

/**
 * The brand mark: the AgriMarket delivery mascot with his trolley.
 *
 * `public/brand/logo-mark.png` is the mascot cut from the full logo
 * (`public/brand/logo-full.png`) on a transparent background, so it sits on the
 * teal header and the dark footer without a tile behind it. The mobile app uses
 * the same picture (`mobile/assets/brand-mark.png`).
 *
 * Always decorative — wherever it appears, the platform's name is beside it
 * as text, and that text is what a screen reader hears.
 */
export function BrandMark({ className }) {
  return (
    <img
      src="/brand/logo-mark.png"
      alt=""
      aria-hidden="true"
      width={40}
      height={40}
      decoding="async"
      draggable={false}
      className={cn('size-10 shrink-0 object-contain', className)}
    />
  );
}

export default BrandMark;
