import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { PageLoader } from '@/components/feedback/PageLoader';
import { ProductImage } from '@/features/catalog/ProductImage';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useReplacement } from './useReplacements';
import { StatusActions } from './StatusActions';
import {
  actorLabel,
  formatIndianDate,
  formatIndianDateTime,
  replacementReasonLabel,
  replacementStatusLabel,
  replacementStatusTone,
} from './replacementDisplay';

const LIST_PATH = {
  customer: '/account/replacements',
  vendor: '/vendor/replacements',
  admin: '/admin/replacements',
};

const LIST_LABEL = {
  customer: 'Replacement requests',
  vendor: 'Replacements',
  admin: 'Replacements',
};

/** Where each audience opens the order the request is about. */
function orderLink(scope, orderId) {
  if (scope === 'customer') return `/orders/${orderId}`;
  if (scope === 'vendor') return `/vendor/b2b/orders/${orderId}`;
  return null;
}

/**
 * One replacement request, for whichever side is looking.
 *
 * Every side sees the same request: the item, the reason, the customer's
 * description, the photos (short-lived signed links, only on this detail
 * read), the window and the full history with its notes. Only the actions
 * differ, and those come from the server's `allowedTransitions`.
 *
 * Somebody else's request is a 404 from the API, and is said as "not found" —
 * never as "forbidden", which would confirm that it exists.
 */
export function ReplacementDetail({ scope, id, canChange = false }) {
  const { data: replacement, isPending, isError, error, refetch } = useReplacement(scope, id);
  useDocumentTitle(replacement ? `Replacement ${replacement.requestNumber}` : 'Replacement request');

  const listPath = LIST_PATH[scope];

  if (isPending) return <PageLoader label="Loading the replacement request…" />;

  if (isError) {
    const notFound = error.status === 404;
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {notFound ? 'Replacement request not found' : 'Could not load this replacement request'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {notFound ? 'This request does not exist, or it is not yours.' : error.message}
        </p>
        <div className="flex gap-2">
          {!notFound && (
            <Button variant="secondary" onClick={() => refetch()}>
              Try again
            </Button>
          )}
          <Link to={listPath}>
            <Button variant="secondary">Back to {LIST_LABEL[scope].toLowerCase()}</Button>
          </Link>
        </div>
      </Container>
    );
  }

  const order = orderLink(scope, replacement.orderId);

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-muted">
        <Link to={listPath} className="font-semibold">
          {LIST_LABEL[scope]}
        </Link>
        <span aria-hidden="true" className="text-border-strong">
          /
        </span>
        <span className="font-mono text-ink">{replacement.requestNumber}</span>
      </nav>

      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-mono text-2xl font-semibold tracking-tight text-ink">
            {replacement.requestNumber}
          </h1>
          <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
            Requested {formatIndianDateTime(replacement.createdAt)}
            <Badge tone={replacementStatusTone(replacement.status)} data-testid="replacement-status">
              {replacementStatusLabel(replacement.status)}
            </Badge>
          </p>
        </div>
        {order && (
          <Link to={order}>
            <Button variant="secondary" size="sm">
              {scope === 'customer' ? 'View order' : 'Open the order'}
            </Button>
          </Link>
        )}
      </header>

      {replacement.status === 'REJECTED' && replacement.rejectionReason && (
        <Alert tone="danger" title="Rejection reason">
          <p className="whitespace-pre-line">{replacement.rejectionReason}</p>
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-8">
        <div className="flex flex-col gap-5">
          <Card>
            <Card.Header title="Item" />
            <Card.Body className="flex flex-col gap-4">
              <div className="flex gap-4">
                <div className="size-16 shrink-0 overflow-hidden rounded-xl bg-surface-sunken ring-1 ring-ink/5">
                  <ProductImage src={replacement.product?.image} alt={replacement.product?.name ?? ''} compact />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink">{replacement.product?.name}</p>
                  {replacement.product?.sku && (
                    <p className="text-xs text-muted">SKU {replacement.product.sku}</p>
                  )}
                  <p className="mt-1 text-xs text-muted">
                    Order <span className="font-mono text-ink">{replacement.orderNumber}</span>
                  </p>
                </div>
              </div>

              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <Field label="Quantity">{replacement.quantity}</Field>
                <Field label="Reason">{replacementReasonLabel(replacement.reason)}</Field>
              </dl>

              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Description</p>
                <p className="mt-1 whitespace-pre-line text-sm text-ink" data-testid="replacement-description">
                  {replacement.description}
                </p>
              </div>
            </Card.Body>
          </Card>

          <Card>
            <Card.Header title="Photos" />
            <Card.Body>
              {replacement.evidence.length === 0 ? (
                <p className="text-sm text-muted">No photos were attached.</p>
              ) : (
                <ul className="flex flex-wrap gap-3" aria-label="Photos">
                  {replacement.evidence.map((photo, index) => (
                    <li key={photo.publicId}>
                      {photo.url ? (
                        <a href={photo.url} target="_blank" rel="noopener noreferrer">
                          <img
                            src={photo.url}
                            alt={`Photo ${index + 1}`}
                            className="size-24 rounded-lg object-cover ring-1 ring-ink/10"
                          />
                        </a>
                      ) : (
                        <span className="grid size-24 place-items-center rounded-lg bg-surface-sunken px-2 text-center text-xs text-muted ring-1 ring-ink/10">
                          Photo {index + 1} cannot be shown right now
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Card.Body>
          </Card>

          <Card>
            <Card.Header title="History" />
            <Card.Body>
              <ol className="flex flex-col gap-4" aria-label="Replacement history">
                {replacement.history.map((event, index) => (
                  <li key={`${event.status}-${event.at}-${index}`} className="flex flex-col gap-1 border-l-2 border-border-subtle pl-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={replacementStatusTone(event.status)}>
                        {replacementStatusLabel(event.status)}
                      </Badge>
                      <span className="text-xs text-muted">
                        {actorLabel(event.byType, scope)} · {formatIndianDateTime(event.at)}
                        {scope === 'admin' && event.by ? ` · user ${event.by}` : ''}
                      </span>
                    </div>
                    {event.reason && (
                      <p className="text-sm text-ink">
                        <span className="font-semibold">Reason: </span>
                        <span className="whitespace-pre-line">{event.reason}</span>
                      </p>
                    )}
                    {event.note && (
                      <p className="text-sm text-ink">
                        <span className="font-semibold">Note: </span>
                        <span className="whitespace-pre-line">{event.note}</span>
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            </Card.Body>
          </Card>
        </div>

        <div className="flex flex-col gap-4">
          {canChange && <StatusActions scope={scope} replacement={replacement} />}

          <Card>
            <Card.Header title="Replacement window" />
            <Card.Body>
              <dl className="flex flex-col gap-3 text-sm">
                <Field label="Delivered">{formatIndianDate(replacement.deliveredAt)}</Field>
                <Field label="Window ends">{formatIndianDate(replacement.windowEndsAt)}</Field>
                {replacement.closedAt && (
                  <Field label="Closed">{formatIndianDateTime(replacement.closedAt)}</Field>
                )}
              </dl>
            </Card.Body>
          </Card>

          {scope === 'admin' && (
            <Card>
              <Card.Header title="Record" />
              <Card.Body>
                <dl className="flex flex-col gap-3 text-sm">
                  <Field label="Order ID">
                    <span className="font-mono break-all">{replacement.orderId}</span>
                  </Field>
                  <Field label="Item ID">
                    <span className="font-mono break-all">{replacement.itemId}</span>
                  </Field>
                  <Field label="Customer ID">
                    <span className="font-mono break-all">{replacement.buyerId}</span>
                  </Field>
                  <Field label="Seller ID">
                    <span className="font-mono break-all">{replacement.sellerId}</span>
                  </Field>
                  <Field label="Active">{replacement.isActive ? 'Yes' : 'No'}</Field>
                  <Field label="Last updated">{formatIndianDateTime(replacement.updatedAt)}</Field>
                </dl>
              </Card.Body>
            </Card>
          )}
        </div>
      </div>
    </Container>
  );
}

function Field({ label, children }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className="mt-0.5 text-ink">{children}</dd>
    </div>
  );
}

export default ReplacementDetail;
