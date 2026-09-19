import { useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { useAuth } from '@/features/auth/useAuth';
import { useAddToCart } from '@/features/cart/useCart';
import {
  useWishlistStatus,
  useAddToWishlist,
  useRemoveFromWishlist,
} from '@/features/wishlist/useWishlist';
import { StockStatus } from '@/features/catalog/StockLabel';
import { isOutOfStock } from '@/features/catalog/availability';
import { cn } from '@/lib/cn';

/**
 * Add-to-cart and save controls for a product page.
 *
 * The quantity box starts at the product's B2C minimum, which the server sent.
 * It is a convenience, not a rule — the server revalidates the quantity on
 * every add, so editing this input cannot get past a minimum or a cap.
 *
 * A signed-out visitor is sent to sign in and returned here afterwards, rather
 * than being shown a control that fails when pressed.
 *
 * Stock is shown beside the controls, as the server's band. When the product is
 * out of stock the quantity and Add to cart are disabled, so nobody is walked
 * to a checkout that will refuse them — Save for later stays, for when it is
 * back. That is a courtesy and not a gate: the band can be stale, and whether
 * an order goes through is still decided by checkout's reservation against
 * live stock. No exact count is shown or enforced here, because the storefront
 * is not given one.
 */

/**
 * The most one add may carry: the server's own cap
 * (server/src/modules/customer/cart/cart.validation.js), repeated here only so
 * the reason can be given before a request instead of after one.
 */
const MAX_QUANTITY = 99;

/**
 * What is wrong with the quantity as typed, or null when nothing is.
 *
 * `type="number"` with `min` and `max` only shapes the spinner: a person can
 * still clear the box, or type 0, -3, 1.5 or 100. The value used to go through
 * `Number()`, so an empty box sent 0, and the server's 422 came back as
 * "Request validation failed" with its actual reason out of sight — four tries
 * in a row before one landed. Nothing is clamped here: the number a person
 * typed is checked and explained, never quietly swapped for a different one.
 */
function quantityProblem(text, minimum) {
  const trimmed = text.trim();
  if (trimmed === '') return 'Enter a quantity.';

  const value = Number(trimmed);
  if (!Number.isInteger(value)) return 'Quantity must be a whole number.';
  if (value < 1) return 'Quantity must be at least 1.';
  if (value < minimum) return `This product sells in minimums of ${minimum}.`;
  if (value > MAX_QUANTITY) return `You can add at most ${MAX_QUANTITY} at a time.`;
  return null;
}

export function ProductActions({ product }) {
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const quantityErrorId = useId();
  const stockId = useId();

  const minimum = product.b2c?.minimumOrderQuantity ?? 1;
  // The text as typed, so an empty or half-typed box is never mistaken for 0.
  const [quantityText, setQuantityText] = useState(String(minimum));

  const addToCart = useAddToCart();
  const { data: isSaved } = useWishlistStatus(product.id);
  const save = useAddToWishlist();
  const unsave = useRemoveFromWishlist();

  const soldOut = isOutOfStock(product.availability);
  // Nothing can be added, so there is no quantity to explain.
  const localProblem = soldOut ? null : quantityProblem(quantityText, minimum);
  // The server still checks every add. When it refuses the quantity, its reason
  // belongs beside the quantity, not behind "Request validation failed".
  const serverProblem = addToCart.error?.fieldErrors?.quantity ?? null;
  const quantityError = localProblem ?? serverProblem;

  const error = (serverProblem ? null : addToCart.error) || save.error || unsave.error;
  const busy = addToCart.isPending || save.isPending || unsave.isPending;

  const requireAuth = () => {
    navigate('/login', { state: { from: { pathname: `/products/${product.id}` } } });
  };

  const handleQuantityChange = (event) => {
    setQuantityText(event.target.value);
    // A refusal described the number that was sent, not the one now typed.
    if (addToCart.error) addToCart.reset();
  };

  const handleAdd = () => {
    if (soldOut) return undefined;
    if (!isAuthenticated) return requireAuth();
    if (localProblem) return undefined;
    return addToCart.mutate({ productId: product.id, quantity: Number(quantityText.trim()) });
  };

  const handleToggleSave = () => {
    if (!isAuthenticated) return requireAuth();
    return isSaved ? unsave.mutate(product.id) : save.mutate({ productId: product.id });
  };

  return (
    <div className="flex flex-col gap-4">
      {error && <Alert tone="danger">{error.message}</Alert>}
      {addToCart.isSuccess && !error && (
        <Alert tone="success">
          Added to your cart.{' '}
          <button
            type="button"
            onClick={() => navigate('/cart')}
            className="cursor-pointer border-0 bg-transparent p-0 font-semibold underline underline-offset-2"
          >
            View cart
          </button>
        </Alert>
      )}

      <StockStatus availability={product.availability} id={stockId} />

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1.5 text-sm font-semibold text-ink">
          Quantity
          <input
            type="number"
            inputMode="numeric"
            min={minimum}
            max={MAX_QUANTITY}
            step={1}
            value={soldOut ? '0' : quantityText}
            onChange={handleQuantityChange}
            disabled={soldOut}
            aria-invalid={quantityError ? true : undefined}
            aria-describedby={quantityError ? quantityErrorId : soldOut ? stockId : undefined}
            className={cn(
              'h-12 w-24 rounded-full border bg-surface px-4 text-center text-[0.9375rem] font-semibold text-ink tabular-nums',
              'focus:outline-none focus:ring-4 disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-muted',
              quantityError
                ? 'border-danger focus:ring-danger/15'
                : 'border-border-strong focus:border-brand-600 focus:ring-brand-600/15',
            )}
          />
        </label>

        <Button
          onClick={handleAdd}
          isLoading={addToCart.isPending}
          disabled={busy || soldOut || Boolean(localProblem)}
          aria-describedby={soldOut ? stockId : undefined}
          size="lg"
          className="min-w-[10.5rem] flex-1 sm:flex-none"
        >
          Add to cart
        </Button>

        <Button
          variant="secondary"
          size="lg"
          onClick={handleToggleSave}
          disabled={busy}
          aria-pressed={Boolean(isSaved)}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill={isSaved ? 'currentColor' : 'none'}
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinejoin="round"
            className={cn('size-[1.125rem]', isSaved && 'text-danger')}
          >
            <path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2Z" />
          </svg>
          {isSaved ? 'Saved' : 'Save for later'}
        </Button>
      </div>

      {quantityError && (
        <p id={quantityErrorId} role="alert" className="text-sm text-danger">
          {quantityError}
        </p>
      )}

      {soldOut && (
        <p className="text-sm text-muted">
          This product can’t be added to your cart right now. Save it for later to find it
          again.
        </p>
      )}

      {minimum > 1 && !soldOut && (
        <p className="text-xs text-muted">This product sells in minimums of {minimum}.</p>
      )}
    </div>
  );
}

export default ProductActions;
