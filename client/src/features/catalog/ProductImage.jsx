import { useState } from 'react';
import { cn } from '@/lib/cn';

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
 */
export function ProductImage({
  src,
  alt = '',
  loading = 'lazy',
  className,
  label = 'No image',
  compact = false,
  fit = 'cover',
}) {
  const [failedSrc, setFailedSrc] = useState(null);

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

  return (
    <img
      src={src}
      alt={alt}
      loading={loading}
      decoding="async"
      onError={() => setFailedSrc(src)}
      className={cn('size-full', fit === 'contain' ? 'object-contain' : 'object-cover', className)}
    />
  );
}

export default ProductImage;
