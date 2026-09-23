import { Link, useNavigate } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { ProductCard } from '@/features/catalog/ProductCard';
import { SponsoredSpaceArea } from '@/features/spaces/SponsoredSpaceArea';
import { useHome } from '@/features/catalog/useCatalog';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import env from '@/config/env';

/**
 * Storefront homepage.
 *
 * Both sections are real queries against published products — there is no
 * placeholder row and no hardcoded merchandising. "Deals" means the server
 * found an offer price below MRP, not a curated list, because the frozen
 * Product schema has no `featured` flag and this page does not invent one.
 *
 * An empty storefront says so plainly rather than rendering a hollow grid.
 */
export function Home() {
  useDocumentTitle();
  const navigate = useNavigate();
  const { data, isPending, isError, error, refetch } = useHome(8);

  const newArrivals = data?.newArrivals ?? [];
  const deals = data?.deals ?? [];
  const isEmpty = !isPending && !isError && newArrivals.length === 0;

  const handleSearch = (event) => {
    event.preventDefault();
    const term = new FormData(event.currentTarget).get('q')?.toString().trim();
    navigate(term ? `/products?q=${encodeURIComponent(term)}` : '/products');
  };

  return (
    <div className="flex flex-col gap-10">
      {/* `-mt-8` cancels the shell's top padding, so the hero band meets the
          navbar instead of leaving a grey strip above it. */}
      <section className="-mt-8 border-b border-border-subtle bg-surface py-10">
        <Container className="flex flex-col items-center gap-5 text-center">
          <h1 className="max-w-2xl text-3xl font-semibold text-ink sm:text-4xl">
            Everything for your home and business, in one place
          </h1>
          <p className="max-w-xl text-sm text-muted">
            {env.APP_NAME} brings retail and wholesale sellers together. Shop retail today, or
            request wholesale quotes from the same catalogue.
          </p>

          <form onSubmit={handleSearch} className="flex w-full max-w-xl items-end gap-2">
            <Input
              name="q"
              type="search"
              label="Search products"
              placeholder="Search for a product, brand or SKU"
              containerClassName="flex-1 text-left"
            />
            <Button type="submit">Search</Button>
          </form>
        </Container>
      </section>

      <Container className="flex flex-col gap-10 pb-4">
        {/*
          THE RESERVED SPONSORED AREA: hero above, catalogue below.

          A vendor won this exact space for this exact month at auction. It
          renders nothing at all when the month did not sell, and it never
          touches the sections beneath it — deals and new arrivals are the
          ordinary catalogue and stay exactly as they were.
        */}
        <SponsoredSpaceArea placement="HOME" className="flex flex-col gap-3" />

        {isPending && (
          <div className="flex items-center gap-2 py-8 text-sm text-muted">
            <Spinner size="sm" /> Loading the storefront…
          </div>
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
            title="Today's deals"
            description="Everything here is below its usual price."
            to="/products?sort=discount"
            products={deals}
          />
        )}

        {newArrivals.length > 0 && (
          <Section
            title="New arrivals"
            description="The most recently published products."
            to="/products?sort=newest"
            products={newArrivals}
          />
        )}
      </Container>
    </div>
  );
}

function Section({ title, description, to, products }) {
  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-xl font-semibold text-ink">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        </div>
        <Link to={to} className="text-sm">
          View all
        </Link>
      </header>

      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {products.map((product) => (
          <li key={product.id}>
            <ProductCard product={product} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export default Home;
