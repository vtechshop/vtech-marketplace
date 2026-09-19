import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useWholesaleProduct } from '@/features/b2b/useB2B';
import { ProductImage } from '@/features/catalog/ProductImage';
import { formatMoney, formatRate } from '@/lib/money';

/**
 * One wholesale listing, as a B2B buyer sees it — and the way into an RFQ.
 *
 * The terms here are the supplier's PUBLISHED position: a starting point for a
 * quotation, not a price anyone is charged. The minimum order quantity is shown
 * and not enforced — a request may ask below it, and the minimum holds when an
 * agreed quotation becomes an order.
 *
 * A retail-only or unpublished listing never reaches this page: the API answers
 * 404 for it, indistinguishable from a missing one.
 */
export function WholesaleProductDetail() {
  const { productId } = useParams();
  const { data: product, isPending, isError, error } = useWholesaleProduct(productId);
  const [activeImage, setActiveImage] = useState(0);

  useDocumentTitle(product?.name ?? 'Wholesale product');

  if (isPending) return <PageLoader label="Loading product…" />;

  if (isError) {
    const notFound = error.status === 404;
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {notFound ? 'Product not available for wholesale' : 'Could not load this product'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {notFound
            ? 'It is no longer offered to wholesale buyers, or the link is wrong.'
            : error.message}
        </p>
        <Link to="/b2b/products">
          <Button variant="secondary">Back to the wholesale catalogue</Button>
        </Link>
      </Container>
    );
  }

  const b2b = product.b2b ?? {};
  const tiers = b2b.tierPrices ?? [];
  const images = product.media?.filter((asset) => asset.kind === 'IMAGE') ?? [];
  const unit = b2b.moqUnit ?? 'unit';

  return (
    <Container className="flex flex-col gap-8">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/b2b">Procurement</Link>
        <span aria-hidden="true"> / </span>
        <Link to="/b2b/products">Wholesale catalogue</Link>
        <span aria-hidden="true"> / </span>
        <span className="text-ink">{product.name}</span>
      </nav>

      <div className="grid gap-8 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          <div className="aspect-square overflow-hidden rounded-[1.5rem] bg-surface-sunken ring-1 ring-ink/5">
            <ProductImage
              src={images[activeImage]?.url}
              alt={images[activeImage]?.alt || product.name}
              loading="eager"
              label="No image available"
            />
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
                    <ProductImage src={image.url} compact />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex flex-col gap-4">
          <div>
            {product.brand && (
              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-brand-700">{product.brand}</p>
            )}
            <h1 className="mt-1 text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">{product.name}</h1>
            <p className="mt-1 text-xs text-muted">SKU {product.sku}</p>
            {product.shortDescription && (
              <p className="mt-2 text-sm text-muted">{product.shortDescription}</p>
            )}
          </div>

          <div className="flex flex-wrap items-baseline gap-3">
            {b2b.wholesalePrice != null && (
              <span className="font-display text-[2rem] font-semibold tracking-tight tabular-nums text-ink">
                {formatMoney(b2b.wholesalePrice)}
                <span className="text-base font-normal text-muted"> / {unit}</span>
              </span>
            )}
            {b2b.readyStock && <Badge tone="success">Ready stock</Badge>}
            {b2b.madeToOrder && <Badge tone="neutral">Made to order</Badge>}
          </div>

          <dl className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Minimum order"
              value={b2b.moq != null ? `${b2b.moq} ${b2b.moqUnit ?? 'units'}` : '—'}
            />
            <Field
              label="Lead time"
              value={b2b.leadTimeDays != null ? `${b2b.leadTimeDays} days` : '—'}
            />
            {b2b.taxRateBasisPoints > 0 && (
              <Field label="Tax" value={`${formatRate(b2b.taxRateBasisPoints)} on top`} />
            )}
            {b2b.deliveryTimeDays != null && (
              <Field label="Delivery time" value={`${b2b.deliveryTimeDays} days`} />
            )}
            {b2b.paymentTerms && <Field label="Payment terms" value={b2b.paymentTerms} />}
            {b2b.shippingTerms && <Field label="Shipping terms" value={b2b.shippingTerms} />}
            {b2b.sampleAvailable && (
              <Field
                label="Samples"
                value={
                  b2b.samplePriceMinor != null
                    ? `Available · ${formatMoney(b2b.samplePriceMinor)}`
                    : 'Available'
                }
              />
            )}
          </dl>

          <p className="text-xs text-muted">
            These are the supplier&apos;s published terms. The price you pay is agreed on a
            quotation, and the minimum order applies when an agreed quotation becomes an order.
          </p>

          {b2b.rfqEnabled ? (
            <div className="flex flex-wrap gap-2">
              <Link to={`/b2b/rfqs/new?productId=${product.id}`}>
                <Button size="lg">Request a quote</Button>
              </Link>
              <Link to={`/b2b/products?seller=${product.seller}`}>
                <Button size="lg" variant="secondary">
                  More from this supplier
                </Button>
              </Link>
            </div>
          ) : (
            <Alert tone="info">
              This supplier is not taking quotation requests for this product.
            </Alert>
          )}
        </div>
      </div>

      {tiers.length > 0 && (
        <Card>
          <Card.Header
            title="Tier pricing"
            description="Published per-unit prices by quantity. A quotation may differ."
          />
          <Card.Body>
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">
                  <th className="py-2 font-medium">Quantity</th>
                  <th className="py-2 text-right font-medium">Unit price</th>
                </tr>
              </thead>
              <tbody>
                {tiers.map((tier) => (
                  <tr key={tier.minQuantity} className="border-t border-border-subtle">
                    <td className="py-2 tabular-nums text-ink">
                      {tier.maxQuantity != null
                        ? `${tier.minQuantity} – ${tier.maxQuantity}`
                        : `${tier.minQuantity}+`}
                    </td>
                    <td className="py-2 text-right tabular-nums text-ink">
                      {formatMoney(tier.unitPrice)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card.Body>
        </Card>
      )}

      {product.description && (
        <Card>
          <Card.Header title="About this product" />
          <Card.Body>
            <p className="whitespace-pre-line text-sm text-ink">{product.description}</p>
          </Card.Body>
        </Card>
      )}
    </Container>
  );
}

function Field({ label, value }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className="text-sm text-ink">{value}</dd>
    </div>
  );
}

export default WholesaleProductDetail;
