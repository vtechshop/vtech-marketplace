import { useEffect, useId, useRef, useState } from 'react';
import { useDialog } from '@/hooks/useDialog';
import { ProductImage } from './ProductImage';

/**
 * The product's pictures, full screen.
 *
 * The way to look closely on a touch screen, where there is no hover to zoom
 * with — and, through the expand button, anywhere. Every image is shown whole
 * (`contain`) on white. With more than one, the buttons and the arrow keys step
 * through them; the thumbnail that is current on the page is where it opens,
 * and the page follows along when it closes.
 *
 * Pinching is left to the browser: the picture is a plain image and the
 * overlay does not block the gesture.
 */
export function ImageViewer({ images, index, name, onChange, onClose }) {
  const panelRef = useRef(null);
  const titleId = useId();
  const [current, setCurrent] = useState(index);
  useDialog(panelRef, onClose);

  const count = images.length;
  const go = (step) => setCurrent((value) => (value + step + count) % count);

  useEffect(() => onChange?.(current), [current, onChange]);

  useEffect(() => {
    if (count < 2) return undefined;
    const onKey = (event) => {
      if (event.key === 'ArrowRight') go(1);
      if (event.key === 'ArrowLeft') go(-1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // `go` only closes over `count`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);

  const image = images[current];

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-[60] flex flex-col bg-white focus:outline-none"
    >
      <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-3 sm:px-6">
        <p id={titleId} className="min-w-0 truncate text-sm font-semibold text-ink">
          {name}
          {count > 1 && (
            <span className="ml-2 font-normal text-muted tabular-nums">
              {current + 1} / {count}
            </span>
          )}
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close full-screen view"
          className="grid size-10 shrink-0 cursor-pointer place-items-center rounded-full text-ink-soft transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-brand-600"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="size-5">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>

      <div className="relative min-h-0 flex-1 p-4 sm:p-10">
        <ProductImage src={image?.url} alt={image?.alt || name} fit="contain" loading="eager" sizes="100vw" />

        {count > 1 && (
          <>
            <ViewerStep label="Previous image" onClick={() => go(-1)} className="left-3 sm:left-6" path="m15 18-6-6 6-6" />
            <ViewerStep label="Next image" onClick={() => go(1)} className="right-3 sm:right-6" path="m9 18 6-6-6-6" />
          </>
        )}
      </div>
    </div>
  );
}

function ViewerStep({ label, onClick, className, path }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={`absolute top-1/2 grid size-11 -translate-y-1/2 cursor-pointer place-items-center rounded-full border border-border-subtle bg-surface/95 text-ink shadow-soft transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-brand-600 ${className}`}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-5">
        <path d={path} />
      </svg>
    </button>
  );
}

export default ImageViewer;
