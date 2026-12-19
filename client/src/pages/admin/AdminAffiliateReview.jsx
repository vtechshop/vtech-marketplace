import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import {
  affiliateLabel,
  affiliateTone,
  commissionLabel,
  commissionTone,
  formatRateBasisPoints,
} from '@/features/affiliate/commissionDisplay';
import {
  useAffiliateQueue,
  useAdminAffiliate,
  useAdminAffiliateCommissions,
  useReviewAffiliate,
  useConfigureAffiliate,
} from '@/features/affiliate/useAffiliate';

/**
 * Admin affiliate review.
 *
 * WHY THIS SCREEN EXISTS
 * ----------------------
 * An affiliate reaches ACTIVE only through `POST /admin/affiliates/:id/review`,
 * and `payout.service.js assertPayable` refuses a payout to anyone who is not
 * ACTIVE. Until this page existed the endpoint had no client surface at all:
 * applications accumulated, the dashboard rendered a live count of them, and
 * the link under that count went to the 404 page. Commissions could be earned
 * and promoted to PAYABLE and still never be collectable.
 *
 * THE SERVER OWNS THE TRANSITIONS, NOT THIS PAGE
 * ----------------------------------------------
 * All four decisions are offered for every account rather than being filtered
 * by the current status. The affiliate state machine lives in
 * `affiliate.service.js` and it asserts each transition; encoding a second copy
 * of that table here would give the platform two answers to "may this account
 * be activated?", and the copy in the browser is the one that would drift. An
 * invalid decision comes back as a refusal, and the refusal is shown verbatim.
 *
 * MONEY IS RENDERED, NEVER COMPUTED
 * ---------------------------------
 * Every figure arrives as integer paise and goes through `formatMoney`
 * unchanged — the same rule the affiliate's own screens follow. There is no
 * arithmetic in this file. Commission rates are integer basis points and are
 * sent back as integers; `formatRateBasisPoints` is display only.
 */

const STATUS_FILTERS = [
  { value: 'PENDING', label: 'Awaiting approval' },
  { value: '', label: 'All statuses' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'SUSPENDED', label: 'Suspended' },
  { value: 'REJECTED', label: 'Not approved' },
  { value: 'CLOSED', label: 'Closed' },
];

export function AdminAffiliateReview() {
  useDocumentTitle('Affiliate applications');

  // Defaults to the queue the console dashboard links here for: the
  // applications actually awaiting a decision.
  const [status, setStatus] = useState('PENDING');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState(null);

  const params = { page, limit: 20, ...(status && { status }) };
  const { data, isPending, isError, error, refetch } = useAffiliateQueue(params);

  const queue = data?.items ?? [];
  const pagination = data?.pagination;

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-ink">Affiliates</h1>
          {pagination && (
            <p className="mt-1 text-sm text-muted">
              {pagination.total} {pagination.total === 1 ? 'account' : 'accounts'}
              {status ? ` · ${affiliateLabel(status).toLowerCase()}` : ''}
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
          <Spinner size="sm" /> Loading affiliates…
        </div>
      )}

      {isError && (
        <Alert tone="danger" title="Could not load affiliates">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!isPending && !isError && queue.length === 0 && (
        <EmptyState
          title="Nothing to review"
          description={
            status === 'PENDING'
              ? 'No affiliate is waiting for a decision.'
              : 'No affiliate account matches this filter.'
          }
        />
      )}

      {queue.length > 0 && (
        <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
          <div className="flex flex-col gap-3">
            <ul className="flex flex-col gap-2">
              {queue.map((affiliate) => (
                <li key={affiliate.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(affiliate.id)}
                    className={`w-full cursor-pointer rounded-card border p-3 text-left transition-colors ${
                      selectedId === affiliate.id
                        ? 'border-brand-600 bg-brand-50'
                        : 'border-border-subtle bg-surface hover:bg-surface-muted'
                    }`}
                  >
                    <span className="block text-sm font-medium text-ink">
                      {affiliate.displayName || 'Unnamed affiliate'}
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
                      <Badge tone={affiliateTone(affiliate.status)}>
                        {affiliateLabel(affiliate.status)}
                      </Badge>
                      {affiliate.referralCode}
                      {affiliate.createdAt &&
                        new Date(affiliate.createdAt).toLocaleDateString('en-IN')}
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            {pagination && pagination.totalPages > 1 && (
              <nav aria-label="Pagination" className="flex items-center justify-between gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!pagination.hasPrevPage}
                  onClick={() => setPage((current) => current - 1)}
                >
                  Previous
                </Button>
                <span className="text-xs tabular-nums text-muted">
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
              </nav>
            )}
          </div>

          <div>
            {selectedId ? (
              <ReviewPanel affiliateId={selectedId} />
            ) : (
              <EmptyState
                title="Select an affiliate"
                description="Choose an account from the list to see its earnings and decide."
              />
            )}
          </div>
        </div>
      )}
    </Container>
  );
}

function ReviewPanel({ affiliateId }) {
  const { data, isPending, isError, error } = useAdminAffiliate(affiliateId);
  const review = useReviewAffiliate();

  const [reason, setReason] = useState('');

  if (isPending) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted">
        <Spinner size="sm" /> Loading affiliate…
      </div>
    );
  }

  /**
   * A failed lookup is not a pending one. `isPending` goes false the moment the
   * query settles, error included, so reading `data.affiliate` without this
   * guard would throw on any 403 or network failure.
   */
  const affiliate = data?.affiliate;

  if (isError || !affiliate) {
    return (
      <Alert tone="danger" title="Could not load this affiliate">
        <p>{error?.message ?? 'The server did not return an affiliate record.'}</p>
      </Alert>
    );
  }

  const stats = affiliate.stats ?? {};

  // The applicant is told why; the server refuses a rejection without one.
  const reasonMissing = !reason.trim();

  const decide = async (decision) => {
    await review.mutateAsync({
      affiliateId,
      decision,
      reason: reason.trim() || undefined,
    });
    setReason('');
  };

  return (
    <div className="flex flex-col gap-4">
      {review.isError && <Alert tone="danger">{review.error.message}</Alert>}

      <Card>
        <Card.Header
          title={affiliate.displayName || 'Unnamed affiliate'}
          description={affiliate.referralCode}
        />
        <Card.Body>
          <div className="mb-3">
            <Badge tone={affiliateTone(affiliate.status)}>{affiliateLabel(affiliate.status)}</Badge>
          </div>

          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <Field label="Website" value={affiliate.website || '—'} />
            <Field label="How they promote" value={affiliate.promotionMethod || '—'} />
            <Field
              label="Retail rate"
              value={formatRateBasisPoints(affiliate.commissionRateBasisPoints)}
            />
            <Field
              label="Wholesale rate"
              value={formatRateBasisPoints(affiliate.b2bCommissionRateBasisPoints)}
            />
            <Field label="Channels" value={(affiliate.eligibleChannels ?? []).join(', ') || '—'} />
            <Field
              label="Attribution window"
              value={
                affiliate.attributionWindowDays ? `${affiliate.attributionWindowDays} days` : '—'
              }
            />
            <Field label="Clicks" value={affiliate.clickCount ?? 0} />
            <Field
              label="Applied"
              value={
                affiliate.createdAt
                  ? new Date(affiliate.createdAt).toLocaleDateString('en-IN')
                  : '—'
              }
            />
          </dl>

          {affiliate.suspensionReason && (
            <Alert tone="warning" className="mt-3">
              {affiliate.suspensionReason}
            </Alert>
          )}
        </Card.Body>
      </Card>

      <Card>
        <Card.Header
          title="Earnings"
          description="Recomputed from the commission rows on every read."
        />
        <Card.Body>
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <Field label="Referrals" value={stats.referrals ?? 0} />
            <Field label="Conversions" value={stats.conversions ?? 0} />
            <Field label="Lifetime earned" value={formatMoney(stats.lifetimeEarned ?? 0)} />
            <Field label="Pending" value={formatMoney(stats.pendingAmount ?? 0)} />
            <Field label="Approved" value={formatMoney(stats.approvedAmount ?? 0)} />
            <Field label="Payable" value={formatMoney(stats.payableAmount ?? 0)} />
            <Field label="Paid" value={formatMoney(stats.paidAmount ?? 0)} />
            <Field label="Reversed" value={formatMoney(stats.reversedAmount ?? 0)} />
          </dl>
        </Card.Body>
      </Card>

      <CommissionsCard affiliateId={affiliateId} />

      <ConfigurationCard affiliate={affiliate} />

      <Card>
        <Card.Header
          title="Decision"
          description="Every decision is audited. The server asserts the transition."
        />
        <Card.Body>
          <Input
            label="Reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            hint="Recorded on the account and in the audit trail. Required to reject: the applicant is emailed it."
            maxLength={500}
          />
          <p className="mt-2 text-xs text-muted">
            Activate grants the affiliate role. Suspend keeps their earnings and payout history
            visible to them, read-only. Reject and Close remove the role. No record is ever deleted.
          </p>
        </Card.Body>
        <Card.Footer className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => decide('CLOSE')} isLoading={review.isPending}>
            Close account
          </Button>
          <Button variant="secondary" onClick={() => decide('SUSPEND')} isLoading={review.isPending}>
            Suspend
          </Button>
          <Button
            variant="danger"
            onClick={() => decide('REJECT')}
            isLoading={review.isPending}
            disabled={reasonMissing}
          >
            Reject
          </Button>
          <Button onClick={() => decide('ACTIVATE')} isLoading={review.isPending}>
            Activate
          </Button>
        </Card.Footer>
      </Card>
    </div>
  );
}

/** One affiliate's commissions, for checking a balance or a complaint. */
function CommissionsCard({ affiliateId }) {
  const { data, isPending, isError, error } = useAdminAffiliateCommissions(affiliateId, {
    page: 1,
    limit: 10,
  });

  const commissions = data?.items ?? [];

  return (
    <Card>
      <Card.Header title="Recent commissions" description="Ten most recent, newest first." />
      <Card.Body>
        {isPending && (
          <div className="flex items-center gap-2 text-sm text-muted">
            <Spinner size="sm" /> Loading commissions…
          </div>
        )}

        {isError && <Alert tone="danger">{error.message}</Alert>}

        {!isPending && !isError && commissions.length === 0 && (
          <p className="text-sm text-muted">No commissions on this account yet.</p>
        )}

        {commissions.length > 0 && (
          <ul className="flex flex-col gap-2">
            {commissions.map((commission) => (
              <li
                key={commission.id}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2 last:border-0 last:pb-0"
              >
                <span className="flex flex-wrap items-center gap-2 text-sm text-ink">
                  {commission.orderNumber}
                  <Badge tone={commissionTone(commission.status)}>
                    {commissionLabel(commission.status)}
                  </Badge>
                </span>
                <span className="tabular-nums text-sm font-medium text-ink">
                  {formatMoney(commission.netAmount)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card.Body>
    </Card>
  );
}

/**
 * Commission rate, channels and attribution window.
 *
 * Rates are INTEGER BASIS POINTS on the wire (500 = 5%), which is what the
 * server validates, so the inputs collect basis points directly rather than a
 * percentage this page would have to convert. A conversion here would be the
 * only multiplication in the affiliate client, and rounding it is how a rate
 * quietly stops matching what was agreed.
 */
function ConfigurationCard({ affiliate }) {
  const configure = useConfigureAffiliate();

  const [retail, setRetail] = useState(String(affiliate.commissionRateBasisPoints ?? ''));
  const [wholesale, setWholesale] = useState(String(affiliate.b2bCommissionRateBasisPoints ?? ''));
  const [windowDays, setWindowDays] = useState(String(affiliate.attributionWindowDays ?? ''));
  const [channels, setChannels] = useState((affiliate.eligibleChannels ?? []).join(','));

  const submit = async (event) => {
    event.preventDefault();

    // Only fields that were actually given are sent: the server refuses an
    // empty patch, and sending a blank as zero would silently set the rate to
    // nothing.
    const patch = {};
    if (retail.trim() !== '') patch.commissionRateBasisPoints = Number(retail);
    if (wholesale.trim() !== '') patch.b2bCommissionRateBasisPoints = Number(wholesale);
    if (windowDays.trim() !== '') patch.attributionWindowDays = Number(windowDays);
    if (channels) patch.eligibleChannels = channels.split(',').filter(Boolean);

    if (Object.keys(patch).length === 0) return;

    await configure.mutateAsync({ affiliateId: affiliate.id, patch });
  };

  return (
    <Card>
      <Card.Header
        title="Configuration"
        description="Rates are integer basis points — 500 is 5%."
      />
      <form onSubmit={submit}>
        <Card.Body className="flex flex-col gap-3">
          {configure.isError && <Alert tone="danger">{configure.error.message}</Alert>}

          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Retail rate (basis points)"
              inputMode="numeric"
              value={retail}
              onChange={(event) => setRetail(event.target.value)}
              hint={formatRateBasisPoints(Number(retail))}
            />
            <Input
              label="Wholesale rate (basis points)"
              inputMode="numeric"
              value={wholesale}
              onChange={(event) => setWholesale(event.target.value)}
              hint={formatRateBasisPoints(Number(wholesale))}
            />
            <Input
              label="Attribution window (days)"
              inputMode="numeric"
              value={windowDays}
              onChange={(event) => setWindowDays(event.target.value)}
            />
            <Select
              label="Eligible channels"
              value={channels}
              onChange={(event) => setChannels(event.target.value)}
              options={[
                { value: 'B2C', label: 'Retail only' },
                { value: 'B2B', label: 'Wholesale only' },
                { value: 'B2C,B2B', label: 'Both' },
              ]}
            />
          </div>
        </Card.Body>
        <Card.Footer className="flex justify-end">
          <Button type="submit" variant="secondary" isLoading={configure.isPending}>
            Save configuration
          </Button>
        </Card.Footer>
      </form>
    </Card>
  );
}

function Field({ label, value }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-0.5 text-ink">{value}</dd>
    </div>
  );
}

export default AdminAffiliateReview;
