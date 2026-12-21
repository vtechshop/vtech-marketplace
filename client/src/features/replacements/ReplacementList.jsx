import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Select } from '@/components/ui/Input';
import { PageHeader } from '@/components/ui/PageHeader';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useReplacementList } from './useReplacements';
import {
  STATUS_FILTER_OPTIONS,
  formatIndianDate,
  replacementReasonLabel,
  replacementStatusLabel,
  replacementStatusTone,
} from './replacementDisplay';

const PAGE_SIZE = 20;

const COPY = {
  customer: {
    title: 'Replacement requests',
    description: 'Replacements you have asked for on delivered orders.',
    base: '/account/replacements',
    emptyTitle: 'No replacement requests',
    emptyText:
      'You can request a replacement from a delivered order’s page within 7 days of delivery.',
  },
  vendor: {
    title: 'Replacements',
    description: 'Replacement requests from retail customers on your delivered orders.',
    base: '/vendor/replacements',
    emptyTitle: 'No replacement requests',
    emptyText: 'Requests from customers appear here.',
  },
  admin: {
    title: 'Replacements',
    description: 'Every retail replacement request on the platform.',
    base: '/admin/replacements',
    emptyTitle: 'No replacement requests',
    emptyText: 'Nothing matches this filter.',
  },
};

/**
 * Replacement requests, for whichever side is looking. Newest first, paged by
 * the server, filtered by status where the reader may want to (the API filters
 * by status only).
 */
export function ReplacementList({ scope }) {
  const copy = COPY[scope];
  useDocumentTitle(copy.title);

  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const showFilter = scope !== 'customer';

  const query = useReplacementList(scope, {
    page,
    limit: PAGE_SIZE,
    ...(status && { status }),
  });
  const { data, isPending, isError, error, refetch } = query;
  const pagination = data?.pagination;

  return (
    <Container className="flex flex-col gap-6">
      <PageHeader
        title={copy.title}
        description={copy.description}
        actions={
          scope === 'customer' ? (
            <Link to="/orders">
              <Button variant="secondary" size="sm">
                Your orders
              </Button>
            </Link>
          ) : undefined
        }
      />

      {showFilter && (
        <div className="grid gap-3 sm:max-w-xs">
          <Select
            label="Status"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setPage(1);
            }}
            options={STATUS_FILTER_OPTIONS}
          />
        </div>
      )}

      {isPending && <SkeletonRows rows={3} label="Loading replacement requests…" />}

      {isError && (
        <Alert tone="danger" title="Could not load replacement requests">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!isPending && !isError && data.items.length === 0 && (
        <EmptyState title={copy.emptyTitle} description={copy.emptyText} />
      )}

      {data?.items.length > 0 && (
        <ul className="flex flex-col gap-3" aria-label={copy.title}>
          {data.items.map((replacement) => (
            <li key={replacement.id}>
              <Card>
                <Card.Body className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to={`${copy.base}/${replacement.id}`}
                        className="font-mono font-semibold text-ink hover:underline"
                      >
                        {replacement.requestNumber}
                      </Link>
                      <Badge tone={replacementStatusTone(replacement.status)}>
                        {replacementStatusLabel(replacement.status)}
                      </Badge>
                    </div>
                    <p className="mt-1 text-sm text-ink">
                      {replacement.product?.name}
                      <span className="text-muted"> · Qty {replacement.quantity}</span>
                    </p>
                    <p className="text-xs text-muted">
                      {replacementReasonLabel(replacement.reason)} · Order{' '}
                      <span className="font-mono">{replacement.orderNumber}</span> · Requested{' '}
                      {formatIndianDate(replacement.createdAt)}
                    </p>
                  </div>
                  <Link to={`${copy.base}/${replacement.id}`}>
                    <Button variant="secondary" size="sm">
                      Open
                    </Button>
                  </Link>
                </Card.Body>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {pagination && pagination.totalPages > 1 && (
        <div className="flex items-center justify-between gap-3 text-sm text-muted">
          <Button
            variant="secondary"
            size="sm"
            disabled={!pagination.hasPrevPage}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
          >
            Previous
          </Button>
          <span className="tabular-nums">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={!pagination.hasNextPage}
            onClick={() => setPage((current) => current + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </Container>
  );
}

export default ReplacementList;
