import { useState } from 'react';
import { cn } from '@/lib/cn';
import { sizedImageProps } from '@/lib/imageSize';

/**
 * How wide the picture is drawn, for the browser to choose a size from
 * (`srcset`). A catalogue card is half the screen on a phone and a fifth of it
 * on a wide desktop; a `compact` thumbnail is under 100 pixels. A caller that
 * draws it larger (a product page, a quick view) passes its own `sizes`.
 */
const CARD_SIZES = '(min-width: 1280px) 20vw, (min-width: 768px) 33vw, 50vw';
const THUMBNAIL_SIZES = '96px';

/**
 * A product image that fails quietly.
 *
 * A bare `<img>` has two bad outcomes the storefront was showing: a URL that
 * never resolves renders the browser's broken-image icon, and the `alt` text is
 * then painted across the card — seller-entered text displayed as if it were
 * content, on top of the discount badge. So the image is rendered only while it
 * has a URL that has not failed; otherwise this renders the same tile as a
 * product with no media at all.
 *
 * It fills its container, so the caller's box keeps its aspect ratio whether the
 * image loads, is slow, fails or never had a URL — nothing shifts. A failure is
 * remembered per URL, so a gallery switching to another image tries that one
 * afresh.
 *
 * The fallback is a `span`, so it is valid inside the links and spans that frame
 * product images. `compact` drops the label for thumbnails too small for text.
 *
 * `fit="contain"` shows the whole photograph inside the box instead of filling
 * it — for catalogue tiles, where cropping cuts the top off a machine shot on a
 * white background. The default stays `cover`, as every other caller expects.
 *
 * SIZED. A Cloudinary picture is asked for at the size it is drawn, not as the
 * seller uploaded it (`lib/imageSize`). If the sized copy cannot be loaded, the
 * original URL is tried; only when that fails too does the tile above show.
 */
export function ProductImage({
  src,
  alt = '',
  loading = 'lazy',
  className,
  label = 'No image',
  compact = false,
  fit = 'cover',
  sizes,
}) {
  const [failedSrc, setFailedSrc] = useState(null);
  const [sizedFailedSrc, setSizedFailedSrc] = useState(null);

  if (!src || failedSrc === src) {
    return (
      <span className="flex size-full flex-col items-center justify-center gap-1.5 bg-surface-muted text-muted">
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={compact ? 'size-5' : 'size-8'}
        >
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <circle cx="8.5" cy="9.5" r="1.5" />
          <path d="m21 16-5.5-5.5L7 19" />
        </svg>
        {!compact && <span className="text-xs">{label}</span>}
      </span>
    );
  }

  const picture = sizedImageProps(src, {
    sizes: sizes ?? (compact ? THUMBNAIL_SIZES : CARD_SIZES),
    failed: sizedFailedSrc === src,
  });

  return (
    <img
      {...picture}
      alt={alt}
      loading={loading}
      decoding="async"
      // The sized copy first; then the original; then the tile.
      onError={() => (picture.srcSet ? setSizedFailedSrc(src) : setFailedSrc(src))}
      className={cn('size-full', fit === 'contain' ? 'object-contain' : 'object-cover', className)}
    />
  );
}

export default ProductImage;
