import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { useAddToCart } from '@/features/cart/useCart';
import { isOutOfStock } from '@/features/catalog/availability';

/**
 * Adding ONE product to the cart — the single implementation every "Add to
 * cart" in the storefront goes through: the product page, a catalogue card and
 * the quick view.
 *
 *   - a sold-out product adds nothing (the band can be stale; checkout still
 *     decides, but nobody is walked towards a refusal),
 *   - a signed-out visitor is sent to sign in and brought back to the product,
 *   - otherwise the cart's own mutation runs, which writes the server's new
 *     cart into the cache.
 *
 * `add()` with no quantity adds the product's own B2C minimum, which is what a
 * card or quick view means by "Add to cart".
 */
export function useAddProductToCart(product) {
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const mutation = useAddToCart();

  const soldOut = isOutOfStock(product.availability);
  const minimum = product.b2c?.minimumOrderQuantity ?? 1;

  const requireAuth = () => {
    navigate('/login', { state: { from: { pathname: `/products/${product.id}` } } });
  };

  const add = (quantity = minimum) => {
    if (soldOut) return undefined;
    if (!isAuthenticated) return requireAuth();
    return mutation.mutate({ productId: product.id, quantity });
  };

  return { add, requireAuth, soldOut, minimum, isAuthenticated, mutation };
}

export default useAddProductToCart;
