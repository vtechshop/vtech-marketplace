import { useState } from 'react';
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
export function ProductActions({ product }) {
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();

  const minimum = product.b2c?.minimumOrderQuantity ?? 1;
  const [quantity, setQuantity] = useState(minimum);

  const addToCart = useAddToCart();
  const { data: isSaved } = useWishlistStatus(product.id);
  const save = useAddToWishlist();
  const unsave = useRemoveFromWishlist();

  const error = addToCart.error || save.error || unsave.error;
  const busy = addToCart.isPending || save.isPending || unsave.isPending;

  const requireAuth = () => {
    navigate('/login', { state: { from: { pathname: `/products/${product.id}` } } });
  };

  const handleAdd = () => {
    if (!isAuthenticated) return requireAuth();
    return addToCart.mutate({ productId: product.id, quantity });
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
            min={minimum}
            max={99}
            value={quantity}
            onChange={(event) => setQuantity(Number(event.target.value))}
            className="h-10 w-24 rounded-lg border border-border-subtle bg-white px-3 text-sm text-ink"
          />
        </label>

        <Button onClick={handleAdd} isLoading={addToCart.isPending} disabled={busy} size="lg">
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

      {minimum > 1 && (
        <p className="text-xs text-muted">This product sells in minimums of {minimum}.</p>
      )}
    </div>
  );
}

export default ProductActions;
