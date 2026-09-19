import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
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

const SELLER_TYPES = [
  { value: 'MANUFACTURER', label: 'Manufacturer' },
  { value: 'SUPPLIER', label: 'Supplier' },
  { value: 'WHOLESALER', label: 'Wholesaler' },
  { value: 'DISTRIBUTOR', label: 'Distributor' },
  { value: 'RETAILER', label: 'Retailer' },
  { value: 'BRAND', label: 'Brand' },
  { value: 'BUSINESS_SELLER', label: 'Business seller' },
  { value: 'OTHER', label: 'Other' },
];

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

function OnboardingStatus({ seller, documents, verifications }) {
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

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">{seller.businessName}</h1>
          <p className="mt-1 flex items-center gap-2 text-sm text-muted">
            Seller account
            <Badge tone={STATUS_TONE[seller.status] ?? 'neutral'}>
              {seller.status.replace('_', ' ')}
            </Badge>
          </p>
        </div>
        {seller.canSell && (
          <Link to="/vendor/dashboard">
            <Button>Go to dashboard</Button>
          </Link>
        )}
      </header>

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

      <Card>
        <Card.Header
          title="Selling channels"
          description="One account, both channels. You never need a second login."
        />
        <Card.Body className="flex flex-wrap items-center gap-2">
          {[
            { value: ['B2C'], label: 'Retail only' },
            { value: ['B2B'], label: 'Wholesale only' },
            { value: ['B2C', 'B2B'], label: 'Both' },
          ].map((option) => {
            const active =
              seller.sellingChannels.length === option.value.length &&
              option.value.every((channel) => seller.sellingChannels.includes(channel));

            return (
              <Button
                key={option.label}
                variant={active ? 'primary' : 'secondary'}
                size="sm"
                disabled={busy || !canEdit}
                onClick={() => setChannels.mutate(option.value)}
              >
                {option.label}
              </Button>
            );
          })}
          {seller.sellingChannels.length === 0 && (
            <span className="text-sm text-muted">Not chosen yet</span>
          )}
        </Card.Body>
      </Card>

      <Card>
        <Card.Header
          title="Verification documents"
          description="Stored privately. Only you and our review team can open them."
        />
        <Card.Body className="flex flex-col gap-4">
          {documents.length === 0 ? (
            <p className="text-sm text-muted">No documents uploaded yet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border-subtle">
              {documents.map((document) => (
                <li
                  key={document.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">
                      {DOCUMENT_TYPES.find((type) => type.value === document.type)?.label ??
                        document.type}
                    </p>
                    <p className="text-xs text-muted">
                      {document.originalFilename ?? 'Uploaded file'} ·{' '}
                      <Badge tone={document.status === 'ACCEPTED' ? 'success' : 'neutral'}>
                        {document.status}
                      </Badge>
                    </p>
                  </div>
                  <div className="flex gap-2">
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
            className="flex flex-wrap items-end gap-3 border-t border-border-subtle pt-4"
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
            <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
              File
              {/* Exactly what the server accepts (middleware/upload.js, the
                  document filter). `image/*` also offered SVG, HEIC and TIFF,
                  which the server refuses. */}
              <input
                type="file"
                accept="application/pdf,.pdf,image/jpeg,image/png,image/webp,image/avif,image/gif"
                onChange={chooseFile}
                className="text-sm text-muted file:mr-3 file:cursor-pointer file:rounded-full file:border file:border-solid file:border-border-strong file:bg-surface file:px-4 file:py-1.5 file:text-sm file:font-semibold file:text-ink hover:file:bg-surface-muted"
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
        </Card.Body>
      </Card>

      {canSubmit && (
        <Card>
          <Card.Header
            title="Submit for verification"
            description="Our team reviews your documents and business details."
          />
          <Card.Body>
            <Button
              onClick={() => submitVerification.mutate({})}
              isLoading={submitVerification.isPending}
              disabled={documents.length === 0 || busy}
            >
              {latest ? 'Resubmit for review' : 'Submit for review'}
            </Button>
            {documents.length === 0 && (
              <p className="mt-2 text-xs text-muted">Upload at least one document first.</p>
            )}
          </Card.Body>
        </Card>
      )}

      {verifications.length > 0 && (
        <Card>
          <Card.Header title="Review history" />
          <Card.Body>
            <ul className="flex flex-col gap-2 text-sm">
              {verifications.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-center gap-2">
                  <span className="text-muted">Round {entry.round}</span>
                  <Badge tone={STATUS_TONE[entry.decision] ?? 'neutral'}>{entry.decision}</Badge>
                  <span className="text-xs text-muted">
                    {new Date(entry.submittedAt).toLocaleDateString('en-IN')}
                  </span>
                  {entry.reviewNote && (
                    <span className="w-full text-xs text-muted">{entry.reviewNote}</span>
                  )}
                </li>
              ))}
            </ul>
          </Card.Body>
        </Card>
      )}
    </Container>
  );
}

export default VendorOnboarding;
