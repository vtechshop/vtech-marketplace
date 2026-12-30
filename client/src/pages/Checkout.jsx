import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { CheckoutSteps } from '@/components/layout/CheckoutSteps';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney, formatRate } from '@/lib/money';
import { useCheckoutSummary, usePlaceOrder } from '@/features/orders/useOrders';
import { ProductImage } from '@/features/catalog/ProductImage';
import { StockBadge } from '@/features/catalog/StockLabel';
import { useCart } from '@/features/cart/useCart';
import {
  MULTI_SELLER_CART,
  isMultiSellerRefusal,
  linesBySeller,
  multiSellerMessage,
  splitCheckoutMessage,
} from '@/features/orders/singleSellerCheckout';

/**
 * Checkout.
 *
 * Every figure shown here was computed by the server and is rendered verbatim —
 * this page does not multiply, sum, or apply a tax rate. Placing the order
 * sends a shipping address id and an optional note; there is no field in the
 * request through which a total could be proposed.
 *
 * Placing the order and paying for it are two steps on purpose. Placement
 * reserves the stock and fixes the price; payment happens on the next screen
 * against the provider, and the page says exactly that.
 *
 * STOCK. Each item carries the band the cart reports. When placement is refused
 * — most often because stock ran out after the page loaded — the server's own
 * reason is shown as it was sent, and the cart and catalogue are refetched
 * (`usePlaceOrder`), so the item that ran out is labelled here without a
 * reload and the product page stops offering it.
 *
 * ONE SELLER PER ORDER. A cart spanning several sellers cannot be placed — the
 * server refuses it before any order or stock hold exists. The summary says so
 * (`blockedReason`), so the page explains it up front, groups the items by
 * seller, points to the cart, and does not offer "Place order". If the cart
 * changed in another tab, the refusal arrives on placement instead and the
 * summary is read again so the page switches to the same explanation.
 *
 * MULTI-SELLER CHECKOUT. Where the platform allows it (`multiSellerCheckout` in
 * the summary), a mixed cart is not refused: the page says it will become one
 * order per seller, shows each seller's items with that order's own subtotal,
 * tax and delivery — the server's figures — and, once placed, goes to the ONE
 * payment for all of them (`/checkouts/:id/pay`).
 */
export function Checkout() {
  useDocumentTitle('Checkout');

  const navigate = useNavigate();
  const { data, isPending, isError, error, refetch } = useCheckoutSummary();
  const placeOrder = usePlaceOrder();
  const { data: cart } = useCart();
  const stockByProduct = new Map(
    (cart?.lines ?? []).map((line) => [line.productId, line.availability]),
  );

  // null means "the customer has not chosen yet", not "no address". The
  // preselection is DERIVED during render rather than pushed into state by an
  // effect: an effect here would render once with nothing selected, set state,
  // and render again — a cascading render for a value already in hand.
  const [chosenAddressId, setChosenAddressId] = useState(null);
  const [note, setNote] = useState('');

  const addresses = data?.addresses ?? [];
  const defaultAddressId =
    addresses.find((address) => address.isDefault)?.id ?? addresses[0]?.id ?? null;
  const selectedAddressId = chosenAddressId ?? defaultAddressId;

  if (isPending) {
    return (
      <Container className="flex items-center gap-2 py-16 text-sm text-muted">
        <Spinner size="sm" /> Preparing your order…
      </Container>
    );
  }

  if (isError) {
    const emptyCart = /cart is empty/i.test(error.message);

    return (
      <Container className="py-8">
        {emptyCart ? (
          <EmptyState
            title="Your cart is empty"
            description="Add something to your cart before checking out."
            action={
              <Link to="/products">
                <Button>Browse products</Button>
              </Link>
            }
          />
        ) : (
          <Alert tone="danger" title="Could not prepare your order">
            <p>{error.message}</p>
            <div className="mt-2 flex gap-2">
              <Button variant="secondary" size="sm" onClick={() => refetch()}>
                Try again
              </Button>
              <Link to="/cart">
                <Button variant="ghost" size="sm">
                  Back to cart
                </Button>
              </Link>
            </div>
          </Alert>
        )}
      </Container>
    );
  }

  const { lines, totals, sellerCount } = data;
  const mixedSellers = data.blockedReason === MULTI_SELLER_CART;
  const mixedMessage = multiSellerMessage(sellerCount);
  // Several sellers, placed as one order each and paid once.
  const splitCheckout = Boolean(data.multiSellerCheckout) && sellerCount > 1 && !mixedSellers;
  const splitMessage = splitCheckoutMessage(sellerCount);
  const groupTotals = new Map((data.sellerGroups ?? []).map((group) => [group.sellerGroup, group.totals]));

  const handlePlaceOrder = async () => {
    let placed;
    try {
      placed = await placeOrder.mutateAsync({
        shippingAddressId: selectedAddressId,
        note: note.trim() || undefined,
      });
    } catch (refusal) {
      // Not swallowed: the refusal stays on the mutation and is shown above,
      // word for word. Without this catch it ALSO escaped as an unhandled
      // promise rejection on every refused order — a stock refusal included.
      // A mixed cart (changed in another tab since this page loaded): read the
      // summary again so the page explains it and groups the items.
      if (isMultiSellerRefusal(refusal)) refetch();
      return;
    }
    // Straight to payment, and `replace` so the back button cannot return to a
    // checkout whose cart the server has already emptied. Several sellers: the
    // one payment for all of their orders.
    navigate(placed.checkout ? `/checkouts/${placed.checkout.id}/pay` : `/orders/${placed.order.id}/pay`, {
      replace: true,
    });
  };

  return (
    <Container className="flex flex-col gap-6">
      <CheckoutSteps current={1} />
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
          Checkout
        </h1>
        <p className="mt-1.5 text-sm text-muted">
          {lines.length} {lines.length === 1 ? 'item' : 'items'}
          {sellerCount > 1 ? ` from ${sellerCount} sellers` : ''}
        </p>
      </header>

      {mixedSellers && (
        <div data-testid="checkout-multi-seller">
          <Alert tone="warning" title={mixedMessage.title}>
            <p>{mixedMessage.body}</p>
            <div className="mt-3">
              <Link to="/cart">
                <Button size="sm">Go to cart</Button>
              </Link>
            </div>
          </Alert>
        </div>
      )}

      {splitCheckout && (
        <div data-testid="checkout-split-notice">
          <Alert tone="info" title={splitMessage.title}>
            <p>{splitMessage.body}</p>
          </Alert>
        </div>
      )}

      {/* The mixed-cart refusal is explained by the notice above once the summary is read again. */}
      {placeOrder.isError && !(mixedSellers && isMultiSellerRefusal(placeOrder.error)) && (
        <Alert tone="danger">
          <p>{placeOrder.error.message}</p>
          {(placeOrder.error.fieldErrors?.quantity || isMultiSellerRefusal(placeOrder.error)) && (
            <p className="mt-1">
              <Link to="/cart">Review your cart</Link>
            </p>
          )}
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_23rem] lg:gap-8">
        <div className="flex flex-col gap-5">
          <Card>
            <Card.Header
              title="Delivery address"
              action={
                <Link to="/account/addresses" className="text-sm font-semibold">
                  Manage
                </Link>
              }
            />
            <Card.Body>
              {addresses.length === 0 ? (
                <div className="flex flex-col items-start gap-3">
                  <p className="text-sm text-muted">
                    You need a delivery address before you can place an order.
                  </p>
                  <Link to="/account/addresses">
                    <Button size="sm">Add an address</Button>
                  </Link>
                </div>
              ) : (
                <fieldset className="grid gap-3 sm:grid-cols-2">
                  <legend className="sr-only">Choose a delivery address</legend>
                  {addresses.map((address) => (
                    <label
                      key={address.id}
                      className={`flex cursor-pointer gap-3 rounded-xl border p-4 transition-[border-color,background-color,box-shadow] ${
                        selectedAddressId === address.id
                          ? 'border-brand-600 bg-brand-50/70 shadow-[0_0_0_1px_var(--color-brand-600)]'
                          : 'border-border-strong hover:border-ink/35 hover:bg-surface-muted'
                      }`}
                    >
                      <input
                        type="radio"
                        name="shippingAddress"
                        value={address.id}
                        checked={selectedAddressId === address.id}
                        onChange={() => setChosenAddressId(address.id)}
                        className="mt-0.5 size-[1.125rem] shrink-0 cursor-pointer accent-brand-600"
                      />
                      <span className="text-sm">
                        <span className="flex flex-wrap items-center gap-2 font-semibold text-ink">
                          {address.recipientName}
                          {address.isDefault && <Badge tone="brand">Default</Badge>}
                        </span>
                        <span className="mt-1 block leading-relaxed text-muted">{address.singleLine}</span>
                        <span className="block text-muted">{address.recipientPhone}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}
            </Card.Body>
          </Card>

          <Card>
            <Card.Header title="Items" />
            <Card.Body>
              {mixedSellers || splitCheckout ? (
                <div className="flex flex-col gap-5">
                  {linesBySeller(lines).map(({ group, lines: groupLines }) => (
                    <section key={group} aria-label={`Seller ${group}`} data-testid={`checkout-seller-group-${group}`}>
                      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                        {splitCheckout ? `Order ${group} · Seller ${group}` : `Seller ${group}`} ·{' '}
                        {groupLines.length} {groupLines.length === 1 ? 'item' : 'items'}
                      </h3>
                      <ItemList lines={groupLines} stockByProduct={stockByProduct} />
                      {splitCheckout && groupTotals.has(group) && (
                        <SellerTotals totals={groupTotals.get(group)} group={group} />
                      )}
                    </section>
                  ))}
                </div>
              ) : (
                <ItemList lines={lines} stockByProduct={stockByProduct} />
              )}
            </Card.Body>
          </Card>

          <Card>
            <Card.Header title="Order note" description="Optional. Anything the seller should know." />
            <Card.Body>
              <textarea
                value={note}
                onChange={(event) => setNote(event.target.value)}
                maxLength={1000}
                rows={3}
                aria-label="Order note"
                className="w-full rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm text-ink transition-[border-color,box-shadow] hover:border-ink/30 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
              />
            </Card.Body>
          </Card>
        </div>

        <aside className="lg:sticky lg:top-24 lg:self-start">
          <Card className="overflow-hidden">
            <Card.Header title="Order summary" />
            <Card.Body className="flex flex-col gap-2.5 text-sm">
              <Row label="Subtotal" value={formatMoney(totals.subtotal)} />
              <Row label="Tax" value={formatMoney(totals.taxTotal)} />
              <Row
                label="Delivery"
                value={totals.deliveryTotal === 0 ? 'Free' : formatMoney(totals.deliveryTotal)}
              />
              {totals.discountTotal > 0 && (
                <Row label="Discount" value={`− ${formatMoney(totals.discountTotal)}`} />
              )}
              <div className="mt-2 flex items-baseline justify-between border-t border-border-subtle pt-4">
                <span className="font-semibold text-ink">Total</span>
                <span className="font-display text-2xl font-semibold tabular-nums text-ink">
                  {formatMoney(totals.grandTotal)}
                </span>
              </div>
            </Card.Body>
            <Card.Footer className="flex flex-col gap-3">
              <p className="text-xs leading-relaxed text-muted" data-testid="checkout-policy-notice">
                By placing this order you agree to the{' '}
                <Link to="/terms">Terms &amp; Conditions</Link>, and confirm you have read the{' '}
                <Link to="/cancellation-policy">Cancellation Policy</Link>,{' '}
                <Link to="/refund-policy">Refund Policy</Link> and{' '}
                <Link to="/return-replacement-policy">Return &amp; Replacement Policy</Link>.
              </p>
              <Button
                fullWidth
                size="lg"
                onClick={handlePlaceOrder}
                isLoading={placeOrder.isPending}
                disabled={!selectedAddressId || addresses.length === 0 || mixedSellers}
              >
                Place order
              </Button>
              {mixedSellers ? (
                <p className="text-center text-xs leading-relaxed text-muted">
                  Each order can contain items from one seller only. Change your cart to continue.
                </p>
              ) : splitCheckout ? (
                <p className="text-center text-xs leading-relaxed text-muted">
                  Your {sellerCount} orders are created and their stock reserved at this step; you pay
                  for all of them in one payment on the next. Nothing is charged until the payment
                  provider confirms it.
                </p>
              ) : (
                <p className="text-center text-xs leading-relaxed text-muted">
                  Your order is created and its stock reserved at this step; you pay on the next
                  one. Nothing is charged until the payment provider confirms it.
                </p>
              )}
            </Card.Footer>
          </Card>
        </aside>
      </div>
    </Container>
  );
}

/** The priced lines, as the server sent them. */
function ItemList({ lines, stockByProduct }) {
  return (
    <ul className="flex flex-col divide-y divide-border-subtle">
      {lines.map((line) => (
        <li key={line.productId} className="flex gap-4 py-4 first:pt-0 last:pb-0">
          <div className="size-16 shrink-0 overflow-hidden rounded-xl bg-surface-sunken ring-1 ring-ink/5">
            <ProductImage src={line.image} alt={line.name} compact />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink">{line.name}</p>
            <p className="text-xs text-muted">
              {line.quantity} × {formatMoney(line.unitPrice)}
              {line.taxRateBasisPoints > 0 && ` · ${formatRate(line.taxRateBasisPoints)} tax`}
            </p>
            <StockBadge availability={stockByProduct.get(line.productId)} className="mt-1" />
          </div>
          <p className="text-sm font-bold tabular-nums text-ink">{formatMoney(line.lineTotal)}</p>
        </li>
      ))}
    </ul>
  );
}

/** One seller's order, as the server priced it: its own subtotal, tax and delivery. */
function SellerTotals({ totals, group }) {
  return (
    <dl
      className="mt-3 flex flex-col gap-1.5 rounded-xl bg-surface-muted px-4 py-3 text-xs"
      data-testid={`checkout-seller-totals-${group}`}
    >
      <Row label="Subtotal" value={formatMoney(totals.subtotal)} />
      <Row label="Tax" value={formatMoney(totals.taxTotal)} />
      <Row label="Delivery" value={totals.deliveryTotal === 0 ? 'Free' : formatMoney(totals.deliveryTotal)} />
      <div className="flex items-baseline justify-between gap-3 border-t border-border-subtle pt-1.5 font-semibold">
        <span className="text-ink">Order {group} total</span>
        <span className="tabular-nums text-ink">{formatMoney(totals.grandTotal)}</span>
      </div>
    </dl>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="tabular-nums text-ink">{value}</span>
    </div>
  );
}

export default Checkout;
