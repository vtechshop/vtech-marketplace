import { useCallback, useRef, useState } from 'react';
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

function Slide({ banner, index, total }) {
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
        className="mx-auto flex w-full items-center justify-center overflow-hidden rounded-2xl bg-surface-muted"
        style={{ aspectRatio: ratio, maxHeight: MAX_HEIGHT }}
      >
        {banner.productId ? (
          <Link
            to={`/products/${banner.productId}`}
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

export function HomeBanners() {
  const { data: banners, isPending, isError } = useStorefrontBanners();
  const track = useRef(null);
  const [current, setCurrent] = useState(0);

  const count = banners?.length ?? 0;
  // A shorter list (the administrator removed one) never leaves the dots past the end.
  const index = Math.min(current, Math.max(count - 1, 0));

  const go = useCallback((index) => {
    const el = track.current;
    if (!el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({ left: index * el.clientWidth, behavior: reduce ? 'auto' : 'smooth' });
    setCurrent(index);
  }, []);

  // Swiping or scrolling the track moves the dots with it.
  const onScroll = () => {
    const el = track.current;
    if (!el || el.clientWidth === 0) return;
    setCurrent(Math.round(el.scrollLeft / el.clientWidth));
  };

  if (isPending) {
    return <Skeleton className="aspect-[3/1] max-h-[28rem] w-full rounded-2xl" />;
  }
  if (isError || count === 0) return null;

  const onKeyDown = (event) => {
    if (event.key === 'ArrowRight' && index < count - 1) {
      event.preventDefault();
      go(index + 1);
    } else if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      go(index - 1);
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
      <div
        ref={track}
        onScroll={onScroll}
        onKeyDown={several ? onKeyDown : undefined}
        tabIndex={several ? 0 : undefined}
        aria-label={several ? 'Use the left and right arrow keys to move between banners' : undefined}
        className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-2xl [scrollbar-width:none] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 [&::-webkit-scrollbar]:hidden"
        data-testid="home-banners-track"
      >
        {banners.map((banner, index) => (
          <Slide key={banner.id} banner={banner} index={index} total={count} />
        ))}
      </div>

      {several && (
        <>
          <button
            type="button"
            onClick={() => go(index - 1)}
            disabled={index === 0}
            aria-label="Previous banner"
            className="absolute left-3 top-[calc(50%-1.25rem)] grid size-10 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-ink shadow-md ring-1 ring-black/5 transition hover:bg-white disabled:pointer-events-none disabled:opacity-0"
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
            className="absolute right-3 top-[calc(50%-1.25rem)] grid size-10 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-ink shadow-md ring-1 ring-black/5 transition hover:bg-white disabled:pointer-events-none disabled:opacity-0"
            data-testid="home-banners-next"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 18l6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>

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
        </>
      )}
    </section>
  );
}

export default HomeBanners;
