import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Skeleton, SkeletonProductGrid } from '@/components/ui/Skeleton';
import { Alert } from '@/components/ui/Alert';
import { EmptyState } from '@/components/feedback/EmptyState';
import { ProductCard } from '@/features/catalog/ProductCard';
import { ProductImage } from '@/features/catalog/ProductImage';
import { useHome, useCategoryTree, useSearchFacets } from '@/features/catalog/useCatalog';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import env from '@/config/env';
import { SponsoredSpaceArea } from '@/features/spaces/SponsoredSpaceArea';

/**
 * Storefront homepage.
 *
 * Both product sections are real queries against published products — there
 * is no placeholder row and no hardcoded merchandising. "Deals" means the
 * server found an offer price below MRP, not a curated list, because the frozen
 * Product schema has no `featured` flag and this page does not invent one.
 *
 * The category row is the catalogue's own category tree — the same query the
 * product listing makes, with the same visible-product counts — and each tile
 * opens the listing already filtered to it. The hero's picture wall is made
 * from the products this page already loaded; it is decoration, so it is not a
 * second set of links to them.
 *
 * An empty storefront says so plainly rather than rendering a hollow grid.
 */
export function Home() {
  useDocumentTitle();
  const { data, isPending, isError, error, refetch } = useHome(8);
  const { data: categoryData } = useCategoryTree(null);
  // The storefront's own brand facet: every brand with published retail
  // products, and how many. Real counts, not a curated brand wall.
  const { data: facets } = useSearchFacets({});
  const brands = [...(facets?.brands ?? [])].sort((a, b) => b.count - a.count).slice(0, 12);

  const newArrivals = data?.newArrivals ?? [];
  const deals = data?.deals ?? [];
  const isEmpty = !isPending && !isError && newArrivals.length === 0;

  const categories = (categoryData?.categories ?? []).filter(
    (category) => category.productCount == null || category.productCount > 0,
  );

  // Up to four distinct products that actually have a picture, for the hero.
  const pictured = [];
  for (const product of [...deals, ...newArrivals]) {
    const image = product.media?.find((asset) => asset.kind === 'IMAGE');
    if (image?.url && !pictured.some((entry) => entry.id === product.id)) {
      pictured.push({ id: product.id, url: image.url });
    }
    if (pictured.length === 4) break;
  }
  const showWall = pictured.length === 4;

  return (
    <div className="flex flex-col gap-14 pb-6 sm:gap-16">
      {/* `-mt-8` cancels the shell's top padding, so the hero band meets the
          navbar instead of leaving a strip above it.

          IN THE DARK THEME THE HERO IS A DIFFERENT SHAPE, NOT A DARKER BAND.
          A full-width tinted band is right on a white page; on a dark one it
          is a tall block of one colour that swallows the header above it and
          the catalogue below. So there the band goes away and the same content
          sits in a compact, rounded panel inside the page — its own surface,
          one step above the canvas. Every `dark:` class here is that, and none
          of them is read in the light theme. */}
      <section className="relative -mt-8 overflow-hidden border-b border-border-subtle bg-brand-50/70 dark:-mt-2 dark:overflow-visible dark:border-b-0 dark:bg-transparent">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full bg-accent-100/70 blur-3xl dark:hidden"
        />
        <Container className="relative">
          <div
            className={`relative grid items-center gap-10 py-12 sm:py-16 dark:gap-8 dark:overflow-hidden dark:rounded-3xl dark:border dark:border-border-subtle dark:bg-chrome dark:px-5 dark:py-6 sm:dark:px-12 sm:dark:py-11 ${showWall ? 'lg:grid-cols-[1.1fr_1fr] lg:dark:grid-cols-[minmax(0,1fr)_22.5rem] lg:dark:gap-12' : ''}`}
          >
          {/* One soft teal light in a corner of the panel. The page stays neutral. */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-24 -top-40 hidden size-96 rounded-full bg-brand-500/15 blur-3xl dark:block"
          />
          <div
            className={`relative flex flex-col gap-6 dark:gap-4 ${showWall ? 'items-start text-left' : 'mx-auto max-w-2xl items-center text-center'}`}
          >
            {/* Dark theme: a short teal rule and a small-caps label, not a chip. */}
            <p className="inline-flex items-center gap-2 rounded-full border border-brand-200 bg-surface/80 px-3 py-1 text-xs font-semibold tracking-wide text-brand-800 dark:gap-2.5 dark:rounded-none dark:border-0 dark:bg-transparent dark:p-0 dark:font-bold dark:uppercase dark:tracking-[0.1em] dark:text-brand-700">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-accent-400 dark:h-0.5 dark:w-5 dark:rounded-none dark:bg-brand-500" />
              Shop the storefront
            </p>
            <h1 className="max-w-2xl text-[2.25rem] font-semibold leading-[1.08] tracking-tight text-ink sm:text-5xl dark:max-w-xl dark:text-[1.75rem] dark:leading-[1.12] dark:tracking-[-0.02em] sm:dark:text-[2.625rem] sm:dark:leading-[1.08]">
              Find it, add it to your cart, and it&apos;s on its way
            </h1>
            <p className="max-w-xl text-base leading-relaxed text-ink-soft dark:max-w-lg dark:text-[0.9375rem]">
              Approved listings from sellers on {env.APP_NAME}, with today&apos;s deals, the newest
              arrivals and every category — and tax and delivery shown before you pay.
            </p>

            {/* Searching lives in the header alone; the hero points at the catalogue. */}
            {data?.totalPublished > 0 && (
              <Link
                to="/products"
                className="mt-1 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 dark:mt-3 dark:h-[2.875rem] dark:gap-2 dark:rounded-[0.625rem] dark:bg-brand-600 dark:px-[1.375rem] dark:text-white dark:no-underline dark:shadow-soft dark:transition-colors dark:hover:bg-brand-700 dark:hover:text-white dark:hover:no-underline dark:max-sm:w-full dark:max-sm:justify-center"
              >
                Browse all {data.totalPublished} products
                <span aria-hidden="true">→</span>
              </Link>
            )}
          </div>

          {showWall && (
            <div aria-hidden="true" className="relative hidden grid-cols-2 gap-4 lg:grid dark:gap-3">
              {pictured.map((entry, index) => (
                <span
                  key={entry.id}
                  // A product photograph keeps its white ground in either theme.
                  className={`block aspect-square overflow-hidden rounded-[1.75rem] bg-surface shadow-lift ring-1 ring-ink/5 dark:translate-y-0 dark:rounded-2xl dark:bg-white dark:shadow-none ${index % 2 === 1 ? 'translate-y-8' : ''}`}
                >
                  <ProductImage src={entry.url} alt="" />
                </span>
              ))}
            </div>
          )}
          </div>
        </Container>
      </section>

      <Container className="flex flex-col gap-14 sm:gap-16">
        {/*
          THE RESERVED SPONSORED AREA: hero above, catalogue below.

          A vendor won this exact space for this exact month at auction. It
          renders nothing at all when the month did not sell, and it never
          touches the sections beneath it — categories, deals and new arrivals
          are the ordinary catalogue and stay exactly as they were.
        */}
        <SponsoredSpaceArea placement="HOME" className="flex flex-col gap-3" />

        {categories.length > 0 && (
          <section aria-labelledby="home-categories" className="flex flex-col gap-5">
            <SectionHeading
              id="home-categories"
              title="Shop by category"
              description="Every category with something in it right now."
            />
            <ul className="scroll-row -mx-4 flex gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:grid sm:grid-cols-3 sm:overflow-visible sm:px-0 lg:grid-cols-4 xl:grid-cols-6">
              {categories.map((category, index) => (
                <li key={category.id} className="w-40 shrink-0 sm:w-auto">
                  <Link
                    to={`/products?category=${category.id}`}
                    className="group flex h-full flex-col gap-3 rounded-2xl border border-border-subtle bg-surface p-4 no-underline shadow-soft transition-[border-color,box-shadow,background-color] hover:border-brand-300 hover:no-underline hover:shadow-lift dark:h-[4.5rem] dark:flex-row dark:items-center dark:justify-between dark:rounded-[0.75rem] dark:px-[1.125rem] dark:py-0 dark:shadow-none dark:hover:border-brand-500 dark:hover:bg-surface-raised dark:hover:shadow-none"
                  >
                    <span
                      aria-hidden="true"
                      className={`grid size-11 place-items-center rounded-full font-display text-lg font-bold dark:hidden ${TILE_TONES[index % TILE_TONES.length]}`}
                    >
                      {category.name.trim().charAt(0).toUpperCase()}
                    </span>
                    <span className="flex min-w-0 flex-col dark:gap-0.5">
                      <span className="text-sm font-semibold text-ink group-hover:text-brand-800 dark:truncate">
                        {category.name}
                      </span>
                      {category.productCount != null && (
                        <span className="text-xs text-muted tabular-nums">
                          {category.productCount}{' '}
                          {category.productCount === 1 ? 'product' : 'products'}
                        </span>
                      )}
                    </span>
                    {/* Dark theme only: the tile says where it goes with a chevron. */}
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="hidden size-4 shrink-0 text-muted transition-colors group-hover:text-brand-700 dark:block"
                    >
                      <path d="m9 6 6 6-6 6" />
                    </svg>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/*
          The shape the storefront is about to take, not a spinner in an empty
          band. The grid below matches `Section`'s exactly, so when the products
          arrive they land where their placeholders already were instead of
          pushing the page around.
        */}
        {isPending && (
          <section className="flex flex-col gap-5" aria-busy="true">
            <Skeleton className="h-7 w-48" />
            <SkeletonProductGrid
              items={8}
              label="Loading the storefront…"
              className="gap-x-4 gap-y-8 lg:grid-cols-4"
            />
          </section>
        )}

        {isError && (
          <Alert tone="danger" title="Could not load the storefront">
            <p>{error.message}</p>
            <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
              Try again
            </Button>
          </Alert>
        )}

        {isEmpty && (
          <EmptyState
            title="No products published yet"
            description="Once sellers publish and admins approve their listings, they appear here."
          />
        )}

        {deals.length > 0 && (
          <Section
            eyebrow="Below usual price"
            accent
            title="Today's deals"
            description="Everything here is below its usual price."
            to="/products?sort=discount"
            products={deals}
          />
        )}

        {newArrivals.length > 0 && (
          <Section
            eyebrow="Just listed"
            title="New arrivals"
            description="The most recently published products."
            to="/products?sort=newest"
            products={newArrivals}
          />
        )}

        {brands.length > 1 && (
          <section aria-labelledby="home-brands" className="flex flex-col gap-5">
            <SectionHeading
              id="home-brands"
              title="Shop by brand"
              description="Brands with products in the storefront right now."
            />
            <ul className="flex flex-wrap gap-2">
              {brands.map((brand) => (
                <li key={brand.name}>
                  <Link
                    to={`/products?brand=${encodeURIComponent(brand.name)}`}
                    className="inline-flex items-center gap-2 rounded-full border border-border-strong bg-surface py-2 pl-4 pr-3 text-sm font-semibold text-ink no-underline transition-colors hover:border-brand-400 hover:bg-brand-50 hover:no-underline"
                  >
                    {brand.name}
                    <span className="rounded-full bg-surface-sunken px-2 text-xs font-semibold tabular-nums text-muted">
                      {brand.count}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Wholesale is one click away in the header's Retail | Wholesale switch,
            on every page — so this page does not pitch it a second time. */}
        <section aria-label="How this marketplace works" className="grid gap-4 sm:grid-cols-2">
          <Assurance
            title="Listings are reviewed"
            text="A product appears here only after the platform has approved it."
            icon={<path d="M9 12.5 11 14.5l4-5M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6z" />}
          />
          <Assurance
            title="The full price, before you pay"
            text="Tax and delivery are itemised on the product page and at checkout."
            icon={<path d="M4 7h16M4 12h16M4 17h10M17 15.5l2 2 3-3.5" />}
          />
        </section>
      </Container>
    </div>
  );
}

/** Tints for the category tiles' initials, cycled so neighbours differ. */
const TILE_TONES = [
  'bg-brand-100 text-brand-800',
  'bg-accent-100 text-accent-800',
  'bg-surface-sunken text-ink-soft',
  'bg-brand-50 text-brand-700',
];

function SectionHeading({ id, eyebrow, accent = false, title, description, action }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3 dark:border-b dark:border-border-subtle dark:pb-4">
      <div>
        {eyebrow && (
          <p
            className={`mb-1.5 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.08em] ${accent ? 'text-accent-800' : 'text-brand-700'}`}
          >
            <span
              aria-hidden="true"
              className={`size-1.5 rounded-full ${accent ? 'bg-accent-400' : 'bg-brand-500'}`}
            />
            {eyebrow}
          </p>
        )}
        <h2 id={id} className="text-2xl font-semibold tracking-tight text-ink sm:text-[1.75rem]">
          {title}
        </h2>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {action}
    </header>
  );
}

function Section({ eyebrow, accent, title, description, to, products }) {
  return (
    <section className="flex flex-col gap-5">
      <SectionHeading
        eyebrow={eyebrow}
        accent={accent}
        title={title}
        description={description}
        action={
          <Link
            to={to}
            className="inline-flex items-center gap-1 rounded-full border border-border-strong px-4 py-1.5 text-sm font-semibold text-ink no-underline transition-colors hover:border-ink/40 hover:bg-surface-muted hover:no-underline"
          >
            View all
            <span aria-hidden="true">→</span>
          </Link>
        }
      />

      <ul className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4">
        {products.map((product) => (
          <li key={product.id}>
            <ProductCard product={product} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Assurance({ title, text, icon }) {
  return (
    <div className="flex gap-4 rounded-2xl border border-border-subtle bg-surface-muted p-5">
      <span
        aria-hidden="true"
        className="grid size-10 shrink-0 place-items-center rounded-full bg-surface text-brand-700 shadow-soft"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="size-5"
        >
          {icon}
        </svg>
      </span>
      <div>
        <h3 className="text-[0.9375rem] font-semibold text-ink">{title}</h3>
        <p className="mt-1 text-sm leading-relaxed text-muted">{text}</p>
      </div>
    </div>
  );
}

export default Home;
