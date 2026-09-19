import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { PageHeader } from '@/components/ui/PageHeader';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useMyRfqs, useMyQuotations } from '@/features/b2b/useB2B';
import { rfqTone, rfqLabel, quoteTone, quoteLabel } from '@/features/b2b/status';

/**
 * B2B procurement home.
 *
 * The two lists a buyer actually works from: requests they have sent, and
 * quotations waiting on a decision. Deliberately not a dashboard of numbers —
 * procurement is a queue, and what a buyer needs on arrival is "what is waiting
 * for me", not a chart.
 */
export function Procurement() {
  useDocumentTitle('Procurement');

  const [tab, setTab] = useState('rfqs');

  return (
    <Container className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Wholesale"
        title="Procurement"
        description="Request wholesale quotations, negotiate terms, and convert an agreed quote into an order."
        actions={
          <>
            <Link to="/b2b/products">
              <Button variant="secondary">Wholesale catalogue</Button>
            </Link>
            <Link to="/b2b/orders">
              <Button variant="secondary">Wholesale orders</Button>
            </Link>
            <Link to="/b2b/disputes">
              <Button variant="secondary">Disputes</Button>
            </Link>
            <Link to="/b2b/rfqs/new">
              <Button>New request</Button>
            </Link>
          </>
        }
      />

      <nav
        className="flex w-fit gap-1 rounded-full border border-border-subtle bg-surface p-1 shadow-soft"
        aria-label="Procurement sections"
      >
        <TabButton active={tab === 'rfqs'} onClick={() => setTab('rfqs')}>
          My requests
        </TabButton>
        <TabButton active={tab === 'quotations'} onClick={() => setTab('quotations')}>
          Quotations
        </TabButton>
      </nav>

      {tab === 'rfqs' ? <RfqList /> : <QuotationList />}
    </Container>
  );
}

function TabButton({ active, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={`cursor-pointer rounded-full px-4 py-1.5 text-sm font-semibold transition-colors ${
        active ? 'bg-ink text-white' : 'text-ink-soft hover:bg-ink/5 hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}

function RfqList() {
  const { data, isPending, isError, error, refetch } = useMyRfqs({ page: 1, limit: 20 });

  if (isPending) return <Loading label="Loading your requests…" />;
  if (isError) return <LoadError error={error} onRetry={refetch} />;

  const rfqs = data.items;

  if (rfqs.length === 0) {
    return (
      <EmptyState
        title="No requests yet"
        description="Send a request for quotation to a supplier and their reply will appear here."
        action={
          <Link to="/b2b/rfqs/new">
            <Button>Create a request</Button>
          </Link>
        }
      />
    );
  }

  return (
    <ul className="flex flex-col gap-3">
      {rfqs.map((rfq) => (
        <li key={rfq.id}>
          <Card>
            <Card.Body className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link to={`/b2b/rfqs/${rfq.id}`} className="font-mono text-sm font-semibold text-ink hover:underline">
                    {rfq.rfqNumber}
                  </Link>
                  <Badge tone={rfqTone(rfq.status)}>{rfqLabel(rfq.status)}</Badge>
                  {rfq.quotationCount > 0 && (
                    <Badge tone="brand">
                      {rfq.quotationCount} {rfq.quotationCount === 1 ? 'quotation' : 'quotations'}
                    </Badge>
                  )}
                </div>
                <p className="mt-1 truncate text-sm text-muted">
                  {rfq.lines.map((line) => `${line.name} × ${line.quantity}`).join(', ')}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                {rfq.quotationCount > 0 && (
                  <Link to={`/b2b/rfqs/${rfq.id}/compare`}>
                    <Button variant="secondary" size="sm">
                      Compare
                    </Button>
                  </Link>
                )}
                <Link to={`/b2b/rfqs/${rfq.id}`}>
                  <Button variant="ghost" size="sm">
                    Open
                  </Button>
                </Link>
              </div>
            </Card.Body>
          </Card>
        </li>
      ))}
    </ul>
  );
}

function QuotationList() {
  const { data, isPending, isError, error, refetch } = useMyQuotations({ page: 1, limit: 20 });

  if (isPending) return <Loading label="Loading quotations…" />;
  if (isError) return <LoadError error={error} onRetry={refetch} />;

  const quotations = data.items;

  if (quotations.length === 0) {
    return (
      <EmptyState
        title="No quotations yet"
        description="Once a supplier responds to one of your requests, their quotation appears here."
      />
    );
  }

  return (
    <ul className="flex flex-col gap-3">
      {quotations.map((quotation) => (
        <li key={quotation.id}>
          <Card>
            <Card.Body className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/b2b/quotations/${quotation.id}`}
                    className="font-mono text-sm font-semibold text-ink hover:underline"
                  >
                    {quotation.quotationNumber}
                  </Link>
                  <Badge tone={quoteTone(quotation.status)}>{quoteLabel(quotation.status)}</Badge>
                  {quotation.isFinal && <Badge tone="warning">Final offer</Badge>}
                </div>
                <p className="mt-1 text-sm text-muted">
                  {quotation.versionCount} {quotation.versionCount === 1 ? 'revision' : 'revisions'}
                  {quotation.validUntil &&
                    ` · valid until ${new Date(quotation.validUntil).toLocaleDateString()}`}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                {quotation.grandTotal != null && (
                  <span className="font-display text-lg font-semibold tabular-nums text-ink">
                    {formatMoney(quotation.grandTotal)}
                  </span>
                )}
                <Link to={`/b2b/quotations/${quotation.id}`}>
                  <Button variant="secondary" size="sm">
                    Open
                  </Button>
                </Link>
              </div>
            </Card.Body>
          </Card>
        </li>
      ))}
    </ul>
  );
}

export function Loading({ label }) {
  return (
    <div className="flex items-center gap-2 py-8 text-sm text-muted">
      <Spinner size="sm" /> {label}
    </div>
  );
}

export function LoadError({ error, onRetry }) {
  return (
    <Alert tone="danger" title="Could not load this">
      <p>{error?.message ?? 'Something went wrong.'}</p>
      {onRetry && (
        <Button variant="secondary" size="sm" className="mt-2" onClick={onRetry}>
          Try again
        </Button>
      )}
    </Alert>
  );
}

export default Procurement;
