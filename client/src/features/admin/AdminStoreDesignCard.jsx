import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { Spinner } from '@/components/ui/Spinner';
import { SECTION_LABELS } from '@/features/stores/sectionCatalog';
import { useAdminStoreDesign, useRemoveStoreDesign } from '@/features/admin/useAdminStores';
import { REASON_MAX, REASON_MIN, formatDay } from '@/features/admin/storeStatus';

/**
 * ==========================================================================
 *  A STORE'S DESIGN, FOR ADMINISTRATORS (SaaS S6d)
 * ==========================================================================
 *
 * On the admin store page while the store builder is on: what shoppers see
 * (the published version, its sections, menus and About page), whether the
 * seller's draft differs, the kept revisions, the collections. Reading it is
 * audited. Read-only: administrators never edit a design.
 *
 * REMOVE DESIGN (with `store:moderate`) takes the published design down with a
 * reason: shoppers see the marketplace's look, the seller keeps their draft,
 * sees the reason and is told in the app, and may publish again.
 */

const KIND_LABELS = { MANUAL: 'Hand-picked', CATEGORY: 'Category' };

const designPath = (storeId, query = '') => `/admin/stores/${storeId}/design${query}`;

function List({ items, empty, testId }) {
  if (!items.length) {
    return (
      <p className="text-sm text-muted" data-testid={testId}>
        {empty}
      </p>
    );
  }
  return (
    <ol className="flex flex-col gap-1 text-sm text-ink" data-testid={testId}>
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ol>
  );
}

export function AdminStoreDesignCard({ storeId, canModerate }) {
  const query = useAdminStoreDesign(storeId);
  const remove = useRemoveStoreDesign();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [removed, setRemoved] = useState(false);

  if (query.isPending) {
    return (
      <Card data-testid="admin-store-design">
        <Card.Header title="Store design" />
        <Card.Body className="flex items-center gap-2 text-sm text-muted">
          <Spinner size="sm" /> Loading the design…
        </Card.Body>
      </Card>
    );
  }
  if (query.isError) {
    return (
      <Card data-testid="admin-store-design">
        <Card.Header title="Store design" />
        <Card.Body>
          <Alert tone="danger" title="Could not load the design" data-testid="admin-store-design-error">
            {query.error.message}
          </Alert>
        </Card.Body>
      </Card>
    );
  }

  const { design, collections, revisions, imageCount, store } = query.data;
  const published = design.published;
  const sections = published?.homepage.sections ?? [];
  const menus = published?.navigation ?? { header: [], footer: [] };
  const about = published?.pages.about ?? null;
  const reasonOk = reason.trim().length >= REASON_MIN;

  const confirm = () =>
    remove.mutate(
      { storeId, reason: reason.trim() },
      { onSuccess: () => setRemoved(true), onSettled: () => setAsking(false) },
    );

  return (
    <Card data-testid="admin-store-design">
      <Card.Header
        title="Store design"
        description={
          published
            ? `Version ${design.version}, published ${formatDay(design.publishedAt)}`
            : design.removal
              ? 'Removed: shoppers see the marketplace’s look'
              : 'Never published: shoppers see the marketplace’s look'
        }
      />
      <Card.Body className="flex flex-col gap-5">
        {removed && (
          <Alert tone="success" title="Design removed" data-testid="admin-store-design-removed">
            Shoppers now see the marketplace&rsquo;s look. The seller was told in the app and can publish again.
          </Alert>
        )}
        {remove.isError && (
          <Alert tone="danger" title="Not removed" data-testid="admin-store-design-remove-error">
            {remove.error.message}
          </Alert>
        )}
        {design.removal && (
          <Alert
            tone="warning"
            title={`Removed on ${formatDay(design.removal.at)} (version ${design.removal.version})`}
            data-testid="admin-store-design-removal"
          >
            {design.removal.reason}
          </Alert>
        )}

        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="admin-store-design-summary">
          {published ? <Badge tone="success">Published</Badge> : <Badge tone="neutral">Not published</Badge>}
          {design.hasUnpublishedChanges && <Badge tone="warning">Draft has changes</Badge>}
          <span className="text-muted">
            Theme: {(published ?? design.draft).theme.preset}
            {(published ?? design.draft).theme.brand ? `, brand ${(published ?? design.draft).theme.brand}` : ''} ·{' '}
            {imageCount} uploaded {imageCount === 1 ? 'picture' : 'pictures'}
          </span>
        </div>

        {published && (
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <h3 className="text-sm font-semibold text-ink">Home page sections</h3>
              <List
                items={sections.map((section) => SECTION_LABELS[section.type] ?? section.type)}
                empty="No sections."
                testId="admin-store-design-sections"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <h3 className="text-sm font-semibold text-ink">Menus</h3>
              <p className="text-sm text-ink" data-testid="admin-store-design-menus">
                Header: {menus.header.map((item) => item.label).join(', ') || 'the default'}
                <br />
                Footer: {menus.footer.map((item) => item.label).join(', ') || 'the default'}
              </p>
            </div>
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <h3 className="text-sm font-semibold text-ink">About page</h3>
              <p className="whitespace-pre-line text-sm text-ink" data-testid="admin-store-design-about">
                {about ? `${about.heading ?? 'About us'}: ${about.body.slice(0, 280)}${about.body.length > 280 ? '…' : ''}` : 'None.'}
              </p>
            </div>
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <h3 className="text-sm font-semibold text-ink">Collections</h3>
          <List
            items={collections.map((collection) => (
              <span key={collection.id} className="flex flex-wrap items-center gap-2">
                {collection.title}
                <span className="text-muted">
                  {KIND_LABELS[collection.kind] ?? collection.kind}
                  {collection.kind === 'MANUAL' ? `, ${collection.productCount} products` : ''}
                  {collection.handle ? ` · /store/${store.slug}/collections/${collection.handle}` : ''}
                </span>
                {collection.visible === false && <Badge tone="warning">Hidden</Badge>}
              </span>
            ))}
            empty="No collections."
            testId="admin-store-design-collections"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <h3 className="text-sm font-semibold text-ink">Published versions</h3>
          {revisions.length ? (
            <ul className="flex flex-col gap-1 text-sm" data-testid="admin-store-design-revisions">
              {revisions.map((revision) => (
                <li key={revision.version} className="flex flex-wrap items-center gap-2" data-testid={`admin-store-design-revision-${revision.version}`}>
                  <span className="text-ink">
                    Version {revision.version}, {formatDay(revision.publishedAt)}
                    {revision.restoredFrom ? ` (restored from ${revision.restoredFrom})` : ''}
                  </span>
                  {revision.live && <Badge tone="success">Live</Badge>}
                  <Link to={designPath(storeId, `?view=revision&version=${revision.version}`)} className="font-semibold">
                    View
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">None yet.</p>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {published && (
            <Link to={designPath(storeId)}>
              <Button variant="secondary" data-testid="admin-store-design-view">
                View as shoppers see it
              </Button>
            </Link>
          )}
          <Link to={designPath(storeId, '?view=draft')}>
            <Button variant="secondary" data-testid="admin-store-design-view-draft">
              View the seller&rsquo;s draft
            </Button>
          </Link>
          {canModerate && published && (
            <Button
              variant="danger"
              onClick={() => {
                setReason('');
                setRemoved(false);
                remove.reset();
                setAsking(true);
              }}
              data-testid="admin-store-design-remove"
            >
              Remove design
            </Button>
          )}
        </div>
      </Card.Body>

      <Modal
        open={asking}
        onClose={() => setAsking(false)}
        title="Remove this store’s design?"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={confirm}
              isLoading={remove.isPending}
              disabled={!reasonOk}
              data-testid="admin-store-design-confirm"
            >
              Remove design
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted">
            Shoppers will see the marketplace&rsquo;s standard look: no theme, no sections, the default menus, no About page
            and no collection pages. The store stays open and keeps selling. The seller keeps their draft, sees your reason in
            the app, and can publish again.
          </p>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
            Reason (the seller sees this)
            <textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={REASON_MAX}
              rows={3}
              data-testid="admin-store-design-reason"
              className="w-full rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm font-normal text-ink focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
            />
            <span className="text-xs font-normal text-muted">At least {REASON_MIN} characters.</span>
          </label>
        </div>
      </Modal>
    </Card>
  );
}

export default AdminStoreDesignCard;
