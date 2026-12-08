import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { useAdminProducts, useReinstateProduct, useSuspendProduct } from '@/features/vendor/useVendorProducts';

/**
 * Every listing on the platform, across sellers — and taking ONE down.
 *
 * Suspending a listing removes it from the retail and wholesale storefronts and
 * from checkout, and tells its seller why. The seller's account is untouched:
 * that is the Sellers screen. Reinstating puts it back exactly as it was
 * reviewed, and only when the server agrees it may go back — the seller still
 * approved and enabled for its channels, the listing still complete.
 *
 * THE UI MIRRORS THE SERVER'S RULES; IT DOES NOT ENFORCE THEM. The buttons
 * appear only with `product:suspend`, only on a listing the server would act
 * on, and "Reinstate" only when the server says the listing is eligible. The
 * server re-checks every one of those, and whatever it refuses is shown in its
 * own words. The app has the same screen (mobile/app/admin/listings.tsx).
 */

const STATUS_FILTERS = [
  { value: '', label: 'Any status' },
  { value: 'PUBLISHED', label: 'Live' },
  { value: 'SUSPENDED', label: 'Suspended' },
  { value: 'PENDING_REVIEW', label: 'Awaiting review' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'DRAFT', label: 'Draft' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'ARCHIVED', label: 'Archived' },
];

const CHANNEL_FILTERS = [
  { value: '', label: 'Any channel' },
  { value: 'B2C', label: 'Retail' },
  { value: 'B2B', label: 'Wholesale' },
];

/** The server's own minimum: the reason is what the seller is told. */
const REASON_MIN = 10;
const REASON_MAX = 1000;

const STATUS_LABEL = { PUBLISHED: 'Live', PENDING_REVIEW: 'Awaiting review' };
const statusLabel = (status) => STATUS_LABEL[status] ?? status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, ' ');

function statusTone(status) {
  if (status === 'PUBLISHED') return 'success';
  if (status === 'SUSPENDED' || status === 'REJECTED') return 'danger';
  if (status === 'ARCHIVED') return 'neutral';
  return 'warning';
}

const channelLabel = (channel) => (channel === 'B2C' ? 'Retail' : 'Wholesale');

export function AdminListings() {
  useDocumentTitle('Listings');

  const { hasPermission } = useAuth();
  const canSuspend = hasPermission(PERMISSIONS.PRODUCT_SUSPEND);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [page, setPage] = useState(1);

  const [suspending, setSuspending] = useState(null);
  const [reason, setReason] = useState('');
  const [reinstating, setReinstating] = useState(null);
  const [note, setNote] = useState('');
  const [done, setDone] = useState(null);

  const params = {
    page,
    limit: 20,
    ...(search.trim() && { q: search.trim() }),
    ...(status && { status }),
    ...(channel && { channel }),
  };

  const { data, isPending, isError, error, refetch } = useAdminProducts(params);
  const suspend = useSuspendProduct();
  const reinstate = useReinstateProduct();

  const trimmedReason = reason.trim();
  const reasonTooShort = trimmedReason.length < REASON_MIN;

  const openSuspend = (product) => {
    suspend.reset();
    setReason('');
    setDone(null);
    setSuspending(product);
  };
  const openReinstate = (product) => {
    reinstate.reset();
    setNote('');
    setDone(null);
    setReinstating(product);
  };

  const confirmSuspend = async () => {
    try {
      await suspend.mutateAsync({ productId: suspending.id, reason: trimmedReason });
    } catch {
      // Shown in the dialog, in the server's words; the dialog stays open.
      return;
    }
    setDone(`${suspending.name} was suspended. Its seller has been told why.`);
    setSuspending(null);
  };

  const confirmReinstate = async () => {
    try {
      await reinstate.mutateAsync({ productId: reinstating.id, note: note.trim() || undefined });
    } catch {
      return;
    }
    setDone(`${reinstating.name} is live again.`);
    setReinstating(null);
  };

  const filterChanged = (setter) => (event) => {
    setter(event.target.value);
    setPage(1);
  };

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Listings</h1>
        <p className="mt-1 text-sm text-muted">
          Every product on the platform, across sellers. Suspending one listing takes it off both
          storefronts and out of checkout, and tells its seller why — the seller&apos;s account is
          not affected.
        </p>
      </header>

      {done && (
        <Alert tone="success" title="Done">
          <p data-testid="admin-listings-done">{done}</p>
        </Alert>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <Input
          label="Search"
          placeholder="Name, SKU, brand or seller"
          value={search}
          onChange={filterChanged(setSearch)}
        />
        <Select label="Status" value={status} onChange={filterChanged(setStatus)} options={STATUS_FILTERS} />
        <Select label="Channel" value={channel} onChange={filterChanged(setChannel)} options={CHANNEL_FILTERS} />
      </div>

      {isPending && <SkeletonRows rows={5} label="Loading listings…" />}

      {isError && (
        <Alert tone="danger" title={error.status === 403 ? 'You cannot view listings' : 'Could not load listings'}>
          <p>{error.message}</p>
          {error.status !== 403 && (
            <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
              Try again
            </Button>
          )}
        </Alert>
      )}

      {!isPending && !isError && data.items.length === 0 && (
        <EmptyState title="No listings match" description="Try a different search or filter." />
      )}

      {data?.items.map((product) => (
        <Card key={product.id} data-testid={`admin-listing-${product.id}`}>
          <Card.Body className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink">{product.name}</span>
                <Badge tone={statusTone(product.status)}>{statusLabel(product.status)}</Badge>
                {(product.channels ?? []).map((entry) => (
                  <Badge key={entry} tone="neutral">{channelLabel(entry)}</Badge>
                ))}
              </div>
              <p className="mt-1 break-words text-xs text-muted">
                SKU {product.sku}
                {product.brand && ` · ${product.brand}`}
              </p>
              <p className="text-xs text-muted">
                Seller: {product.seller?.businessName ?? product.seller?.id ?? 'Unknown'}
                {product.seller?.status && product.seller.status !== 'APPROVED' && ` (${product.seller.status.toLowerCase()})`}
              </p>

              {product.status === 'SUSPENDED' && (
                <div className="mt-2 flex flex-col gap-1 text-xs">
                  {product.suspension && (
                    <p className="text-ink-soft" data-testid={`admin-listing-${product.id}-reason`}>
                      Suspended
                      {product.suspension.at && ` on ${new Date(product.suspension.at).toLocaleDateString()}`}
                      : {product.suspension.reason ?? 'No reason recorded.'}
                    </p>
                  )}
                  {product.reinstatement && !product.reinstatement.eligible && (
                    <p className="text-muted" data-testid={`admin-listing-${product.id}-blocked`}>
                      Cannot be reinstated yet:{' '}
                      {product.reinstatement.problems.map((problem) => problem.message).join(' ')}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canSuspend && product.status === 'PUBLISHED' && (
                <Button variant="danger" size="sm" onClick={() => openSuspend(product)}>
                  Suspend
                </Button>
              )}
              {canSuspend && product.status === 'SUSPENDED' && product.reinstatement?.eligible && (
                <Button variant="secondary" size="sm" onClick={() => openReinstate(product)}>
                  Reinstate
                </Button>
              )}
            </div>
          </Card.Body>
        </Card>
      ))}

      {data?.pagination && data.pagination.totalPages > 1 && (
        <div className="flex items-center justify-between text-sm text-muted">
          <Button variant="secondary" size="sm" disabled={!data.pagination.hasPrevPage} onClick={() => setPage((current) => current - 1)}>
            Previous
          </Button>
          <span>
            Page {data.pagination.page} of {data.pagination.totalPages} · {data.pagination.total} listings
          </span>
          <Button variant="secondary" size="sm" disabled={!data.pagination.hasNextPage} onClick={() => setPage((current) => current + 1)}>
            Next
          </Button>
        </div>
      )}

      <Modal
        open={Boolean(suspending)}
        onClose={() => setSuspending(null)}
        title={suspending ? `Suspend ${suspending.name}?` : ''}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setSuspending(null)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={confirmSuspend} isLoading={suspend.isPending} disabled={reasonTooShort}>
              Suspend listing
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted">
            This takes the listing off both storefronts and out of checkout at once. Its seller,{' '}
            {suspending?.seller?.businessName ?? 'the seller'}, can still sell everything else.
          </p>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
            Reason (the seller is told this)
            <textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={REASON_MAX}
              rows={3}
              aria-describedby="suspend-reason-hint"
              className="w-full rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm font-normal text-ink focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
            />
          </label>
          <p id="suspend-reason-hint" className="text-xs text-muted">
            {reasonTooShort ? `At least ${REASON_MIN} characters.` : `${trimmedReason.length} of ${REASON_MAX} characters.`}
          </p>
          {suspend.isError && <Alert tone="danger">{suspend.error.message}</Alert>}
        </div>
      </Modal>

      <Modal
        open={Boolean(reinstating)}
        onClose={() => setReinstating(null)}
        title={reinstating ? `Reinstate ${reinstating.name}?` : ''}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setReinstating(null)}>
              Cancel
            </Button>
            <Button onClick={confirmReinstate} isLoading={reinstate.isPending}>
              Reinstate listing
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted">
            The listing goes back on sale exactly as it was reviewed, and its seller is told.
          </p>
          <Input label="Note (optional, kept with the record)" value={note} onChange={(event) => setNote(event.target.value)} />
          {reinstate.isError && <Alert tone="danger">{reinstate.error.message}</Alert>}
        </div>
      </Modal>
    </Container>
  );
}

export default AdminListings;
