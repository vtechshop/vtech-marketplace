import { useState } from 'react';
import { Link } from 'react-router-dom';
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
import { formatMoney, toMinor } from '@/lib/money';
import { useVendorCampaigns, useCreateCampaign } from '@/features/ads/useAds';
import { campaignLabel, campaignTone, spendPercent } from '@/features/ads/campaignDisplay';
import { ProductPicker } from '@/features/vendor/ProductPicker';

/**
 * The seller's advertising desk.
 *
 * WHAT THE LIST LEADS WITH
 * ------------------------
 * Status and budget consumed, because those are the two things a seller checks:
 * "is it running?" and "how much is left?". A campaign that has quietly ended
 * because its budget ran out looks identical to one still running unless the
 * page says so, and that is a bill somebody did not expect.
 */

const STATUS_FILTERS = [
  { value: '', label: 'All campaigns' },
  { value: 'DRAFT', label: 'Draft' },
  { value: 'SUBMITTED', label: 'In review' },
  { value: 'APPROVED', label: 'Scheduled' },
  { value: 'ACTIVE', label: 'Running' },
  { value: 'PAUSED', label: 'Paused' },
  { value: 'ENDED', label: 'Ended' },
  { value: 'REJECTED', label: 'Not approved' },
];

export function VendorCampaigns() {
  useDocumentTitle('Sponsored ads');

  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [showCreate, setShowCreate] = useState(false);

  const params = { page, limit: 20, ...(status && { status }) };
  const { data, isPending, isError, error, refetch } = useVendorCampaigns(params);

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Sponsored ads</h1>
          <p className="mt-1 text-sm text-muted">
            Pay for placement on the storefront for products you already list. You are charged per
            click, never more than your budget.
          </p>
        </div>
        <Button onClick={() => setShowCreate(true)}>New campaign</Button>
      </header>

      <Select
        label="Filter by status"
        value={status}
        onChange={(event) => {
          setStatus(event.target.value);
          setPage(1);
        }}
        options={STATUS_FILTERS}
        containerClassName="max-w-xs"
      />

      {isPending && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted">
          <Spinner size="sm" /> Loading campaigns…
        </div>
      )}

      {isError && (
        <Alert tone="danger" title="Could not load your campaigns">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!isPending && !isError && data.items.length === 0 && (
        <EmptyState
          title={status ? 'Nothing with that status' : 'No campaigns yet'}
          description={
            status
              ? 'Try a different filter.'
              : 'Advertise a published product to have it appear in the sponsored row on the storefront.'
          }
          action={!status && <Button onClick={() => setShowCreate(true)}>Create a campaign</Button>}
        />
      )}

      {data?.items.map((campaign) => (
        <Card key={campaign.id}>
          <Card.Body className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to={`/vendor/ads/${campaign.id}`}
                  className="font-medium text-ink hover:underline"
                >
                  {campaign.name}
                </Link>
                <Badge tone={campaignTone(campaign.status)}>{campaignLabel(campaign.status)}</Badge>
                {campaign.isServable && <Badge tone="success">Live now</Badge>}
              </div>

              <p className="mt-1 text-xs text-muted">
                {campaign.targetType === 'PRODUCT' ? 'One product' : 'A category'} ·{' '}
                {new Date(campaign.startAt).toLocaleDateString()} to{' '}
                {new Date(campaign.endAt).toLocaleDateString()}
              </p>

              <div className="mt-2 max-w-sm">
                <div className="flex items-baseline justify-between text-xs text-muted">
                  <span>
                    {formatMoney(campaign.spend)} of {formatMoney(campaign.budget)} spent
                  </span>
                  <span className="tabular-nums">
                    {formatMoney(campaign.remainingBudget)} left
                  </span>
                </div>
                <div
                  className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-muted"
                  role="presentation"
                >
                  <div
                    className="h-full rounded-full bg-brand-500"
                    style={{ width: `${spendPercent(campaign)}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="flex shrink-0 flex-col items-end gap-2">
              <span className="text-xs text-muted">
                {campaign.stats.impressions} shown · {campaign.stats.clicks} clicked
              </span>
              <Link to={`/vendor/ads/${campaign.id}`}>
                <Button variant="secondary" size="sm">
                  Open
                </Button>
              </Link>
            </div>
          </Card.Body>
        </Card>
      ))}

      {data?.pagination && data.pagination.totalPages > 1 && (
        <nav aria-label="Pagination" className="flex items-center justify-between gap-3">
          <Button
            variant="secondary"
            size="sm"
            disabled={!data.pagination.hasPrevPage}
            onClick={() => setPage((current) => current - 1)}
          >
            Previous
          </Button>
          <span className="text-sm tabular-nums text-muted">
            Page {data.pagination.page} of {data.pagination.totalPages}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={!data.pagination.hasNextPage}
            onClick={() => setPage((current) => current + 1)}
          >
            Next
          </Button>
        </nav>
      )}

      <CreateCampaignDialog open={showCreate} onClose={() => setShowCreate(false)} />
    </Container>
  );
}

/**
 * Create a campaign.
 *
 * Money is collected in rupees and converted to paise ONCE, at this boundary.
 * Nothing between the input and the API sees a decimal, and the server rejects
 * one at the schema if it ever did.
 *
 * The form does not check eligibility. It cannot: whether a product is
 * publishable, owned by this seller and in the retail channel is a server
 * question, and a client that guessed would either block a legitimate campaign
 * or promise one that the API then refuses.
 */
function CreateCampaignDialog({ open, onClose }) {
  const createCampaign = useCreateCampaign();
  const [form, setForm] = useState({
    name: '',
    targetType: 'PRODUCT',
    productId: '',
    categoryId: '',
    budget: '',
    bidAmount: '',
    startAt: '',
    endAt: '',
  });
  const [fieldErrors, setFieldErrors] = useState({});

  const submit = async (event) => {
    event.preventDefault();
    setFieldErrors({});

    const budget = toMinor(form.budget);
    const bidAmount = toMinor(form.bidAmount);

    if (budget === null || bidAmount === null) {
      setFieldErrors({ budget: 'Enter an amount in rupees, e.g. 1000.00' });
      return;
    }

    try {
      await createCampaign.mutateAsync({
        name: form.name.trim(),
        targetType: form.targetType,
        ...(form.targetType === 'PRODUCT'
          ? { productId: form.productId.trim() }
          : { categoryId: form.categoryId.trim() }),
        budget,
        bidAmount,
        startAt: new Date(form.startAt).toISOString(),
        endAt: new Date(form.endAt).toISOString(),
      });
      onClose();
    } catch (error) {
      setFieldErrors(error.fieldErrors ?? {});
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="New sponsored campaign" size="lg">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {createCampaign.isError && <Alert tone="danger">{createCampaign.error.message}</Alert>}

        <Alert tone="info">
          <p className="text-sm">
            Your campaign is saved as a draft. It only starts running once you submit it and our
            team approves it.
          </p>
        </Alert>

        <Input
          label="Campaign name"
          value={form.name}
          onChange={(event) => setForm({ ...form, name: event.target.value })}
          error={fieldErrors.name}
          hint="For your own reference. Customers never see it."
          required
        />

        <Select
          label="Advertise"
          value={form.targetType}
          onChange={(event) => setForm({ ...form, targetType: event.target.value })}
          options={[
            { value: 'PRODUCT', label: 'One product' },
            { value: 'CATEGORY', label: 'A category of my products' },
          ]}
        />

        {form.targetType === 'PRODUCT' ? (
          <ProductPicker
            label="Product"
            value={form.productId}
            onChange={(productId) => setForm({ ...form, productId: productId ?? '' })}
            sellableOnly
            error={fieldErrors.productId}
            hint="Search your own products by name or SKU. Only a published one can be advertised."
          />
        ) : (
          <Input
            label="Category id"
            value={form.categoryId}
            onChange={(event) => setForm({ ...form, categoryId: event.target.value })}
            error={fieldErrors.categoryId}
            hint="Your newest published product in this category will be shown."
            required
          />
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            label="Total budget"
            inputMode="decimal"
            value={form.budget}
            onChange={(event) => setForm({ ...form, budget: event.target.value })}
            error={fieldErrors.budget}
            placeholder="1000.00"
            hint="You are never charged more than this."
            required
          />
          <Input
            label="Cost per click"
            inputMode="decimal"
            value={form.bidAmount}
            onChange={(event) => setForm({ ...form, bidAmount: event.target.value })}
            error={fieldErrors.bidAmount}
            placeholder="10.00"
            hint="A higher bid is shown before a lower one."
            required
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            label="Starts"
            type="date"
            value={form.startAt}
            onChange={(event) => setForm({ ...form, startAt: event.target.value })}
            error={fieldErrors.startAt}
            required
          />
          <Input
            label="Ends"
            type="date"
            value={form.endAt}
            onChange={(event) => setForm({ ...form, endAt: event.target.value })}
            error={fieldErrors.endAt}
            required
          />
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" isLoading={createCampaign.isPending} disabled={createCampaign.isPending}>
            Save as draft
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default VendorCampaigns;
