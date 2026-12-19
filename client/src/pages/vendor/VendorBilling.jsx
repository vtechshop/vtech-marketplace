import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Skeleton } from '@/components/ui/Skeleton';
import { ConfirmDialog } from '@/components/ui/Modal';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import {
  LIMITS,
  checkAddressLine,
  checkBusinessName,
  checkCity,
  checkEmail,
  checkIndianPhone,
  checkPersonName,
  checkPincode,
  checkState,
} from '@/lib/fieldRules';
import { validateForm } from '@/lib/validateForm';
import {
  useRemoveBillingImage,
  useReplaceBillingImage,
  useSaveBilling,
  useSellerBilling,
} from '@/features/vendor/useSellerBilling';

/**
 * ==========================================================================
 *  BILLING & INVOICE DETAILS — what this seller's invoices print
 * ==========================================================================
 *
 * Kept apart from the business details on /vendor, which serve registration
 * and verification. GSTIN and PAN are shown here read-only: an invoice carries
 * the registered GSTIN, so a tax number changes there, never here.
 *
 * Every invoice keeps the details it was issued with; what is saved here is
 * used from the next invoice on. The signature is private storage: this page
 * shows it through a link that works for a few minutes.
 */

const IMAGE_RULES = {
  logo: { label: 'Logo', maxBytes: 2 * 1024 * 1024, limit: '2 MB' },
  signature: { label: 'Signature', maxBytes: 1 * 1024 * 1024, limit: '1 MB' },
};
const ACCEPT = 'image/png,image/jpeg';

function emptyForm(details) {
  return {
    legalBusinessName: details?.legalBusinessName ?? '',
    line1: details?.address?.line1 ?? '',
    line2: details?.address?.line2 ?? '',
    city: details?.address?.city ?? '',
    state: details?.address?.state ?? '',
    pincode: details?.address?.pincode ?? '',
    country: details?.address?.country ?? 'India',
    invoiceEmail: details?.invoiceEmail ?? '',
    invoicePhone: details?.invoicePhone ?? '',
    authorizedSignatoryName: details?.authorizedSignatoryName ?? '',
  };
}

export function VendorBilling() {
  useDocumentTitle('Billing & invoice details');
  const query = useSellerBilling();

  return (
    <Container className="flex max-w-4xl flex-col gap-6 py-8">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
          Billing &amp; invoice details
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          What your invoices print: your legal name, billing address and invoice contact details, with an optional logo
          and signature. Invoices already issued keep the details they were issued with.
        </p>
      </header>

      {query.isPending && (
        <div className="flex flex-col gap-4" aria-label="Loading billing details">
          <Skeleton className="h-28 w-full rounded-2xl" />
          <Skeleton className="h-96 w-full rounded-2xl" />
        </div>
      )}

      {query.isError && (
        <div data-testid="billing-load-error">
          <Alert tone="danger" title="Could not load your billing details">
            {query.error.status === 403 ? (
              <>
                Billing details belong to a seller account.{' '}
                <Link to="/vendor" className="font-semibold">
                  Set up selling first
                </Link>
                .
              </>
            ) : (
              <>
                {query.error.message}{' '}
                <button type="button" className="font-semibold underline" onClick={() => query.refetch()}>
                  Try again
                </button>
              </>
            )}
          </Alert>
        </div>
      )}

      {query.isSuccess && <BillingWorkspace billing={query.data} />}
    </Container>
  );
}

function BillingWorkspace({ billing }) {
  const [form, setForm] = useState(() => emptyForm(billing.billingDetails));
  const details = billing.billingDetails;

  return (
    <>
      <RegistrationCard registration={billing.registration} />
      <DetailsForm form={form} setForm={setForm} complete={billing.complete} />
      <ImagesCard details={details} />
      <InvoicePreview form={form} registration={billing.registration} details={details} />
    </>
  );
}

/* --------------------------------------------------------------- registration, read-only */

function RegistrationCard({ registration }) {
  return (
    <Card data-testid="billing-registration">
      <Card.Header
        title="From your registration"
        description="Printed on your invoices as registered. To change them, edit your business details."
      />
      <Card.Body className="flex flex-col gap-4">
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <ReadOnly label="Business name" value={registration.businessName} />
          <ReadOnly label="GSTIN" value={registration.gstNumber} testId="billing-gstin" />
          <ReadOnly label="PAN" value={registration.panNumber} testId="billing-pan" note="Not printed on invoices" />
        </dl>
        <div>
          <Link to="/vendor">
            <Button variant="secondary" size="sm">
              Edit business details
            </Button>
          </Link>
        </div>
      </Card.Body>
    </Card>
  );
}

function ReadOnly({ label, value, note, testId }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className="mt-0.5 text-ink" data-testid={testId}>
        {value || <span className="text-muted">Not on record</span>}
      </dd>
      {note && <dd className="text-xs text-muted">{note}</dd>}
    </div>
  );
}

/* --------------------------------------------------------------- the details */

function DetailsForm({ form, setForm, complete }) {
  const save = useSaveBilling();
  const [saved, setSaved] = useState(false);
  // Problems found before sending, with the server's own rules (lib/fieldRules.js).
  const [clientErrors, setClientErrors] = useState({});
  const fieldErrors = { ...(save.error?.fieldErrors ?? {}), ...clientErrors };

  const change = (event) => {
    setSaved(false);
    const { name } = event.target;
    setClientErrors((current) => ({ ...current, [name]: undefined, [`address.${name}`]: undefined }));
    setForm((current) => ({
      ...current,
      [name]: event.target.value,
    }));
  };

  const submit = async (event) => {
    event.preventDefault();
    if (save.isPending) return;
    setSaved(false);

    const country = form.country.trim() || 'India';
    const { errors, values } = validateForm({
      legalBusinessName: checkBusinessName(form.legalBusinessName, { label: 'Legal business name' }),
      'address.line1': checkAddressLine(form.line1, { label: 'Address line 1' }),
      'address.line2': checkAddressLine(form.line2, { label: 'Address line 2', min: 1, required: false }),
      'address.city': checkCity(form.city),
      'address.state': checkState(form.state),
      // A 6-digit PIN is an Indian rule; the server applies it to Indian addresses only.
      ...(/^india$/i.test(country) && { 'address.pincode': checkPincode(form.pincode) }),
      invoiceEmail: checkEmail(form.invoiceEmail, { label: 'Invoice email' }),
      invoicePhone: checkIndianPhone(form.invoicePhone, { label: 'Invoice phone' }),
      authorizedSignatoryName: checkPersonName(form.authorizedSignatoryName, {
        label: 'Authorised signatory',
        required: false,
      }),
    });
    if (Object.keys(errors).length > 0) {
      setClientErrors(errors);
      return;
    }
    setClientErrors({});

    try {
      await save.mutateAsync({
        legalBusinessName: values.legalBusinessName,
        address: {
          line1: values['address.line1'],
          line2: values['address.line2'] ?? '',
          city: values['address.city'],
          state: values['address.state'],
          pincode: values['address.pincode'] ?? form.pincode.trim(),
          country,
        },
        invoiceEmail: values.invoiceEmail,
        invoicePhone: values.invoicePhone,
        authorizedSignatoryName: values.authorizedSignatoryName ?? '',
      });
      setSaved(true);
    } catch {
      // Shown below, in the server's words.
    }
  };

  return (
    <Card data-testid="billing-form">
      <Card.Header
        title="Invoice details"
        description="All fields are required except the second address line and the signatory's name."
        action={
          <span data-testid="billing-status">
            <Badge tone={complete ? 'success' : 'warning'}>{complete ? 'Complete' : 'Not set up yet'}</Badge>
          </span>
        }
      />
      <Card.Body>
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          {save.isError && !Object.keys(fieldErrors).length && <Alert tone="danger">{save.error.message}</Alert>}
          {saved && (
            <div data-testid="billing-saved">
              <Alert tone="success">Saved. Your next invoice will use these details.</Alert>
            </div>
          )}

          <Input
            label="Legal business name"
            name="legalBusinessName"
            value={form.legalBusinessName}
            onChange={change}
            error={fieldErrors.legalBusinessName}
            hint="As registered — for example “Acme Tools Private Limited”."
            required
            maxLength={LIMITS.businessName.max}
            data-testid="billing-legal-name"
          />
          <Input
            label="Billing address"
            name="line1"
            value={form.line1}
            onChange={change}
            error={fieldErrors['address.line1'] ?? fieldErrors.address}
            required
            maxLength={LIMITS.addressLine.max}
            data-testid="billing-line1"
          />
          <Input
            label="Address line 2 (optional)"
            name="line2"
            value={form.line2}
            onChange={change}
            error={fieldErrors['address.line2']}
            maxLength={LIMITS.addressLine.max}
            data-testid="billing-line2"
          />
          <div className="grid gap-4 sm:grid-cols-3">
            <Input
              label="City"
              name="city"
              value={form.city}
              onChange={change}
              error={fieldErrors['address.city']}
              required
              maxLength={LIMITS.city.max}
            data-testid="billing-city"
            />
            <Input
              label="State"
              name="state"
              value={form.state}
              onChange={change}
              error={fieldErrors['address.state']}
              required
              maxLength={LIMITS.state.max}
            data-testid="billing-state"
            />
            <Input
              label="Pincode"
              name="pincode"
              value={form.pincode}
              onChange={change}
              error={fieldErrors['address.pincode']}
              inputMode="numeric"
              required
              maxLength={6}
            data-testid="billing-pincode"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Invoice email"
              name="invoiceEmail"
              type="email"
              value={form.invoiceEmail}
              onChange={change}
              error={fieldErrors.invoiceEmail}
              required
              maxLength={LIMITS.email.max}
            data-testid="billing-email"
            />
            <Input
              label="Invoice phone"
              name="invoicePhone"
              type="tel"
              value={form.invoicePhone}
              onChange={change}
              error={fieldErrors.invoicePhone}
              required
              maxLength={LIMITS.phone.max}
            data-testid="billing-phone"
            />
          </div>
          <Input
            label="Authorised signatory (optional)"
            name="authorizedSignatoryName"
            value={form.authorizedSignatoryName}
            onChange={change}
            error={fieldErrors.authorizedSignatoryName}
            hint="The person who signs your invoices. Printed under the signature."
            maxLength={LIMITS.fullName.max}
            data-testid="billing-signatory"
          />
          <div>
            <Button type="submit" isLoading={save.isPending} data-testid="billing-save">
              Save invoice details
            </Button>
          </div>
        </form>
      </Card.Body>
    </Card>
  );
}

/* --------------------------------------------------------------- logo and signature */

function ImagesCard({ details }) {
  return (
    <Card data-testid="billing-images">
      <Card.Header title="Logo and signature" description="Optional. PNG or JPEG only." />
      <Card.Body className="grid gap-6 sm:grid-cols-2">
        <ImageSlot
          kind="logo"
          image={details?.logo}
          previewUrl={details?.logo?.url}
          help="Printed at the top of your invoices. Up to 2 MB."
        />
        <ImageSlot
          kind="signature"
          image={details?.signature}
          previewUrl={details?.signature?.previewUrl}
          help="Printed above your signatory’s name. Up to 1 MB. Kept private — only shown to you here, and on your invoices."
        />
      </Card.Body>
    </Card>
  );
}

function ImageSlot({ kind, image, previewUrl, help }) {
  const rules = IMAGE_RULES[kind];
  const replace = useReplaceBillingImage();
  const remove = useRemoveBillingImage();
  const [problem, setProblem] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const inputId = `billing-${kind}-input`;

  const choose = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    setProblem(null);
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      setProblem(`${rules.label} must be a PNG or JPEG image.`);
      return;
    }
    if (file.size > rules.maxBytes) {
      setProblem(`${rules.label} must be ${rules.limit} or smaller.`);
      return;
    }
    try {
      await replace.mutateAsync({ kind, file });
    } catch (error) {
      setProblem(error.message);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid={`billing-${kind}`}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="text-sm font-medium text-ink">
          {rules.label}
        </label>
        {image && <Badge tone="success">Added</Badge>}
      </div>
      <div className="grid h-28 place-items-center overflow-hidden rounded-xl border border-border bg-surface-muted">
        {image && previewUrl ? (
          <img
            src={previewUrl}
            alt={`${rules.label} preview`}
            className="max-h-24 max-w-full object-contain"
            data-testid={`billing-${kind}-preview`}
          />
        ) : (
          <span className="text-sm text-muted">
            {image ? 'Preview unavailable right now' : `No ${rules.label.toLowerCase()} yet`}
          </span>
        )}
      </div>
      <p className="text-xs text-muted">{help}</p>
      {problem && (
        <div data-testid={`billing-${kind}-error`}>
          <Alert tone="danger">{problem}</Alert>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={inputId}
          type="file"
          accept={ACCEPT}
          onChange={choose}
          disabled={replace.isPending}
          className="text-sm file:mr-3 file:rounded-full file:border-0 file:bg-brand-50 file:px-4 file:py-2 file:font-semibold file:text-brand-700"
          data-testid={inputId}
        />
        {image && (
          <Button variant="ghost" size="sm" onClick={() => setConfirming(true)} disabled={remove.isPending}>
            Remove
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={confirming}
        title={`Remove the ${rules.label.toLowerCase()}?`}
        description="New invoices will be issued without it. Invoices already issued keep theirs."
        confirmLabel="Remove"
        isLoading={remove.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          remove.mutate(kind, {
            onSettled: () => setConfirming(false),
            onError: (error) => setProblem(error.message),
          })
        }
      />
    </div>
  );
}

/* --------------------------------------------------------------- how the invoice will read */

function InvoicePreview({ form, registration, details }) {
  const name = form.legalBusinessName.trim() || registration.businessName;
  const tradingAs =
    form.legalBusinessName.trim() &&
    registration.businessName &&
    form.legalBusinessName.trim().toLowerCase() !== registration.businessName.trim().toLowerCase();
  const cityLine = [form.city, form.state]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(', ');
  const lines = [form.line1, form.line2, [cityLine, form.pincode.trim()].filter(Boolean).join(' - '), form.country]
    .map((line) => line?.trim())
    .filter(Boolean);
  const signatory = form.authorizedSignatoryName.trim();

  return (
    <Card data-testid="billing-preview">
      <Card.Header
        title="How your invoice header will read"
        description="From what is on this page, before and after saving."
      />
      <Card.Body>
        <div className="rounded-xl border border-border bg-surface p-5 text-sm">
          {details?.logo?.url && <img src={details.logo.url} alt="" className="mb-3 max-h-12 object-contain" />}
          <p className="text-base font-semibold text-ink" data-testid="billing-preview-name">
            {name}
          </p>
          {tradingAs && <p className="text-muted">Trading as {registration.businessName}</p>}
          {lines.map((line) => (
            <p key={line} className="text-muted">
              {line}
            </p>
          ))}
          {registration.gstNumber && <p className="font-semibold text-ink">GSTIN: {registration.gstNumber}</p>}
          {form.invoicePhone.trim() && <p className="text-muted">Phone: {form.invoicePhone.trim()}</p>}
          {form.invoiceEmail.trim() && <p className="text-muted">Email: {form.invoiceEmail.trim()}</p>}
          {(signatory || details?.signature) && (
            <div className="mt-5 text-right" data-testid="billing-preview-signatory">
              <p className="font-semibold text-ink">For {name}</p>
              <p className="mt-6 border-t border-border pt-1 text-muted">Authorised signatory</p>
              {signatory && <p className="font-semibold text-ink">{signatory}</p>}
            </div>
          )}
        </div>
      </Card.Body>
    </Card>
  );
}

export default VendorBilling;
