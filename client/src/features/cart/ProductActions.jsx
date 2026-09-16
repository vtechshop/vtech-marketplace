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

  const minimum = product.b2c?.minimumOrderQuantity ?? 1;
  // The text as typed, so an empty or half-typed box is never mistaken for 0.
  const [quantityText, setQuantityText] = useState(String(minimum));

  const addToCart = useAddToCart();
  const { data: isSaved } = useWishlistStatus(product.id);
  const save = useAddToWishlist();
  const unsave = useRemoveFromWishlist();

  const localProblem = quantityProblem(quantityText, minimum);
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
    if (!isAuthenticated) return requireAuth();
    if (localProblem) return undefined;
    return addToCart.mutate({ productId: product.id, quantity: Number(quantityText.trim()) });
  };

  const handleToggleSave = () => {
    if (!isAuthenticated) return requireAuth();
    return isSaved ? unsave.mutate(product.id) : save.mutate({ productId: product.id });
  };

  return (
    <div className="flex flex-col gap-3">
      {error && <Alert tone="danger">{error.message}</Alert>}
      {addToCart.isSuccess && !error && (
        <Alert tone="success">
          Added to your cart.{' '}
          <button
            type="button"
            onClick={() => navigate('/cart')}
            className="cursor-pointer border-0 bg-transparent p-0 underline"
          >
            View cart
          </button>
        </Alert>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
          Quantity
          <input
            type="number"
            inputMode="numeric"
            min={minimum}
            max={MAX_QUANTITY}
            step={1}
            value={quantityText}
            onChange={handleQuantityChange}
            aria-invalid={quantityError ? true : undefined}
            aria-describedby={quantityError ? quantityErrorId : undefined}
            className={cn(
              'h-10 w-24 rounded-lg border bg-white px-3 text-sm text-ink',
              quantityError ? 'border-danger' : 'border-border-subtle',
            )}
          />
        </label>

        <Button
          onClick={handleAdd}
          isLoading={addToCart.isPending}
          disabled={busy || Boolean(localProblem)}
          size="lg"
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
          {isSaved ? 'Saved' : 'Save for later'}
        </Button>
      </div>

      {quantityError && (
        <p id={quantityErrorId} role="alert" className="text-sm text-danger">
          {quantityError}
        </p>
      )}

      {minimum > 1 && (
        <p className="text-xs text-muted">This product sells in minimums of {minimum}.</p>
      )}
    </div>
  );
}

export default ProductActions;
