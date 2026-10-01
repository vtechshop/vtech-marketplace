import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { SELLER_TYPES } from '@/constants/seller';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { Skeleton } from '@/components/ui/Skeleton';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAuth } from '@/features/auth/useAuth';
import { ProductImage } from '@/features/catalog/ProductImage';
import { useVendorProducts } from '@/features/vendor/useVendorProducts';
import { useInventoryList } from '@/features/vendor/useInventory';
import { useB2BOrders } from '@/features/b2b/useFulfillment';
import { useRfqSummary } from '@/features/b2b/useB2B';
import { NavCount, NavCountText } from '@/features/b2b/rfq/RfqBits';
import { useSellerBalance } from '@/features/settlement/useSettlement';
import { useUnreadCount } from '@/features/notifications/useNotifications';
import { groupForScope, inboxPathForScope } from '@/features/notifications/notificationDisplay';
import { statusLabel, statusTone } from '@/features/orders/orderStatus';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { PERMISSIONS } from '@/constants/roles';
import {
  useMySeller,
  useRegisterSeller,
  useSetChannels,
  useUploadDocument,
  useDeleteDocument,
  useSubmitVerification,
  useDocumentLink,
} from '@/features/vendor/useVendor';

/**
 * Vendor onboarding — registration through to verification.
 *
 * One page rather than four, because onboarding is one continuous task and the
 * seller needs to see the whole of it: what is done, what is outstanding, and
 * exactly what an admin asked them to fix. Splitting it across routes would
 * hide the reason a seller is stuck on the page they are not on.
 *
 * Every status renders honestly. A rejected seller sees the reviewer's note; a
 * seller asked for changes sees the itemised list and can resubmit from here.
 */

const DOCUMENT_TYPES = [
  { value: 'GST_CERTIFICATE', label: 'GST certificate' },
  { value: 'PAN_CARD', label: 'PAN card' },
  { value: 'BUSINESS_REGISTRATION', label: 'Business registration' },
  { value: 'BANK_PROOF', label: 'Bank proof' },
  { value: 'ADDRESS_PROOF', label: 'Address proof' },
  { value: 'IDENTITY_PROOF', label: 'Identity proof' },
  { value: 'CERTIFICATION', label: 'Certification' },
  { value: 'OTHER', label: 'Other' },
];

const STATUS_TONE = {
  PENDING: 'warning',
  UNDER_REVIEW: 'brand',
  APPROVED: 'success',
  REJECTED: 'danger',
  CHANGES_REQUIRED: 'warning',
  SUSPENDED: 'danger',
};

export function VendorOnboarding() {
  useDocumentTitle('Sell on the marketplace');

  const { data, isPending, isError, error } = useMySeller();

  if (isPending) {
    return (
      <Container className="flex items-center gap-2 py-16 text-sm text-muted">
        <Spinner size="sm" /> Loading your seller account…
      </Container>
    );
  }

  if (isError) {
    return (
      <Container className="py-8">
        <Alert tone="danger" title="Could not load your seller account">
          <p>{error.message}</p>
        </Alert>
      </Container>
    );
  }

  if (!data.isSeller) return <RegisterForm />;

  return <OnboardingStatus seller={data.seller} documents={data.documents} verifications={data.verifications} />;
}

/* -------------------------------------------------------------------------- */

function RegisterForm() {
  const register = useRegisterSeller();
  const [form, setForm] = useState({
    businessName: '',
    sellerType: 'RETAILER',
    contactPerson: '',
    businessEmail: '',
    businessPhone: '',
    gstNumber: '',
    line1: '',
    city: '',
    state: '',
    pincode: '',
  });
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState(null);

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
    setFieldErrors((current) => ({ ...current, [name]: undefined }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});

    const { line1, city, state, pincode, gstNumber, ...rest } = form;

    try {
      await register.mutateAsync({
        ...rest,
        gstNumber: gstNumber.trim() || undefined,
        address: { line1, city, state, pincode },
      });
    } catch (mutationError) {
      setFieldErrors(mutationError.fieldErrors ?? {});
      setFormError(mutationError.message);
    }
  };

  return (
    <Container size="default" className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Sell on the marketplace</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          One account sells both retail and wholesale. You keep the account you already have —
          this adds a seller profile to it, and nothing about your shopping changes.
        </p>
      </header>

      <Card>
        <Card.Header title="Business details" description="You can refine these later." />
        <Card.Body>
          <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
            {formError && <Alert tone="danger">{formError}</Alert>}

            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Business name"
                name="businessName"
                value={form.businessName}
                onChange={handleChange}
                error={fieldErrors.businessName}
                required
              />
              <Select
                label="Seller type"
                name="sellerType"
                value={form.sellerType}
                onChange={handleChange}
                error={fieldErrors.sellerType}
                options={SELLER_TYPES}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Contact person"
                name="contactPerson"
                value={form.contactPerson}
                onChange={handleChange}
                error={fieldErrors.contactPerson}
              />
              <Input
                label="Business phone"
                name="businessPhone"
                type="tel"
                value={form.businessPhone}
                onChange={handleChange}
                error={fieldErrors.businessPhone}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Business email"
                name="businessEmail"
                type="email"
                value={form.businessEmail}
                onChange={handleChange}
                error={fieldErrors.businessEmail}
              />
              <Input
                label="GSTIN"
                name="gstNumber"
                value={form.gstNumber}
                onChange={handleChange}
                error={fieldErrors.gstNumber}
                hint="15 characters. Optional now, required for verification."
              />
            </div>

            <Input
              label="Address"
              name="line1"
              value={form.line1}
              onChange={handleChange}
              error={fieldErrors['address.line1']}
            />

            <div className="grid gap-4 sm:grid-cols-3">
              <Input label="City" name="city" value={form.city} onChange={handleChange} />
              <Input label="State" name="state" value={form.state} onChange={handleChange} />
              <Input
                label="PIN code"
                name="pincode"
                inputMode="numeric"
                maxLength={6}
                value={form.pincode}
                onChange={handleChange}
              />
            </div>

            <div className="flex justify-end">
              <Button type="submit" isLoading={register.isPending}>
                Create seller account
              </Button>
            </div>
          </form>
        </Card.Body>
      </Card>
    </Container>
  );
}

/* -------------------------------------------------------------------------- */

/**
 * The seller's workspace home, for an account that already has a seller
 * profile.
 *
 * WHAT IS ON IT, AND WHERE EACH NUMBER COMES FROM
 * -----------------------------------------------
 * The onboarding controls — selling channels, documents, submission and review
 * history — are unchanged in behaviour: the same mutations, the same payloads,
 * the same guards. They moved lower because, once a seller is approved, they
 * are settings rather than the task.
 *
 * Everything above them is read from queries the seller's own pages already
 * make, so no figure here can disagree with the screen it links to, and no
 * endpoint was added for it:
 *
 *   useVendorProducts({ status })       the catalogue counts, per status
 *   useInventoryList({ lowStockOnly })  what is at or under its threshold
 *   useB2BOrders('vendor', { channel }) retail and wholesale orders
 *   useSellerBalance()                  what is available to pay out
 *   useUnreadCount(vendor inbox)        the same count the header bell shows
 *
 * WHO GETS THOSE QUERIES
 * ----------------------
 * Every one of those endpoints refuses a seller that is not APPROVED, and each
 * checks its own permission. A section is therefore MOUNTED only when both
 * hold — hooks run when their component renders, so an unapproved seller never
 * issues a request that can only come back 403. The gates name what the server
 * enforces, not what looks tidy.
 *
 * There are no sales charts, conversion rates or ratings. The platform does
 * not record the data behind them, and a tile with nothing real under it would
 * be a lie with a design.
 */
function OnboardingStatus({ seller, documents, verifications }) {
  const { hasPermission } = useAuth();
  const setChannels = useSetChannels();
  const uploadDocument = useUploadDocument();
  const deleteDocument = useDeleteDocument();
  const submitVerification = useSubmitVerification();
  const documentLink = useDocumentLink();

  const [documentType, setDocumentType] = useState('GST_CERTIFICATE');
  const [file, setFile] = useState(null);
  const [fileProblem, setFileProblem] = useState(null);

  const chooseFile = (event) => {
    const picked = event.target.files?.[0] ?? null;

    // The previous attempt's refusal described that file, not this one. Left on
    // screen, it made a valid PDF look rejected before it was even sent.
    uploadDocument.reset();

    /**
     * A 0-byte file cannot be any document — a download or export that never
     * finished leaves one behind with the right name and the right type. Stop
     * it here with that reason. This is feedback, not the validation: the
     * server still checks the type and the bytes of every upload.
     */
    if (picked && picked.size === 0) {
      setFile(null);
      setFileProblem(
        `“${picked.name}” is empty (0 bytes), so there is nothing to upload. It may not have finished downloading or saving — get a fresh copy and choose it again.`,
      );
      return;
    }

    setFileProblem(null);
    setFile(picked);
  };

  const latest = verifications[0];
  const canSubmit = ['PENDING', 'CHANGES_REQUIRED', 'REJECTED'].includes(seller.status);
  /**
   * A suspended account is readable but not editable — the server refuses every
   * onboarding write while the suspension stands, and it is lifted by an
   * administrator rather than by the seller changing something here. Showing a
   * live control that can only answer 403 would be worse than showing none.
   */
  const canEdit = seller.status !== 'SUSPENDED';
  const busy =
    setChannels.isPending || uploadDocument.isPending || submitVerification.isPending;
  const actionError =
    setChannels.error || uploadDocument.error || submitVerification.error || deleteDocument.error;

  const openDocument = async (documentId) => {
    const { url } = await documentLink.mutateAsync(documentId);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  /**
   * What this account may open, each named for the gate the server applies.
   * `canSell` is APPROVED — every seller endpoint below refuses anything else.
   */
  const access = {
    catalog: seller.canSell && hasPermission(PERMISSIONS.CATALOG_MANAGE),
    inventory: seller.canSell && hasPermission(PERMISSIONS.INVENTORY_READ),
    // The client route is gated on B2B_RFQ_READ; the list endpoint itself on
    // `b2b:order:manage`, which has no client constant. Both are required.
    orders:
      seller.canSell && hasPermission(PERMISSIONS.B2B_RFQ_READ, 'b2b:order:manage'),
    quotations: seller.canSell && hasPermission(PERMISSIONS.B2B_RFQ_READ),
    payments: seller.canSell && hasPermission(PERMISSIONS.SETTLEMENT_READ_OWN),
    ads: seller.canSell && hasPermission(PERMISSIONS.SPONSORSHIP_MANAGE),
  };

  const statusAlerts = (
    <>
      {actionError && <Alert tone="danger">{actionError.message}</Alert>}

      {seller.status === 'UNDER_REVIEW' && (
        <Alert tone="info" title="Your application is with our team">
          We will email you when a decision is made. You cannot list products until then.
        </Alert>
      )}

      {seller.status === 'REJECTED' && (
        <Alert tone="danger" title="Application not approved">
          <p>{seller.statusReason || 'Your application did not meet the requirements.'}</p>
          <p className="mt-1 text-xs">Correct the issue below and submit again.</p>
        </Alert>
      )}

      {seller.status === 'CHANGES_REQUIRED' && (
        <Alert tone="warning" title="Changes needed before we can approve you">
          {seller.statusReason && <p>{seller.statusReason}</p>}
          {latest?.changesRequested?.length > 0 && (
            <ul className="mt-2 list-inside list-disc text-sm">
              {latest.changesRequested.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}

      {seller.status === 'SUSPENDED' && (
        <Alert tone="danger" title="Account suspended">
          {seller.statusReason || 'Contact support for details.'}
        </Alert>
      )}
    </>
  );

  const channelsPanel = (
    <Panel
      id="selling-channels"
      title="Selling channels"
      description="One account, both channels. You never need a second login."
    >
      <div className="flex flex-col gap-3 px-4 py-4 sm:px-5">
        <p className="text-sm text-ink-soft">
          Currently selling:{' '}
          <span className="font-semibold text-ink">
            {seller.sellingChannels.length === 0
              ? 'Not chosen yet'
              : seller.sellingChannels.map((channel) => CHANNEL_LABEL[channel] ?? channel).join(' and ')}
          </span>
        </p>
        <div className="grid gap-2 sm:grid-cols-3">
          {CHANNEL_OPTIONS.map((option) => {
            const active =
              seller.sellingChannels.length === option.value.length &&
              option.value.every((channel) => seller.sellingChannels.includes(channel));

            return (
              <button
                key={option.label}
                type="button"
                aria-pressed={active}
                disabled={busy || !canEdit}
                onClick={() => setChannels.mutate(option.value)}
                className={cn(
                  'flex min-w-0 cursor-pointer flex-col items-start gap-0.5 rounded-xl border px-3.5 py-3 text-left transition-colors',
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600',
                  'disabled:cursor-not-allowed disabled:opacity-60',
                  active
                    ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600'
                    : 'border-border-subtle bg-surface hover:border-border-strong hover:bg-surface-muted',
                )}
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-ink">{option.label}</span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'grid size-4 shrink-0 place-items-center rounded-full border',
                      active ? 'border-brand-600 bg-brand-600' : 'border-border-strong',
                    )}
                  >
                    {active && <span className="size-1.5 rounded-full bg-white" />}
                  </span>
                </span>
                <span className="text-xs text-muted">{option.hint}</span>
              </button>
            );
          })}
        </div>
      </div>
    </Panel>
  );

  const acceptedCount = documents.filter((document) => document.status === 'ACCEPTED').length;

  const verificationPanel = (
    <Panel
      id="verification"
      title="Verification documents"
      description="Stored privately. Only you and our review team can open them."
    >
      <dl className="grid grid-cols-3 divide-x divide-border-subtle border-b border-border-subtle bg-surface-muted text-center">
        <SummaryStat label="Status">
          <Badge tone={STATUS_TONE[seller.status] ?? 'neutral'}>{statusText(seller.status)}</Badge>
        </SummaryStat>
        <SummaryStat label="Uploaded">{documents.length}</SummaryStat>
        <SummaryStat label="Accepted">{acceptedCount}</SummaryStat>
      </dl>

      <div className="flex flex-col gap-4 px-4 py-4 sm:px-5">
        {documents.length === 0 ? (
          <p className="text-sm text-muted">No documents uploaded yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border-subtle">
            {documents.map((document) => (
              <li
                key={document.id}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5 first:pt-0 last:pb-0"
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <IconTile icon={ICONS.file} className="size-9 bg-surface-sunken text-ink-soft" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">
                      {DOCUMENT_TYPES.find((type) => type.value === document.type)?.label ??
                        document.type}
                    </p>
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                      <span className="min-w-0 wrap-anywhere">
                        {document.originalFilename ?? 'Uploaded file'}
                      </span>
                      <Badge tone={document.status === 'ACCEPTED' ? 'success' : 'neutral'}>
                        {document.status}
                      </Badge>
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button variant="ghost" size="sm" onClick={() => openDocument(document.id)}>
                    Open
                  </Button>
                  {document.status !== 'ACCEPTED' && canEdit && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => deleteDocument.mutate(document.id)}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {canEdit && (
          <form
            className="flex flex-wrap items-end gap-3 rounded-xl border border-dashed border-border-strong bg-surface-muted p-3.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (file) uploadDocument.mutate({ file, type: documentType });
              setFile(null);
              event.currentTarget.reset();
            }}
          >
            <Select
              label="Document type"
              value={documentType}
              onChange={(event) => setDocumentType(event.target.value)}
              options={DOCUMENT_TYPES}
              containerClassName="w-full sm:w-56"
            />
            <label className="flex min-w-0 max-w-full flex-col gap-1.5 text-sm font-medium text-ink">
              File
              {/* Exactly what the server accepts (middleware/upload.js, the
                  document filter). `image/*` also offered SVG, HEIC and TIFF,
                  which the server refuses. */}
              <input
                type="file"
                accept="application/pdf,.pdf,image/jpeg,image/png,image/webp,image/avif,image/gif"
                onChange={chooseFile}
                className="max-w-full text-sm text-muted file:mr-3 file:cursor-pointer file:rounded-full file:border file:border-solid file:border-border-strong file:bg-surface file:px-4 file:py-1.5 file:text-sm file:font-semibold file:text-ink hover:file:bg-surface-muted"
              />
            </label>
            <Button type="submit" variant="secondary" disabled={!file || busy}>
              Upload
            </Button>
            {fileProblem && (
              <Alert tone="danger" className="w-full">
                {fileProblem}
              </Alert>
            )}
          </form>
        )}

        {canSubmit && (
          <div className="flex flex-col gap-2 border-t border-border-subtle pt-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink">Submit for verification</p>
              <p className="text-xs text-muted">
                {documents.length === 0
                  ? 'Upload at least one document first.'
                  : 'Our team reviews your documents and business details.'}
              </p>
            </div>
            <Button
              onClick={() => submitVerification.mutate({})}
              isLoading={submitVerification.isPending}
              disabled={documents.length === 0 || busy}
              className="shrink-0"
            >
              {latest ? 'Resubmit for review' : 'Submit for review'}
            </Button>
          </div>
        )}
      </div>
    </Panel>
  );

  const historyPanel = verifications.length > 0 && (
    <Panel id="review-history" title="Review history" quiet>
      <ol className="divide-y divide-border-subtle">
        {verifications.map((entry) => (
          <li
            key={entry.id}
            className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 px-4 py-3 sm:grid-cols-[5rem_auto_minmax(0,1fr)] sm:px-5"
          >
            <span className="text-sm font-semibold text-ink">Round {entry.round}</span>
            <span className="flex flex-wrap items-center gap-2">
              <Badge tone={STATUS_TONE[entry.decision] ?? 'neutral'}>{entry.decision}</Badge>
              <span className="text-xs text-muted">
                {new Date(entry.submittedAt).toLocaleDateString('en-IN')}
              </span>
            </span>
            {entry.reviewNote && (
              <span className="col-span-2 text-xs text-muted sm:col-span-1">{entry.reviewNote}</span>
            )}
          </li>
        ))}
      </ol>
    </Panel>
  );

  return (
    <Container className="flex flex-col gap-6">
      <SellerHeader seller={seller} />

      {statusAlerts}

      {seller.canSell ? (
        <>
          <BusinessSnapshot access={access} />
          <QuickActions access={access} />

          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="flex min-w-0 flex-col gap-6">
              {access.orders && <RecentOrders />}
              {access.catalog && <CatalogOverview />}
            </div>
            <div className="flex min-w-0 flex-col gap-6">
              <Attention access={access} />
              {access.inventory && <InventoryAlerts />}
            </div>
          </div>

          <div className="grid items-start gap-6 lg:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-6">
              {channelsPanel}
              {historyPanel}
            </div>
            {verificationPanel}
          </div>
        </>
      ) : (
        /*
          Not approved yet: the onboarding task IS the page, so it leads,
          and nothing that would need an approved account is fetched.
        */
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-6">
            {channelsPanel}
            {historyPanel}
          </div>
          {verificationPanel}
        </div>
      )}
    </Container>
  );
}

/* -------------------------------------------------------------------------- *
 * Workspace sections
 * -------------------------------------------------------------------------- */

function SellerHeader({ seller }) {
  const initial = (seller.businessName?.trim()?.[0] ?? 'S').toUpperCase();
  const typeLabel = SELLER_TYPES.find((type) => type.value === seller.sellerType)?.label;

  return (
    <header className="flex flex-col gap-4 rounded-card border border-border-subtle bg-surface px-4 py-4 shadow-soft sm:flex-row sm:items-center sm:justify-between sm:px-5">
      <div className="flex min-w-0 items-center gap-4">
        <span
          aria-hidden="true"
          className="grid size-12 shrink-0 place-items-center rounded-xl bg-brand-900 text-lg font-semibold text-white"
        >
          {initial}
        </span>
        <div className="min-w-0">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.1em] text-muted">
            Seller workspace
          </p>
          <h1 className="text-[1.375rem] font-semibold leading-tight tracking-tight text-ink wrap-anywhere sm:text-[1.625rem]">
            {seller.businessName}
          </h1>
          <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm text-muted">
            <span className="sr-only">Seller account status:</span>
            <Badge tone={STATUS_TONE[seller.status] ?? 'neutral'}>
              {seller.status === 'APPROVED' ? 'Approved seller' : statusText(seller.status)}
            </Badge>
            {typeLabel && <Badge>{typeLabel}</Badge>}
            {seller.sellingChannels.map((channel) => (
              <Badge key={channel} tone="brand">
                {CHANNEL_LABEL[channel] ?? channel}
              </Badge>
            ))}
            {seller.address?.city && (
              <span className="text-xs">
                {seller.address.city}
                {seller.address.state ? `, ${seller.address.state}` : ''}
              </span>
            )}
          </p>
        </div>
      </div>
      {seller.canSell && (
        <Link to="/vendor/dashboard" className={cn(LINK_BUTTON.primary, 'self-start sm:self-auto')}>
          Go to dashboard
        </Link>
      )}
    </header>
  );
}

/**
 * One tile per figure the platform actually records. A tile whose query the
 * account may not make is not rendered at all, rather than drawn as a zero.
 */
function BusinessSnapshot({ access }) {
  return (
    <section aria-labelledby="business-snapshot">
      <h2 id="business-snapshot" className="sr-only">
        Business snapshot
      </h2>
      <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-border-subtle bg-border-subtle shadow-soft sm:grid-cols-3 lg:grid-cols-6">
        {access.catalog && (
          <>
            <ProductCountTile label="Products" hint="In your catalogue" to="/vendor/products" />
            <ProductCountTile
              label="Live"
              hint="Published on the storefront"
              status="PUBLISHED"
              to="/vendor/products"
            />
            <ProductCountTile
              label="Under review"
              hint="Waiting on our team"
              status="PENDING_REVIEW"
              to="/vendor/products"
            />
          </>
        )}
        {access.inventory && <LowStockTile />}
        {access.orders && <OrdersTile />}
        {access.payments && <BalanceTile />}
      </ul>
    </section>
  );
}

function ProductCountTile({ label, hint, status, to }) {
  const query = useVendorProducts(productCountParams(status));
  return (
    <MetricTile
      label={label}
      hint={hint}
      to={to}
      query={query}
      value={query.data?.pagination?.total ?? 0}
    />
  );
}

function LowStockTile() {
  const query = useInventoryList(LOW_STOCK_PARAMS);
  const count = query.data?.pagination?.total ?? 0;
  return (
    <MetricTile
      label="Low stock"
      hint="At or under threshold"
      to="/vendor/inventory"
      query={query}
      value={count}
      tone={count > 0 ? 'warning' : undefined}
    />
  );
}

function OrdersTile() {
  const retail = useB2BOrders('vendor', orderParams('B2C'));
  const wholesale = useB2BOrders('vendor', orderParams('B2B'));
  const retailTotal = retail.data?.pagination?.total ?? 0;
  const wholesaleTotal = wholesale.data?.pagination?.total ?? 0;

  return (
    <MetricTile
      label="Orders"
      hint={`${retailTotal} retail · ${wholesaleTotal} wholesale`}
      to="/vendor/b2b/orders"
      query={mergeQueries(retail, wholesale)}
      value={retailTotal + wholesaleTotal}
    />
  );
}

function BalanceTile() {
  const query = useSellerBalance();
  return (
    <MetricTile
      label="Payout balance"
      hint="Available from settled sales"
      to="/vendor/settlements"
      query={query}
      value={formatMoney(query.data?.available ?? 0)}
    />
  );
}

function MetricTile({ label, hint, to, query, value, tone }) {
  return (
    <li className="min-w-0 bg-surface">
      <Link
        to={to}
        className="group flex h-full flex-col gap-1 p-3.5 no-underline transition-colors hover:bg-surface-muted hover:no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600 sm:p-4"
      >
        <span className="flex items-center justify-between gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-muted">
          <span className="min-w-0 truncate">{label}</span>
          <Chevron className="size-3.5 text-muted transition-transform group-hover:translate-x-0.5" />
        </span>
        {query.isPending ? (
          <Skeleton className="my-1 h-7 w-16" />
        ) : query.isError ? (
          <span className="text-sm font-medium text-muted">Unavailable right now</span>
        ) : (
          <span
            className={cn(
              'text-[1.5rem] font-semibold leading-tight tabular-nums tracking-tight wrap-anywhere',
              tone === 'warning' ? 'text-warning' : 'text-ink',
            )}
          >
            {value}
          </span>
        )}
        <span className="text-xs text-muted">{hint}</span>
      </Link>
    </li>
  );
}

function QuickActions({ access }) {
  // Requests waiting on this supplier: the badge on "Quotation requests".
  const summary = useRfqSummary('vendor', { enabled: Boolean(access.quotations) });
  const countId = useId();
  const actions = [
    access.catalog && { to: '/vendor/products/new', label: 'Add product', icon: ICONS.plus, primary: true },
    access.catalog && { to: '/vendor/products', label: 'Manage products', icon: ICONS.box },
    access.inventory && { to: '/vendor/inventory', label: 'Inventory', icon: ICONS.stock },
    access.orders && { to: '/vendor/b2b/orders', label: 'Orders', icon: ICONS.orders },
    access.quotations && {
      to: '/vendor/b2b/rfqs',
      label: 'Quotation requests',
      icon: ICONS.quote,
      count: summary.data?.action ?? 0,
    },
    access.payments && { to: '/vendor/settlements', label: 'Payments', icon: ICONS.wallet },
    access.ads && { to: '/vendor/ads', label: 'Advertising', icon: ICONS.megaphone },
    { href: '#selling-channels', label: 'Selling channels', icon: ICONS.channels },
    { href: '#verification', label: 'Documents', icon: ICONS.shield },
  ].filter(Boolean);

  return (
    <section aria-labelledby="quick-actions" className="flex flex-col gap-2.5">
      <h2 id="quick-actions" className="text-sm font-semibold text-ink">
        Quick actions
      </h2>
      {/* A grid while it wraps; one even row once the page is wide enough,
          sized by however many actions this account actually has. */}
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:flex">
        {actions.map((action) => {
          const className = cn(
            'flex h-full min-w-0 items-center gap-2.5 rounded-xl border px-3 py-2.5 text-sm font-semibold no-underline transition-colors hover:no-underline',
            'xl:flex-col xl:items-start xl:gap-2 xl:py-3',
            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600',
            action.primary
              ? 'border-brand-600 bg-brand-600 text-white shadow-soft hover:bg-brand-700 hover:text-white'
              : 'border-border-subtle bg-surface text-ink shadow-soft hover:border-border-strong hover:text-ink',
          );
          const content = (
            <>
              <IconTile
                icon={action.icon}
                className={cn(
                  'size-8 rounded-lg',
                  action.primary ? 'bg-white/15 text-white' : 'bg-brand-50 text-brand-700',
                )}
                iconClassName="size-4"
              />
              <span className="min-w-0">{action.label}</span>
              <NavCount count={action.count} className="xl:absolute xl:right-2.5 xl:top-2.5" />
            </>
          );

          return (
            <li key={action.label} className="relative min-w-0 xl:flex-1">
              {action.href ? (
                <a href={action.href} className={className}>
                  {content}
                </a>
              ) : (
                <>
                  <Link
                    to={action.to}
                    className={cn(className, action.count > 0 && 'relative')}
                    aria-describedby={action.count > 0 ? countId : undefined}
                  >
                    {content}
                  </Link>
                  <NavCountText count={action.count} id={countId} />
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function RecentOrders() {
  const retail = useB2BOrders('vendor', orderParams('B2C'));
  const wholesale = useB2BOrders('vendor', orderParams('B2B'));
  const query = mergeQueries(retail, wholesale);

  // Both lists are newest-first already; merged, the five newest overall.
  const orders = [...(retail.data?.items ?? []), ...(wholesale.data?.items ?? [])]
    .sort((a, b) => new Date(b.placedAt) - new Date(a.placedAt))
    .slice(0, 5);

  return (
    <Panel
      id="recent-orders"
      title="Recent orders"
      action={
        orders.length > 0 ? (
          <Link to="/vendor/b2b/orders" className="text-sm font-semibold">
            All orders <span aria-hidden="true">→</span>
          </Link>
        ) : null
      }
    >
      {query.isPending ? (
        <RowSkeletons count={3} />
      ) : query.isError ? (
        <QuietRetry query={query} message="Your orders could not be loaded just now." />
      ) : orders.length === 0 ? (
        <InlineEmpty
          icon={ICONS.orders}
          title="No orders yet"
          description="Retail and wholesale orders for your products will appear here."
          action={
            <Link to="/vendor/products" className={LINK_BUTTON.secondary}>
              Manage products
            </Link>
          }
        />
      ) : (
        <ul className="divide-y divide-border-subtle">
          {orders.map((order) => (
            <li key={order.id}>
              <Link
                to={`/vendor/b2b/orders/${order.id}`}
                className="group grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 px-4 py-3.5 no-underline transition-colors hover:bg-surface-muted hover:no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600 sm:px-5"
              >
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-sm font-semibold text-ink">{order.orderNumber}</span>
                    <Badge tone={statusTone(order.status)}>{statusLabel(order.status)}</Badge>
                    <span className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">
                      {order.channel === 'B2C' ? 'Retail' : 'Wholesale'}
                    </span>
                    {order.disputeId && <Badge tone="danger">Disputed</Badge>}
                  </span>
                  <span className="line-clamp-1 text-sm text-ink-soft">
                    {(order.items ?? []).map((item) => `${item.name} × ${item.quantity}`).join(', ')}
                  </span>
                  <span className="text-xs text-muted">
                    Placed{' '}
                    {new Date(order.placedAt).toLocaleDateString('en-IN', {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                    })}
                  </span>
                </span>
                <span className="flex flex-col items-end gap-1.5">
                  <span className="text-sm font-semibold tabular-nums text-ink">
                    {formatMoney(order.totals?.grandTotal)}
                  </span>
                  <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-brand-700 group-hover:underline">
                    View
                    <Chevron className="size-3.5" />
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function CatalogOverview() {
  const total = useVendorProducts(productCountParams());
  const recent = useVendorProducts(RECENT_PRODUCTS_PARAMS);
  const products = recent.data?.items ?? [];
  const totalCount = total.data?.pagination?.total ?? 0;

  return (
    <Panel
      id="catalog-overview"
      title="Catalogue"
      action={
        <Link to="/vendor/products" className="text-sm font-semibold">
          Manage products <span aria-hidden="true">→</span>
        </Link>
      }
    >
      <ul className="grid grid-cols-2 gap-px border-b border-border-subtle bg-border-subtle sm:grid-cols-5">
        {CATALOG_STATUSES.map((entry) => (
          <StatusCount key={entry.status} entry={entry} total={totalCount} />
        ))}
      </ul>

      {recent.isPending ? (
        <RowSkeletons count={3} />
      ) : recent.isError ? (
        <QuietRetry query={recent} message="Your products could not be loaded just now." />
      ) : products.length === 0 ? (
        <InlineEmpty
          icon={ICONS.box}
          title="No products yet"
          description="List your first product and submit it for review."
          action={
            <Link to="/vendor/products/new" className={LINK_BUTTON.primary}>
              Add product
            </Link>
          }
        />
      ) : (
        <>
          <p className="px-4 pt-3 text-xs font-semibold uppercase tracking-[0.08em] text-muted sm:px-5">
            Recently updated
          </p>
          <ul className="divide-y divide-border-subtle">
            {products.map((product) => (
              <li key={product.id}>
                <Link
                  to={`/vendor/products/${product.id}`}
                  className="flex items-center gap-3 px-4 py-3 no-underline transition-colors hover:bg-surface-muted hover:no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600 sm:px-5"
                >
                  <span className="size-11 shrink-0 overflow-hidden rounded-lg border border-border-subtle bg-surface-sunken">
                    <ProductImage src={product.media?.[0]?.url} alt="" compact />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-sm font-medium text-ink">{product.name}</span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                      <span className="wrap-anywhere">SKU {product.sku}</span>
                      {(product.channels ?? []).map((channel) => (
                        <span key={channel}>· {CHANNEL_LABEL[channel] ?? channel}</span>
                      ))}
                    </span>
                  </span>
                  <Badge tone={PRODUCT_STATUS_TONE[product.status] ?? 'neutral'} className="shrink-0">
                    {statusText(product.status)}
                  </Badge>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}

function StatusCount({ entry, total }) {
  const query = useVendorProducts(productCountParams(entry.status));
  const count = query.data?.pagination?.total ?? 0;
  const share = total > 0 ? Math.round((count / total) * 100) : 0;

  return (
    <li className="flex min-w-0 flex-col gap-1.5 bg-surface px-4 py-3">
      <span className="flex items-center gap-1.5 text-xs font-medium text-muted">
        <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', entry.dot)} />
        {entry.label}
      </span>
      {query.isPending ? (
        <Skeleton className="h-5 w-8" />
      ) : (
        <span className="text-lg font-semibold leading-none tabular-nums text-ink">
          {query.isError ? '—' : count}
        </span>
      )}
      <span aria-hidden="true" className="h-1 w-full overflow-hidden rounded-full bg-surface-sunken">
        <span className={cn('block h-full rounded-full', entry.dot)} style={{ width: `${share}%` }} />
      </span>
    </li>
  );
}

/**
 * What wants the seller's attention, from real counts only. A row appears only
 * when its number is above zero, so an empty panel genuinely means nothing is
 * waiting — not that nothing was checked.
 */
function Attention({ access }) {
  const unread = useUnreadCount(groupForScope('vendor'), 'vendor');
  const unreadCount = unread.data ?? 0;

  return (
    <Panel id="attention" title="Needs attention">
      <ul className="divide-y divide-border-subtle">
        <AttentionRow
          to={inboxPathForScope('vendor')}
          icon={ICONS.bell}
          label="Unread seller notifications"
          count={unread.isPending || unread.isError ? 0 : unreadCount}
        />
        {access.catalog && (
          <>
            <ProductAttentionRow status="REJECTED" label="Rejected products to fix" />
            <ProductAttentionRow status="DRAFT" label="Drafts not yet submitted" />
          </>
        )}
        {access.inventory && <LowStockAttentionRow />}
        <AllClear />
      </ul>
    </Panel>
  );
}

function ProductAttentionRow({ status, label }) {
  const query = useVendorProducts(productCountParams(status));
  return (
    <AttentionRow
      to="/vendor/products"
      icon={ICONS.box}
      label={label}
      count={query.data?.pagination?.total ?? 0}
    />
  );
}

function LowStockAttentionRow() {
  const query = useInventoryList(LOW_STOCK_PARAMS);
  return (
    <AttentionRow
      to="/vendor/inventory"
      icon={ICONS.stock}
      label="Products running low"
      count={query.data?.pagination?.total ?? 0}
    />
  );
}

function AttentionRow({ to, icon, label, count }) {
  if (!count) return null;
  return (
    <li>
      <Link
        to={to}
        className="flex items-center gap-3 px-4 py-3 no-underline transition-colors hover:bg-surface-muted hover:no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600 sm:px-5"
      >
        <IconTile icon={icon} className="size-8 bg-warning/10 text-warning" iconClassName="size-4" />
        <span className="min-w-0 flex-1 text-sm font-medium text-ink">{label}</span>
        <Badge tone="warning">{count}</Badge>
        <Chevron className="size-4 text-muted" />
      </Link>
    </li>
  );
}

/**
 * Shown only when no attention row rendered. CSS rather than state, because
 * each row owns its own query and none of them should have to report upward.
 */
function AllClear() {
  return (
    <li className="hidden px-4 py-4 first:flex sm:px-5">
      <span className="flex items-center gap-3">
        <IconTile icon={ICONS.check} className="size-8 bg-success/10 text-success" iconClassName="size-4" />
        <span className="text-sm text-muted">Nothing needs your attention right now.</span>
      </span>
    </li>
  );
}

function InventoryAlerts() {
  const query = useInventoryList(LOW_STOCK_PARAMS);
  const rows = query.data?.items ?? [];
  const total = query.data?.pagination?.total ?? 0;

  return (
    <Panel
      id="inventory-alerts"
      title="Inventory alerts"
      action={
        <Link to="/vendor/inventory" className="text-sm font-semibold">
          Inventory <span aria-hidden="true">→</span>
        </Link>
      }
    >
      {query.isPending ? (
        <RowSkeletons count={2} />
      ) : query.isError ? (
        <QuietRetry query={query} message="Stock levels could not be loaded just now." />
      ) : rows.length === 0 ? (
        <div className="flex items-center gap-3 px-4 py-4 sm:px-5">
          <IconTile icon={ICONS.check} className="size-8 bg-success/10 text-success" iconClassName="size-4" />
          <p className="text-sm text-muted">No tracked product is at or under its low-stock threshold.</p>
        </div>
      ) : (
        <>
          <ul className="divide-y divide-border-subtle">
            {rows.map((row) => (
              <li key={row.id} className="flex items-center gap-3 px-4 py-3 sm:px-5">
                <span className="size-10 shrink-0 overflow-hidden rounded-lg border border-border-subtle bg-surface-sunken">
                  <ProductImage src={row.product?.image} alt="" compact />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate text-sm font-medium text-ink">
                    {row.product?.name ?? 'Product'}
                  </span>
                  <span className="text-xs tabular-nums text-muted">
                    {row.totals?.available ?? 0} available
                  </span>
                </span>
                {row.isOutOfStock ? (
                  <Badge tone="danger" className="shrink-0">Out of stock</Badge>
                ) : (
                  <Badge tone="warning" className="shrink-0">Low</Badge>
                )}
              </li>
            ))}
          </ul>
          {total > rows.length && (
            <p className="border-t border-border-subtle px-4 py-2.5 text-xs text-muted sm:px-5">
              Showing {rows.length} of {total}.
            </p>
          )}
        </>
      )}
    </Panel>
  );
}

/* -------------------------------------------------------------------------- *
 * Small pieces
 * -------------------------------------------------------------------------- */

const CHANNEL_LABEL = { B2C: 'Retail', B2B: 'Wholesale' };

const CHANNEL_OPTIONS = [
  { value: ['B2C'], label: 'Retail only', hint: 'Storefront buyers, single units' },
  { value: ['B2B'], label: 'Wholesale only', hint: 'Business buyers, quotations' },
  { value: ['B2C', 'B2B'], label: 'Both', hint: 'Retail and wholesale together' },
];

/** The same tones as the seller's products page. */
const PRODUCT_STATUS_TONE = {
  DRAFT: 'neutral',
  PENDING_REVIEW: 'warning',
  APPROVED: 'brand',
  PUBLISHED: 'success',
  REJECTED: 'danger',
  SUSPENDED: 'danger',
  ARCHIVED: 'neutral',
};

const CATALOG_STATUSES = [
  { status: 'PUBLISHED', label: 'Live', dot: 'bg-success' },
  { status: 'PENDING_REVIEW', label: 'Under review', dot: 'bg-warning' },
  { status: 'DRAFT', label: 'Draft', dot: 'bg-border-strong' },
  { status: 'REJECTED', label: 'Rejected', dot: 'bg-danger' },
  { status: 'ARCHIVED', label: 'Archived', dot: 'bg-muted' },
];

/**
 * Counts ride on each list's own pagination total: one row fetched, the real
 * total returned. Stable objects, so every tile asking the same question
 * shares one cached request.
 */
const COUNT_PARAMS = {};
function productCountParams(status) {
  const key = status ?? 'ALL';
  COUNT_PARAMS[key] ??= { page: 1, limit: 1, ...(status && { status }) };
  return COUNT_PARAMS[key];
}

const RECENT_PRODUCTS_PARAMS = { page: 1, limit: 4 };
const LOW_STOCK_PARAMS = { page: 1, limit: 4, lowStockOnly: true };

const ORDER_PARAMS = {
  B2C: { page: 1, limit: 5, channel: 'B2C' },
  B2B: { page: 1, limit: 5, channel: 'B2B' },
};
const orderParams = (channel) => ORDER_PARAMS[channel];

/** Two queries read as one: pending until both answer, failed if either did. */
function mergeQueries(a, b) {
  return {
    isPending: a.isPending || b.isPending,
    isError: a.isError || b.isError,
    isFetching: a.isFetching || b.isFetching,
    refetch: () => Promise.all([a.refetch(), b.refetch()]),
  };
}

function statusText(status) {
  return String(status ?? '')
    .toLowerCase()
    .split('_')
    .map((word, index) => (index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(' ');
}

/**
 * The styles of `Button`, for a `Link`. Nesting a `<button>` inside an `<a>`
 * puts one interactive element inside another; a styled link is one control.
 */
const LINK_BASE =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full px-4 text-sm font-semibold leading-tight no-underline transition-colors hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600';

const LINK_BUTTON = {
  primary: `${LINK_BASE} bg-brand-600 text-white shadow-soft hover:bg-brand-700 hover:text-white`,
  secondary: `${LINK_BASE} border border-border-strong bg-surface text-ink hover:border-ink/35 hover:bg-surface-muted hover:text-ink`,
};

function Panel({ id, title, description, action, quiet = false, children }) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className={cn(
        'min-w-0 scroll-mt-24 overflow-hidden rounded-card border border-border-subtle bg-surface',
        !quiet && 'shadow-soft',
      )}
    >
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border-subtle px-4 py-3 sm:px-5',
          quiet && 'bg-surface-muted',
        )}
      >
        <div className="min-w-0">
          <h2
            id={`${id}-title`}
            className={cn('font-semibold tracking-tight text-ink', quiet ? 'text-sm' : 'text-base')}
          >
            {title}
          </h2>
          {description && <p className="mt-0.5 text-xs text-muted">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function SummaryStat({ label, children }) {
  return (
    <div className="flex min-w-0 flex-col items-center gap-1 px-2 py-3">
      <dt className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className="text-base font-semibold tabular-nums text-ink">{children}</dd>
    </div>
  );
}

function InlineEmpty({ icon, title, description, action }) {
  return (
    <div className="flex flex-col gap-3 px-4 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
      <div className="flex min-w-0 items-center gap-3">
        <IconTile icon={icon} className="bg-surface-sunken text-muted" />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-ink">{title}</p>
          <p className="text-sm text-muted">{description}</p>
        </div>
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  );
}

function QuietRetry({ query, message }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-4 sm:px-5">
      <p className="min-w-0 text-sm text-muted">{message}</p>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => query.refetch()}
        isLoading={query.isFetching}
        className="shrink-0"
      >
        Try again
      </Button>
    </div>
  );
}

function RowSkeletons({ count }) {
  return (
    <ul className="divide-y divide-border-subtle" aria-hidden="true">
      {Array.from({ length: count }, (_, row) => (
        <li key={row} className="flex items-center gap-3 px-4 py-3.5 sm:px-5">
          <Skeleton className="size-10 shrink-0 rounded-lg" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 w-40 max-w-full" />
            <Skeleton className="h-3 w-24" />
          </div>
        </li>
      ))}
    </ul>
  );
}

function IconTile({ icon, className, iconClassName = 'size-[1.125rem]' }) {
  return (
    <span
      aria-hidden="true"
      className={cn('grid size-10 shrink-0 place-items-center rounded-xl', className)}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={iconClassName}
      >
        {icon}
      </svg>
    </span>
  );
}

function Chevron({ className }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('shrink-0', className)}
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

const ICONS = {
  orders: <path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6" />,
  box: <path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5zM4 7.5 12 12l8-4.5M12 12v9" />,
  stock: <path d="M3 9h18M3 15h18M8 4v16M16 4v16" />,
  quote: <path d="M5 5h14v10H9l-4 4zM9 9h6M9 12h4" />,
  wallet: <path d="M4 7h16v12H4zM4 7l2-3h11l1 3M16 13h2" />,
  megaphone: <path d="M4 10v4h3l6 4V6L7 10zM17 9a4 4 0 0 1 0 6" />,
  channels: <path d="M4 7h10M4 17h16M18 4v6M10 14v6" />,
  shield: <path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6zM9 12l2 2 4-4" />,
  file: <path d="M7 3h7l5 5v13H7zM14 3v5h5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  bell: <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0" />,
  check: <path d="m5 12 4.5 4.5L19 7" />,
};

export default VendorOnboarding;
