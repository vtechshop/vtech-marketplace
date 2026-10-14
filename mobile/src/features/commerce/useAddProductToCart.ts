import { useRouter } from 'expo-router';
import { useAuth } from '../../auth/AuthProvider';
import { useAddToCart } from './useCommerce';
import type { ProductDTO } from '../../api/types';
import { useToast } from '../../ui/Toast';

/**
 * Add one product to the cart — the same rules the website's card follows
 * (`client/src/features/cart/useAddProductToCart.js`), in one place so that a
 * card in a list and a button anywhere else cannot disagree about them.
 *
 *   SOLD OUT       nothing is sent. The server said the product is out of stock
 *                  (`product.availability`), so the button says so instead.
 *
 *   SIGNED OUT     the cart belongs to an account, so the shopper is sent to
 *                  sign in and brought back to the product afterwards.
 *
 *   THE QUANTITY   the product's own minimum (`b2c.minimumOrderQuantity`), never
 *                  a number written here. A product sold in sixes is added six
 *                  at a time; the server refuses fewer.
 *
 * Nothing about whether the product may be bought is decided here beyond not
 * asking for what the server has already ruled out. The server prices the line,
 * checks the minimum and the retail channel again, and its refusal is handed
 * back to be shown — `mutation.error` — rather than swallowed.
 *
 * RETAIL ONLY. A product with no retail offer (`b2c` is null — it is sold
 * wholesale, through a quotation) cannot be added to a cart, and `canAdd` is
 * false for it. Wholesale buying does not go through this at all.
 */
export function useAddProductToCart(product: ProductDTO) {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  const mutation = useAddToCart();
  const toast = useToast();

  const retail = Boolean(product.b2c);
  // The server's own answer. Absent means "not said", which is not "sold out".
  const soldOut = product.availability?.inStock === false;
  const minimum = Math.max(1, product.b2c?.minimumOrderQuantity ?? 1);

  /**
   * `quantity` is for a screen with a quantity box; a card passes nothing and gets
   * the minimum. Anything below the minimum is refused by the server, and is not
   * sent from here either.
   */
  const add = (quantity: number = minimum) => {
    // One at a time: a second tap while the first is in flight sends nothing.
    if (!retail || soldOut || mutation.isPending) return;

    if (!isAuthenticated) {
      router.push({ pathname: '/(auth)/login', params: { next: `/product/${product.id}` } });
      return;
    }

    mutation.mutate(
      { productId: product.id, quantity: Math.max(minimum, Math.floor(quantity)) },
      {
        // Only once the SERVER has said yes. The button's own "Added to cart"
        // stays as the website has it; this is the same news where it cannot be
        // missed, with the way to the cart — which is offered, never taken.
        onSuccess: () =>
          toast.show({
            message: 'Added to cart',
            detail: product.name ?? undefined,
            actionLabel: 'View cart',
            onAction: () => router.push('/(tabs)/cart'),
          }),
      },
    );
  };

  return { add, canAdd: retail, soldOut, minimum, mutation };
}

export default useAddProductToCart;
