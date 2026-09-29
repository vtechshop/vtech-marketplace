import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { cn } from '@/lib/cn';
import { ProductImage } from './ProductImage';

/**
 * How much the zoom magnifies the product image. One number, so it can be
 * tuned in one place.
 */
export const ZOOM = 2.5;

/** Hover zoom needs a real hover: a mouse or trackpad, not a finger. */
const FINE_POINTER = '(hover: hover) and (pointer: fine)';
/** Room kept between the image and the zoom panel, and from the window's edge. */
const PANEL_GAP = 24;
const EDGE = 16;
/** Narrower than this beside the image, the zoom happens inside the frame instead. */
const MIN_PANEL = 240;

const subscribe = (callback) => {
  const query = window.matchMedia(FINE_POINTER);
  query.addEventListener('change', callback);
  return () => query.removeEventListener('change', callback);
};
const useFinePointer = () =>
  useSyncExternalStore(subscribe, () => window.matchMedia(FINE_POINTER).matches, () => false);

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

/**
 * The product page's main image, with hover zoom.
 *
 * WHAT IS MAGNIFIED IS WHAT IS UNDER THE CURSOR. The picture is drawn with
 * `object-fit: contain`, so it rarely fills its frame: a landscape shot leaves
 * bands above and below, a portrait one at the sides. The cursor is therefore
 * measured against the rectangle the image is ACTUALLY drawn in — worked out
 * from its natural size and the frame — never against the frame. Over the
 * bands there is nothing to magnify, and the zoom rests.
 *
 * The lens is exactly the region the panel shows: panel size ÷ ZOOM, kept
 * inside the drawn image. The panel shows the same file at ZOOM times the
 * drawn size, shifted so that region fills it. Same URL as the main image, so
 * the browser draws it from the one download.
 *
 * PLACEMENT. To the right of the image, square, as tall as the frame, while
 * the cursor is on the image and only then — it covers the column beside it
 * during the hover, never after. Where there is no room beside the image (the
 * single-column layout), the frame itself shows the magnified view instead.
 *
 * COST. Moving the cursor never renders React: positions are written straight
 * to the lens and panel as transforms, at most once per animation frame. React
 * only hears about entering and leaving.
 *
 * TOUCH. No hover exists, so no zoom: a tap opens the full-screen viewer, as
 * the expand button does everywhere.
 */
export function ProductImageZoom({ src, alt, onOpen, label = 'No image available' }) {
  const finePointer = useFinePointer();
  // Remembered per URL, so a different picture gets its own chance to load.
  const [failedSrc, setFailedSrc] = useState(null);
  const failed = failedSrc === src;

  const frameRef = useRef(null);
  const imgRef = useRef(null);
  const lensRef = useRef(null);
  // Two places the magnified view can appear; the one in use is picked per hover.
  const sidePanelRef = useRef(null);
  const sideImgRef = useRef(null);
  const insidePanelRef = useRef(null);
  const insideImgRef = useRef(null);
  const frame = useRef(0);
  const geometry = useRef(null);

  const zoomable = finePointer && Boolean(src) && !failed;

  /**
   * A new picture (another thumbnail) starts a clean zoom: nothing laid out
   * and no measurements from the old one. Reset here rather than by
   * remounting, so the expand button that opened the viewer is still the same
   * element when focus comes back to it.
   */
  useEffect(() => {
    cancelAnimationFrame(frame.current);
    geometry.current = null;
    for (const el of [lensRef.current, sidePanelRef.current, insidePanelRef.current]) {
      if (el) {
        el.style.display = 'none';
        el.style.visibility = 'hidden';
      }
    }
  }, [src]);

  /** Where the image is drawn inside the frame, and how big the panel may be. */
  const measure = () => {
    const img = imgRef.current;
    const box = frameRef.current;
    if (!img || !box || !img.naturalWidth) return null;
    const area = img.getBoundingClientRect();
    const frameRect = box.getBoundingClientRect();
    const scale = Math.min(area.width / img.naturalWidth, area.height / img.naturalHeight);
    const width = img.naturalWidth * scale;
    const height = img.naturalHeight * scale;
    const room = window.innerWidth - frameRect.right - PANEL_GAP - EDGE;
    const side = room >= MIN_PANEL;
    return {
      side,
      // The drawn image, in the frame's own coordinates.
      left: area.left - frameRect.left + (area.width - width) / 2,
      top: area.top - frameRect.top + (area.height - height) / 2,
      width,
      height,
      panel: side ? Math.min(frameRect.height, room) : frameRect.width,
      frameLeft: frameRect.left,
      frameTop: frameRect.top,
    };
  };

  /** The panel and its magnified copy for this hover. */
  const target = (g) =>
    g.side ? [sidePanelRef.current, sideImgRef.current] : [insidePanelRef.current, insideImgRef.current];

  const hide = () => {
    for (const el of [lensRef.current, sidePanelRef.current, insidePanelRef.current]) {
      if (el) el.style.visibility = 'hidden';
    }
  };

  const track = (clientX, clientY) => {
    const g = geometry.current;
    if (!g) return;
    const lens = lensRef.current;
    const [panel, zoomed] = target(g);
    if (!panel || !zoomed) return;

    // Cursor, relative to the drawn image — normalised 0..1 on each axis.
    const x = (clientX - g.frameLeft - g.left) / g.width;
    const y = (clientY - g.frameTop - g.top) / g.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) {
      hide();
      return;
    }

    const bigWidth = g.width * ZOOM;
    const bigHeight = g.height * ZOOM;
    // The lens covers what the panel can show, never more than the image.
    const lensWidth = Math.min(g.panel / ZOOM, g.width);
    const lensHeight = Math.min(g.panel / ZOOM, g.height);
    const lensLeft = clamp(x * g.width - lensWidth / 2, 0, g.width - lensWidth);
    const lensTop = clamp(y * g.height - lensHeight / 2, 0, g.height - lensHeight);

    // Where the magnified copy sits in the panel. When the magnified image is
    // smaller than the panel on an axis, it is centred there instead.
    const shiftX = bigWidth <= g.panel ? (g.panel - bigWidth) / 2 : -lensLeft * ZOOM;
    const shiftY = bigHeight <= g.panel ? (g.panel - bigHeight) / 2 : -lensTop * ZOOM;
    zoomed.style.transform = `translate3d(${shiftX}px, ${shiftY}px, 0)`;
    panel.style.visibility = 'visible';

    if (lens && g.side) {
      lens.style.width = `${lensWidth}px`;
      lens.style.height = `${lensHeight}px`;
      lens.style.transform = `translate3d(${g.left + lensLeft}px, ${g.top + lensTop}px, 0)`;
      lens.style.visibility = 'visible';
    }
  };

  const onPointerEnter = (event) => {
    if (!zoomable || event.pointerType !== 'mouse') return;
    const g = measure();
    if (!g) return;
    geometry.current = g;
    const [panel, zoomed] = target(g);
    if (!panel || !zoomed) return;
    zoomed.style.width = `${g.width * ZOOM}px`;
    zoomed.style.height = `${g.height * ZOOM}px`;
    if (g.side) {
      panel.style.width = `${g.panel}px`;
      panel.style.height = `${g.panel}px`;
    }
    // Laid out only while hovering, so a closed panel can never widen the page.
    panel.style.display = 'block';
    if (g.side && lensRef.current) lensRef.current.style.display = 'block';
    track(event.clientX, event.clientY);
  };

  const onPointerMove = (event) => {
    if (!geometry.current || event.pointerType !== 'mouse') return;
    const { clientX, clientY } = event;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => track(clientX, clientY));
  };

  const onPointerLeave = () => {
    cancelAnimationFrame(frame.current);
    geometry.current = null;
    hide();
    for (const el of [lensRef.current, sidePanelRef.current, insidePanelRef.current]) {
      if (el) el.style.display = 'none';
    }
  };

  if (!src || failed) {
    return (
      <div className="aspect-square overflow-hidden rounded-[1.5rem] bg-surface-sunken ring-1 ring-ink/5">
        <ProductImage src={null} label={label} />
      </div>
    );
  }

  return (
    <div className="relative">
      <div
        ref={frameRef}
        onPointerEnter={onPointerEnter}
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        onClick={onOpen}
        className={cn(
          'relative aspect-square overflow-hidden rounded-[1.5rem] bg-white ring-1 ring-ink/5',
          zoomable ? 'cursor-zoom-in' : 'cursor-pointer',
        )}
      >
        <div className="absolute inset-4 sm:inset-6">
          <img
            ref={imgRef}
            src={src}
            alt={alt}
            loading="eager"
            decoding="async"
            draggable={false}
            onError={() => setFailedSrc(src)}
            className="size-full select-none object-contain"
          />
        </div>

        {zoomable && (
          <>
            {/* The lens: the region the panel is showing, drawn over the picture. */}
            <span
              ref={lensRef}
              aria-hidden="true"
              data-zoom="lens"
              style={{ display: 'none', visibility: 'hidden' }}
              className="pointer-events-none absolute left-0 top-0 rounded-md border border-brand-600/50 bg-brand-600/10 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.6)]"
            />
            {/* In-frame zoom, where there is no room beside the image. */}
            <div
              ref={insidePanelRef}
              aria-hidden="true"
              data-zoom="inside"
              style={{ display: 'none', visibility: 'hidden' }}
              className="pointer-events-none absolute inset-0 overflow-hidden bg-white"
            >
              <img ref={insideImgRef} src={src} alt="" className="absolute left-0 top-0 max-w-none select-none" draggable={false} />
            </div>
          </>
        )}
      </div>

      {zoomable && (
        <div
          ref={sidePanelRef}
          aria-hidden="true"
          data-zoom="panel"
          style={{ display: 'none', visibility: 'hidden', left: `calc(100% + ${PANEL_GAP}px)` }}
          className="pointer-events-none absolute top-0 z-30 overflow-hidden rounded-[1.25rem] border border-border-subtle bg-white shadow-lift"
        >
          <img ref={sideImgRef} src={src} alt="" className="absolute left-0 top-0 max-w-none select-none" draggable={false} />
        </div>
      )}

      <button
        type="button"
        onClick={onOpen}
        aria-label="View image full screen"
        className="absolute right-3 top-3 z-10 grid size-10 cursor-pointer place-items-center rounded-full border border-border-subtle bg-surface/95 text-ink-soft shadow-soft transition-colors hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className="size-[1.125rem]">
          <path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5" />
        </svg>
      </button>
    </div>
  );
}

export default ProductImageZoom;
