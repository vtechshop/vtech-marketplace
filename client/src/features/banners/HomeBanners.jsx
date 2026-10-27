import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Skeleton } from '@/components/ui/Skeleton';
import { useStorefrontBanners } from './useBanners';

/**
 * ==========================================================================
 *  THE HOME BANNERS — the administrator's artwork, first thing on Home
 * ==========================================================================
 *
 * The image IS the banner: shown whole at its own proportions (never stretched,
 * never cropped to a frame), at the full width of the page's content. A banner
 * that links a product opens that product's page; one that does not is a
 * picture, not a link.
 *
 * Several banners are a carousel a person drives — previous/next, the arrow
 * keys, the dots, or a swipe on a touch screen. Nothing advances on its own.
 *
 * No banners, or none could be loaded: nothing is drawn. The banners are the
 * storefront's promotion, not its content; Home is complete without them, and
 * its own sections report their own errors.
 */

const MAX_HEIGHT = '28rem';

function Slide({ banner, index, total, frameRef, productPath }) {
  const ratio = banner.width && banner.height ? `${banner.width} / ${banner.height}` : '3 / 1';
  const image = (
    <img
      src={banner.imageUrl}
      alt={banner.altText}
      // The first banner is what the page opens on; the rest can wait.
      loading={index === 0 ? 'eager' : 'lazy'}
      decoding="async"
      className="size-full object-contain"
      draggable={false}
    />
  );

  return (
    <div
      role="group"
      aria-roledescription="slide"
      aria-label={`${index + 1} of ${total}`}
      className="w-full shrink-0 snap-center"
      data-testid="home-banner"
      data-banner-id={banner.id}
    >
      <div
        ref={frameRef}
        className="mx-auto flex w-full items-center justify-center overflow-hidden rounded-2xl bg-surface-muted"
        style={{ aspectRatio: ratio, maxHeight: MAX_HEIGHT }}
        data-testid="home-banner-frame"
      >
        {banner.productId ? (
          <Link
            to={productPath(banner.productId)}
            className="block size-full focus-visible:outline-offset-[-4px]"
            data-testid="home-banner-link"
          >
            {image}
          </Link>
        ) : (
          image
        )}
      </div>
    </div>
  );
}

/**
 * `channel`: B2C (the retail Home, the default) or B2B (the Wholesale Home).
 * Each Home shows its own list; a wholesale banner's product opens the
 * wholesale product page.
 */
export function HomeBanners({ channel = 'B2C' }) {
  const { data: banners, isPending, isError } = useStorefrontBanners(channel);
  const productPath = (id) => (channel === 'B2B' ? `/b2b/products/${id}` : `/products/${id}`);
  const track = useRef(null);
  const [current, setCurrent] = useState(0);

  const count = banners?.length ?? 0;
  // A shorter list (the administrator removed one) never leaves the dots past the end.
  const index = Math.min(current, Math.max(count - 1, 0));

  /**
   * THE HEIGHT FOLLOWS THE BANNER ON SCREEN.
   *
   * Banners keep their own shapes (3:1 next to 2:1), and a row of slides is as
   * tall as its tallest — which left empty space under a shorter banner, before
   * the dots. Each slide's frame already has its banner's shape (the stored
   * width/height, capped by MAX_HEIGHT), so its height is known before the
   * image loads; the track takes the height of the frame on screen.
   *
   * Measured before paint (no jump on first render) and again whenever a frame
   * changes size (the page width changes). The observer is disconnected when
   * the banners change or the carousel goes away.
   */
  const frames = useRef([]);
  const [heights, setHeights] = useState([]);
  useLayoutEffect(() => {
    if (count === 0) return undefined;
    const measure = () => {
      const next = frames.current.slice(0, count).map((frame) => (frame ? frame.getBoundingClientRect().height : 0));
      setHeights((previous) =>
        previous.length === next.length && previous.every((height, at) => Math.abs(height - next[at]) < 0.5) ? previous : next,
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    frames.current.slice(0, count).forEach((frame) => frame && observer.observe(frame));
    return () => observer.disconnect();
  }, [count, banners]);
  const activeHeight = heights[index] > 0 ? heights[index] : null;

  // The banner a person last asked for (see `onScroll`), and the timer that lets it go.
  const target = useRef(null);
  const settle = useRef(null);

  const go = useCallback((index) => {
    const el = track.current;
    if (!el) return;
    // The banner asked for is the current one from now on — before the scroll gets there.
    target.current = index;
    setCurrent(index);
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({ left: index * el.clientWidth, behavior: reduce ? 'auto' : 'smooth' });
  }, []);

  /**
   * WHERE THE CAROUSEL IS, WHILE A SMOOTH SCROLL IS STILL TRAVELLING.
   *
   * `go` scrolls smoothly, and the scroll reports every position on the way.
   * Read as "the banner on screen", a position between two banners rounds back
   * to the one being left — so an arrow key pressed before the scroll arrived
   * counted from the old banner and a step was lost.
   *
   * So a requested banner (`target`) stands until the scroll reaches it; the
   * positions on the way do not overwrite it. It is let go when the scroll
   * arrives, when scrolling goes quiet anywhere else, or the moment the user
   * takes over (a swipe, the wheel, a touch) — from then on the scroll position
   * moves the dots exactly as before.
   */
  const release = useCallback(() => {
    target.current = null;
    clearTimeout(settle.current);
  }, []);
  useEffect(() => () => clearTimeout(settle.current), []);

  // Swiping or scrolling the track moves the dots with it.
  const onScroll = () => {
    const el = track.current;
    if (!el || el.clientWidth === 0) return;
    const position = el.scrollLeft / el.clientWidth;
    if (target.current !== null) {
      if (Math.abs(position - target.current) < 0.02) {
        release();
        setCurrent(Math.round(position));
        return;
      }
      // Still on the way: keep the requested banner, but never wait on a scroll that stopped short.
      clearTimeout(settle.current);
      settle.current = setTimeout(() => {
        target.current = null;
        const now = track.current;
        if (now && now.clientWidth > 0) setCurrent(Math.round(now.scrollLeft / now.clientWidth));
      }, 200);
      return;
    }
    setCurrent(Math.round(position));
  };

  if (isPending) {
    return <Skeleton className="aspect-[3/1] max-h-[28rem] w-full rounded-2xl" />;
  }
  if (isError || count === 0) return null;

  const onKeyDown = (event) => {
    // From the banner last asked for, even if the scroll to it has not finished.
    const from = target.current ?? index;
    if (event.key === 'ArrowRight' && from < count - 1) {
      event.preventDefault();
      go(from + 1);
    } else if (event.key === 'ArrowLeft' && from > 0) {
      event.preventDefault();
      go(from - 1);
    }
  };

  const several = count > 1;

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Featured on the storefront"
      className="relative flex flex-col gap-3"
      data-testid="home-banners"
    >
      {/* The banner area: the track, and the arrows centred on the banner on screen. */}
      <div className="relative">
        <div
          ref={track}
          onScroll={onScroll}
          // The user takes over: their own scrolling moves the dots, as before.
          onPointerDown={release}
          onTouchStart={release}
          onWheel={release}
          onKeyDown={several ? onKeyDown : undefined}
          tabIndex={several ? 0 : undefined}
          aria-label={several ? 'Use the left and right arrow keys to move between banners' : undefined}
          className="flex items-start snap-x snap-mandatory overflow-x-auto overflow-y-hidden overscroll-x-contain rounded-2xl transition-[height] duration-300 ease-out motion-reduce:transition-none [scrollbar-width:none] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 [&::-webkit-scrollbar]:hidden"
          style={activeHeight ? { height: `${activeHeight}px` } : undefined}
          data-testid="home-banners-track"
        >
          {banners.map((banner, slide) => (
            <Slide
              key={banner.id}
              banner={banner}
              index={slide}
              total={count}
              productPath={productPath}
              frameRef={(frame) => {
                frames.current[slide] = frame;
              }}
            />
          ))}
        </div>

        {several && (
          <>
            <button
              type="button"
              onClick={() => go(index - 1)}
              disabled={index === 0}
              aria-label="Previous banner"
              className="absolute left-3 top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-ink shadow-md ring-1 ring-black/5 transition hover:bg-white disabled:pointer-events-none disabled:opacity-0"
              data-testid="home-banners-previous"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => go(index + 1)}
              disabled={index === count - 1}
              aria-label="Next banner"
              className="absolute right-3 top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-ink shadow-md ring-1 ring-black/5 transition hover:bg-white disabled:pointer-events-none disabled:opacity-0"
              data-testid="home-banners-next"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M9 18l6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </>
        )}
      </div>

      {several && (
        <div className="flex justify-center gap-2" data-testid="home-banners-dots">
          {banners.map((banner, dot) => (
            <button
              key={banner.id}
              type="button"
              onClick={() => go(dot)}
              aria-label={`Show banner ${dot + 1} of ${count}`}
              aria-current={dot === index ? 'true' : undefined}
              className={`h-2 rounded-full transition-all ${dot === index ? 'w-6 bg-brand-600' : 'w-2 bg-border hover:bg-muted'}`}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export default HomeBanners;
