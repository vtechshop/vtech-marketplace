import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useProduct, useRelatedProducts } from '@/features/catalog/useCatalog';
import { ProductCard } from '@/features/catalog/ProductCard';
import { ProductActions } from '@/features/cart/ProductActions';
import { formatMoney } from '@/lib/money';

/**
 * Product detail.
 *
 * Availability, delivery and returns are shown exactly as the server reported
 * them. Nothing on this page decides whether a product can be bought — that is
 * checkout's job, server-side, against live stock (§43).
 *
 * A wholesale-only listing never reaches this page: the API 404s it for a
 * retail audience, so there is no client-side branch to forget.
 */
export function ProductDetail() {
  const { productId } = useParams();
  const { data: product, isPending, isError, error } = useProduct(productId);
  /**
   * Phase M. Deterministic, derived from the catalogue — same category, then
   * same brand, then similar price. Not behavioural: this platform does not
   * collect the view data that would make a "customers also viewed" honest, and
   * inventing one would be a claim about data we do not have.
   *
   * Subject to the same visibility rules, so nothing unbuyable is recommended.
   */
  const { data: related } = useRelatedProducts(productId, 6);
  const [activeImage, setActiveImage] = useState(0);

  useDocumentTitle(product?.name);

  if (isPending) return <PageLoader label="Loading product…" />;

  if (isError) {
    const notFound = error.status === 404;
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-xl font-semibold text-ink">
          {notFound ? 'Product not available' : 'Could not load this product'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {notFound ? 'This product is no longer on sale, or the link is wrong.' : error.message}
        </p>
        <Link to="/products">
          <Button variant="secondary">Browse all products</Button>
        </Link>
      </Container>
    );
  }

  const { b2c } = product;
  const effective = b2c?.offerPrice ?? b2c?.retailPrice ?? null;
  const hasOffer = b2c?.offerPrice != null && b2c.offerPrice < b2c.mrp;
  const discountPercent = hasOffer ? Math.round(((b2c.mrp - b2c.offerPrice) / b2c.mrp) * 100) : 0;

  const images = product.media?.filter((asset) => asset.kind === 'IMAGE') ?? [];

  return (
    <Container className="flex flex-col gap-8">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/products">All products</Link>
        <span aria-hidden="true"> / </span>
        <span className="text-ink">{product.name}</span>
      </nav>

      <div className="grid gap-8 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          <div className="aspect-square overflow-hidden rounded-card border border-border-subtle bg-surface-muted">
            {images.length > 0 ? (
              <img
                src={images[activeImage]?.url}
                alt={images[activeImage]?.alt || product.name}
                className="size-full object-cover"
              />
            ) : (
              <div className="flex size-full items-center justify-center text-sm text-muted">
                No image available
              </div>
            )}
          </div>

          {images.length > 1 && (
            <ul className="flex flex-wrap gap-2">
              {images.map((image, index) => (
                <li key={image.url}>
                  <button
                    type="button"
                    onClick={() => setActiveImage(index)}
                    aria-label={`View image ${index + 1}`}
                    aria-current={index === activeImage}
                    className={`size-16 overflow-hidden rounded-md border-2 ${
                      index === activeImage ? 'border-brand-600' : 'border-border-subtle'
                    }`}
                  >
                    <img src={image.url} alt="" className="size-full object-cover" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex flex-col gap-4">
          <div>
            {product.brand && (
              <p className="text-sm uppercase tracking-wide text-muted">{product.brand}</p>
            )}
            <h1 className="mt-1 text-2xl font-semibold text-ink">{product.name}</h1>
            {product.shortDescription && (
              <p className="mt-2 text-sm text-muted">{product.shortDescription}</p>
            )}
          </div>

          <div className="flex flex-wrap items-baseline gap-3">
            <span className="text-3xl font-semibold text-ink">{formatMoney(effective)}</span>
            {hasOffer && (
              <>
                <span className="text-base text-muted line-through">{formatMoney(b2c.mrp)}</span>
                <Badge tone="danger">{discountPercent}% off</Badge>
              </>
            )}
          </div>

          {b2c?.taxRateBasisPoints > 0 && (
            <p className="-mt-2 text-xs text-muted">
              Inclusive of {b2c.taxRateBasisPoints / 100}% tax
            </p>
          )}

          <ProductActions product={product} />

          <dl className="grid gap-3 sm:grid-cols-2">
            <Field label="SKU" value={product.sku} />
            <Field label="Sold in" value={b2c?.unit ?? '—'} />
            {b2c?.estimatedDeliveryDays != null && (
              <Field label="Delivery" value={`About ${b2c.estimatedDeliveryDays} days`} />
            )}
            {b2c?.deliveryChargeMinor != null && (
              <Field
                label="Delivery charge"
                value={b2c.deliveryChargeMinor === 0 ? 'Free' : formatMoney(b2c.deliveryChargeMinor)}
              />
            )}
            <Field
              label="Returns"
              value={
                b2c?.returnAvailable ? `${b2c.returnWindowDays}-day return window` : 'Not returnable'
              }
            />
            <Field
              label="Replacement"
              value={b2c?.replacementAvailable ? 'Available' : 'Not available'}
            />
          </dl>

          {b2c?.freeDeliveryThresholdMinor != null && (
            <p className="text-sm text-muted">
              Free delivery on orders over {formatMoney(b2c.freeDeliveryThresholdMinor)}.
            </p>
          )}
        </div>
      </div>

      {product.description && (
        <Card>
          <Card.Header title="About this product" />
          <Card.Body>
            <p className="whitespace-pre-line text-sm text-ink">{product.description}</p>
          </Card.Body>
        </Card>
      )}

      {product.features?.length > 0 && (
        <Card>
          <Card.Header title="Key features" />
          <Card.Body>
            <ul className="list-inside list-disc text-sm text-ink">
              {product.features.map((feature) => (
                <li key={feature}>{feature}</li>
              ))}
            </ul>
          </Card.Body>
        </Card>
      )}

      {product.specifications?.length > 0 && (
        <Card>
          <Card.Header title="Specifications" />
          <Card.Body className="overflow-x-auto">
            <table className="w-full text-sm">
              <tbody>
                {product.specifications.map((spec) => (
                  <tr key={spec.key} className="border-b border-border-subtle last:border-0">
                    <th scope="row" className="py-2 pr-4 text-left font-medium text-muted">
                      {spec.key}
                    </th>
                    <td className="py-2 text-ink">{spec.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card.Body>
        </Card>
      )}

      {related?.products?.length > 0 && (
        <section className="mt-8 flex flex-col gap-3">
          <h2 className="text-lg font-semibold text-ink">Related products</h2>
          <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            {related.products.map((item) => (
              <li key={item.id}>
                <ProductCard product={item} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </Container>
  );
}

function Field({ label, value }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm text-ink">{value}</dd>
    </div>
  );
}

export default ProductDetail;
