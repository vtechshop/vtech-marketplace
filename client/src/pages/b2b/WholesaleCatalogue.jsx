import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useWholesaleProducts } from '@/features/b2b/useB2B';
import { WholesaleProductCard } from '@/features/b2b/WholesaleProductCard';

/**
 * The wholesale catalogue — where a B2B buyer finds what to request a quote for.
 *
 * Everything listed is what the SERVER decided a B2B buyer may see: offered on
 * the wholesale channel, published, and from a supplier still allowed to sell.
 * This page adds no filtering of its own, so there is no client-side rule to get
 * wrong. The retail storefront never shows these terms, and this page never
 * shows retail prices — the server withholds them.
 *
 * The URL holds the search (`?q=`), the supplier narrowing (`?seller=`) and the
 * page, so a result is shareable and survives a reload.
 */
export function WholesaleCatalogue() {
  useDocumentTitle('Wholesale catalogue');

  const [searchParams, setSearchParams] = useSearchParams();
  const q = searchParams.get('q') ?? '';
  const seller = searchParams.get('seller') ?? '';
  const page = Math.max(1, Number(searchParams.get('page')) || 1);

  const [term, setTerm] = useState(q);
  const { data, isPending, isError, error, refetch } = useWholesaleProducts({
    q,
    seller,
    page,
    limit: 24,
  });

  const items = data?.items ?? [];
  const pagination = data?.pagination;

  const update = (patch) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(patch)) {
      if (value === '' || value == null) next.delete(key);
      else next.set(key, String(value));
    }
    setSearchParams(next);
  };

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/b2b">Procurement</Link>
        <span aria-hidden="true"> / </span>
        <span className="text-ink">Wholesale catalogue</span>
      </nav>

      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold text-ink">Wholesale catalogue</h1>
        <p className="text-sm text-muted">
          Products offered for wholesale. Open one to see minimum order quantities, tier pricing
          and lead times, then request a quotation.
        </p>
      </header>

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          update({ q: term.trim(), page: '' });
        }}
      >
        <Input
          label="Search wholesale products"
          containerClassName="min-w-[16rem] flex-1"
          placeholder="Name, brand or SKU"
          value={term}
          onChange={(event) => setTerm(event.target.value)}
        />
        <Button type="submit">Search</Button>
        {q && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setTerm('');
              update({ q: '', page: '' });
            }}
          >
            Clear
          </Button>
        )}
      </form>

      {seller && (
        <Alert tone="info">
          Showing one supplier&apos;s wholesale listings.{' '}
          <button
            type="button"
            className="cursor-pointer border-0 bg-transparent p-0 underline"
            onClick={() => update({ seller: '', page: '' })}
          >
            Show all suppliers
          </button>
        </Alert>
      )}

      {isPending && (
        <div className="flex items-center gap-2 py-12 text-sm text-muted">
          <Spinner size="sm" /> Loading wholesale products…
        </div>
      )}

      {isError && (
        <Alert tone="danger" title="Could not load the wholesale catalogue">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!isPending && !isError && items.length === 0 && (
        <EmptyState
          title="No wholesale products found"
          description={
            q
              ? `Nothing offered for wholesale matches “${q}”.`
              : 'No products are offered for wholesale yet.'
          }
          action={
            <Link to="/b2b">
              <Button variant="secondary">Back to procurement</Button>
            </Link>
          }
        />
      )}

      {items.length > 0 && (
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {items.map((product) => (
            <li key={product.id}>
              <WholesaleProductCard product={product} />
            </li>
          ))}
        </ul>
      )}

      {pagination && pagination.totalPages > 1 && (
        <nav aria-label="Pagination" className="flex items-center justify-between gap-3">
          <Button
            variant="secondary"
            size="sm"
            disabled={!pagination.hasPrevPage}
            onClick={() => update({ page: page - 1 })}
          >
            Previous
          </Button>
          <span className="text-sm tabular-nums text-muted">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={!pagination.hasNextPage}
            onClick={() => update({ page: page + 1 })}
          >
            Next
          </Button>
        </nav>
      )}
    </Container>
  );
}

export default WholesaleCatalogue;
