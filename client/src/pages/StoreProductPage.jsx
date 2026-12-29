import { useEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { storeProductPath, usePublicStoreProduct } from '@/features/stores/usePublicStore';
import { StoreThemeProvider } from '@/features/stores/StoreThemeProvider';
import { StoreFooter, StoreMenu } from '@/features/stores/StoreNav';
import { ProductDetail } from '@/pages/ProductDetail';
import { StoreNotFound } from '@/pages/StorePage';

/**
 * ==========================================================================
 *  A STORE'S PRODUCT (SaaS S4b) — /store/:slug/products/:ref
 * ==========================================================================
 *
 * `ref` is the product's store handle (or its id, for a product without one
 * yet). The server finds it ONLY among this store's products on sale; the
 * page then shows the usual product page, with a way back to the store. Cart
 * and checkout are the marketplace's own.
 *
 * Opened by id while a handle exists, or by an address the store gave up (S5),
 * the address is swapped for the current, readable one.
 */
export function StoreProductPage() {
  const { slug = '', ref = '' } = useParams();
  const navigate = useNavigate();
  const found = usePublicStoreProduct(slug, ref);
  const handle = found.data?.handle;
  const current = found.data?.store?.slug;

  // The readable address: the store's current one (S5), and the handle when there is one.
  useEffect(() => {
    if (!current) return;
    const target = handle ?? ref;
    if (current !== slug || target !== ref) navigate(storeProductPath(current, target), { replace: true });
  }, [current, handle, ref, slug, navigate]);

  if (found.isPending) return <PageLoader label="Loading product…" />;

  if (found.isError && found.error?.code === 'STORE_NOT_FOUND') return <StoreNotFound />;
  if (found.isError && found.error?.status === 404) return <ProductNotInStore slug={slug} />;
  if (found.isError) {
    return (
      <Container className="py-10">
        <div data-testid="store-product-error">
          <Alert tone="danger" title="Could not load this product">
            {found.error.message}{' '}
            <button type="button" className="font-semibold underline" onClick={() => found.refetch()}>
              Try again
            </button>
          </Alert>
        </div>
      </Container>
    );
  }

  const { product, store } = found.data;
  // S6a. The store's published theme, as on its home page.
  return (
    <StoreThemeProvider theme={store.theme} data-testid="store-theme">
      <Container className="flex flex-col gap-3 pt-4">
        <p className="text-sm text-muted" data-testid="store-product-store">
          Sold by{' '}
          <Link to={store.path} className="font-semibold" data-testid="store-product-store-link">
            {store.name}
          </Link>
        </p>
        {/* S6c. The store's menu and footer, as on its other pages. */}
        <StoreMenu navigation={store.navigation} />
      </Container>
      <ProductDetail productId={product.id} />
      {store.navigation && (
        <Container className="pb-8">
          <StoreFooter navigation={store.navigation} storeName={store.name} />
        </Container>
      )}
    </StoreThemeProvider>
  );
}

function ProductNotInStore({ slug }) {
  useDocumentTitle('Product not available');
  return (
    <Container className="flex flex-col items-center gap-4 py-20 text-center">
      <div data-testid="store-product-not-found" className="flex flex-col items-center gap-4">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Product not available</h1>
        <p className="max-w-md text-sm text-muted">
          This store does not sell this product right now, or the link is wrong.
        </p>
        <Link to={`/store/${encodeURIComponent(slug)}`}>
          <Button variant="secondary">Back to the store</Button>
        </Link>
      </div>
    </Container>
  );
}

export default StoreProductPage;
