import { cn } from '@/lib/cn';

/**
 * The brand mark: the Khirana Mart shopfront — the farmer, the striped awning and
 * the produce — without the wordmark.
 *
 * `public/brand/logo-mark.png` is that scene cut from the full logo
 * (`public/brand/logo-full.png`) on a transparent background, so it sits on the
 * teal header and the dark footer without a tile behind it. The scene is wide
 * (about 1.6 : 1), so the mark is sized by its height and keeps its own width.
 * The mobile app uses the same picture (`mobile/assets/brand-mark.png`).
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
      width={64}
      height={40}
      decoding="async"
      draggable={false}
      // `cn` only joins, so a caller's height replaces the default instead of competing with it.
      className={cn('w-auto shrink-0 object-contain', className ?? 'h-10')}
    />
  );
}

export default BrandMark;
