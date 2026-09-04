import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import {
  useWishlist,
  useRemoveFromWishlist,
  useMoveToCart,
} from '@/features/wishlist/useWishlist';

/**
 * Saved products.
 *
 * An item whose product has been unpublished stays listed and is marked
 * unavailable rather than disappearing — a shopper who saved something and
 * later finds it silently gone assumes the site lost it.
 */
export function Wishlist() {
  useDocumentTitle('Saved items');

  const { data, isPending, isError, error, refetch } = useWishlist();
  const removeItem = useRemoveFromWishlist();
  const moveToCart = useMoveToCart();

  const busy = removeItem.isPending || moveToCart.isPending;
  const mutationError = removeItem.error || moveToCart.error;

  if (isPending) {
    return (
      <Container className="flex items-center gap-2 py-16 text-sm text-muted">
        <Spinner size="sm" /> Loading your saved items…
      </Container>
    );
  }

  if (isError) {
    return (
      <Container className="py-8">
        <Alert tone="danger" title="Could not load your saved items">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      </Container>
    );
  }

  const items = data?.items ?? [];

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold text-ink">Saved items</h1>
        <p className="mt-1 text-sm text-muted">
          {items.length} {items.length === 1 ? 'product' : 'products'} saved for later.
        </p>
      </header>

      {mutationError && <Alert tone="danger">{mutationError.message}</Alert>}

      {items.length === 0 ? (
        <EmptyState
          title="Nothing saved yet"
          description="Save products while you browse and they will wait here."
          action={
            <Link to="/products">
              <Button>Browse products</Button>
            </Link>
          }
        />
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => (
            <li key={item.id}>
              <Card className={item.available ? undefined : 'opacity-75'}>
                <Card.Body className="flex gap-3">
                  <div className="size-20 shrink-0 overflow-hidden rounded-md bg-surface-muted">
                    {item.product?.image ? (
                      <img
                        src={item.product.image}
                        alt={item.product.name}
                        className="size-full object-cover"
                      />
                    ) : (
                      <div className="flex size-full items-center justify-center text-[10px] text-muted">
                        No image
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    {item.available ? (
                      <Link
                        to={`/products/${item.productId}`}
                        className="line-clamp-2 text-sm font-medium text-ink no-underline hover:underline"
                      >
                        {item.product.name}
                      </Link>
                    ) : (
                      <p className="text-sm font-medium text-ink">No longer available</p>
                    )}

                    {item.product?.brand && (
                      <p className="text-xs text-muted">{item.product.brand}</p>
                    )}

                    {item.available ? (
                      <p className="mt-1 text-sm font-semibold tabular-nums text-ink">
                        {formatMoney(item.product.price)}
                      </p>
                    ) : (
                      <p className="mt-1">
                        <Badge tone="warning">Unavailable</Badge>
                      </p>
                    )}

                    {item.note && <p className="mt-1 text-xs italic text-muted">{item.note}</p>}
                  </div>
                </Card.Body>

                <Card.Footer className="flex justify-end gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeItem.mutate(item.productId)}
                    disabled={busy}
                  >
                    Remove
                  </Button>
                  <Button
                    size="sm"
                    disabled={!item.available || busy}
                    onClick={() =>
                      moveToCart.mutate({
                        productId: item.productId,
                        quantity: item.product?.minimumQuantity ?? 1,
                      })
                    }
                  >
                    Move to cart
                  </Button>
                </Card.Footer>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </Container>
  );
}

export default Wishlist;
