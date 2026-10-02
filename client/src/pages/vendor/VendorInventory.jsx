import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { Modal } from '@/components/ui/Modal';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { ProductImage } from '@/features/catalog/ProductImage';
import {
  useInventoryList,
  useInventory,
  useAdjustStock,
  useUpdateInventorySettings,
} from '@/features/vendor/useInventory';

/**
 * Vendor inventory.
 *
 * Three numbers per line, and the distinction between them matters more than
 * any of them alone:
 *
 *   On hand   physical units the seller holds
 *   Reserved  held against live orders — real money is waiting on these
 *   Available on hand minus reserved; what a new buyer can actually take
 *
 * A seller who only sees "stock: 10" cannot tell whether they can promise ten
 * more units or none, which is exactly the confusion that produces oversells.
 */
export function VendorInventory() {
  useDocumentTitle('Inventory');

  const [page, setPage] = useState(1);
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [adjusting, setAdjusting] = useState(null);

  const params = { page, limit: 20, ...(lowStockOnly && { lowStockOnly: true }) };
  const { data, isPending, isError, error, refetch } = useInventoryList(params);

  const rows = data?.items ?? [];
  const pagination = data?.pagination;

  const lowCount = rows.filter((row) => row.isLowStock).length;
  const outCount = rows.filter((row) => row.isOutOfStock).length;

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Inventory</h1>
          {pagination && (
            <p className="mt-1 text-sm text-muted">
              {pagination.total} {pagination.total === 1 ? 'product' : 'products'}
              {outCount > 0 && ` · ${outCount} out of stock`}
              {lowCount > 0 && ` · ${lowCount} running low`}
            </p>
          )}
        </div>
        <Button
          variant={lowStockOnly ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => {
            setLowStockOnly((current) => !current);
            setPage(1);
          }}
        >
          {lowStockOnly ? 'Showing low stock' : 'Show low stock only'}
        </Button>
      </header>

      {isPending && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted">
          <Spinner size="sm" /> Loading inventory…
        </div>
      )}

      {isError && (
        <Alert tone="danger" title="Could not load inventory">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!isPending && !isError && rows.length === 0 && (
        <EmptyState
          title={lowStockOnly ? 'Nothing is running low' : 'No products yet'}
          description={
            lowStockOnly
              ? 'Every product is above its low-stock threshold.'
              : 'Inventory appears here once you create a product.'
          }
          action={
            !lowStockOnly && (
              <Link to="/vendor/products/new">
                <Button>Add a product</Button>
              </Link>
            )
          }
        />
      )}

      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-card border border-border-subtle bg-surface shadow-soft">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-border-subtle bg-surface-muted text-left text-xs font-semibold uppercase tracking-[0.08em] text-muted">
                <th className="px-4 py-3">Product</th>
                <th className="px-4 py-3 text-right">On hand</th>
                <th className="px-4 py-3 text-right">Reserved</th>
                <th className="px-4 py-3 text-right">Available</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-border-subtle last:border-0">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <span className="size-10 shrink-0 overflow-hidden rounded-lg bg-surface-sunken">
                        <ProductImage src={row.product?.image} compact />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-ink">
                          {row.product?.name ?? 'Product'}
                        </span>
                        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                          {row.product?.sku}
                          {!row.trackInventory && <Badge>Not tracked</Badge>}
                          {row.isOutOfStock && <Badge tone="danger">Out of stock</Badge>}
                          {row.isLowStock && !row.isOutOfStock && (
                            <Badge tone="warning">Low stock</Badge>
                          )}
                        </span>
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-ink">
                    {row.totals.onHand}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-muted">
                    {row.totals.reserved > 0 ? row.totals.reserved : '—'}
                  </td>
                  <td className="px-4 py-3 text-right font-semibold tabular-nums text-ink">
                    {row.totals.available}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Button variant="secondary" size="sm" onClick={() => setAdjusting(row)}>
                      Adjust
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pagination && pagination.totalPages > 1 && (
        <nav aria-label="Pagination" className="flex items-center justify-between gap-3">
          <Button variant="secondary" size="sm" disabled={!pagination.hasPrevPage} onClick={() => setPage((c) => c - 1)}>
            Previous
          </Button>
          <span className="text-sm tabular-nums text-muted">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <Button variant="secondary" size="sm" disabled={!pagination.hasNextPage} onClick={() => setPage((c) => c + 1)}>
            Next
          </Button>
        </nav>
      )}

      <Modal
        open={adjusting !== null}
        onClose={() => setAdjusting(null)}
        title={adjusting?.product?.name ?? 'Adjust stock'}
        description="Reserved units belong to live orders and cannot be removed here."
        size="md"
      >
        {adjusting && (
          <AdjustPanel productId={adjusting.productId} onDone={() => setAdjusting(null)} />
        )}
      </Modal>
    </Container>
  );
}

function AdjustPanel({ productId, onDone }) {
  const { data, isPending, isError, error, refetch, isFetching } = useInventory(productId);
  const adjust = useAdjustStock();
  const settings = useUpdateInventorySettings();

  const [mode, setMode] = useState('delta');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [threshold, setThreshold] = useState('');

  if (isPending) {
    return (
      <div className="flex items-center gap-2 py-4 text-sm text-muted">
        <Spinner size="sm" /> Loading…
      </div>
    );
  }

  /**
   * A FAILED lookup is not a PENDING one, and this treated them alike.
   *
   * `isPending` goes false the moment the query settles - error included -
   * and `data` is undefined on an error. Reading `data.inventory` then threw
   * "Cannot read properties of undefined", which replaced a message the
   * seller could act on with an empty dialog and a stack trace in the
   * console. The seller's stock was fine; only this screen was broken.
   *
   * The retry is Person 1's half of the same fix, kept: a stock read fails
   * far more often for a blip than for anything the seller can put right, so
   * the useful control is "try again" rather than only "close".
   */
  const inventory = data?.inventory;
  const holds = data?.activeHolds ?? [];

  if (isError || !inventory) {
    return (
      <div className="flex flex-col gap-3 py-2">
        <Alert tone="danger" title="Could not load this product’s stock">
          <p>
            {error?.message ??
              'The server did not return an inventory record for this product.'}
          </p>
        </Alert>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onDone}>
            Close
          </Button>
          <Button onClick={() => refetch()} isLoading={isFetching}>
            Try again
          </Button>
        </div>
      </div>
    );
  }

  const submit = async (event) => {
    event.preventDefault();
    const amount = Number(value);
    if (!Number.isFinite(amount)) return;

    await adjust.mutateAsync({
      productId,
      ...(mode === 'delta' ? { delta: amount } : { setTo: amount }),
      reason: reason.trim() || undefined,
    });
    onDone();
  };

  return (
    <div className="flex flex-col gap-4">
      {adjust.isError && <Alert tone="danger">{adjust.error.message}</Alert>}

      <dl className="grid grid-cols-3 gap-3 rounded-xl bg-surface-muted p-4 text-center text-sm">
        <Stat label="On hand" value={inventory.totals?.onHand ?? 0} />
        <Stat label="Reserved" value={inventory.totals?.reserved ?? 0} />
        <Stat label="Available" value={inventory.totals?.available ?? 0} emphasis />
      </dl>

      {holds.length > 0 && (
        <Alert tone="info">
          {holds.length} live {holds.length === 1 ? 'order is' : 'orders are'} holding stock right
          now. Those units are not available to new buyers.
        </Alert>
      )}

      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="flex gap-2">
          <Button
            type="button"
            variant={mode === 'delta' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setMode('delta')}
          >
            Add / remove
          </Button>
          <Button
            type="button"
            variant={mode === 'setTo' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setMode('setTo')}
          >
            Set exact count
          </Button>
        </div>

        <Input
          label={mode === 'delta' ? 'Change by' : 'Set on-hand to'}
          inputMode="numeric"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          hint={mode === 'delta' ? 'Use a negative number to remove stock' : 'Cannot go below reserved'}
          required
        />

        <Input
          label="Reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          hint="Recorded in the audit trail. Optional."
        />

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" isLoading={adjust.isPending} disabled={value === ''}>
            Save stock
          </Button>
        </div>
      </form>

      {/*
        `mutate`, not an awaited `mutateAsync`: a refused save used to throw
        inside this handler with nothing to catch it, so the seller saw the
        spinner stop and nothing else — and took that for a save. The refusal
        is now shown, and "saved" is said only when the server said so. The
        field is cleared on success so its placeholder shows the stored value;
        on a failure the stored value is untouched and what was typed stays.
      */}
      <form
        className="flex items-end gap-2 border-t border-border-subtle pt-4"
        onSubmit={(event) => {
          event.preventDefault();
          settings.mutate(
            { productId, patch: { lowStockThreshold: Number(threshold) || 0 } },
            { onSuccess: () => setThreshold('') },
          );
        }}
      >
        <Input
          label="Low-stock warning at"
          inputMode="numeric"
          value={threshold}
          onChange={(event) => setThreshold(event.target.value)}
          placeholder={String(inventory.lowStockThreshold ?? 0)}
          hint="0 turns the warning off"
          containerClassName="flex-1"
        />
        <Button type="submit" variant="secondary" isLoading={settings.isPending}>
          Save
        </Button>
      </form>

      {settings.isError && (
        <Alert tone="danger" title="The low-stock warning was not saved">
          {settings.error.message}
        </Alert>
      )}
      {settings.isSuccess && (
        <p role="status" className="text-xs font-medium text-success">
          Low-stock warning saved.
        </p>
      )}
    </div>
  );
}

function Stat({ label, value, emphasis }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className={`mt-0.5 tabular-nums ${emphasis ? 'text-lg font-semibold text-ink' : 'text-ink'}`}>
        {value}
      </dd>
    </div>
  );
}

export default VendorInventory;
