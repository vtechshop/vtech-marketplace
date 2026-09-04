import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useVendorProducts, useSubmitProduct } from '@/features/vendor/useVendorProducts';

/**
 * Vendor catalog list.
 *
 * Status is the organising idea, because it is what a seller actually needs to
 * act on: drafts need finishing, rejected listings need fixing, pending ones
 * need waiting on. Submit is available inline for anything ready.
 */

const STATUS_TONE = {
  DRAFT: 'neutral',
  PENDING_REVIEW: 'warning',
  APPROVED: 'brand',
  PUBLISHED: 'success',
  REJECTED: 'danger',
  SUSPENDED: 'danger',
  ARCHIVED: 'neutral',
};

const STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'DRAFT', label: 'Draft' },
  { value: 'PENDING_REVIEW', label: 'Under review' },
  { value: 'PUBLISHED', label: 'Published' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'ARCHIVED', label: 'Archived' },
];

const label = (status) =>
  String(status).toLowerCase().split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

export function VendorProducts() {
  useDocumentTitle('Your products');

  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const params = { page, limit: 20, ...(status && { status }), ...(search && { search }) };
  const { data, isPending, isError, error, refetch } = useVendorProducts(params);
  const submitProduct = useSubmitProduct();

  const products = data?.items ?? [];
  const pagination = data?.pagination;

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-ink">Your products</h1>
          {pagination && (
            <p className="mt-1 text-sm text-muted">
              {pagination.total} {pagination.total === 1 ? 'product' : 'products'}
            </p>
          )}
        </div>
        <Link to="/vendor/products/new">
          <Button>Add product</Button>
        </Link>
      </header>

      {submitProduct.isError && (
        <Alert tone="danger" title="Could not submit">
          <p>{submitProduct.error.message}</p>
          {submitProduct.error.errors?.length > 0 && (
            <ul className="mt-2 list-inside list-disc text-sm">
              {submitProduct.error.errors.map((issue) => (
                <li key={issue.field}>{issue.message}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(new FormData(event.currentTarget).get('search'));
            setPage(1);
          }}
          className="flex-1"
        >
          <Input label="Search" name="search" type="search" placeholder="Name, SKU or brand" />
        </form>
        <Select
          label="Status"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
          options={STATUS_FILTERS}
          containerClassName="w-full sm:w-56"
        />
      </div>

      {isPending && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted">
          <Spinner size="sm" /> Loading your catalogue…
        </div>
      )}

      {isError && (
        <Alert tone="danger" title="Could not load your products">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!isPending && !isError && products.length === 0 && (
        <EmptyState
          title={search || status ? 'No products match' : 'No products yet'}
          description={
            search || status
              ? 'Try a different search or status filter.'
              : 'Create your first listing. It starts as a draft and goes live once our team approves it.'
          }
          action={
            <Link to="/vendor/products/new">
              <Button>Add your first product</Button>
            </Link>
          }
        />
      )}

      {products.length > 0 && (
        <ul className="flex flex-col gap-3">
          {products.map((product) => (
            <li key={product.id}>
              <Card>
                <Card.Body className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <div className="size-16 shrink-0 overflow-hidden rounded-md bg-surface-muted">
                    {product.media?.[0]?.url ? (
                      <img
                        src={product.media[0].url}
                        alt={product.name}
                        className="size-full object-cover"
                      />
                    ) : (
                      <div className="flex size-full items-center justify-center text-[10px] text-muted">
                        No image
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to={`/vendor/products/${product.id}`}
                        className="text-sm font-medium text-ink no-underline hover:underline"
                      >
                        {product.name}
                      </Link>
                      <Badge tone={STATUS_TONE[product.status]}>{label(product.status)}</Badge>
                      {product.channels.map((channel) => (
                        <Badge key={channel} tone="brand">
                          {channel === 'B2C' ? 'Retail' : 'Wholesale'}
                        </Badge>
                      ))}
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      SKU {product.sku}
                      {product.b2c && ` · Retail ${formatMoney(product.b2c.offerPrice ?? product.b2c.retailPrice)}`}
                      {product.b2b && ` · Wholesale ${formatMoney(product.b2b.wholesalePrice)} (MOQ ${product.b2b.moq})`}
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {['DRAFT', 'REJECTED'].includes(product.status) && (
                      <Button
                        size="sm"
                        onClick={() => submitProduct.mutate(product.id)}
                        isLoading={submitProduct.isPending && submitProduct.variables === product.id}
                      >
                        Submit for review
                      </Button>
                    )}
                    <Link to={`/vendor/products/${product.id}`}>
                      <Button variant="secondary" size="sm">
                        Edit
                      </Button>
                    </Link>
                  </div>
                </Card.Body>
              </Card>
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
            onClick={() => setPage((current) => current - 1)}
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
            onClick={() => setPage((current) => current + 1)}
          >
            Next
          </Button>
        </nav>
      )}
    </Container>
  );
}

export default VendorProducts;
