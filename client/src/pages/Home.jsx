import { Link, useNavigate } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Skeleton, SkeletonProductGrid } from '@/components/ui/Skeleton';
import { Alert } from '@/components/ui/Alert';
import { EmptyState } from '@/components/feedback/EmptyState';
import { ProductCard } from '@/features/catalog/ProductCard';
import { ProductImage } from '@/features/catalog/ProductImage';
import { SponsoredSpaceArea } from '@/features/spaces/SponsoredSpaceArea';
import { useHome, useCategoryTree, useSearchFacets } from '@/features/catalog/useCatalog';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import env from '@/config/env';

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
  const navigate = useNavigate();
  const { isAuthenticated, hasPermission } = useAuth();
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

  const handleSearch = (event) => {
    event.preventDefault();
    const term = new FormData(event.currentTarget).get('q')?.toString().trim();
    navigate(term ? `/products?q=${encodeURIComponent(term)}` : '/products');
  };

  /**
   * The trade band points where the header would: a buyer who can raise an RFQ
   * goes to the wholesale listings, a visitor to registration (which offers the
   * business account type), and an account that can do neither is shown
   * nothing — never a page that would refuse it.
   */
  const canBuyTrade = isAuthenticated && hasPermission(PERMISSIONS.B2B_QUOTE_REQUEST);
  const tradeLink = canBuyTrade
    ? { to: '/b2b/products', label: 'Browse trade listings' }
    : !isAuthenticated
      ? { to: '/register', label: 'Open a business account' }
      : null;

  return (
    <div className="flex flex-col gap-14 pb-6 sm:gap-16">
      {/* `-mt-8` cancels the shell's top padding, so the hero band meets the
          navbar instead of leaving a strip above it. */}
      <section className="relative -mt-8 overflow-hidden border-b border-border-subtle bg-brand-50/70">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full bg-accent-100/70 blur-3xl"
        />
        <Container
          className={`relative grid items-center gap-10 py-12 sm:py-16 ${showWall ? 'lg:grid-cols-[1.1fr_1fr]' : ''}`}
        >
          <div
            className={`flex flex-col gap-6 ${showWall ? 'items-start text-left' : 'mx-auto max-w-2xl items-center text-center'}`}
          >
            <p className="inline-flex items-center gap-2 rounded-full border border-brand-200 bg-surface/80 px-3 py-1 text-xs font-semibold tracking-wide text-brand-800">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-accent-400" />
              Shop the storefront
            </p>
            <h1 className="max-w-2xl text-[2.25rem] font-semibold leading-[1.08] tracking-tight text-ink sm:text-5xl">
              Find it, add it to your cart, and it&apos;s on its way
            </h1>
            <p className="max-w-xl text-base leading-relaxed text-ink-soft">
              Approved listings from sellers on {env.APP_NAME}, with today&apos;s deals, the newest
              arrivals and every category — and tax and delivery shown before you pay.
            </p>

            <form
              onSubmit={handleSearch}
              className="flex w-full max-w-xl flex-col gap-2 text-left"
              role="search"
            >
              <label htmlFor="home-search" className="text-sm font-semibold text-ink">
                Search products
              </label>
              <div className="relative">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  className="pointer-events-none absolute left-5 top-1/2 size-5 -translate-y-1/2 text-muted"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" />
                </svg>
                <input
                  id="home-search"
                  name="q"
                  type="search"
                  placeholder="Search for a product, brand or SKU"
                  className="h-14 w-full rounded-full border border-border-strong bg-surface pl-13 pr-32 text-[0.9375rem] text-ink shadow-soft placeholder:text-muted/80 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
                />
                <button
                  type="submit"
                  className="absolute right-1.5 top-1.5 inline-flex h-11 cursor-pointer items-center justify-center rounded-full bg-ink px-6 text-sm font-semibold text-white transition-colors hover:bg-brand-700"
                >
                  Search
                </button>
              </div>
            </form>

            {data?.totalPublished > 0 && (
              <Link
                to="/products"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700"
              >
                Browse all {data.totalPublished} products
                <span aria-hidden="true">→</span>
              </Link>
            )}
          </div>

          {showWall && (
            <div aria-hidden="true" className="hidden grid-cols-2 gap-4 lg:grid">
              {pictured.map((entry, index) => (
                <span
                  key={entry.id}
                  className={`block aspect-square overflow-hidden rounded-[1.75rem] bg-surface shadow-lift ring-1 ring-ink/5 ${index % 2 === 1 ? 'translate-y-8' : ''}`}
                >
                  <ProductImage src={entry.url} alt="" />
                </span>
              ))}
            </div>
          )}
        </Container>
      </section>

      <Container className="flex flex-col gap-14 sm:gap-16">
        {/*
          THE RESERVED SPONSORED AREA — re-applied over Person 1's redesign.

          A vendor won this exact space for this exact month at auction, and this
          is where what they paid for is shown; without it the whole placement
          system sells something that never appears. It renders nothing at all
          when the month did not sell, and it reorders nothing beneath it —
          categories, deals and new arrivals are the ordinary catalogue and are
          exactly as Person 1 redesigned them.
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
                    className="group flex h-full flex-col gap-3 rounded-2xl border border-border-subtle bg-surface p-4 no-underline shadow-soft transition-[border-color,box-shadow] hover:border-brand-300 hover:no-underline hover:shadow-lift"
                  >
                    <span
                      aria-hidden="true"
                      className={`grid size-11 place-items-center rounded-full font-display text-lg font-bold ${TILE_TONES[index % TILE_TONES.length]}`}
                    >
                      {category.name.trim().charAt(0).toUpperCase()}
                    </span>
                    <span className="flex flex-col">
                      <span className="text-sm font-semibold text-ink group-hover:text-brand-800">
                        {category.name}
                      </span>
                      {category.productCount != null && (
                        <span className="text-xs text-muted tabular-nums">
                          {category.productCount}{' '}
                          {category.productCount === 1 ? 'product' : 'products'}
                        </span>
                      )}
                    </span>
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

        {tradeLink && (
          <section className="relative overflow-hidden rounded-[1.75rem] bg-brand-900 px-6 py-10 text-white sm:px-10 sm:py-12">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-20 -right-10 size-64 rounded-full bg-brand-600/50 blur-2xl"
            />
            <div className="relative flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
              <div className="max-w-2xl">
                <p className="text-xs font-semibold uppercase tracking-[0.08em] text-accent-300">
                  For businesses
                </p>
                <h2 className="mt-2 text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">
                  Buying in volume? Ask sellers for a quotation.
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-brand-100 sm:text-[0.9375rem]">
                  Trade listings carry their own prices and minimum quantities. Send one request
                  for quotation, compare what sellers offer, and order on the terms you accept.
                </p>
              </div>
              <Link
                to={tradeLink.to}
                className="inline-flex h-12 shrink-0 items-center justify-center self-start rounded-full bg-surface px-7 text-[0.9375rem] font-semibold text-brand-900 no-underline shadow-soft transition-colors hover:bg-accent-100 hover:no-underline lg:self-center"
              >
                {tradeLink.label}
              </Link>
            </div>
          </section>
        )}

        <section aria-label="How this marketplace works" className="grid gap-4 sm:grid-cols-3">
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
          <Assurance
            title="Retail or trade, one account"
            text="Shop for yourself or request quotations for your business."
            icon={<path d="M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19M10 10.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM20 19v-1.5a3.5 3.5 0 0 0-2.5-3.4M15.5 4.6a3 3 0 0 1 0 5.8" />}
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
    <header className="flex flex-wrap items-end justify-between gap-3">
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
