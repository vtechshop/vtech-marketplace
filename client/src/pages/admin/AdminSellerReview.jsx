import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import {
  useVerificationQueue,
  useVerification,
  useReviewVerification,
} from '@/features/vendor/useVendor';
import { useAdminSellerBilling } from '@/features/vendor/useSellerBilling';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';

/**
 * Admin seller verification review.
 *
 * Document links on this page are short-lived signatures minted by the server
 * only for this single-record view, after the admin permission was checked.
 * They are never present in the queue listing — that response would otherwise
 * carry live access to every applicant's GST certificate at once.
 *
 * Approving a seller lets them list products. It publishes nothing: each
 * product is approved separately (§4, §68.16).
 */
export function AdminSellerReview() {
  useDocumentTitle('Seller verification queue');

  const [selectedId, setSelectedId] = useState(null);
  const { data, isPending, isError, error } = useVerificationQueue({ page: 1, limit: 20 });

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
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Seller verification</h1>
        <p className="mt-1 text-sm text-muted">
          {queue.length} {queue.length === 1 ? 'application' : 'applications'} awaiting review,
          oldest first.
        </p>
      </header>

      {queue.length === 0 ? (
        <EmptyState title="Nothing to review" description="The queue is empty." />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
          <ul className="flex flex-col gap-2">
            {queue.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(entry.id)}
                  className={`w-full cursor-pointer rounded-card border p-3 text-left transition-colors ${
                    selectedId === entry.id
                      ? 'border-brand-600 bg-brand-50'
                      : 'border-border-subtle bg-surface hover:bg-surface-muted'
                  }`}
                >
                  <span className="block text-sm font-medium text-ink">
                    {entry.seller?.businessName ?? 'Unknown business'}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
                    {entry.seller?.sellerType}
                    <Badge>Round {entry.round}</Badge>
                    {new Date(entry.submittedAt).toLocaleDateString('en-IN')}
                  </span>
                </button>
              </li>
            ))}
          </ul>

          <div>
            {selectedId ? (
              <ReviewPanel verificationId={selectedId} onDecided={() => setSelectedId(null)} />
            ) : (
              <EmptyState
                title="Select an application"
                description="Choose one from the queue to see its documents and decide."
              />
            )}
          </div>
        </div>
      )}
    </Container>
  );
}

function ReviewPanel({ verificationId, onDecided }) {
  const { data, isPending, isError, error } = useVerification(verificationId);
  const review = useReviewVerification();

  const [reviewNote, setReviewNote] = useState('');
  const [changes, setChanges] = useState('');

  if (isPending) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted">
        <Spinner size="sm" /> Loading application…
      </div>
    );
  }

  if (isError) {
    return <Alert tone="danger">{error.message}</Alert>;
  }

  const { seller, documents, submittedSnapshot } = data;

  const decide = async (decision) => {
    await review.mutateAsync({
      verificationId,
      decision,
      reviewNote: reviewNote.trim() || undefined,
      changesRequested:
        decision === 'CHANGES_REQUIRED'
          ? changes.split('\n').map((line) => line.trim()).filter(Boolean)
          : undefined,
    });
    onDecided();
  };

  return (
    <div className="flex flex-col gap-4">
      {review.isError && <Alert tone="danger">{review.error.message}</Alert>}

      <Card>
        <Card.Header title={seller.businessName} description={seller.sellerType} />
        <Card.Body>
          {/*
            THE FIVE MANDATORY ITEMS, AS SUBMITTED.
            Name, email, phone, GST and PAN are all required for approval, so a
            reviewer has to be able to read each one here.

            Preferring `submittedSnapshot` over the live `seller` matters: the
            snapshot is what was sent for THIS round, and a seller may have
            edited their profile since. Falling back to the live value keeps
            rounds recorded before those snapshot fields existed readable
            instead of showing them as blank.
          */}
          <dl className="grid gap-3 sm:grid-cols-2 text-sm">
            <Field
              label="Full name"
              value={submittedSnapshot.contactPerson || seller.contactPerson || '—'}
            />
            <Field
              label="Email"
              value={submittedSnapshot.businessEmail || seller.businessEmail || '—'}
            />
            <Field
              label="Phone"
              value={submittedSnapshot.businessPhone || seller.businessPhone || '—'}
            />
            <Field label="GSTIN" value={submittedSnapshot.gstNumber || '—'} />
            <Field label="PAN" value={submittedSnapshot.panNumber || seller.panNumber || '—'} />
            <Field label="Registration" value={submittedSnapshot.businessRegistrationNumber || '—'} />
            <Field
              label="Location"
              value={[seller.address?.city, seller.address?.state].filter(Boolean).join(', ') || '—'}
            />
            <Field label="Channels" value={seller.sellingChannels.join(', ') || 'Not chosen'} />
          </dl>
        </Card.Body>
      </Card>

      <SellerBillingPanel sellerId={seller.id} />

      <Card>
        <Card.Header title="Documents" description="Links expire in a few minutes." />
        <Card.Body>
          {documents.length === 0 ? (
            <p className="text-sm text-muted">No documents attached.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {documents.map((document) => (
                <li key={document.id} className="flex items-center justify-between gap-2">
                  <span className="text-sm text-ink">
                    {document.type.replace(/_/g, ' ')}
                    {document.originalFilename && (
                      <span className="ml-2 text-xs text-muted">{document.originalFilename}</span>
                    )}
                  </span>
                  <a href={document.url} target="_blank" rel="noopener noreferrer">
                    Open
                  </a>
                </li>
              ))}
            </ul>
          )}
        </Card.Body>
      </Card>

      <Card>
        <Card.Header title="Decision" />
        <Card.Body className="flex flex-col gap-3">
          <Input
            label="Note to the seller"
            value={reviewNote}
            onChange={(event) => setReviewNote(event.target.value)}
            hint="Shown to them verbatim. Required in practice for a rejection."
          />

          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
            Changes required (one per line)
            <textarea
              rows={3}
              value={changes}
              onChange={(event) => setChanges(event.target.value)}
              className="rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm text-ink transition-[border-color,box-shadow] hover:border-ink/30 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
            />
          </label>
        </Card.Body>
        <Card.Footer className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => decide('CHANGES_REQUIRED')}
            isLoading={review.isPending}
          >
            Request changes
          </Button>
          <Button variant="danger" onClick={() => decide('REJECTED')} isLoading={review.isPending}>
            Reject
          </Button>
          <Button onClick={() => decide('APPROVED')} isLoading={review.isPending}>
            Approve seller
          </Button>
        </Card.Footer>
      </Card>
    </div>
  );
}

/**
 * The seller's Billing & Invoice Details, READ-ONLY. Shown only to an account
 * holding the permission the server checks for it; nothing here can change
 * them. PAN arrives masked, and the signature only as a link that expires.
 */
function SellerBillingPanel({ sellerId }) {
  const { hasPermission } = useAuth();
  const allowed = hasPermission(PERMISSIONS.SELLER_READ_ANY);
  const { data, isPending, isError, error } = useAdminSellerBilling(sellerId, { enabled: allowed });
  if (!allowed) return null;

  const details = data?.billingDetails;
  const address = details?.address;
  return (
    <Card data-testid="admin-seller-billing">
      <Card.Header title="Billing & invoice details" description="Read-only. What this seller's invoices print." />
      <Card.Body>
        {isPending && (
          <div className="flex items-center gap-2 text-sm text-muted">
            <Spinner size="sm" /> Loading billing details…
          </div>
        )}
        {isError && <Alert tone="danger">{error.message}</Alert>}
        {data && !details && <p className="text-sm text-muted">Not set up yet — invoices use the registration details.</p>}
        {data && (
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            {details && (
              <>
                <Field label="Legal name" value={details.legalBusinessName || '—'} />
                <Field
                  label="Billing address"
                  value={
                    [address?.line1, address?.line2, [address?.city, address?.state].filter(Boolean).join(', '), address?.pincode]
                      .filter(Boolean)
                      .join(', ') || '—'
                  }
                />
                <Field label="Invoice email" value={details.invoiceEmail || '—'} />
                <Field label="Invoice phone" value={details.invoicePhone || '—'} />
                <Field label="Authorised signatory" value={details.authorizedSignatoryName || '—'} />
                <Field label="Logo" value={details.logo ? 'Added' : 'None'} />
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Signature</dt>
                  <dd className="mt-0.5 text-ink">
                    {details.signature?.previewUrl ? (
                      <a href={details.signature.previewUrl} target="_blank" rel="noreferrer" className="font-semibold">
                        View (link expires in a few minutes)
                      </a>
                    ) : details.signature ? (
                      'Added'
                    ) : (
                      'None'
                    )}
                  </dd>
                </div>
              </>
            )}
            <Field label="GSTIN (registration)" value={data.registration.gstNumber || '—'} />
            <Field label="PAN (registration, masked)" value={data.registration.panNumber || '—'} />
          </dl>
        )}
      </Card.Body>
    </Card>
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

export default AdminSellerReview;
