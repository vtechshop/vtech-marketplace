import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useProduct, useRelatedProducts } from '@/features/catalog/useCatalog';
import { ProductCard } from '@/features/catalog/ProductCard';
import { ProductImage } from '@/features/catalog/ProductImage';
import { ProductImageZoom } from '@/features/catalog/ProductImageZoom';
import { ImageViewer } from '@/features/catalog/ImageViewer';
import { warrantyLabel, warrantyProvider } from '@/features/catalog/warranty';
import { ProductReviews } from '@/features/reviews/ProductReviews';
import { ProductActions } from '@/features/cart/ProductActions';
import { hasWholesaleListing, wholesalePath } from '@/features/catalog/crossMode';
import { useAuth } from '@/features/auth/useAuth';
import { formatMoney } from '@/lib/money';

/**
 * Product detail.
 *
 * Availability, delivery and returns are shown exactly as the server reported
 * them. Stock is the server's band ("Out of stock", "Only a few left"), and an
 * out-of-stock product has its Add to cart disabled as a courtesy — but nothing
 * on this page decides whether a product can be bought. That is checkout's job,
 * server-side, against live stock (§43).
 *
 * A wholesale-only listing never reaches this page: the API 404s it for a
 * retail audience, so there is no client-side branch to forget.
 */
export function ProductDetail({ productId: givenId } = {}) {
  // A store's product page (SaaS S4b) passes the id it resolved from the handle.
  const params = useParams();
  const productId = givenId ?? params.productId;
  const { isAuthenticated } = useAuth();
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
  const [viewerOpen, setViewerOpen] = useState(false);

  useDocumentTitle(product?.name);

  if (isPending) return <PageLoader label="Loading product…" />;

  if (isError) {
    const notFound = error.status === 404;
    return (
      <Container className="flex flex-col items-center gap-4 py-20 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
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

  /**
   * OFFERED TO ANYONE WHO CAN OPEN THE PAGE IT POINTS AT.
   *
   * This used to require `b2b:quote:request`, back when that one permission
   * guarded the whole wholesale wing — so the link was hidden from everybody
   * who was not already a business buyer. Wholesale browsing is now a base
   * right (`b2b:catalog:read`), and the condition has to follow the thing it
   * predicts: the wholesale page refuses only a SIGNED-OUT visitor now, so a
   * session is the whole test.
   *
   * Still gated on something, deliberately. The retail page is public, and
   * `/b2b/products/:id` is not — offering the link to a signed-out reader
   * would promise a page that bounces them to sign in.
   *
   * Nothing here grants a permission: requesting a quote, negotiating and
   * ordering are unchanged and still refuse this account.
   */
  const showWholesale = hasWholesaleListing(product) && isAuthenticated;

  return (
    <Container className="flex flex-col gap-10">
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm text-muted">
        <Link to="/products" className="shrink-0 font-semibold">
          All products
        </Link>
        <span aria-hidden="true" className="text-border-strong">
          /
        </span>
        <span className="truncate text-ink">{product.name}</span>
      </nav>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-12">
        <div className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-24 lg:self-start">
          {/* Switching thumbnails resets the zoom inside the component. */}
          <ProductImageZoom
            src={images[activeImage]?.url}
            alt={images[activeImage]?.alt || product.name}
            onOpen={() => setViewerOpen(true)}
          />

          {images.length > 1 && (
            <ul className="flex flex-wrap gap-2.5">
              {images.map((image, index) => (
                <li key={image.url}>
                  <button
                    type="button"
                    onClick={() => setActiveImage(index)}
                    aria-label={`View image ${index + 1}`}
                    aria-current={index === activeImage}
                    className={`size-18 cursor-pointer overflow-hidden rounded-xl bg-surface-sunken ring-2 transition-shadow ${
                      index === activeImage
                        ? 'ring-brand-600 ring-offset-2'
                        : 'ring-transparent hover:ring-border-strong'
                    }`}
                  >
                    <ProductImage src={image.url} compact />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-6">
          <div>
            {product.brand && (
              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-brand-700">
                {product.brand}
              </p>
            )}
            <h1 className="mt-2 text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2.125rem]">
              {product.name}
            </h1>
            {product.shortDescription && (
              <p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-soft">
                {product.shortDescription}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="font-display text-[2rem] font-semibold tracking-tight text-ink tabular-nums">
                {formatMoney(effective)}
              </span>
              {hasOffer && (
                <>
                  <span className="text-base text-muted line-through tabular-nums">
                    {formatMoney(b2c.mrp)}
                  </span>
                  <span className="inline-flex items-center rounded-full bg-accent-400 px-2.5 py-0.5 text-xs font-bold leading-5 text-ink">
                    {discountPercent}% off
                  </span>
                </>
              )}
            </div>

            {b2c?.taxRateBasisPoints > 0 && (
              <p className="text-xs text-muted">Inclusive of {b2c.taxRateBasisPoints / 100}% tax</p>
            )}
          </div>

          <div className="rounded-[1.25rem] border border-border-subtle bg-surface p-5 shadow-soft">
            <ProductActions product={product} />
          </div>

          {/*
            THE SAME PRODUCT, ON THE WHOLESALE SIDE — the mirror of "Also
            available for retail" on WholesaleProductDetail, and deliberately
            the same card so the two sides read as one pair rather than two
            features. Offered only when `channels` says the product is listed
            for B2B, and only to a signed-in visitor: this page is public and
            /b2b/products/:id is not, so offering it signed-out would promise a
            page that bounces to the login form.
          */}
          {showWholesale && (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[1.25rem] border border-border-subtle bg-surface px-5 py-4">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink">Also available for wholesale</p>
                <p className="text-xs text-muted">
                  Minimum order quantities, volume tiers and lead time for buying in bulk.
                </p>
              </div>
              <Link
                to={wholesalePath(product)}
                className="inline-flex h-10 shrink-0 items-center justify-center rounded-full border border-border-strong bg-surface px-4 text-sm font-semibold text-ink no-underline transition-colors hover:border-ink/35 hover:no-underline"
              >
                View wholesale pricing
              </Link>
            </div>
          )}

          <dl className="grid gap-x-6 gap-y-4 rounded-[1.25rem] bg-surface-muted p-5 sm:grid-cols-2">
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
            {/* The seller's own warranty, or plainly none — never assumed. */}
            <Field
              label="Warranty"
              value={
                warrantyLabel(product.warranty)
                  ? [warrantyLabel(product.warranty), warrantyProvider(product.warranty)].filter(Boolean).join(' · ')
                  : 'Not specified'
              }
            />
          </dl>

          {product.warranty?.coverage && (
            <p className="text-sm leading-relaxed text-ink-soft">
              <span className="font-semibold text-ink">Warranty coverage: </span>
              {product.warranty.coverage}
            </p>
          )}

          {b2c?.freeDeliveryThresholdMinor != null && (
            <p className="flex items-center gap-2 text-sm text-ink-soft">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-accent-400" />
              Free delivery on orders over {formatMoney(b2c.freeDeliveryThresholdMinor)}.
            </p>
          )}
        </div>
      </div>

      {(product.description || product.features?.length > 0 || product.specifications?.length > 0) && (
        <div className="grid gap-6 lg:grid-cols-2">
          {product.description && (
            <Card className="lg:col-span-2">
              <Card.Header title="About this product" />
              <Card.Body>
                <p className="max-w-3xl whitespace-pre-line text-[0.9375rem] leading-relaxed text-ink">
                  {product.description}
                </p>
              </Card.Body>
            </Card>
          )}

          {product.features?.length > 0 && (
            <Card>
              <Card.Header title="Key features" />
              <Card.Body>
                <ul className="flex flex-col gap-2.5 text-sm text-ink">
                  {product.features.map((feature) => (
                    <li key={feature} className="flex gap-2.5">
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="mt-0.5 size-4 shrink-0 text-brand-600"
                      >
                        <path d="m5 12.5 4.5 4.5L19 7.5" />
                      </svg>
                      <span>{feature}</span>
                    </li>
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
                        <th scope="row" className="py-2.5 pr-4 text-left font-medium text-muted">
                          {spec.key}
                        </th>
                        <td className="py-2.5 text-ink">{spec.value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card.Body>
            </Card>
          )}
        </div>
      )}

      <ProductReviews productId={product.id} />

      {related?.products?.length > 0 && (
        <section className="mt-4 flex flex-col gap-5">
          <h2 className="text-2xl font-semibold tracking-tight text-ink">Related products</h2>
          <ul className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-6">
            {related.products.map((item) => (
              <li key={item.id}>
                <ProductCard product={item} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {viewerOpen && images.length > 0 && (
        <ImageViewer
          images={images}
          index={activeImage}
          name={product.name}
          onChange={setActiveImage}
          onClose={() => setViewerOpen(false)}
        />
      )}
    </Container>
  );
}

function Field({ label, value }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className="mt-1 break-words text-sm font-medium text-ink">{value}</dd>
    </div>
  );
}

export default ProductDetail;
