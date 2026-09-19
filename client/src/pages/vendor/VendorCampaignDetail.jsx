import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { ConfirmDialog } from '@/components/ui/Modal';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney, toMinor } from '@/lib/money';
import {
  useVendorCampaign,
  useCampaignReport,
  useUpdateCampaign,
  useSubmitCampaign,
  usePauseCampaign,
  useResumeCampaign,
  useEndCampaign,
  useReopenCampaign,
} from '@/features/ads/useAds';
import {
  campaignLabel,
  campaignTone,
  CAMPAIGN_EXPLANATIONS,
  endReasonLabel,
  formatBasisPoints,
  spendPercent,
} from '@/features/ads/campaignDisplay';

/**
 * One campaign: its state, its money, and what the seller can do next.
 *
 * WHICH ACTIONS APPEAR IS DERIVED FROM THE SERVER'S STATUS
 * --------------------------------------------------------
 * Not from a local guess about what is legal. The page maps the status the API
 * returned onto one obvious next step; every action then re-validates against
 * the state machine, so a stale page cannot drive an invalid transition — it
 * gets a 409 with a message that says why.
 *
 * THE EXHAUSTED AND EXPIRED CASES ARE CALLED OUT
 * ----------------------------------------------
 * A campaign that ended because its budget ran out and one that ended because
 * its date passed both read as "Ended". A seller wondering why their ads
 * stopped needs to be told which, on the page, without opening a report.
 */
export function VendorCampaignDetail() {
  const { campaignId } = useParams();
  const { data, isPending, isError, error } = useVendorCampaign(campaignId);
  const reportQuery = useCampaignReport(campaignId);

  const submitCampaign = useSubmitCampaign();
  const pauseCampaign = usePauseCampaign();
  const resumeCampaign = useResumeCampaign();
  const endCampaign = useEndCampaign();
  const reopenCampaign = useReopenCampaign();

  const [confirmEnd, setConfirmEnd] = useState(false);

  useDocumentTitle(data?.campaign ? data.campaign.name : 'Campaign');

  if (isPending) return <PageLoader label="Loading the campaign…" />;

  if (isError) {
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404 ? 'Campaign not found' : 'Could not load this campaign'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404 ? 'This campaign does not exist, or it is not yours.' : error.message}
        </p>
        <Link to="/vendor/ads">
          <Button variant="secondary">Back to your campaigns</Button>
        </Link>
      </Container>
    );
  }

  const { campaign } = data;
  const busy =
    submitCampaign.isPending ||
    pauseCampaign.isPending ||
    resumeCampaign.isPending ||
    endCampaign.isPending ||
    reopenCampaign.isPending;

  const failure =
    submitCampaign.error ??
    pauseCampaign.error ??
    resumeCampaign.error ??
    endCampaign.error ??
    reopenCampaign.error;

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/vendor/ads" className="hover:underline">
          Sponsored ads
        </Link>{' '}
        / {campaign.name}
      </nav>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">{campaign.name}</h1>
            <Badge tone={campaignTone(campaign.status)}>{campaignLabel(campaign.status)}</Badge>
            {campaign.isServable && <Badge tone="success">Live now</Badge>}
          </div>
          <p className="mt-1 text-sm text-muted">
            {new Date(campaign.startAt).toLocaleDateString()} to{' '}
            {new Date(campaign.endAt).toLocaleDateString()}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {campaign.status === 'DRAFT' && (
            <Button
              onClick={() => submitCampaign.mutate({ campaignId })}
              isLoading={submitCampaign.isPending}
              disabled={busy}
            >
              Submit for review
            </Button>
          )}
          {['ACTIVE', 'APPROVED'].includes(campaign.status) && (
            <Button
              variant="secondary"
              onClick={() => pauseCampaign.mutate({ campaignId })}
              isLoading={pauseCampaign.isPending}
              disabled={busy}
            >
              Pause
            </Button>
          )}
          {campaign.status === 'PAUSED' && (
            <Button
              onClick={() => resumeCampaign.mutate({ campaignId })}
              isLoading={resumeCampaign.isPending}
              disabled={busy}
            >
              Resume
            </Button>
          )}
          {campaign.status === 'REJECTED' && (
            <Button
              onClick={() => reopenCampaign.mutate({ campaignId })}
              isLoading={reopenCampaign.isPending}
              disabled={busy}
            >
              Reopen as a draft
            </Button>
          )}
          {!['ENDED', 'REJECTED'].includes(campaign.status) && (
            <Button variant="danger" onClick={() => setConfirmEnd(true)} disabled={busy}>
              End
            </Button>
          )}
        </div>
      </header>

      {failure && <Alert tone="danger">{failure.message}</Alert>}

      <Alert tone={campaign.status === 'REJECTED' ? 'danger' : 'info'}>
        <p className="text-sm">{CAMPAIGN_EXPLANATIONS[campaign.status]}</p>
        {campaign.rejectionReason && (
          <p className="mt-1 text-sm">Reason: {campaign.rejectionReason}</p>
        )}
        {campaign.endReason && (
          <p className="mt-1 text-sm">{endReasonLabel(campaign.endReason)}.</p>
        )}
      </Alert>

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="flex flex-col gap-6">
          <Card>
            <Card.Header title="Budget" description="You are never charged more than this." />
            <Card.Body className="flex flex-col gap-3">
              <div className="flex items-baseline justify-between text-sm">
                <span className="text-muted">Spent</span>
                <span className="tabular-nums text-ink">
                  {formatMoney(campaign.spend)} of {formatMoney(campaign.budget)}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                <div
                  className="h-full rounded-full bg-brand-500"
                  style={{ width: `${spendPercent(campaign)}%` }}
                />
              </div>
              <div className="flex items-baseline justify-between text-sm">
                <span className="text-muted">Remaining</span>
                <span className="tabular-nums font-semibold text-ink">
                  {formatMoney(campaign.remainingBudget)}
                </span>
              </div>
              <p className="text-xs text-muted">
                {formatMoney(campaign.bidAmount)} per click. The campaign ends automatically when
                what is left cannot pay for another one.
              </p>
            </Card.Body>
          </Card>

          <Card>
            <Card.Header title="Performance" />
            <Card.Body>
              {reportQuery.isPending && <p className="text-sm text-muted">Loading…</p>}
              {reportQuery.data && (
                <dl className="grid gap-4 sm:grid-cols-4">
                  <Stat label="Shown" value={reportQuery.data.report.impressions} />
                  <Stat label="Clicked" value={reportQuery.data.report.clicks} />
                  <Stat
                    label="Click rate"
                    value={formatBasisPoints(reportQuery.data.report.ctrBasisPoints)}
                  />
                  <Stat label="Spent" value={formatMoney(reportQuery.data.report.spend)} emphasis />
                </dl>
              )}
            </Card.Body>
          </Card>

          <Card>
            <Card.Header title="History" />
            <Card.Body>
              <ol className="flex flex-col gap-2">
                {campaign.timeline.map((event, index) => (
                  <li
                    // Append-only and never reordered, so the index is stable.
                    // eslint-disable-next-line react/no-array-index-key
                    key={`${event.status}-${index}`}
                    className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border-subtle pb-2 last:border-0"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Badge tone={campaignTone(event.status)}>{campaignLabel(event.status)}</Badge>
                      {event.note && (
                        <span className="truncate text-sm text-muted">{event.note}</span>
                      )}
                    </div>
                    <time className="shrink-0 text-xs tabular-nums text-muted">
                      {new Date(event.at).toLocaleString()}
                    </time>
                  </li>
                ))}
              </ol>
            </Card.Body>
          </Card>
        </div>

        <aside className="flex flex-col gap-6">
          {campaign.status === 'DRAFT' && <DraftEditor campaign={campaign} />}

          <Card>
            <Card.Header title="Targeting" />
            <Card.Body className="flex flex-col gap-2 text-sm">
              <Field
                label="Advertising"
                value={campaign.targetType === 'PRODUCT' ? 'One product' : 'A category'}
              />
              <Field
                label={campaign.targetType === 'PRODUCT' ? 'Product' : 'Category'}
                value={campaign.productId ?? campaign.categoryId}
                mono
              />
              <Field label="Storefront" value={campaign.channel} />
              <Field label="Pricing" value={campaign.pricingModel} />
            </Card.Body>
          </Card>
        </aside>
      </div>

      <ConfirmDialog
        open={confirmEnd}
        onCancel={() => setConfirmEnd(false)}
        onConfirm={async () => {
          await endCampaign.mutateAsync({ campaignId });
          setConfirmEnd(false);
        }}
        title="End this campaign?"
        description="It stops serving immediately and cannot be restarted. Whatever budget is left is simply not spent."
        confirmLabel="End the campaign"
        isLoading={endCampaign.isPending}
      />
    </Container>
  );
}

function Stat({ label, value, emphasis }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd
        className={`mt-0.5 tabular-nums ${emphasis ? 'text-xl font-semibold text-ink' : 'text-lg text-ink'}`}
      >
        {value}
      </dd>
    </div>
  );
}

function Field({ label, value, mono }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className={`mt-0.5 text-ink ${mono ? 'break-all font-mono text-xs' : ''}`}>
        {value ?? '—'}
      </dd>
    </div>
  );
}

/** Budget and bid can be changed while the campaign is still a draft. */
function DraftEditor({ campaign }) {
  const updateCampaign = useUpdateCampaign();
  const [budget, setBudget] = useState((campaign.budget / 100).toFixed(2));
  const [bidAmount, setBidAmount] = useState((campaign.bidAmount / 100).toFixed(2));

  return (
    <Card>
      <Card.Header title="Edit the draft" description="Only a draft can be changed." />
      <Card.Body>
        <form
          className="flex flex-col gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const next = { campaignId: campaign.id };
            const parsedBudget = toMinor(budget);
            const parsedBid = toMinor(bidAmount);
            if (parsedBudget !== null) next.budget = parsedBudget;
            if (parsedBid !== null) next.bidAmount = parsedBid;
            await updateCampaign.mutateAsync(next);
          }}
        >
          {updateCampaign.isError && <Alert tone="danger">{updateCampaign.error.message}</Alert>}

          <Input
            label="Total budget"
            inputMode="decimal"
            value={budget}
            onChange={(event) => setBudget(event.target.value)}
          />
          <Input
            label="Cost per click"
            inputMode="decimal"
            value={bidAmount}
            onChange={(event) => setBidAmount(event.target.value)}
          />

          <div className="flex justify-end">
            <Button type="submit" variant="secondary" isLoading={updateCampaign.isPending}>
              Save
            </Button>
          </div>
        </form>
      </Card.Body>
    </Card>
  );
}

export default VendorCampaignDetail;
