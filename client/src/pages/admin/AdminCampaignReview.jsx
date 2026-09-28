import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import {
  useAdminCampaigns,
  useAdminCampaign,
  useApproveCampaign,
  useRejectCampaign,
  useAdminPauseCampaign,
  useAdminResumeCampaign,
  useAdminEndCampaign,
} from '@/features/ads/useAds';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { campaignLabel, campaignTone } from '@/features/ads/campaignDisplay';

/**
 * Sponsored campaign moderation.
 *
 * The Phase I foundation, not the Phase J console: one queue, one detail panel,
 * four decisions. It sits beside the existing seller and product review screens
 * rather than introducing a separate admin shell.
 *
 * WHAT THE REVIEWER IS SHOWN
 * --------------------------
 * The campaign, the seller, the product as a CUSTOMER would see it, and the
 * server's live eligibility verdict. The last one matters: a campaign can sit
 * in this queue while the seller unpublishes the product it points at, and
 * approving it then would create something that can never legitimately serve.
 * The API re-checks on approval and refuses; showing the verdict here means the
 * reviewer is not surprised by that.
 *
 * The product is rendered through the ordinary PUBLIC DTO, so a moderator does
 * not see the seller's wholesale terms to answer a question that does not need
 * them.
 */

const STATUS_FILTERS = [
  { value: 'SUBMITTED', label: 'Awaiting review' },
  { value: '', label: 'All campaigns' },
  { value: 'ACTIVE', label: 'Running' },
  { value: 'APPROVED', label: 'Scheduled' },
  { value: 'PAUSED', label: 'Paused' },
  { value: 'REJECTED', label: 'Not approved' },
  { value: 'ENDED', label: 'Ended' },
];

export function AdminCampaignReview() {
  useDocumentTitle('Sponsored campaigns');

  const [status, setStatus] = useState('SUBMITTED');
  const [openId, setOpenId] = useState(null);

  const params = { page: 1, limit: 20, ...(status && { status }) };
  const { data, isPending, isError, error, refetch } = useAdminCampaigns(params);

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Sponsored campaigns</h1>
        <p className="mt-1 text-sm text-muted">
          Approve or decline paid placement. Approval re-checks that the product is still published
          and the seller still approved.
        </p>
      </header>

      <Select
        label="Filter by status"
        value={status}
        onChange={(event) => setStatus(event.target.value)}
        options={STATUS_FILTERS}
        containerClassName="max-w-xs"
      />

      {isPending && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted">
          <Spinner size="sm" /> Loading campaigns…
        </div>
      )}

      {isError && (
        <Alert tone="danger" title="Could not load campaigns">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!isPending && !isError && data.items.length === 0 && (
        <EmptyState
          title={status === 'SUBMITTED' ? 'Nothing awaiting review' : 'Nothing with that status'}
          description="Campaigns appear here when a seller submits one."
        />
      )}

      {data?.items.map((campaign) => (
        <Card key={campaign.id}>
          <Card.Body className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink">{campaign.name}</span>
                <Badge tone={campaignTone(campaign.status)}>{campaignLabel(campaign.status)}</Badge>
              </div>
              <p className="mt-1 text-xs text-muted">
                {campaign.targetType === 'PRODUCT' ? 'One product' : 'A category'} ·{' '}
                {formatMoney(campaign.budget)} budget · {formatMoney(campaign.bidAmount)} per click
              </p>
              <p className="text-xs text-muted">
                {new Date(campaign.startAt).toLocaleDateString()} to{' '}
                {new Date(campaign.endAt).toLocaleDateString()}
                {campaign.submittedAt &&
                  ` · submitted ${new Date(campaign.submittedAt).toLocaleDateString()}`}
              </p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => setOpenId(campaign.id)}>
              Review
            </Button>
          </Card.Body>
        </Card>
      ))}

      <Modal
        open={openId !== null}
        onClose={() => setOpenId(null)}
        title="Review campaign"
        size="lg"
      >
        {openId && <ReviewPanel campaignId={openId} onDone={() => setOpenId(null)} />}
      </Modal>
    </Container>
  );
}

function ReviewPanel({ campaignId, onDone }) {
  const { data, isPending } = useAdminCampaign(campaignId);
  const approve = useApproveCampaign();
  const reject = useRejectCampaign();
  const pause = useAdminPauseCampaign();
  const resume = useAdminResumeCampaign();
  const end = useAdminEndCampaign();
  const { hasPermission } = useAuth();

  const [reason, setReason] = useState('');

  if (isPending || !data) {
    return (
      <div className="flex items-center gap-2 py-4 text-sm text-muted">
        <Spinner size="sm" /> Loading…
      </div>
    );
  }

  const { campaign, seller, product, eligibility, report } = data;
  const busy =
    approve.isPending || reject.isPending || pause.isPending || resume.isPending || end.isPending;
  const failure = approve.error ?? reject.error ?? pause.error ?? resume.error ?? end.error;
  // The permission the admin resume route itself requires, so the gate here
  // says exactly what the API will enforce. It is a courtesy, not the control:
  // the service refuses a seller lifting an admin hold whatever is rendered.
  const canModerate = hasPermission(PERMISSIONS.SPONSORSHIP_MODERATE);

  return (
    <div className="flex flex-col gap-4">
      {failure && <Alert tone="danger">{failure.message}</Alert>}

      {!eligibility.eligible && (
        <Alert tone="danger" title="Not currently eligible">
          <p className="text-sm">
            {eligibility.reason}. Approving will be refused until this is resolved.
          </p>
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ink">{campaign.name}</span>
        <Badge tone={campaignTone(campaign.status)}>{campaignLabel(campaign.status)}</Badge>
      </div>

      <dl className="grid gap-3 rounded-xl bg-surface-muted p-4 text-sm sm:grid-cols-2">
        <Field label="Seller" value={seller ? `${seller.businessName} (${seller.status})` : '—'} />
        <Field
          label="Advertising"
          value={
            product
              ? product.name
              : campaign.targetType === 'CATEGORY'
                ? 'A category of their products'
                : '—'
          }
        />
        <Field label="Budget" value={formatMoney(campaign.budget)} />
        <Field label="Cost per click" value={formatMoney(campaign.bidAmount)} />
        <Field label="Spent so far" value={formatMoney(report.spend)} />
        <Field
          label="Schedule"
          value={`${new Date(campaign.startAt).toLocaleDateString()} — ${new Date(
            campaign.endAt,
          ).toLocaleDateString()}`}
        />
      </dl>

      {campaign.status === 'SUBMITTED' ? (
        <>
          <Input
            label="Reason (required to decline)"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            hint="The seller sees this."
          />
          <div className="flex justify-end gap-2">
            <Button
              variant="danger"
              disabled={busy || !reason.trim()}
              isLoading={reject.isPending}
              onClick={async () => {
                await reject.mutateAsync({ campaignId, reason: reason.trim() });
                onDone();
              }}
            >
              Decline
            </Button>
            <Button
              disabled={busy || !eligibility.eligible}
              isLoading={approve.isPending}
              onClick={async () => {
                await approve.mutateAsync({ campaignId });
                onDone();
              }}
            >
              Approve
            </Button>
          </div>
        </>
      ) : (
        <div className="flex justify-end gap-2">
          {['ACTIVE', 'APPROVED'].includes(campaign.status) && (
            <Button
              variant="secondary"
              disabled={busy}
              isLoading={pause.isPending}
              onClick={async () => {
                await pause.mutateAsync({ campaignId, reason: reason.trim() || undefined });
                onDone();
              }}
            >
              Pause
            </Button>
          )}
          {campaign.status === 'PAUSED' && canModerate && (
            <Button
              variant="secondary"
              disabled={busy}
              isLoading={resume.isPending}
              onClick={async () => {
                await resume.mutateAsync({ campaignId });
                onDone();
              }}
            >
              Resume
            </Button>
          )}
          {!['ENDED', 'REJECTED'].includes(campaign.status) && (
            <Button
              variant="danger"
              disabled={busy}
              isLoading={end.isPending}
              onClick={async () => {
                await end.mutateAsync({ campaignId });
                onDone();
              }}
            >
              End
            </Button>
          )}
          <Button variant="secondary" onClick={onDone}>
            Close
          </Button>
        </div>
      )}
    </div>
  );
}

function Field({ label, value }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className="mt-0.5 text-ink">{value ?? '—'}</dd>
    </div>
  );
}

export default AdminCampaignReview;
