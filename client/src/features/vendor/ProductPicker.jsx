import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { cn } from '@/lib/cn';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';

/**
 * ==========================================================================
 *  VENDOR PRODUCT PICKER — a typeahead where a form used to want an ObjectId.
 * ==========================================================================
 *
 * WHAT THIS REPLACES
 * ------------------
 * The sponsored-campaign form, the RFQ line editor and the quotation builder
 * all asked a vendor to paste a 24-character hex string. That is not a form, it
 * is a puzzle — and it trains people to copy ids out of URLs, which is the
 * habit that makes an IDOR bug easy to trigger by accident.
 *
 * -------------------------------------------------------------------------
 * IT SEARCHES THE SERVER, NOT A LOADED LIST
 * -------------------------------------------------------------------------
 * A vendor with two thousand products would otherwise mean two thousand
 * products in the browser to filter locally. The endpoint returns at most
 * twenty-five rows and the query is debounced, so typing a word is one request
 * rather than one per keystroke.
 *
 * -------------------------------------------------------------------------
 * IT IS A CONVENIENCE, NOT A PERMISSION
 * -------------------------------------------------------------------------
 * The endpoint lists only this vendor's own products — but nothing downstream
 * trusts that. Every service receiving the chosen id re-checks ownership,
 * lifecycle and channel against the authenticated seller. A vendor who bypasses
 * this component and posts a competitor's id gets the same 404 they always did.
 *
 * Which is why an ineligible product is shown DISABLED rather than hidden: "this
 * product is still a draft" is a better answer than a product the vendor knows
 * they have simply not being in the list.
 */
export function ProductPicker({
  value,
  onChange,
  label = 'Product',
  channel,
  /** For pickers where a draft would be a dead end — a campaign, say. */
  sellableOnly = false,
  error,
  hint,
}) {
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(null);

  const debounced = useDebouncedValue(term, 300);

  const { data, isFetching } = useQuery({
    queryKey: ['vendor', 'picker', 'products', debounced, channel, sellableOnly],
    queryFn: () =>
      api.get(ENDPOINTS.vendor.pickProducts, {
        params: {
          ...(debounced && { q: debounced }),
          ...(channel && { channel }),
          ...(sellableOnly && { sellableOnly: true }),
          limit: 10,
        },
      }),
    // Only once the field has focus. A closed picker should cost nothing.
    enabled: open,
    staleTime: 30_000,
  });

  const products = data?.products ?? [];

  const choose = (product) => {
    setSelected(product);
    setTerm('');
    setOpen(false);
    onChange?.(product.id, product);
  };

  return (
    <div className="relative flex flex-col gap-1.5">
      {selected || value ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink">{label}</span>
          <div className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface px-3 py-2">
            <div className="min-w-0">
              <p className="truncate text-sm text-ink">{selected?.name ?? value}</p>
              {selected?.sku && <p className="text-xs text-muted">{selected.sku}</p>}
            </div>
            <button
              type="button"
              className="shrink-0 text-xs text-muted underline"
              onClick={() => {
                setSelected(null);
                onChange?.(null, null);
                setOpen(true);
              }}
            >
              Change
            </button>
          </div>
          {hint && <p className="text-xs text-muted">{hint}</p>}
        </div>
      ) : (
        <>
          <Input
            label={label}
            value={term}
            placeholder="Search your products by name or SKU"
            onChange={(event) => {
              setTerm(event.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            error={error}
            hint={hint}
          />

          {open && (
            <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-64 overflow-y-auto rounded-lg border border-border-subtle bg-surface shadow-lg">
              {isFetching && (
                <div className="flex items-center gap-2 px-3 py-3 text-sm text-muted">
                  <Spinner size="sm" /> Searching…
                </div>
              )}

              {!isFetching && products.length === 0 && (
                <p className="px-3 py-3 text-sm text-muted">
                  {debounced
                    ? 'No products match that.'
                    : 'Start typing to find one of your products.'}
                </p>
              )}

              <ul>
                {products.map((product) => (
                  <li key={product.id}>
                    <button
                      type="button"
                      // Ineligible products are shown and DISABLED, not hidden.
                      // See the header.
                      disabled={sellableOnly && !product.sellable}
                      onClick={() => choose(product)}
                      className={cn(
                        'flex w-full items-center gap-3 px-3 py-2 text-left transition-colors',
                        'hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50',
                      )}
                    >
                      {product.thumbnail ? (
                        <img
                          src={product.thumbnail}
                          alt=""
                          className="h-8 w-8 shrink-0 rounded object-cover"
                        />
                      ) : (
                        <span className="h-8 w-8 shrink-0 rounded bg-surface-muted" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-ink">{product.name}</span>
                        <span className="block text-xs text-muted">{product.sku}</span>
                      </span>
                      {!product.sellable && (
                        <Badge tone="warning">{product.status.toLowerCase()}</Badge>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default ProductPicker;
