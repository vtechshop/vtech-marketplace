import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Checkbox } from '@/components/ui/Checkbox';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import {
  useAdminBusinessBuyer,
  useAdminBusinessBuyers,
  useAdminBuyerDocumentLink,
  useReviewBusinessBuyer,
} from '@/features/b2b/useBusinessBuyerApplication';

/**
 * Phase 3 — business buyer verification queue.
 *
 * The list shows masked PAN and GSTIN. Opening an application shows them in
 * full with the documents, and the server logs that access, as it logs every
 * document link. Every decision but Approve needs a reason; the server
 * enforces that, and refuses a reviewer's own application.
 */

const STATUS = {
  DRAFT: { tone: 'neutral', label: 'Not submitted' },
  PENDING: { tone: 'brand', label: 'Awaiting review' },
  CHANGES_REQUESTED: { tone: 'warning', label: 'Changes requested' },
  APPROVED: { tone: 'success', label: 'Approved' },
  REJECTED: { tone: 'danger', label: 'Rejected' },
  REVOKED: { tone: 'danger', label: 'Revoked' },
};

const STATUS_FILTERS = [
  { value: 'PENDING', label: 'Awaiting review' },
  { value: 'CHANGES_REQUESTED', label: 'Changes requested' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'REVOKED', label: 'Revoked' },
  { value: 'DRAFT', label: 'Not submitted' },
  { value: '', label: 'All' },
];

const DOCUMENT_LABELS = {
  PAN_CARD: 'PAN card',
  GST_CERTIFICATE: 'GST registration certificate',
  PARTNERSHIP_DEED: 'Partnership deed',
  UDYAM_CERTIFICATE: 'Udyam registration certificate',
  SHOP_ESTABLISHMENT_LICENCE: 'Shop & Establishment licence',
  TRADE_LICENCE: 'Trade licence',
  INCORPORATION_CERTIFICATE: 'Certificate of incorporation',
  MASKED_AADHAAR: 'Aadhaar (masked copy)',
};

const DONE = {
  APPROVE: 'Business buyer approved',
  REQUEST_CHANGES: 'Changes requested from the applicant',
  REJECT: 'Application rejected',
  REVOKE: 'Business buyer access revoked',
  BLOCK_REAPPLY: 'New applications blocked for this account',
};

const date = (value) => (value ? new Date(value).toLocaleDateString('en-IN') : '—');

function ReviewPanel({ id }) {
  const { data, isPending, isError, error } = useAdminBusinessBuyer(id);
  const review = useReviewBusinessBuyer();
  const link = useAdminBuyerDocumentLink();
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState({});
  const [aadhaarChecked, setAadhaarChecked] = useState(false);
  const [done, setDone] = useState(null);

  if (isPending) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted">
        <Spinner size="sm" /> Loading application…
      </div>
    );
  }
  if (isError) return <Alert tone="danger" title="Could not load the application">{error.message}</Alert>;

  const { application, applicant, documents, rounds, earlierApplications } = data;
  const live = documents.filter((document) => !document.deleted);
  const hasAadhaar = live.some((document) => document.type === 'MASKED_AADHAAR');
  const pending = application.status === 'PENDING';
  const approved = application.status === 'APPROVED';

  const decide = async (decision) => {
    setDone(null);
    const documentNotes = Object.entries(notes)
      .filter(([, note]) => note.trim())
      .map(([documentId, note]) => ({ documentId, note: note.trim() }));
    try {
      await review.mutateAsync({
        id,
        decision,
        ...(reason.trim() && { reason: reason.trim() }),
        ...(decision === 'REQUEST_CHANGES' && documentNotes.length > 0 && { documentNotes }),
        ...(decision === 'APPROVE' && hasAadhaar && { maskedAadhaarChecked: aadhaarChecked }),
      });
      setDone(DONE[decision] ?? 'Saved');
      setReason('');
      setNotes({});
    } catch {
      // Shown from review.error below.
    }
  };

  const open = async (documentId) => {
    const { url } = await link.mutateAsync({ id, documentId });
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const needsReason = !reason.trim();

  return (
    <Card>
      <Card.Header
        title={application.legalName || 'Unnamed business'}
        description={applicant ? `${applicant.name} · ${applicant.email}` : undefined}
        action={<Badge tone={STATUS[application.status]?.tone}>{STATUS[application.status]?.label}</Badge>}
      />
      <Card.Body className="flex flex-col gap-5">
        {done && <Alert tone="success" title={done} />}
        {review.isError && <Alert tone="danger" title="Could not save the decision">{review.error.message}</Alert>}
        {link.isError && <Alert tone="danger" title="Could not open the document">{link.error.message}</Alert>}

        {application.duplicateFlags?.length > 0 && (
          <Alert tone="warning" title="Also used by another account">
            The same {[...new Set(application.duplicateFlags.map((flag) => flag.field.toUpperCase()))].join(' and ')}{' '}
            appears on another account's application. Check before approving — approving it needs a note
            saying why it is legitimate.
          </Alert>
        )}
        {application.isLegacy && (
          <Alert tone="info" title="Existing business buyer">
            Moved to verification by migration. {application.legacy?.payableOrders?.length ?? 0} earlier unpaid
            order(s) remain payable.
          </Alert>
        )}

        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div><dt className="text-muted">GSTIN</dt><dd className="font-mono text-ink">{application.gstin ?? '—'}</dd></div>
          <div><dt className="text-muted">PAN</dt><dd className="font-mono text-ink">{application.pan ?? '—'}</dd></div>
          <div><dt className="text-muted">Contact person</dt><dd className="text-ink">{application.contactPerson ?? '—'}</dd></div>
          <div><dt className="text-muted">Submitted</dt><dd className="text-ink">{date(application.submittedAt)} · round {application.round}</dd></div>
          <div className="sm:col-span-2">
            <dt className="text-muted">Address</dt>
            <dd className="text-ink">
              {[application.address?.line1, application.address?.line2, application.address?.city, application.address?.state, application.address?.pincode]
                .filter(Boolean)
                .join(', ') || '—'}
            </dd>
          </div>
          <div><dt className="text-muted">Earlier applications</dt><dd className="text-ink">{earlierApplications}</dd></div>
          {application.reapplyBlocked && (
            <div><dt className="text-muted">New applications</dt><dd className="text-danger">Blocked — {application.reapplyBlockReason}</dd></div>
          )}
        </dl>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-ink">Documents</h3>
          {live.length === 0 && <p className="text-sm text-muted">No documents uploaded.</p>}
          <ul className="flex flex-col gap-2">
            {live.map((document) => (
              <li key={document.id} className="flex flex-col gap-2 rounded-xl border border-border-subtle p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-ink">{DOCUMENT_LABELS[document.type] ?? document.type}</p>
                    <p className="text-xs text-muted">{document.status.replace(/_/g, ' ').toLowerCase()}{document.purged ? ' · file removed' : ''}</p>
                  </div>
                  {!document.purged && (
                    <Button type="button" size="sm" variant="secondary" onClick={() => open(document.id)} disabled={link.isPending}>
                      Open
                    </Button>
                  )}
                </div>
                {pending && (
                  <input
                    className="h-9 rounded-lg border border-border bg-surface px-3 text-sm"
                    placeholder="Note if this document needs a new copy (optional)"
                    value={notes[document.id] ?? ''}
                    onChange={(event) => setNotes((prev) => ({ ...prev, [document.id]: event.target.value }))}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>

        {rounds.length > 0 && (
          <section className="flex flex-col gap-1 text-xs text-muted">
            <h3 className="text-sm font-semibold text-ink">History</h3>
            {rounds.map((round) => (
              <p key={round.round}>
                Round {round.round}: submitted {date(round.submittedAt)}
                {round.decision ? ` · ${round.decision.replace(/_/g, ' ').toLowerCase()} ${date(round.decidedAt)}` : ''}
                {round.reason ? ` — ${round.reason}` : ''}
              </p>
            ))}
          </section>
        )}

        <section className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm font-medium text-ink">
            Reason (shown to the applicant; required except to approve)
            <textarea
              className="min-h-20 rounded-xl border border-border bg-surface p-3 text-sm"
              value={reason}
              maxLength={1000}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          {pending && hasAadhaar && (
            <Checkbox
              label="I checked the Aadhaar copy is masked (only the last 4 digits visible)"
              checked={aadhaarChecked}
              onChange={(event) => setAadhaarChecked(event.target.checked)}
            />
          )}
          <div className="flex flex-wrap gap-2">
            {pending && (
              <>
                <Button type="button" onClick={() => decide('APPROVE')} isLoading={review.isPending} disabled={review.isPending || (hasAadhaar && !aadhaarChecked)}>
                  Approve
                </Button>
                <Button type="button" variant="secondary" onClick={() => decide('REQUEST_CHANGES')} disabled={review.isPending || needsReason}>
                  Request changes
                </Button>
              </>
            )}
            {(pending || application.status === 'CHANGES_REQUESTED') && (
              <Button type="button" variant="secondary" onClick={() => decide('REJECT')} disabled={review.isPending || needsReason}>
                Reject
              </Button>
            )}
            {approved && (
              <Button type="button" variant="secondary" onClick={() => decide('REVOKE')} disabled={review.isPending || needsReason}>
                Revoke access
              </Button>
            )}
            {!application.reapplyBlocked && (
              <Button type="button" variant="ghost" onClick={() => decide('BLOCK_REAPPLY')} disabled={review.isPending || needsReason}>
                Block new applications
              </Button>
            )}
          </div>
          {needsReason && <p className="text-xs text-muted">Enter a reason to request changes, reject, revoke or block.</p>}
        </section>
      </Card.Body>
    </Card>
  );
}

export default function AdminBusinessBuyers() {
  useDocumentTitle('Business buyers');
  const [status, setStatus] = useState('PENDING');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState(null);

  const params = { page, limit: 20, ...(status && { status }) };
  const { data, isPending, isError, error, refetch } = useAdminBusinessBuyers(params);
  const queue = data?.items ?? [];
  const pagination = data?.pagination;

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-ink">Business buyers</h1>
          {pagination && (
            <p className="mt-1 text-sm text-muted">
              {pagination.total} {pagination.total === 1 ? 'application' : 'applications'}
            </p>
          )}
        </div>
        <Select
          label="Show"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
            setSelectedId(null);
          }}
          options={STATUS_FILTERS}
          containerClassName="w-56"
        />
      </header>

      {isPending && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted">
          <Spinner size="sm" /> Loading applications…
        </div>
      )}
      {isError && (
        <Alert tone="danger" title="Could not load applications">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      )}
      {!isPending && !isError && queue.length === 0 && (
        <EmptyState title="Nothing to review" description="No application matches this filter." />
      )}

      {queue.length > 0 && (
        <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
          <div className="flex flex-col gap-3">
            <ul className="flex flex-col gap-2">
              {queue.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(row.id)}
                    className={`w-full cursor-pointer rounded-card border p-3 text-left transition-colors ${
                      selectedId === row.id ? 'border-brand-600 bg-brand-50' : 'border-border-subtle bg-surface hover:bg-surface-muted'
                    }`}
                  >
                    <span className="block text-sm font-medium text-ink">{row.legalName || 'Unnamed business'}</span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
                      <Badge tone={STATUS[row.status]?.tone}>{STATUS[row.status]?.label}</Badge>
                      <span className="font-mono">{row.gstin ?? '—'}</span>
                      {row.hasDuplicates && <Badge tone="warning">Duplicate</Badge>}
                      {row.isLegacy && <Badge tone="neutral">Existing buyer</Badge>}
                      {date(row.submittedAt ?? row.createdAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {pagination && pagination.totalPages > 1 && (
              <nav aria-label="Pagination" className="flex items-center justify-between gap-2">
                <Button variant="secondary" size="sm" disabled={!pagination.hasPrevPage} onClick={() => setPage((p) => p - 1)}>
                  Previous
                </Button>
                <span className="text-xs tabular-nums text-muted">
                  Page {pagination.page} of {pagination.totalPages}
                </span>
                <Button variant="secondary" size="sm" disabled={!pagination.hasNextPage} onClick={() => setPage((p) => p + 1)}>
                  Next
                </Button>
              </nav>
            )}
          </div>
          <div>
            {selectedId ? (
              <ReviewPanel key={selectedId} id={selectedId} />
            ) : (
              <EmptyState title="Select an application" description="Choose one from the list to see its documents and decide." />
            )}
          </div>
        </div>
      )}
    </Container>
  );
}
