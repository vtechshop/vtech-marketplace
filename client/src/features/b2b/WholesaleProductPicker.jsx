import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { ProductImage } from '@/features/catalog/ProductImage';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { useWholesaleProduct, useWholesaleProducts } from './useB2B';
import { lowestWholesalePrice, unitLabel } from './wholesale';

const RESULTS = 8;

/** The first public picture of a listing, or none. */
const imageOf = (product) =>
  product?.media?.find((asset) => asset.kind === 'IMAGE' && asset.visibility !== 'PRIVATE')?.url ?? null;

/** "Minimum order 50 pieces · From ₹180.00 / piece" — the terms a buyer compares. */
function WholesaleTerms({ product }) {
  const { b2b } = product;
  const from = lowestWholesalePrice(b2b);
  return (
    <p className="text-xs text-muted">
      {product.sku && `SKU ${product.sku}`}
      {b2b?.moq != null && ` · Minimum order ${b2b.moq} ${unitLabel(b2b, b2b.moq)}`}
      {from != null && ` · From ${formatMoney(from)} / ${unitLabel(b2b)}`}
    </p>
  );
}

/**
 * Choose one wholesale product for an RFQ item — instead of pasting its id.
 *
 * It reads the same wholesale catalogue as the discovery page, so it can only
 * ever offer what the server already considers visible to a B2B buyer, and
 * asks only for listings open to quote requests (`rfqEnabled`).
 *
 * ONE SUPPLIER PER REQUEST
 * ------------------------
 * Once the request has a supplier (any item with a product), the caller passes
 * it as `sellerId` and every search — a new item's, or "Change product" on any
 * item — is narrowed to that supplier's listings, server-side. The picker says
 * so, and says what to do for a product from another supplier: a separate
 * request. `excludeIds` are the products already on other items; they are shown
 * as added rather than offered twice.
 *
 * CHANGE PRODUCT keeps the current product until another is selected; Cancel
 * goes back to it. Selecting hands the caller the whole product, so it can keep
 * the item's other details and adjust the quantity to the new minimum.
 *
 * Search runs as the buyer types (after a pause), on Search and on Enter —
 * Enter is kept from submitting the RFQ form this sits inside.
 */
export function WholesaleProductPicker({
  value,
  onSelect,
  onResolved,
  sellerId = null,
  excludeIds = [],
  error,
  fieldName,
}) {
  const selected = useWholesaleProduct(value || null);
  const [changing, setChanging] = useState(false);
  const [term, setTerm] = useState('');
  const [query, setQuery] = useState('');
  const searching = !value || changing;
  const results = useWholesaleProducts(
    { q: query, seller: sellerId, rfqEnabled: true, page: 1, limit: RESULTS },
    { enabled: searching },
  );
  const errorId = useId();

  // A prefilled id (`?productId=`) resolves after mount; the caller needs the
  // product (its supplier and minimum order) to check the item.
  const resolvedId = selected.data?.id;
  useEffect(() => {
    if (resolvedId && onResolved) onResolved(selected.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedId]);

  // Search as the buyer types, once they pause.
  useEffect(() => {
    const next = term.trim();
    if (next === query) return undefined;
    const timer = setTimeout(() => setQuery(next), 350);
    return () => clearTimeout(timer);
  }, [term, query]);

  const frame = cn('flex flex-col gap-2 rounded-xl', error && 'border border-danger p-3');
  const errorText = error && (
    <p id={errorId} role="alert" className="text-xs text-danger">
      {error}
    </p>
  );

  if (value && !changing) {
    if (selected.isPending) {
      return (
        <div className="flex items-center gap-2 text-sm text-muted">
          <Spinner size="sm" /> Loading the selected product…
        </div>
      );
    }

    if (selected.isError) {
      return (
        <div className={frame}>
          <Alert tone="danger" title="That product is not available for wholesale">
            <p>It may have been withdrawn, or it is not offered to wholesale buyers.</p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-2"
              data-field={fieldName}
              onClick={() => onSelect(null)}
            >
              Choose another product
            </Button>
          </Alert>
          {errorText}
        </div>
      );
    }

    const product = selected.data;

    return (
      <div className={frame}>
        <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl bg-surface-muted p-4">
          {/* At least 16rem wide, so on a phone the buttons wrap below rather than squeeze the name to nothing. */}
          <div className="flex min-w-[min(100%,16rem)] flex-1 gap-3">
            <span className="size-14 shrink-0 overflow-hidden rounded-lg bg-surface">
              <ProductImage src={imageOf(product)} alt="" compact />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Selected product</p>
              <p className="font-medium text-ink">{product.name}</p>
              <WholesaleTerms product={product} />
              {product.b2b && !product.b2b.rfqEnabled && (
                <p className="mt-1 text-xs text-danger">This supplier is not taking quote requests for it.</p>
              )}
            </div>
          </div>
          <div className="flex gap-2">
            <Link to={`/b2b/products/${product.id}`} target="_blank" rel="noreferrer">
              <Button type="button" variant="ghost" size="sm">
                Details
              </Button>
            </Link>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-field={fieldName}
              aria-describedby={error ? errorId : undefined}
              onClick={() => {
                setTerm('');
                setQuery('');
                setChanging(true);
              }}
            >
              Change product
            </Button>
          </div>
        </div>
        {errorText}
      </div>
    );
  }

  const search = () => setQuery(term.trim());
  // Never offer a listing from another supplier, whatever the cache holds.
  const items = (results.data?.items ?? []).filter((entry) => !sellerId || entry.seller === sellerId);
  const total = Math.max(results.data?.pagination?.total ?? 0, items.length);

  return (
    <div className={frame}>
      <div className="flex items-end gap-2">
        <Input
          label={changing ? 'Find a replacement product' : 'Find a product'}
          containerClassName="flex-1"
          placeholder="Name, brand or SKU"
          value={term}
          maxLength={120}
          data-field={fieldName}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => setTerm(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              search();
            }
          }}
        />
        <Button type="button" variant="secondary" onClick={search}>
          Search
        </Button>
        {changing && (
          <Button type="button" variant="ghost" onClick={() => setChanging(false)}>
            Cancel
          </Button>
        )}
      </div>

      {sellerId && (
        <p className="text-xs text-muted" data-testid="rfq-same-supplier-note">
          Showing products from this request’s supplier only. A quotation request goes to one supplier — for a
          product from another supplier, send a separate request.
        </p>
      )}

      {results.isPending && (
        <div className="flex items-center gap-2 text-sm text-muted">
          <Spinner size="sm" /> Loading wholesale products…
        </div>
      )}

      {results.isError && (
        <Alert tone="danger" title="Could not load wholesale products">
          <p>{results.error.message}</p>
          <Button type="button" variant="secondary" size="sm" className="mt-2" onClick={() => results.refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!results.isPending && !results.isError && items.length === 0 && (
        <p className="text-sm text-muted">
          {sellerId
            ? query
              ? 'No matching wholesale products from this supplier.'
              : 'This supplier has no other wholesale products open to quote requests.'
            : query
              ? 'No matching wholesale products.'
              : 'No wholesale products are open to quote requests yet.'}
          {sellerId && ' A product from another supplier needs a separate quotation request.'}
        </p>
      )}

      {items.length > 0 && (
        <ul className="flex flex-col divide-y divide-border-subtle rounded-xl border border-border-subtle bg-surface">
          {items.map((product) => {
            const added = excludeIds.includes(product.id) || product.id === value;
            return (
              /*
                No `flex-wrap`: the text takes the remaining width and wraps
                inside it, and the button keeps its place at the end of every
                row. The picture is a `span`, so the row's first `div` is still
                its text.
              */
              <li key={product.id} className="flex items-center justify-between gap-3 p-2">
                <span className="size-12 shrink-0 overflow-hidden rounded-lg bg-surface-muted">
                  <ProductImage src={imageOf(product)} alt="" compact />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-ink">{product.name}</p>
                  <WholesaleTerms product={product} />
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="shrink-0"
                  disabled={added}
                  aria-label={added ? `${product.name} is already in this request` : `Select ${product.name}`}
                  onClick={() => {
                    setChanging(false);
                    setTerm('');
                    setQuery('');
                    onSelect(product.id, product);
                  }}
                >
                  {added ? 'Added' : 'Select'}
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {total > items.length && (
        <p className="text-xs text-muted">
          Showing {items.length} of {total}. Search by name, brand or SKU to find the one you need.
        </p>
      )}

      {errorText}
    </div>
  );
}

export default WholesaleProductPicker;
