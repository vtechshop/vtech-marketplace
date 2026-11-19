import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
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

      {/*
        A listing that was open stays open even once it leaves the queue —
        decided by the server's auto-approval, say — so what happened to it can
        be read, rather than the panel vanishing under the administrator.
      */}
      {queue.length === 0 && !selectedId ? (
        <EmptyState title="Nothing to review" description="The queue is empty." />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
          {queue.length === 0 && <p className="text-sm text-muted">The queue is empty.</p>}
          <ul className={queue.length === 0 ? 'hidden' : 'flex flex-col gap-2'}>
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
  const queryClient = useQueryClient();
  const productStatus = data?.product?.status;

  // Decided meanwhile (by the server's auto-approval, or another administrator):
  // the queue is refreshed from the server so the listing leaves it.
  useEffect(() => {
    if (productStatus && productStatus !== 'PENDING_REVIEW') {
      queryClient.invalidateQueries({ queryKey: ['admin', 'products', 'pending'] });
    }
  }, [productStatus, queryClient]);

  if (isPending) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted">
        <Spinner size="sm" /> Loading listing…
      </div>
    );
  }

  if (isError) return <Alert tone="danger">{error.message}</Alert>;

  const { product, seller, readiness, aiReview, approvedAt } = data;

  const decide = async (decision) => {
    await review.mutateAsync({ productId, decision, reviewNote: reviewNote.trim() || undefined });
    // An approval stays on the listing, which reloads to show it approved and when.
    // Reject and request-changes close it, as before.
    if (decision !== 'APPROVED') onDecided();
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
            {/* Sent by the server only while the listing is approved (approved or published). */}
            {approvedAt && (
              <>
                <Field label="Status" value="Approved" />
                <Field label="Approved at" value={<time dateTime={approvedAt}>{formatApprovedAt(approvedAt)}</time>} />
              </>
            )}
          </dl>

          {product.description && (
            <p className="whitespace-pre-line text-sm text-muted">{product.description}</p>
          )}
        </Card.Body>
      </Card>

      <AiReviewCard review={aiReview} />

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

      {product.status === 'PENDING_REVIEW' ? (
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
      ) : (
        <Alert tone="info" title="No longer awaiting review">
          This listing is now {product.status.replace('_', ' ').toLowerCase()}, so there is nothing to decide here.
        </Alert>
      )}
    </div>
  );
}

/** What each auto-approval check that failed means, for the person deciding instead. */
const BLOCKER_LABELS = {
  AUTO_APPROVE_NOT_ALLOWED: 'Auto-approval is not allowed in this deployment',
  AUTO_APPROVE_DISABLED: 'Auto-approval is turned off',
  COMPLETED_BEFORE_ENABLED: 'The review finished before auto-approval was turned on',
  PROVIDER_NOT_GEMINI: 'Not reviewed by Gemini',
  REVIEW_NOT_COMPLETED: 'The AI review did not complete',
  NOT_RECOMMENDED: 'The AI did not recommend approval',
  LOW_CONFIDENCE: 'Overall confidence was 90% or less',
  PROMPT_VERSION: 'Images were not part of the review',
  IMAGES_NOT_CHECKED: 'Not every image was checked',
  IMAGE_COUNT_MISMATCH: 'Not every image was checked',
  IMAGE_NOT_CHECKED_REASON: 'Some images could not be checked',
  LOW_IMAGE_CONFIDENCE: 'Image-review confidence was 90% or less',
  LOW_PER_IMAGE_CONFIDENCE: 'An image was checked with under 80% confidence',
  IMAGE_FINDING: 'An image has a finding',
  FLAGS_PRESENT: 'The review raised flags',
  LAST_ERROR: 'The review ended with an error',
  PRODUCT_NOT_PENDING: 'The product was no longer awaiting review',
  NOT_CURRENT_SUBMISSION: 'The listing changed after it was reviewed',
  NOT_NEWEST_REVIEW: 'A newer review exists',
  SELLER_NOT_APPROVED: 'The seller is not approved',
  PREVIOUSLY_SUSPENDED: 'The listing was suspended before — a person must approve it',
  SUBMISSION_INVALID: 'The listing is incomplete',
  ALREADY_DECIDED: 'Already decided',
  TRANSITION_REFUSED: 'The approval could not be applied',
};
const blockerLabel = (code) => (code.startsWith('FLAG:') ? `Flag: ${code.slice(5)}` : (BLOCKER_LABELS[code] ?? code));
const percent = (value) => (typeof value === 'number' ? `${Math.round(value * 100)}%` : '—');

/**
 * The AI review as evidence for the person deciding — never a decision. Images
 * are named by their position in the listing, never by a storage id or URL.
 */
function AiReviewCard({ review }) {
  const open = review && ['QUEUED', 'PROCESSING'].includes(review.status);

  // Reviews run by themselves: on submission, and for any listing awaiting
  // review without a review of its current content. Nothing to start here.
  if (!review) {
    return (
      <Card>
        <Card.Header title="AI review" description="No AI review yet. One is queued automatically while AI review is on." />
      </Card>
    );
  }
  const images = review.imageReview;
  const auto = review.autoApproval;
  const blockers = [...new Set((auto?.blockers ?? []).map(blockerLabel))];

  return (
    <Card>
      <Card.Header
        title="AI review"
        description="Advice from the AI review. The decision is yours unless every auto-approval check passed."
      />
      <Card.Body className="flex flex-col gap-4">
        {open && (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Spinner size="sm" /> {review.status === 'QUEUED' ? 'AI review queued…' : 'AI review running…'}
          </p>
        )}
        {auto?.outcome === 'APPROVED' && (
          <Alert tone="success" title="Approved automatically">
            The server approved and published this listing because its AI review passed every auto-approval check.
          </Alert>
        )}
        {auto?.outcome === 'BLOCKED' && blockers.length > 0 && (
          <Alert tone="info" title="Not approved automatically">
            <ul className="mt-1 list-inside list-disc text-sm">
              {blockers.map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>
          </Alert>
        )}

        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <Field label="Status" value={review.status} />
          <Field label="Recommendation" value={review.recommendation ?? '—'} />
          <Field label="Confidence" value={percent(review.confidence)} />
          <Field label="Images" value={images ? `${images.checked} of ${images.eligible ?? '—'} checked (${images.status})` : '—'} />
          <Field label="Image confidence" value={percent(images?.confidence)} />
          <Field label="Model" value={review.model ?? '—'} />
        </dl>

        {review.flags.length > 0 && (
          <p className="text-sm">
            <span className="font-semibold text-ink">Flags: </span>
            <span className="text-muted">{review.flags.join(', ')}</span>
          </p>
        )}

        {review.reasons.length > 0 && (
          <ul className="list-inside list-disc text-sm text-muted">
            {review.reasons.map((reason) => (
              <li key={`${reason.code}-${reason.message}`}>{reason.message}</li>
            ))}
          </ul>
        )}

        {images?.images?.length > 0 && (
          <ul className="flex flex-col gap-1 text-sm">
            {images.images.map((image) => {
              const findings = ['wrongItem', 'textMismatch', 'lowQuality', 'contactDetails'].filter((check) => image[check] === true);
              return (
                <li key={image.position} className="text-muted">
                  <span className="font-medium text-ink">Image {image.position + 1}:</span> {image.outcome}
                  {image.confidence !== null && ` · ${percent(image.confidence)}`}
                  {findings.length > 0 && ` · ${findings.join(', ')}`}
                  {image.note && ` · ${image.note}`}
                </li>
              );
            })}
          </ul>
        )}
      </Card.Body>
    </Card>
  );
}

/** "26 Oct 2026, 5:49 pm", in the viewer's own time zone. */
function formatApprovedAt(value) {
  return new Date(value).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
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
