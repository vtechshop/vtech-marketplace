import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney, formatRate } from '@/lib/money';
import { ProductImage } from '@/features/catalog/ProductImage';
import {
  usePendingProducts,
  useAdminProduct,
  useReviewProduct,
} from '@/features/vendor/useVendorProducts';

/**
 * Admin product review.
 *
 * A reviewer sees BOTH channel configurations — including wholesale terms a
 * retail shopper never receives. That is the same DTO projection the storefront
 * uses, called without a channel argument; the difference between "reviewer"
 * and "shopper" is one parameter, not two code paths.
 *
 * Approving publishes in the same decision. An approved-but-unpublished product
 * is a state with no meaning to anyone, and leaving publish to a second click is
 * how catalogues accumulate listings that passed review and were never shown.
 */
export function AdminProductReview() {
  useDocumentTitle('Product review queue');

  const [selectedId, setSelectedId] = useState(null);
  const { data, isPending, isError, error } = usePendingProducts({ page: 1, limit: 20 });

  if (isPending) {
    return (
      <Container className="flex items-center gap-2 py-16 text-sm text-muted">
        <Spinner size="sm" /> Loading the queue…
      </Container>
    );
  }

  if (isError) {
    return (
      <Container className="py-8">
        <Alert tone="danger" title="Could not load the queue">
          <p>{error.message}</p>
        </Alert>
      </Container>
    );
  }

  const queue = data.items ?? [];

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Product review</h1>
        <p className="mt-1 text-sm text-muted">
          {queue.length} {queue.length === 1 ? 'listing' : 'listings'} awaiting review, oldest
          first. Approving a product publishes it.
        </p>
      </header>

      {queue.length === 0 ? (
        <EmptyState title="Nothing to review" description="The queue is empty." />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
          <ul className="flex flex-col gap-2">
            {queue.map((product) => (
              <li key={product.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(product.id)}
                  className={`flex w-full cursor-pointer gap-3 rounded-card border p-3 text-left transition-colors ${
                    selectedId === product.id
                      ? 'border-brand-600 bg-brand-50'
                      : 'border-border-subtle bg-surface hover:bg-surface-muted'
                  }`}
                >
                  <span className="size-12 shrink-0 overflow-hidden rounded-lg bg-surface-sunken">
                    <ProductImage src={product.media?.[0]?.url} compact />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-ink">
                      {product.name}
                    </span>
                    <span className="block truncate text-xs text-muted">
                      {product.seller?.businessName} · {product.channels.join(', ')}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>

          <div>
            {selectedId ? (
              <ReviewPanel productId={selectedId} onDecided={() => setSelectedId(null)} />
            ) : (
              <EmptyState
                title="Select a listing"
                description="Choose one from the queue to review its details and decide."
              />
            )}
          </div>
        </div>
      )}
    </Container>
  );
}

function ReviewPanel({ productId, onDecided }) {
  const { data, isPending, isError, error } = useAdminProduct(productId);
  const review = useReviewProduct();
  const [reviewNote, setReviewNote] = useState('');

  if (isPending) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted">
        <Spinner size="sm" /> Loading listing…
      </div>
    );
  }

  if (isError) return <Alert tone="danger">{error.message}</Alert>;

  const { product, seller, readiness } = data;

  const decide = async (decision) => {
    await review.mutateAsync({ productId, decision, reviewNote: reviewNote.trim() || undefined });
    onDecided();
  };

  return (
    <div className="flex flex-col gap-4">
      {review.isError && <Alert tone="danger">{review.error.message}</Alert>}

      {readiness.length > 0 && (
        <Alert tone="warning" title="This listing is incomplete">
          <ul className="mt-1 list-inside list-disc text-sm">
            {readiness.map((issue) => (
              <li key={issue.field}>{issue.message}</li>
            ))}
          </ul>
        </Alert>
      )}

      <Card>
        <Card.Header title={product.name} description={seller?.businessName} />
        <Card.Body className="flex flex-col gap-4">
          {product.media.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {product.media.map((asset) => (
                <li key={asset.publicId}>
                  <span className="block size-24 overflow-hidden rounded-xl border border-border-subtle">
                    <ProductImage src={asset.url} alt={asset.alt ?? product.name} />
                  </span>
                </li>
              ))}
            </ul>
          )}

          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <Field label="SKU" value={product.sku} />
            <Field label="Brand" value={product.brand || '—'} />
            <Field label="Channels" value={product.channels.join(', ')} />
            <Field label="Inventory mode" value={product.inventoryMode} />
          </dl>

          {product.description && (
            <p className="whitespace-pre-line text-sm text-muted">{product.description}</p>
          )}
        </Card.Body>
      </Card>

      {product.b2c && (
        <Card>
          <Card.Header title="Retail pricing" />
          <Card.Body>
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <Field label="MRP" value={formatMoney(product.b2c.mrp)} />
              <Field label="Selling price" value={formatMoney(product.b2c.retailPrice)} />
              <Field
                label="Offer price"
                value={product.b2c.offerPrice ? formatMoney(product.b2c.offerPrice) : '—'}
              />
              <Field label="Tax" value={formatRate(product.b2c.taxRateBasisPoints)} />
              <Field label="Min quantity" value={product.b2c.minimumOrderQuantity} />
              <Field
                label="Returns"
                value={product.b2c.returnAvailable ? `${product.b2c.returnWindowDays} days` : 'No'}
              />
            </dl>
          </Card.Body>
        </Card>
      )}

      {product.b2b && (
        <Card>
          <Card.Header
            title="Wholesale pricing"
            description="Visible to reviewers and business buyers only — never to retail shoppers."
          />
          <Card.Body className="flex flex-col gap-3">
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <Field label="Wholesale price" value={formatMoney(product.b2b.wholesalePrice)} />
              <Field label="MOQ" value={`${product.b2b.moq} ${product.b2b.moqUnit ?? ''}`} />
              <Field label="Lead time" value={product.b2b.leadTimeDays ? `${product.b2b.leadTimeDays} days` : '—'} />
              <Field label="RFQ" value={product.b2b.rfqEnabled ? 'Enabled' : 'Off'} />
              <Field label="Negotiation" value={product.b2b.negotiationEnabled ? 'Enabled' : 'Off'} />
              <Field label="Chat" value={product.b2b.chatEnabled ? 'Enabled' : 'Off'} />
            </dl>

            {product.b2b.tierPrices.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border-subtle text-left text-xs uppercase text-muted">
                      <th className="py-2">Quantity</th>
                      <th className="py-2">Unit price</th>
                    </tr>
                  </thead>
                  <tbody>
                    {product.b2b.tierPrices.map((tier) => (
                      <tr key={tier.minQuantity} className="border-b border-border-subtle last:border-0">
                        <td className="py-2">
                          {tier.minQuantity}
                          {tier.maxQuantity ? `–${tier.maxQuantity}` : '+'}
                        </td>
                        <td className="py-2 tabular-nums">{formatMoney(tier.unitPrice)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {product.b2b.paymentTerms && (
              <p className="text-sm text-muted">Payment terms: {product.b2b.paymentTerms}</p>
            )}
          </Card.Body>
        </Card>
      )}

      <Card>
        <Card.Header title="Decision" />
        <Card.Body>
          <Input
            label="Note to the seller"
            value={reviewNote}
            onChange={(event) => setReviewNote(event.target.value)}
            hint="Shown to them verbatim. Required in practice for a rejection."
          />
        </Card.Body>
        <Card.Footer className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => decide('CHANGES_REQUIRED')} isLoading={review.isPending}>
            Request changes
          </Button>
          <Button variant="danger" onClick={() => decide('REJECTED')} isLoading={review.isPending}>
            Reject
          </Button>
          <Button onClick={() => decide('APPROVED')} isLoading={review.isPending}>
            Approve and publish
          </Button>
        </Card.Footer>
      </Card>
    </div>
  );
}

function Field({ label, value }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className="mt-0.5 text-ink">{value}</dd>
    </div>
  );
}

export default AdminProductReview;
