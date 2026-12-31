import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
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
import { useRegistrationOptions } from '@/features/affiliate/useAffiliate';
import { groupForScope, inboxPathForScope } from '@/features/notifications/notificationDisplay';
import { statusLabel, statusTone } from '@/features/orders/orderStatus';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import {
  LIMITS,
  checkAddressLine,
  checkBusinessName,
  checkCity,
  checkEmail,
  checkGstin,
  checkGstinMatchesPan,
  checkIndianMobile,
  checkPan,
  checkPersonName,
  checkPincode,
  checkState,
} from '@/lib/fieldRules';
import { validateForm } from '@/lib/validateForm';
import { PERMISSIONS } from '@/constants/roles';
import {
  useMySeller,
  useRegisterSeller,
  useSetChannels,
  useUploadDocument,
  useDeleteDocument,
  useSubmitVerification,
  useUpdateSellerProfile,
  useDocumentLink,
} from '@/features/vendor/useVendor';
import { PHONE_LENGTH, toPhoneDigits } from '@/features/vendor/phone';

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

  return (
    <OnboardingStatus
      seller={data.seller}
      /**
       * The annual platform fee lapsed past grace: NEW selling is paused (the
       * server refuses it). Orders, replacements, settlements and payouts stay
       * open, so this only takes away the "Add product" shortcut.
       */
      sellingPaused={data.platformFee?.sellable === false}
      documents={data.documents}
      verifications={data.verifications}
      /**
       * Decided by the SERVER. `/vendor/me` evaluates
       * `seller.service.js::VERIFICATION_REQUIREMENTS` and sends the result, so
       * this page never holds its own idea of what verification needs. An older
       * API that does not send it yields an empty list, which gates nothing —
       * the submit endpoint still refuses, so the rule is never lost, only its
       * preview.
       */
      checklist={data.verificationChecklist ?? []}
    />
  );
}

/* -------------------------------------------------------------------------- */

function RegisterForm() {
  const register = useRegisterSeller();
  /**
   * Admin → Settings → "Seller registration". Only an explicit `false` closes
   * the form: an older API that does not send the flag leaves it open, and the
   * server refuses a closed registration either way.
   */
  const registrationOptions = useRegistrationOptions();
  const registrationClosed = registrationOptions.data?.sellerRegistrationOpen === false;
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
    const { name } = event.target;
    // The phone field holds digits only, at most 10.
    const value = name === 'businessPhone' ? toPhoneDigits(event.target.value) : event.target.value;
    setForm((current) => ({ ...current, [name]: value }));
    setFieldErrors((current) => ({ ...current, [name]: undefined, [`address.${name}`]: undefined }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (register.isPending || registrationClosed) return;
    setFormError(null);
    setFieldErrors({});

    /**
     * The server's rules (lib/fieldRules.js). Only the business name is
     * required now; anything else that was typed must be valid. Error keys
     * match the server's, `address.city` included, so one set of props shows
     * both.
     */
    const optional = { required: false };
    const { errors, values } = validateForm({
      businessName: checkBusinessName(form.businessName),
      contactPerson: checkPersonName(form.contactPerson, { label: 'Contact person', ...optional }),
      businessPhone: checkIndianMobile(form.businessPhone, { label: 'Business phone', ...optional }),
      businessEmail: checkEmail(form.businessEmail, { label: 'Business email', ...optional }),
      gstNumber: checkGstin(form.gstNumber, optional),
      'address.line1': checkAddressLine(form.line1, { label: 'Address', ...optional }),
      'address.city': checkCity(form.city, optional),
      'address.state': checkState(form.state, optional),
      'address.pincode': checkPincode(form.pincode, optional),
    });
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    try {
      await register.mutateAsync({
        businessName: values.businessName,
        sellerType: form.sellerType,
        contactPerson: values.contactPerson ?? undefined,
        businessEmail: values.businessEmail ?? undefined,
        businessPhone: values.businessPhone ?? undefined,
        gstNumber: values.gstNumber ?? undefined,
        address: {
          line1: values['address.line1'] ?? '',
          city: values['address.city'] ?? '',
          state: values['address.state'] ?? '',
          pincode: values['address.pincode'] ?? '',
        },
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
            {registrationClosed && (
              <Alert tone="warning" title="Seller registration is closed">
                New seller registrations are closed at the moment. Please check back later.
              </Alert>
            )}
            {formError && <Alert tone="danger">{formError}</Alert>}

            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="Business name"
                name="businessName"
                value={form.businessName}
                onChange={handleChange}
                error={fieldErrors.businessName}
                maxLength={LIMITS.businessName.max}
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
                maxLength={LIMITS.fullName.max}
              />
              <Input
                label="Business phone"
                name="businessPhone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="10-digit mobile number"
                value={form.businessPhone}
                onChange={handleChange}
                error={fieldErrors.businessPhone}
                hint={`${PHONE_LENGTH} digits, e.g. 9876543210`}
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
                maxLength={LIMITS.email.max}
              />
              <Input
                label="GSTIN"
                name="gstNumber"
                value={form.gstNumber}
                onChange={handleChange}
                error={fieldErrors.gstNumber}
                maxLength={LIMITS.gstin.length}
                hint="15 characters. Optional now, required for verification."
              />
            </div>

            <Input
              label="Address"
              name="line1"
              value={form.line1}
              onChange={handleChange}
              error={fieldErrors['address.line1']}
              maxLength={LIMITS.addressLine.max}
            />

            <div className="grid gap-4 sm:grid-cols-3">
              <Input
                label="City"
                name="city"
                value={form.city}
                onChange={handleChange}
                error={fieldErrors['address.city']}
                maxLength={LIMITS.city.max}
              />
              <Input
                label="State"
                name="state"
                value={form.state}
                onChange={handleChange}
                error={fieldErrors['address.state']}
                maxLength={LIMITS.state.max}
              />
              <Input
                label="PIN code"
                name="pincode"
                inputMode="numeric"
                maxLength={6}
                value={form.pincode}
                onChange={handleChange}
                error={fieldErrors['address.pincode']}
              />
            </div>

            <div className="flex justify-end">
              <Button type="submit" isLoading={register.isPending} disabled={registrationClosed}>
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
function OnboardingStatus({ seller, sellingPaused = false, documents, verifications, checklist }) {
  const { hasPermission } = useAuth();
  const setChannels = useSetChannels();
  const uploadDocument = useUploadDocument();
  const deleteDocument = useDeleteDocument();
  const submitVerification = useSubmitVerification();
  const documentLink = useDocumentLink();

  const [documentType, setDocumentType] = useState('GST_CERTIFICATE');
  const [file, setFile] = useState(null);
  // Bumped after a successful upload to remount (and so clear) the file input.
  const [fileInputKey, setFileInputKey] = useState(0);
  const [fileProblem, setFileProblem] = useState(null);
  // The Seller Terms are accepted with each submission; the server records the version.
  const [acceptedTerms, setAcceptedTerms] = useState(false);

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
   * What is still outstanding, straight from the server's evaluated checklist.
   * Nothing here re-derives it from `seller` and `documents` — that would be a
   * second rule, and the day the two disagreed this page would offer a button
   * the API refuses.
   */
  const missing = checklist.filter((item) => !item.satisfied);
  const missingDocuments = missing.filter((item) => item.kind === 'DOCUMENT');
  const missingDetails = missing.filter((item) => item.kind !== 'DOCUMENT');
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
        <RequirementChecklist items={checklist} />

        {canEdit && <RequiredDetailsForm seller={seller} checklist={checklist} />}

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

        <RequiredDocumentStatus checklist={checklist} documents={documents} />

        {canEdit && (
          <form
            className="flex flex-wrap items-end gap-3 rounded-xl border border-dashed border-border-strong bg-surface-muted p-3.5"
            data-testid="document-upload-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!file) return;
              /**
               * NO `form.reset()` HERE. It used to run straight after sending,
               * and a form reset puts a CONTROLLED select back to its initial
               * option on screen while React state keeps the previous choice:
               * after uploading a PAN card the list showed "GST certificate",
               * the next file went up as PAN_CARD again, and GST stayed
               * missing however often it was "uploaded". The file input is
               * cleared by remounting it instead, and only once the server has
               * accepted the file — a failed upload keeps it chosen for a retry.
               */
              uploadDocument.mutate(
                { file, type: documentType },
                {
                  onSuccess: () => {
                    setFile(null);
                    setFileInputKey((key) => key + 1);
                    // Move on to the next required document still missing, if any.
                    const next = missingDocuments.find((item) => item.documentType !== documentType);
                    if (next?.documentType) setDocumentType(next.documentType);
                  },
                },
              );
            }}
          >
            <Select
              label="Document type"
              value={documentType}
              onChange={(event) => setDocumentType(event.target.value)}
              options={DOCUMENT_TYPES}
              containerClassName="w-full sm:w-56"
              data-testid="document-type"
            />
            <label className="flex min-w-0 max-w-full flex-col gap-1.5 text-sm font-medium text-ink">
              File
              {/* Exactly what the server accepts (middleware/upload.js, the
                  document filter). `image/*` also offered SVG, HEIC and TIFF,
                  which the server refuses. */}
              <input
                key={fileInputKey}
                type="file"
                accept="application/pdf,.pdf,image/jpeg,image/png,image/webp,image/avif,image/gif"
                onChange={chooseFile}
                className="max-w-full text-sm text-muted file:mr-3 file:cursor-pointer file:rounded-full file:border file:border-solid file:border-border-strong file:bg-surface file:px-4 file:py-1.5 file:text-sm file:font-semibold file:text-ink hover:file:bg-surface-muted"
              />
            </label>
            <Button
              type="submit"
              variant="secondary"
              disabled={!file || busy}
              isLoading={uploadDocument.isPending}
            >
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
              {missing.length > 0 ? (
                <div className="text-xs text-danger" role="status" data-testid="seller-missing-requirements">
                  <p className="font-medium">You can submit once everything below is complete.</p>
                  {missingDocuments.length > 0 && (
                    <p>Upload: {missingDocuments.map((item) => item.label).join(', ')}.</p>
                  )}
                  {missingDetails.length > 0 && (
                    <p>
                      Fill in: {missingDetails.map((item) => item.label).join(', ')}
                      {missingDetails.some((item) => item.key === 'businessPhone') &&
                        ' (phone must be a 10-digit mobile number)'}
                      .
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-muted">
                  Our team reviews your documents and business details.
                </p>
              )}
              <Checkbox
                containerClassName="mt-3"
                checked={acceptedTerms}
                onChange={(event) => setAcceptedTerms(event.target.checked)}
                data-testid="seller-accept-terms"
                label={
                  <>
                    I have read and accept the{' '}
                    <Link to="/seller-terms" target="_blank" rel="noopener noreferrer">
                      Seller Terms
                    </Link>
                    , including the 0% product commission, affiliate commission deductions and how
                    earnings are paid out.
                  </>
                }
              />
            </div>
            {/*
              Disabled while ANYTHING on the server's checklist is unmet. This
              is a courtesy, not the rule: `POST /vendor/verification/submit`
              refuses the same submission, so a direct API call meets the same
              bar as this button.
            */}
            <Button
              onClick={() => submitVerification.mutate({ acceptSellerTerms: true })}
              isLoading={submitVerification.isPending}
              disabled={missing.length > 0 || busy || !acceptedTerms}
              className="shrink-0"
              data-testid="seller-submit-verification"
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

  /**
   * Selling channels, then verification documents, then review history: one
   * full-width column at every screen size, never side by side, so the
   * document list and its upload form get the whole width.
   */
  const onboardingPanels = (
    <div className="flex min-w-0 flex-col gap-6" data-testid="seller-onboarding-panels">
      {channelsPanel}
      {verificationPanel}
      {historyPanel}
    </div>
  );

  return (
    <Container className="flex flex-col gap-6">
      <SellerHeader seller={seller} access={access} sellingPaused={sellingPaused} />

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

          {onboardingPanels}
        </>
      ) : (
        /*
          Not approved yet: the onboarding task IS the page, so it leads,
          and nothing that would need an approved account is fetched.
        */
        onboardingPanels
      )}
    </Container>
  );
}

/* -------------------------------------------------------------------------- *
 * Workspace sections
 * -------------------------------------------------------------------------- */

/** A link styled as a button, sized for the header band. One control, not a button inside a link. */
const HERO_LINK =
  'inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full px-5 text-sm font-semibold leading-tight no-underline transition-colors hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white motion-reduce:transition-none';

/** The status pill on the dark band: a white pill, coloured by the real status. */
const STATUS_PILL_TEXT = {
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  brand: 'text-brand-700',
  neutral: 'text-muted',
};
const STATUS_PILL_DOT = {
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  brand: 'bg-brand-600',
  neutral: 'bg-muted',
};

/**
 * Who this is, where the account stands, and the two things a seller does most.
 *
 * Everything on it is the seller's own record: the name, the status the server
 * holds, the type, the channels, the city. The balance beside it is the same
 * figure the earnings page shows, from the same request the tile below used to
 * make — it is drawn only for an account that may see it, and says so honestly
 * when it cannot be loaded.
 */
/**
 * ==========================================================================
 *  WHAT VERIFICATION STILL NEEDS
 * ==========================================================================
 *
 * Rendered from the server's evaluated list, so the five mandatory items are
 * named by the same code that enforces them. Each row says whether it is a
 * detail to type or a file to attach, because the two are fixed in different
 * places on this page.
 */
/**
 * The mandatory documents, beside the upload form: each one says whether a
 * file is on record for it and which file. Both halves come from the SERVER —
 * `satisfied` from the evaluated checklist (the rule the submit endpoint
 * applies), the file from the seller's stored, non-deleted documents — so a
 * document shows as uploaded only once the server has it, and still does after
 * a reload.
 */
function RequiredDocumentStatus({ checklist, documents }) {
  const required = checklist.filter((item) => item.kind === 'DOCUMENT');
  if (required.length === 0) return null;

  return (
    <ul className="grid gap-2 sm:grid-cols-2" data-testid="required-documents">
      {required.map((item) => {
        // Newest first from the API; a rejected file does not count, as on the server.
        const onFile = documents.find(
          (document) => document.type === item.documentType && document.status !== 'REJECTED',
        );
        return (
          <li
            key={item.key}
            data-testid={`required-document-${item.documentType}`}
            data-uploaded={item.satisfied ? 'true' : 'false'}
            className={cn(
              'flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm',
              item.satisfied ? 'border-success/25 bg-success/[0.05]' : 'border-border-subtle bg-surface',
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-xs font-bold',
                item.satisfied ? 'bg-success text-white' : 'bg-surface-sunken text-muted',
              )}
            >
              {item.satisfied ? '✓' : '•'}
            </span>
            <span className="min-w-0">
              <span className="block font-medium text-ink">{item.label}</span>
              {item.satisfied ? (
                <span className="block text-xs text-success">
                  Uploaded
                  {onFile?.originalFilename && (
                    <span className="ml-1 wrap-anywhere text-muted">· {onFile.originalFilename}</span>
                  )}
                </span>
              ) : (
                <span className="block text-xs text-muted">Not uploaded yet</span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function RequirementChecklist({ items }) {
  if (items.length === 0) return null;

  const outstanding = items.filter((item) => !item.satisfied).length;

  return (
    <div className="rounded-xl border border-border-subtle">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-3.5 py-2.5">
        <p className="text-sm font-semibold text-ink">Required for verification</p>
        {outstanding === 0 ? (
          <Badge tone="success">All supplied</Badge>
        ) : (
          <Badge tone="warning">
            {outstanding} of {items.length} still needed
          </Badge>
        )}
      </div>

      <ul className="grid gap-x-4 gap-y-1.5 px-3.5 py-3 sm:grid-cols-2">
        {items.map((item) => (
          <li
            key={item.key}
            className="flex items-start gap-2 text-sm"
            data-testid={`requirement-${item.key}`}
            data-satisfied={item.satisfied ? 'true' : 'false'}
          >
            <span
              aria-hidden="true"
              className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full text-[0.625rem] font-bold ${
                item.satisfied ? 'bg-success/10 text-success' : 'bg-surface-sunken text-muted'
              }`}
            >
              {item.satisfied ? '\u2713' : '\u2022'}
            </span>
            <span className={item.satisfied ? 'text-muted' : 'font-medium text-ink'}>
              {item.label}
              {!item.satisfied && (
                <span className="ml-1.5 text-xs font-normal text-muted">
                  {item.kind === 'DOCUMENT' ? '— attach below' : '— fill in below'}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * ==========================================================================
 *  THE MANDATORY DETAILS
 * ==========================================================================
 *
 * Name, email, phone, GST number and PAN number, through the PATCH endpoint
 * that already existed for exactly these fields (`useUpdateSellerProfile` ->
 * `PATCH /vendor/profile`). No new write path. `vendor.validation.js` owns the
 * GSTIN and PAN patterns. The phone is the one exception checked here as well
 * (`features/vendor/phone.js`, mirroring `server/src/utils/phone.js`): the field
 * accepts digits only and says "10 digits" before anything is sent, while the
 * server still applies the same rule on save and at submission.
 *
 * Until this existed, these fields could only be set during registration and
 * there was no screen to change them afterwards — a seller who skipped the
 * optional GST field had no way back to it. That is also why the new mandatory
 * checklist could not have shipped without this form: it would have blocked
 * exactly those sellers permanently.
 *
 * All five are sent on every save. Blank is not the same as unchanged to a
 * reader, but it is to the server: `optionalFormatted` maps an empty string to
 * null, and the PATCH schema needs at least one key.
 */
function RequiredDetailsForm({ seller, checklist }) {
  const update = useUpdateSellerProfile();
  const complete = checklist
    .filter((item) => item.kind === 'FIELD')
    .every((item) => item.satisfied);

  const [open, setOpen] = useState(!complete);
  const [form, setForm] = useState({
    contactPerson: seller.contactPerson ?? '',
    businessEmail: seller.businessEmail ?? '',
    // A number saved before the 10-digit rule (e.g. "+91 98765 43210") shows as its digits.
    businessPhone: toPhoneDigits(seller.businessPhone),
    gstNumber: seller.gstNumber ?? '',
    panNumber: seller.panNumber ?? '',
  });
  const [saved, setSaved] = useState(false);
  // Problems found before sending, with the server's own rules.
  const [clientErrors, setClientErrors] = useState({});

  const change = (event) => {
    const { name } = event.target;
    // The phone field holds digits only, at most 10.
    const value = name === 'businessPhone' ? toPhoneDigits(event.target.value) : event.target.value;
    setForm((current) => ({ ...current, [name]: value }));
    setClientErrors((current) => ({ ...current, [name]: undefined }));
    setSaved(false);
  };

  // The server's field messages, unless a check here already found one.
  const fieldErrors = { ...(update.error?.fieldErrors ?? {}), ...clientErrors };

  const save = async (event) => {
    event.preventDefault();
    if (update.isPending) return;
    setSaved(false);

    const optional = { required: false };
    const { errors, values } = validateForm({
      contactPerson: checkPersonName(form.contactPerson, { label: 'Full name', ...optional }),
      businessEmail: checkEmail(form.businessEmail, optional),
      businessPhone: checkIndianMobile(form.businessPhone, { label: 'Phone number', ...optional }),
      gstNumber: checkGstin(form.gstNumber, optional),
      panNumber: checkPan(form.panNumber, optional),
    });
    // The GSTIN is issued on the PAN: characters 3-12 of one ARE the other.
    const mismatch = !errors.gstNumber && !errors.panNumber
      ? checkGstinMatchesPan(values.gstNumber, values.panNumber)
      : null;
    if (mismatch) errors.panNumber = mismatch;
    if (Object.keys(errors).length > 0) {
      setClientErrors(errors);
      return;
    }
    setClientErrors({});

    try {
      await update.mutateAsync(values);
      setSaved(true);
    } catch {
      // Rendered below from `update.error`; nothing to do here.
    }
  };

  if (!open) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-subtle px-3.5 py-2.5">
        <p className="text-sm text-muted">
          Name, email, phone, GST and PAN are on file.
        </p>
        <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
          Edit details
        </Button>
      </div>
    );
  }

  return (
    <form
      onSubmit={save}
      className="flex flex-col gap-3 rounded-xl border border-border-subtle p-3.5"
    >
      <div>
        <p className="text-sm font-semibold text-ink">Your details</p>
        <p className="text-xs text-muted">
          All five are required before you can submit for verification.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          label="Full name"
          name="contactPerson"
          value={form.contactPerson}
          onChange={change}
          error={fieldErrors.contactPerson}
          required
          maxLength={LIMITS.fullName.max}
        />
        <Input
          label="Email"
          name="businessEmail"
          type="email"
          value={form.businessEmail}
          onChange={change}
          error={fieldErrors.businessEmail}
          required
          maxLength={254}
        />
        <Input
          label="Phone number"
          name="businessPhone"
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          placeholder="10-digit mobile number"
          value={form.businessPhone}
          onChange={change}
          error={fieldErrors.businessPhone}
          required
          hint={`${PHONE_LENGTH} digits, e.g. 9876543210`}
        />
        <Input
          label="GST number"
          name="gstNumber"
          value={form.gstNumber}
          onChange={change}
          error={fieldErrors.gstNumber}
          required
          maxLength={LIMITS.gstin.length}
          hint="15 characters, e.g. 33ABCDE1234F1Z5"
        />
        <Input
          label="PAN number"
          name="panNumber"
          value={form.panNumber}
          onChange={change}
          error={fieldErrors.panNumber}
          required
          maxLength={10}
          hint="10 characters, e.g. ABCDE1234F"
        />
      </div>

      {update.isError && Object.keys(fieldErrors).length === 0 && (
        <Alert tone="danger">{update.error.message}</Alert>
      )}
      {saved && <Alert tone="success">Details saved.</Alert>}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {complete && (
          <Button
            type="button"
            variant="secondary"
            onClick={() => setOpen(false)}
            disabled={update.isPending}
          >
            Done
          </Button>
        )}
        <Button type="submit" isLoading={update.isPending}>
          Save details
        </Button>
      </div>
    </form>
  );
}

function SellerHeader({ seller, access, sellingPaused = false }) {
  const initial = (seller.businessName?.trim()?.[0] ?? 'S').toUpperCase();
  const typeLabel = SELLER_TYPES.find((type) => type.value === seller.sellerType)?.label;
  const tone = STATUS_TONE[seller.status] ?? 'neutral';
  const showBalance = Boolean(seller.canSell && access?.payments);

  return (
    <header className="relative overflow-hidden rounded-card bg-brand-900 text-white shadow-soft">
      {/* Two soft shapes, decorative only. No image, nothing to load. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -right-16 -top-24 size-72 rounded-full bg-brand-600/40 blur-3xl"
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-28 left-1/3 size-64 rounded-full bg-brand-700/40 blur-3xl"
      />

      <div className="relative flex flex-col gap-6 px-5 py-6 sm:px-7 sm:py-7 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 items-start gap-4">
          <span
            aria-hidden="true"
            className="grid size-14 shrink-0 place-items-center rounded-2xl bg-white/10 font-display text-2xl font-semibold text-white ring-1 ring-white/20"
          >
            {initial}
          </span>

          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.1em] text-accent-300">
              Seller workspace
            </p>
            <h1 className="mt-1 text-[1.5rem] font-semibold leading-tight tracking-tight wrap-anywhere sm:text-[1.875rem]">
              {seller.businessName}
            </h1>

            <p className="mt-2.5 flex flex-wrap items-center gap-1.5 text-sm">
              <span className="sr-only">Seller account status:</span>
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold leading-5',
                  STATUS_PILL_TEXT[tone],
                )}
              >
                <span aria-hidden="true" className={cn('size-1.5 rounded-full', STATUS_PILL_DOT[tone])} />
                {seller.status === 'APPROVED' ? 'Approved seller' : statusText(seller.status)}
              </span>
              {typeLabel && <HeroChip>{typeLabel}</HeroChip>}
              {seller.sellingChannels.map((channel) => (
                <HeroChip key={channel}>{CHANNEL_LABEL[channel] ?? channel}</HeroChip>
              ))}
              {seller.address?.city && (
                <span className="inline-flex items-center gap-1 text-xs text-white/75">
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-3.5">
                    <path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21ZM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" />
                  </svg>
                  {seller.address.city}
                  {seller.address.state ? `, ${seller.address.state}` : ''}
                </span>
              )}
            </p>

            {seller.canSell && (
              <>
                <p className="mt-3 max-w-xl text-sm text-white/80">
                  Manage your products, keep stock in step with orders, and answer quotation requests.
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {access?.catalog && !sellingPaused && (
                    <Link
                      to="/vendor/products/new"
                      className={cn(HERO_LINK, 'bg-white text-brand-900 shadow-soft hover:bg-brand-50 hover:text-brand-900')}
                    >
                      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="size-4">
                        <path d="M12 5v14M5 12h14" />
                      </svg>
                      Add product
                    </Link>
                  )}
                  <Link
                    to="/vendor/dashboard"
                    className={cn(HERO_LINK, 'border border-white/30 bg-white/10 text-white hover:bg-white/20 hover:text-white')}
                  >
                    Go to dashboard
                  </Link>
                  <Link
                    to="/vendor/billing"
                    className={cn(HERO_LINK, 'border border-white/30 bg-white/10 text-white hover:bg-white/20 hover:text-white')}
                  >
                    Billing &amp; invoice details
                  </Link>
                </div>
              </>
            )}
            {/* Invoice details can be filled in while the application is still being reviewed. */}
            {!seller.canSell && (
              <div className="mt-4">
                <Link
                  to="/vendor/billing"
                  className={cn(HERO_LINK, 'border border-white/30 bg-white/10 text-white hover:bg-white/20 hover:text-white')}
                >
                  Billing &amp; invoice details
                </Link>
              </div>
            )}
          </div>
        </div>

        {showBalance && <HeroBalance />}
      </div>
    </header>
  );
}

function HeroChip({ children }) {
  return (
    <span className="inline-flex items-center rounded-full border border-white/20 bg-white/10 px-2.5 py-0.5 text-xs font-semibold leading-5 text-white">
      {children}
    </span>
  );
}

/**
 * The balance that is available to pay out — the same number as the earnings
 * page, from the same request. No trend, no percentage: the platform records
 * neither, so neither is drawn.
 */
function HeroBalance() {
  const query = useSellerBalance();

  return (
    <Link
      to="/vendor/settlements"
      className="group relative flex shrink-0 flex-col gap-1 rounded-2xl bg-surface p-4 text-ink no-underline shadow-lift transition-shadow hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:p-5 lg:w-64"
    >
      <span className="flex items-center justify-between gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-muted">
        Payout balance
        <Chevron className="size-4 text-muted transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
      </span>
      {query.isPending ? (
        <Skeleton className="my-1 h-8 w-32" />
      ) : query.isError ? (
        <span className="text-sm font-medium text-muted">Unavailable right now</span>
      ) : (
        <span className="text-[1.75rem] font-semibold leading-tight tabular-nums tracking-tight text-ink wrap-anywhere">
          {formatMoney(query.data?.available ?? 0)}
        </span>
      )}
      <span className="text-xs text-muted">Available from settled sales</span>
      <span className="mt-1 text-xs font-semibold text-brand-700 group-hover:underline">View earnings</span>
    </Link>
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
      {/* The payout balance sits in the header above; it is not repeated here. */}
      {/* An odd tile out on a phone takes the full row rather than leaving a hole. */}
      <ul className="grid grid-cols-2 gap-3 max-sm:[&>li:last-child:nth-child(odd)]:col-span-2 sm:grid-cols-3 xl:grid-cols-5">
        {access.catalog && (
          <>
            <ProductCountTile
              label="Products"
              hint="In your catalogue"
              to="/vendor/products"
              icon={ICONS.box}
              tint="brand"
            />
            <ProductCountTile
              label="Live"
              hint="Published on the storefront"
              status="PUBLISHED"
              to="/vendor/products"
              icon={ICONS.eye}
              tint="success"
            />
            <ProductCountTile
              label="Under review"
              hint="Waiting on our team"
              status="PENDING_REVIEW"
              to="/vendor/products"
              icon={ICONS.file}
              tint="accent"
            />
          </>
        )}
        {access.inventory && <LowStockTile />}
        {access.orders && <OrdersTile />}
      </ul>
    </section>
  );
}

function ProductCountTile({ label, hint, status, to, icon, tint }) {
  const query = useVendorProducts(productCountParams(status));
  return (
    <MetricTile
      label={label}
      hint={hint}
      to={to}
      query={query}
      value={query.data?.pagination?.total ?? 0}
      icon={icon}
      tint={tint}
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
      icon={ICONS.stock}
      tint={count > 0 ? 'warning' : 'neutral'}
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
      icon={ICONS.orders}
      tint="trade"
    />
  );
}

const TILE_TINT = {
  brand: 'bg-brand-50 text-brand-700',
  success: 'bg-success/10 text-success',
  accent: 'bg-accent-50 text-accent-600',
  trade: 'bg-trade-50 text-trade-700',
  warning: 'bg-warning/10 text-warning',
  neutral: 'bg-surface-sunken text-ink-soft',
};

function MetricTile({ label, hint, to, query, value, tone, icon, tint = 'neutral' }) {
  return (
    <li className="min-w-0">
      <Link
        to={to}
        className="group flex h-full flex-col gap-3 rounded-card border border-border-subtle bg-surface p-4 no-underline shadow-soft transition-[border-color,box-shadow] duration-150 hover:border-border-strong hover:no-underline hover:shadow-lift focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 motion-reduce:transition-none"
      >
        <span className="flex items-start justify-between gap-2">
          <IconTile icon={icon} className={cn('size-10', TILE_TINT[tint] ?? TILE_TINT.neutral)} />
          <Chevron className="mt-1 size-4 text-muted transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-sm font-medium text-ink-soft">{label}</span>
          {query.isPending ? (
            <Skeleton className="my-1 h-7 w-16" />
          ) : query.isError ? (
            <span className="text-sm font-medium text-muted">Unavailable right now</span>
          ) : (
            <span
              className={cn(
                'text-[1.625rem] font-semibold leading-tight tabular-nums tracking-tight wrap-anywhere',
                tone === 'warning' ? 'text-warning' : 'text-ink',
              )}
            >
              {value}
            </span>
          )}
          <span className="text-xs text-muted">{hint}</span>
        </span>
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

  // How the seller's orders divide by channel — the two totals these same
  // requests already returned. Nothing further is asked of the server.
  const retailTotal = retail.data?.pagination?.total ?? 0;
  const wholesaleTotal = wholesale.data?.pagination?.total ?? 0;
  const orderTotal = retailTotal + wholesaleTotal;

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
        <>
        {orderTotal > 0 && (
          <div className="border-b border-border-subtle px-4 py-3.5 sm:px-5">
            <div
              className="flex h-2 w-full overflow-hidden rounded-full bg-surface-sunken"
              role="img"
              aria-label={`${retailTotal} retail and ${wholesaleTotal} wholesale orders`}
            >
              <span className="h-full bg-brand-600" style={{ width: `${(retailTotal / orderTotal) * 100}%` }} />
              <span className="h-full bg-trade-600" style={{ width: `${(wholesaleTotal / orderTotal) * 100}%` }} />
            </div>
            <dl className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
              <div className="flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 rounded-full bg-brand-600" />
                <dt>Retail</dt>
                <dd className="font-semibold tabular-nums text-ink">{retailTotal}</dd>
              </div>
              <div className="flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 rounded-full bg-trade-600" />
                <dt>Wholesale</dt>
                <dd className="font-semibold tabular-nums text-ink">{wholesaleTotal}</dd>
              </div>
              <div className="flex items-center gap-1.5">
                <dt>All orders</dt>
                <dd className="font-semibold tabular-nums text-ink">{orderTotal}</dd>
              </div>
            </dl>
          </div>
        )}
        <ul className="divide-y divide-border-subtle">
          {orders.map((order) => (
            <li key={order.id}>
              <Link
                to={`/vendor/b2b/orders/${order.id}`}
                className="group grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 px-4 py-3.5 no-underline transition-colors hover:bg-surface-muted hover:no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600 sm:gap-x-4 sm:px-5"
              >
                <span className="size-12 shrink-0 overflow-hidden rounded-lg border border-border-subtle bg-surface-sunken">
                  <ProductImage src={order.items?.[0]?.image} alt="" compact />
                </span>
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
        </>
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
  eye: <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />,
};

export default VendorOnboarding;
