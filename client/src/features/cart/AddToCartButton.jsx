import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { useAddProductToCart } from '@/features/cart/useAddProductToCart';
import { cn } from '@/lib/cn';

/**
 * The compact "Add to cart" for a catalogue card: one tap adds the product's
 * minimum, through the same `useAddProductToCart` the product page uses — so a
 * signed-out visitor goes to sign in, a sold-out product cannot be added, and
 * the cart's own mutation does the work.
 *
 * The line under the button is where the outcome is said — "View cart" once it
 * is in, or the server's reason when it was refused — and it keeps its height
 * either way, so a card never grows out of line with its neighbours.
 */
export function AddToCartButton({ product, className }) {
  const { add, soldOut, mutation } = useAddProductToCart(product);

  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <Button
        size="sm"
        fullWidth
        onClick={() => add()}
        isLoading={mutation.isPending}
        disabled={soldOut || mutation.isPending}
        aria-label={soldOut ? `Out of stock: ${product.name}` : `Add to cart: ${product.name}`}
      >
        {soldOut ? 'Out of stock' : mutation.isSuccess ? 'Added to cart' : 'Add to cart'}
      </Button>
      {/* A polite live region, deliberately WITHOUT role="status": across this
          app that role marks a loading state, and a card's permanent outcome
          line would read as "still loading" to anything waiting for one to end. */}
      <p aria-live="polite" className="min-h-4 text-center text-xs leading-4">
        {mutation.isSuccess && (
          <Link to="/cart" className="font-semibold text-brand-700 underline-offset-2 hover:underline">
            View cart
          </Link>
        )}
        {mutation.error && <span className="text-danger">{mutation.error.message}</span>}
      </p>
    </div>
  );
}

export default AddToCartButton;
