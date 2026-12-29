import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { Spinner } from '@/components/ui/Spinner';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import {
  useAdminStore,
  useDecideSlugRequest,
  useSuspendStore,
  useUnsuspendStore,
} from '@/features/admin/useAdminStores';
import { REASON_MAX, REASON_MIN, formatDay, statusOf } from '@/features/admin/storeStatus';
import { AdminStoreDesignCard } from '@/features/admin/AdminStoreDesignCard';
import { useFeatureOn } from '@/features/platform/usePlatformFeatures';

/**
 * ==========================================================================
 *  ONE STORE (SaaS S5): Admin -> Platform -> Stores -> a store
 * ==========================================================================
 *
 * The store, its seller and contact details (reading this page is audited),
 * its address history, and the three things an administrator can do:
 *
 *   SUSPEND, with a reason the seller sees: the store disappears from shoppers
 *     and the seller cannot reopen it. Nothing is deleted.
 *   UNSUSPEND, with a reason: it comes back PAUSED (DRAFT if never open); the
 *     seller reopens it.
 *   DECIDE AN ADDRESS REQUEST: approve (the old address keeps leading to the
 *     store), or reject with a reason the seller sees.
 *
 * Each is confirmed first, and the page shows the server's answer. Buttons
 * follow the permissions; the server checks them again.
 *
 * S6d. While the store builder is on, the store's design too
 * (AdminStoreDesignCard): read it, see it as shoppers do, remove it.
 */

const ACTIONS = {
  suspend: {
    title: 'Suspend this store?',
    body: 'Shoppers will no longer see it, and the seller cannot reopen it. Its products, orders and settings are kept. The seller sees your reason.',
    label: 'Reason (the seller sees this)',
    confirm: 'Suspend store',
    tone: 'danger',
  },
  unsuspend: {
    title: 'Lift the suspension?',
    body: 'The store comes back paused (or as a draft if it was never open). The seller decides when to reopen it.',
    label: 'Reason (for the audit log)',
    confirm: 'Lift suspension',
    tone: 'primary',
  },
  approve: {
    title: 'Approve the new address?',
    body: 'The store moves to the new address straight away. Links to the old address keep leading to it, and no other store can take the old one.',
    label: null,
    confirm: 'Approve',
    tone: 'primary',
  },
  reject: {
    title: 'Reject the request?',
    body: 'The address stays as it is. The seller sees your reason and can ask again.',
    label: 'Reason (the seller sees this)',
    confirm: 'Reject request',
    tone: 'danger',
  },
};

function Row({ label, children, testId }) {
  return (
    <div className="flex flex-col gap-0.5 py-2 sm:flex-row sm:gap-4">
      <dt className="w-40 shrink-0 text-sm text-muted">{label}</dt>
      <dd className="text-sm text-ink" data-testid={testId}>
        {children || '—'}
      </dd>
    </div>
  );
}

export function AdminStoreDetail() {
  const { storeId } = useParams();
  const { hasPermission } = useAuth();
  const store = useAdminStore(storeId);
  const builderOn = useFeatureOn('storeBuilder');
  useDocumentTitle(store.data?.name ?? 'Store');

  const suspend = useSuspendStore();
  const unsuspend = useUnsuspendStore();
  const decide = useDecideSlugRequest();
  const [asking, setAsking] = useState(null);
  const [reason, setReason] = useState('');
  const [done, setDone] = useState(null);

  const canModerate = hasPermission(PERMISSIONS.STORE_MODERATE);
  const canDecide = hasPermission(PERMISSIONS.STORE_SLUG_APPROVE);
  const mutation = asking === 'suspend' ? suspend : asking === 'unsuspend' ? unsuspend : decide;
  const failed = [suspend, unsuspend, decide].find((entry) => entry.isError);

  if (store.isPending) {
    return (
      <Container>
        <div className="flex items-center gap-2 py-12 text-sm text-muted">
          <Spinner size="sm" /> Loading the store…
        </div>
      </Container>
    );
  }

  if (store.isError) {
    return (
      <Container className="flex flex-col gap-4">
        <Alert tone="danger" title={store.error.status === 404 ? 'Store not found' : 'Could not load this store'}>
          {store.error.message}
        </Alert>
        <Link to="/admin/stores">
          <Button variant="secondary">Back to stores</Button>
        </Link>
      </Container>
    );
  }

  const data = store.data;
  const { label, tone } = statusOf(data.status);
  const request = data.slugRequest;
  const action = asking ? ACTIONS[asking] : null;
  const needsReason = asking && asking !== 'approve';
  const reasonOk = reason.trim().length >= REASON_MIN;

  const open = (kind) => {
    setReason('');
    setDone(null);
    for (const entry of [suspend, unsuspend, decide]) entry.reset();
    setAsking(kind);
  };

  const confirm = () => {
    const trimmed = reason.trim();
    const after = { onSuccess: () => setDone(asking), onSettled: () => setAsking(null) };
    if (asking === 'suspend') suspend.mutate({ storeId, reason: trimmed }, after);
    if (asking === 'unsuspend') unsuspend.mutate({ storeId, reason: trimmed }, after);
    if (asking === 'approve') decide.mutate({ storeId, decision: 'APPROVED' }, after);
    if (asking === 'reject') decide.mutate({ storeId, decision: 'REJECTED', reason: trimmed }, after);
  };

  const address = [data.contact.addressLine, data.contact.city, data.contact.state, data.contact.pincode]
    .filter(Boolean)
    .join(', ');

  return (
    <Container className="flex flex-col gap-6">
      <div data-testid="admin-store-detail" className="flex flex-col gap-6">
        <Link to="/admin/stores" className="text-sm font-medium">
          ← All stores
        </Link>
        <PageHeader
          title={data.name}
          description={data.path}
          actions={
            canModerate &&
            (data.status === 'SUSPENDED' ? (
              <Button variant="primary" onClick={() => open('unsuspend')} data-testid="admin-store-unsuspend">
                Lift suspension
              </Button>
            ) : (
              <Button variant="danger" onClick={() => open('suspend')} data-testid="admin-store-suspend">
                Suspend store
              </Button>
            ))
          }
        />

        {done && (
          <Alert tone="success" title="Saved" data-testid="admin-store-saved">
            {
              {
                suspend: 'The store is suspended.',
                unsuspend: `The suspension is lifted. The store is now ${label.toLowerCase()}.`,
                approve: `The store’s address is now ${data.path}.`,
                reject: 'The request was rejected. The seller can see your reason.',
              }[done]
            }
          </Alert>
        )}
        {failed && (
          <Alert tone="danger" title="Not changed" data-testid="admin-store-error">
            {failed.error.message}
          </Alert>
        )}

        {data.status === 'SUSPENDED' && data.suspension && (
          <Alert tone="danger" title={`Suspended on ${formatDay(data.suspension.at)}`} data-testid="admin-store-suspension">
            {data.suspension.reason}
          </Alert>
        )}

        {request?.status === 'PENDING' && (
          <Card data-testid="admin-store-request">
            <Card.Header
              title="Address request"
              description={`Asked on ${formatDay(request.requestedAt)}`}
            />
            <Card.Body className="flex flex-col gap-4">
              <p className="text-sm text-ink">
                From <strong>{data.path}</strong> to{' '}
                <strong data-testid="admin-store-request-slug">/store/{request.slug}</strong>
              </p>
              {request.note && <p className="text-sm text-muted">“{request.note}”</p>}
              {canDecide && (
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => open('approve')} data-testid="admin-store-approve">
                    Approve
                  </Button>
                  <Button variant="secondary" onClick={() => open('reject')} data-testid="admin-store-reject">
                    Reject
                  </Button>
                </div>
              )}
            </Card.Body>
          </Card>
        )}

        <Card>
          <Card.Header title="Store" />
          <Card.Body>
            <dl className="divide-y divide-border-subtle">
              <Row label="Status" testId="admin-store-status">
                <Badge tone={tone}>{label}</Badge>
              </Row>
              <Row label="Seller">
                {data.seller.businessName ?? 'Seller'}
                {data.seller.status && data.seller.status !== 'APPROVED' && ` (${data.seller.status.toLowerCase()})`}
              </Row>
              <Row label="Opened">{data.publishedAt ? formatDay(data.publishedAt) : 'Never'}</Row>
              <Row label="Description">{data.description}</Row>
              <Row label="Email">{data.contact.email}</Row>
              <Row label="Phone">{data.contact.phone}</Row>
              <Row label="Address">
                {address}
                {address && !data.contact.showAddress && ' (not shown to shoppers)'}
              </Row>
              <Row label="Earlier addresses" testId="admin-store-history">
                {data.slugHistory.length
                  ? data.slugHistory.map((entry) => `/store/${entry.slug} (until ${formatDay(entry.changedAt)})`).join(', ')
                  : ''}
              </Row>
            </dl>
          </Card.Body>
        </Card>

        {builderOn && <AdminStoreDesignCard storeId={storeId} canModerate={canModerate} />}
      </div>

      <Modal
        open={Boolean(asking)}
        onClose={() => setAsking(null)}
        title={action?.title ?? ''}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setAsking(null)} data-testid="admin-store-cancel">
              Cancel
            </Button>
            <Button
              variant={action?.tone ?? 'primary'}
              onClick={confirm}
              isLoading={mutation.isPending}
              disabled={needsReason && !reasonOk}
              data-testid="admin-store-confirm"
            >
              {action?.confirm}
            </Button>
          </>
        }
      >
        {action && (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted">{action.body}</p>
            {asking === 'approve' && request && (
              <p className="text-sm text-ink">
                New address: <strong>/store/{request.slug}</strong>
              </p>
            )}
            {needsReason && (
              <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
                {action.label}
                <textarea
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  maxLength={REASON_MAX}
                  rows={3}
                  data-testid="admin-store-reason"
                  className="w-full rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm font-normal text-ink focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
                />
                <span className="text-xs font-normal text-muted">At least {REASON_MIN} characters.</span>
              </label>
            )}
          </div>
        )}
      </Modal>
    </Container>
  );
}

export default AdminStoreDetail;
