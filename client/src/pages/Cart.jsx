import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { ProductImage } from '@/features/catalog/ProductImage';
import { StockBadge } from '@/features/catalog/StockLabel';
import { isOutOfStock } from '@/features/catalog/availability';
import { warrantyLabel, warrantyProvider } from '@/features/catalog/warranty';
import { useFeatureOn } from '@/features/platform/usePlatformFeatures';
import { multiSellerMessage, splitCheckoutMessage } from '@/features/orders/singleSellerCheckout';
import {
  useCart,
  useUpdateCartItem,
  useRemoveCartItem,
  useClearCart,
} from '@/features/cart/useCart';

/**
 * Shopping cart.
 *
 * Every number on this page came from the server. The subtotal is not summed
 * here, unit prices are not multiplied here, and a line's availability is not
 * inferred here — recomputing any of it client-side would eventually disagree
 * with what checkout charges (master spec rule 11).
 *
 * Unavailable lines are shown rather than hidden. A shopper whose item was
 * unpublished needs to see why their total changed, and needs to be able to
 * remove it.
 *
 * Each line also carries the server's stock band. A sold-out line is labelled
 * here, before checkout, instead of being discovered there. It is not removed
 * or blocked: stock can come back, and checkout's reservation is what decides.
 */
export function Cart() {
  useDocumentTitle('Your cart');

  const { data: cart, isPending, isError, error, refetch } = useCart();
  const updateItem = useUpdateCartItem();
  const removeItem = useRemoveCartItem();
  const clearCart = useClearCart();
  const splitCheckoutOn = useFeatureOn('multiSellerCheckout');

  const busy = updateItem.isPending || removeItem.isPending || clearCart.isPending;
  const mutationError = updateItem.error || removeItem.error || clearCart.error;

  if (isPending) {
    return (
      <Container className="flex flex-col gap-4">
        <SkeletonRows rows={4} label="Loading your cart…" />
      </Container>
    );
  }

  if (isError) {
    return (
      <Container className="py-8">
        <Alert tone="danger" title="Could not load your cart">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      </Container>
    );
  }

  const lines = cart?.lines ?? [];
  const summary = cart?.summary;
  // Items from several sellers: one order each and one payment where the
  // platform allows it (the server still decides at checkout); otherwise the
  // one-seller-per-order rule, said before checkout rather than at it.
  const sellerCount = summary?.sellerCount ?? 0;
  const sellerNotice =
    sellerCount > 1 ? (splitCheckoutOn ? splitCheckoutMessage(sellerCount) : multiSellerMessage(sellerCount)) : null;
  const soldOutCount = lines.filter(
    (line) => line.status === 'AVAILABLE' && isOutOfStock(line.availability),
  ).length;

  if (lines.length === 0) {
    return (
      <Container className="py-8">
        <EmptyState
          title="Your cart is empty"
          description="Products you add will appear here."
          action={
            <Link to="/products">
              <Button>Browse products</Button>
            </Link>
          }
        />
      </Container>
    );
  }

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
          Your cart{' '}
          <span className="align-middle font-sans text-base font-semibold tracking-normal text-muted tabular-nums">
            ({summary.itemCount})
          </span>
        </h1>
        <Button variant="ghost" size="sm" onClick={() => clearCart.mutate()} disabled={busy}>
          Clear cart
        </Button>
      </header>

      {mutationError && <Alert tone="danger">{mutationError.message}</Alert>}

      {summary.unavailableCount > 0 && (
        <Alert tone="warning">
          {summary.unavailableCount}{' '}
          {summary.unavailableCount === 1 ? 'item is' : 'items are'} no longer available and will
          not be ordered.
        </Alert>
      )}

      {sellerNotice && (
        <div data-testid="cart-multi-seller">
          <Alert tone={splitCheckoutOn ? 'info' : 'warning'} title={sellerNotice.title}>
            <p>{sellerNotice.body}</p>
          </Alert>
        </div>
      )}

      {soldOutCount > 0 && (
        <Alert tone="warning">
          {soldOutCount} {soldOutCount === 1 ? 'item in your cart is' : 'items in your cart are'}{' '}
          out of stock. Checkout will not accept an order for{' '}
          {soldOutCount === 1 ? 'it' : 'them'} until the seller restocks.
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-8">
        <ul className="flex flex-col gap-3">
          {lines.map((line) => {
            const unavailable = line.status !== 'AVAILABLE';

            return (
              <li key={line.id}>
                <Card className={unavailable ? 'opacity-75' : undefined}>
                  {/*
                    A grid, so the image sits BESIDE the product on a phone.
                    As a column-stack below `sm`, a 390px screen put the 80px
                    image alone on its own row with the rest of the width empty,
                    and the price landed under the quantity controls. Now the
                    image and details share a row at every width, the line total
                    takes the row beneath on a phone, and from `sm` the three
                    tracks are exactly the old 5rem image / flexible details /
                    8rem price — the desktop layout does not move.
                  */}
                  <Card.Body className="grid grid-cols-[5rem_minmax(0,1fr)] gap-4 sm:grid-cols-[6rem_minmax(0,1fr)_8rem] sm:items-start">
                    <div className="size-20 shrink-0 overflow-hidden rounded-xl bg-surface-sunken ring-1 ring-ink/5 sm:size-24">
                      <ProductImage
                        src={line.product?.image}
                        alt={line.product?.name ?? ''}
                        compact
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      {line.product ? (
                        <Link
                          to={`/products/${line.productId}`}
                          className="text-[0.9375rem] font-semibold leading-snug text-ink no-underline hover:underline"
                        >
                          {line.product.name}
                        </Link>
                      ) : (
                        <p className="text-[0.9375rem] font-semibold text-ink">Unavailable product</p>
                      )}

                      {line.product?.brand && (
                        <p className="mt-0.5 text-xs font-semibold uppercase tracking-[0.08em] text-muted">{line.product.brand}</p>
                      )}

                      {/* A number, not the seller's name — as at checkout. */}
                      {sellerCount > 1 && line.sellerGroup && (
                        <p className="mt-0.5 text-xs text-muted" data-testid="cart-line-seller">
                          Seller {line.sellerGroup}
                        </p>
                      )}

                      {/* The product's own warranty, shown only when it states one. */}
                      {warrantyLabel(line.product?.warranty) && (
                        <p className="mt-1 text-xs text-ink-soft">
                          {[warrantyLabel(line.product.warranty), warrantyProvider(line.product.warranty)].filter(Boolean).join(' · ')}
                        </p>
                      )}

                      {line.reason && (
                        <p className="mt-1">
                          <Badge tone="warning">{line.reason}</Badge>
                        </p>
                      )}

                      {!unavailable && (
                        <StockBadge availability={line.availability} className="mt-1" />
                      )}

                      <div className="mt-3 flex flex-wrap items-center gap-3">
                        <label className="flex items-center gap-2 text-sm font-semibold text-ink-soft">
                          <span>Qty</span>
                          <input
                            type="number"
                            min={line.minimumQuantity ?? 1}
                            max={cart.limits.maxQuantityPerLine}
                            defaultValue={line.quantity}
                            disabled={unavailable || busy}
                            aria-label={`Quantity for ${line.product?.name ?? 'item'}`}
                            onBlur={(event) => {
                              const quantity = Number(event.target.value);
                              if (quantity && quantity !== line.quantity) {
                                updateItem.mutate({ itemId: line.id, quantity });
                              }
                            }}
                            className="h-9 w-20 rounded-full border border-border-strong bg-surface px-3 text-center text-sm font-semibold text-ink tabular-nums focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15 disabled:bg-surface-muted"
                          />
                        </label>

                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => removeItem.mutate(line.id)}
                          disabled={busy}
                        >
                          Remove
                        </Button>
                      </div>
                    </div>

                    <div className="col-span-2 text-right sm:col-span-1">
                      {line.unitPrice != null ? (
                        <>
                          <p className="text-base font-bold tabular-nums text-ink">
                            {formatMoney(line.lineTotal)}
                          </p>
                          <p className="text-xs tabular-nums text-muted">
                            {formatMoney(line.unitPrice)} each
                          </p>
                        </>
                      ) : (
                        <p className="text-sm text-muted">—</p>
                      )}
                    </div>
                  </Card.Body>
                </Card>
              </li>
            );
          })}
        </ul>

        <aside className="lg:sticky lg:top-24 lg:self-start">
          <Card className="overflow-hidden">
            <Card.Header title="Order summary" />
            <Card.Body className="flex flex-col gap-2.5 text-sm">
              <Row label={`Items (${summary.totalQuantity})`} value={formatMoney(summary.subtotal)} />
              <Row label="Delivery" value="Calculated at checkout" muted />
              <Row label="Taxes" value="Calculated at checkout" muted />
              <div className="mt-2 flex items-baseline justify-between border-t border-border-subtle pt-4">
                <span className="font-semibold text-ink">Subtotal</span>
                <span className="font-display text-xl font-semibold tabular-nums text-ink">
                  {formatMoney(summary.subtotal)}
                </span>
              </div>
            </Card.Body>
            <Card.Footer>
              <Link to="/checkout">
                <Button fullWidth size="lg" disabled={summary.totalQuantity === 0}>
                  Proceed to checkout
                </Button>
              </Link>
              <p className="mt-2 text-center text-xs text-muted">
                Delivery and taxes are calculated at checkout.
              </p>
            </Card.Footer>
          </Card>
        </aside>
      </div>
    </Container>
  );
}

function Row({ label, value, muted }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className={muted ? 'text-xs text-muted' : 'tabular-nums text-ink'}>{value}</span>
    </div>
  );
}

export default Cart;
