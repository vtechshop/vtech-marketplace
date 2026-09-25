import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { formatMoney } from '@/lib/money';
import { useWholesaleProduct, useWholesaleProducts } from './useB2B';
import { lowestWholesalePrice } from './wholesale';

/**
 * Choose one wholesale product for an RFQ line — instead of pasting its id.
 *
 * It reads the same wholesale catalogue as the discovery page, so it can only
 * ever offer what the server already considers visible to a B2B buyer; nothing
 * here decides visibility.
 *
 * ONE SUPPLIER PER REQUEST
 * ------------------------
 * The server refuses an RFQ whose lines span two suppliers. Once another line
 * has a product, the caller passes that supplier as `sellerId` and the picker
 * narrows to it, so the refusal is not something a buyer has to discover.
 *
 * Search runs on an explicit Search (or Enter), never per keystroke, and Enter
 * is kept from submitting the RFQ form this sits inside.
 */
export function WholesaleProductPicker({ value, onSelect, onResolved, sellerId = null }) {
  const selected = useWholesaleProduct(value || null);
  const [term, setTerm] = useState('');
  const [query, setQuery] = useState('');
  const results = useWholesaleProducts(
    { q: query, seller: sellerId, page: 1, limit: 6 },
    { enabled: !value },
  );

  // A prefilled id (`?productId=`) resolves after mount; the caller needs its
  // supplier to keep further lines to the same one.
  const resolvedId = selected.data?.id;
  useEffect(() => {
    if (resolvedId && onResolved) onResolved(selected.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedId]);

  if (value) {
    if (selected.isPending) {
      return (
        <div className="flex items-center gap-2 text-sm text-muted">
          <Spinner size="sm" /> Loading the selected product…
        </div>
      );
    }

    if (selected.isError) {
      return (
        <Alert tone="danger" title="That product is not available for wholesale">
          <p>It may have been withdrawn, or it is not offered to wholesale buyers.</p>
          <Button type="button" variant="secondary" size="sm" className="mt-2" onClick={() => onSelect(null)}>
            Choose another product
          </Button>
        </Alert>
      );
    }

    const product = selected.data;
    const from = lowestWholesalePrice(product.b2b);

    return (
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl bg-surface-muted p-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Selected product</p>
          <p className="font-medium text-ink">{product.name}</p>
          <p className="text-xs text-muted">
            SKU {product.sku}
            {product.b2b?.moq != null && ` · Minimum order ${product.b2b.moq} ${product.b2b.moqUnit ?? 'units'}`}
            {from != null && ` · From ${formatMoney(from)}`}
          </p>
          {product.b2b && !product.b2b.rfqEnabled && (
            <p className="mt-1 text-xs text-danger">This supplier is not taking quote requests for it.</p>
          )}
        </div>
        <div className="flex gap-2">
          <Link to={`/b2b/products/${product.id}`} target="_blank" rel="noreferrer">
            <Button type="button" variant="ghost" size="sm">
              Details
            </Button>
          </Link>
          <Button type="button" variant="secondary" size="sm" onClick={() => onSelect(null)}>
            Change product
          </Button>
        </div>
      </div>
    );
  }

  const search = () => setQuery(term.trim());
  const items = results.data?.items ?? [];

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-end gap-2">
        <Input
          label="Find a product"
          containerClassName="flex-1"
          placeholder="Name, brand or SKU"
          value={term}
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
      </div>

      {sellerId && (
        <p className="text-xs text-muted">
          Showing products from the same supplier — a request goes to one supplier.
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
        </Alert>
      )}

      {!results.isPending && !results.isError && items.length === 0 && (
        <p className="text-sm text-muted">
          {query ? `No wholesale products match “${query}”.` : 'No wholesale products are listed yet.'}
        </p>
      )}

      {items.length > 0 && (
        <ul className="flex flex-col divide-y divide-border-subtle rounded-xl border border-border-subtle bg-surface">
          {items.map((product) => (
            /*
              No `flex-wrap`. With it, whether the Select button stayed on the
              row or dropped beneath depended on how long each product's SKU
              line happened to be — so down a list of results the buttons
              zig-zagged between the right edge and a line of their own. The
              text now takes the remaining width and wraps inside it, and the
              button keeps its place at the end of every row.
            */
            <li key={product.id} className="flex items-center justify-between gap-3 p-2">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink">{product.name}</p>
                <p className="text-xs text-muted">
                  SKU {product.sku}
                  {product.b2b?.moq != null && ` · Minimum order ${product.b2b.moq} ${product.b2b.moqUnit ?? 'units'}`}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="shrink-0"
                aria-label={`Select ${product.name}`}
                onClick={() => onSelect(product.id, product)}
              >
                Select
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default WholesaleProductPicker;
