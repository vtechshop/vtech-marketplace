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
      <Container className="flex flex-col gap-4">
        <SkeletonRows rows={4} label="Loading your saved items…" />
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
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Saved items</h1>
        <p className="mt-1.5 text-sm text-muted">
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
        <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {items.map((item) => (
            <li key={item.id}>
              <Card
                className={`flex h-full flex-col overflow-hidden ${item.available ? '' : 'opacity-75'}`}
              >
                <div className="aspect-[4/3] overflow-hidden bg-surface-sunken">
                  <ProductImage
                    src={item.product?.image}
                    alt={item.product?.name ?? ''}
                  />
                </div>
                <Card.Body className="flex flex-1 gap-3">
                  <div className="min-w-0 flex-1">
                    {item.available ? (
                      <Link
                        to={`/products/${item.productId}`}
                        className="line-clamp-2 text-[0.9375rem] font-semibold leading-snug text-ink no-underline hover:underline"
                      >
                        {item.product.name}
                      </Link>
                    ) : (
                      <p className="text-[0.9375rem] font-semibold text-ink">No longer available</p>
                    )}

                    {item.product?.brand && (
                      <p className="mt-0.5 text-xs font-semibold uppercase tracking-[0.08em] text-muted">{item.product.brand}</p>
                    )}

                    {item.available ? (
                      <p className="mt-2 text-base font-bold tabular-nums text-ink">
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

                <Card.Footer className="flex flex-wrap justify-end gap-2">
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
