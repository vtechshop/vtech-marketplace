import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Skeleton } from '@/components/ui/Skeleton';
import { sizedImageProps } from '@/lib/imageSize';
import { useStorefrontBanners } from './useBanners';

/**
 * ==========================================================================
 *  THE HOME BANNERS — the administrator's artwork, first thing on Home
 * ==========================================================================
 *
 * The image IS the banner: shown whole at its own proportions (never stretched,
 * never cropped to a frame), edge to edge across the page — the Home places it
 * outside the page's content column, so no page margin sits beside it. A banner
 * that links a product opens that product's page; one that does not is a
 * picture, not a link.
 *
 * Several banners are a carousel, like a shop's home carousel: it moves on by
 * itself every AUTO_ADVANCE_MS, looping back to the first, for as long as it is
 * on screen. A person can drive it — previous/next, the arrow keys, the dots,
 * or a swipe on a touch screen — and any of those starts the interval again
 * from the banner they chose. It holds still only while it is being pressed or
 * touched, or while its track has keyboard focus (someone stepping through it
 * with the arrow keys); never for someone who prefers reduced motion. One
 * banner never moves. The phone's `HomeBanners` follows the same rules.
 *
 * No banners, or none could be loaded: nothing is drawn. The banners are the
 * storefront's promotion, not its content; Home is complete without them, and
 * its own sections report their own errors.
 */

/**
 * No banner is drawn taller than it is wide, however the artwork is shaped
 * (the app's rule too): a portrait image is shown whole inside a square frame.
 * Wide artwork — what banners are — always fills the full width at its own
 * proportions; there is no height cap to pillarbox it on a wide screen.
 */
const TALLEST = 1;

/** How long each banner stays before the carousel moves on by itself. */
export const AUTO_ADVANCE_MS = 5000;

function Slide({ banner, index, total, frameRef, productPath }) {
  const ratio = banner.width && banner.height ? Math.max(banner.width / banner.height, 1 / TALLEST) : 3;
  // Asked for at the page's width (`lib/imageSize`); the original if that copy fails.
  const [sizedFailed, setSizedFailed] = useState(false);
  const image = (
    <img
      {...sizedImageProps(banner.imageUrl, { sizes: '100vw', failed: sizedFailed, fallbackWidth: 1280 })}
      alt={banner.altText}
      // The first banner is what the page opens on; the rest can wait.
      loading={index === 0 ? 'eager' : 'lazy'}
      decoding="async"
      className="size-full object-contain"
      draggable={false}
      onError={() => setSizedFailed(true)}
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
        className="flex w-full items-center justify-center overflow-hidden bg-surface-muted"
        style={{ aspectRatio: ratio }}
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
   * width/height, never taller than wide), so its height is known before the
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
    // Already there: no scroll will report arriving, so there is nothing to wait for.
    const there = Math.abs(el.scrollLeft - index * el.clientWidth) < 1;
    target.current = there ? null : index;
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

  /**
   * AUTO-ROTATION.
   *
   * One timer at a time, for the banner on screen: when it fires the carousel
   * moves to the next banner (the first after the last). Because the timer is
   * keyed to the current banner and to every manual move (`restarts`), a
   * person's arrow, dot, key or swipe always leaves a full interval before the
   * next automatic step. Cleared whenever anything below changes, and on unmount.
   */
  const [pressing, setPressing] = useState(false);
  const [focused, setFocused] = useState(false);
  const [restarts, setRestarts] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(
    () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches),
  );
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!query?.addEventListener) return undefined;
    const change = () => setReducedMotion(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);

  const rotates = count > 1 && !reducedMotion;
  useEffect(() => {
    if (!rotates || pressing || focused) return undefined;
    const timer = setTimeout(() => {
      const from = target.current ?? index;
      go(from >= count - 1 ? 0 : from + 1);
    }, AUTO_ADVANCE_MS);
    return () => clearTimeout(timer);
  }, [rotates, pressing, focused, index, count, go, restarts]);

  /** A person moved it: there, and the next automatic step waits a full interval. */
  const navigate = useCallback(
    (to) => {
      setRestarts((n) => n + 1);
      go(to);
    },
    [go],
  );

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
    return <Skeleton className="aspect-[3/1] w-full" />;
  }
  if (isError || count === 0) return null;

  const onKeyDown = (event) => {
    // From the banner last asked for, even if the scroll to it has not finished.
    const from = target.current ?? index;
    if (event.key === 'ArrowRight' && from < count - 1) {
      event.preventDefault();
      navigate(from + 1);
    } else if (event.key === 'ArrowLeft' && from > 0) {
      event.preventDefault();
      navigate(from - 1);
    }
  };

  const several = count > 1;

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Featured on the storefront"
      className="relative flex flex-col gap-3"
      onPointerLeave={() => setPressing(false)}
      data-testid="home-banners"
    >
      {/* The banner area: the track, and the arrows centred on the banner on screen. */}
      <div className="relative">
        <div
          ref={track}
          onScroll={onScroll}
          // The user takes over: their own scrolling moves the dots, as before.
          onPointerDown={() => {
            release();
            setPressing(true);
          }}
          onPointerUp={() => setPressing(false)}
          onPointerCancel={() => setPressing(false)}
          onTouchStart={() => {
            release();
            setPressing(true);
          }}
          onTouchEnd={() => setPressing(false)}
          onTouchCancel={() => setPressing(false)}
          onWheel={release}
          onFocus={(event) => event.target === event.currentTarget && setFocused(true)}
          onBlur={(event) => event.target === event.currentTarget && setFocused(false)}
          onKeyDown={several ? onKeyDown : undefined}
          tabIndex={several ? 0 : undefined}
          aria-label={several ? 'Use the left and right arrow keys to move between banners' : undefined}
          className="flex items-start snap-x snap-mandatory overflow-x-auto overflow-y-hidden overscroll-x-contain transition-[height] duration-300 ease-out motion-reduce:transition-none [scrollbar-width:none] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600 [&::-webkit-scrollbar]:hidden"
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
              onClick={() => navigate(index - 1)}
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
              onClick={() => navigate(index + 1)}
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
              onClick={() => navigate(dot)}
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
