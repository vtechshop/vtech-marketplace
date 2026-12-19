import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Checkbox } from '@/components/ui/Checkbox';
import PageLoader from '@/components/feedback/PageLoader';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import {
  checkAddressLine,
  checkBusinessName,
  checkCity,
  checkGstin,
  checkGstinMatchesPan,
  checkPan,
  checkPersonName,
  checkPincode,
  checkState,
} from '@/lib/fieldRules';
import { validateForm } from '@/lib/validateForm';
import {
  useBuyerDocumentLink,
  useDeleteBuyerDocument,
  useMyBuyerApplication,
  useRefreshAfterApproval,
  useStartBuyerApplication,
  useSubmitBuyerApplication,
  useUpdateBuyerApplication,
  useUploadBuyerDocument,
} from '@/features/b2b/useBusinessBuyerApplication';

/**
 * Phase 3 — "Apply for business buying", on the account the person already has.
 *
 * They stay a customer throughout: orders, addresses and cart are untouched.
 * Wholesale buying opens only when an administrator approves the application;
 * that decision, and every rule below, is the server's. The checks here are the
 * shared field rules (`lib/fieldRules.js`), run so a slip is caught early.
 */

const STATUS_TEXT = {
  DRAFT: { tone: 'neutral', label: 'Not submitted' },
  PENDING: { tone: 'brand', label: 'Under review' },
  CHANGES_REQUESTED: { tone: 'warning', label: 'Changes needed' },
  APPROVED: { tone: 'success', label: 'Approved' },
  REJECTED: { tone: 'danger', label: 'Not approved' },
  REVOKED: { tone: 'danger', label: 'Access withdrawn' },
};

const EDITABLE = ['DRAFT', 'CHANGES_REQUESTED'];

const emptyForm = {
  legalName: '',
  gstin: '',
  pan: '',
  contactPerson: '',
  line1: '',
  line2: '',
  city: '',
  state: '',
  pincode: '',
};

function formFrom(application) {
  if (!application) return emptyForm;
  return {
    legalName: application.legalName ?? '',
    gstin: application.gstin ?? '',
    pan: application.pan ?? '',
    contactPerson: application.contactPerson ?? '',
    line1: application.address?.line1 ?? '',
    line2: application.address?.line2 ?? '',
    city: application.address?.city ?? '',
    state: application.address?.state ?? '',
    pincode: application.address?.pincode ?? '',
  };
}

function checkDetails(form) {
  const gstin = checkGstin(form.gstin);
  const pan = checkPan(form.pan);
  return validateForm({
    legalName: checkBusinessName(form.legalName, { label: 'Legal business name' }),
    gstin: gstin.error ? gstin : { value: gstin.value, error: checkGstinMatchesPan(gstin.value, pan.value) },
    pan,
    contactPerson: checkPersonName(form.contactPerson, { label: 'Contact person', required: false }),
    line1: checkAddressLine(form.line1, { label: 'Address line 1' }),
    line2: checkAddressLine(form.line2, { label: 'Address line 2', required: false, min: 1 }),
    city: checkCity(form.city),
    state: checkState(form.state),
    pincode: checkPincode(form.pincode),
  });
}

function toPayload(values) {
  return {
    legalName: values.legalName,
    gstin: values.gstin,
    pan: values.pan,
    contactPerson: values.contactPerson || null,
    address: {
      line1: values.line1,
      line2: values.line2 || null,
      city: values.city,
      state: values.state,
      pincode: values.pincode,
    },
  };
}

/** Server field errors (`address.city`) onto this form's flat keys (`city`). */
function flatten(fieldErrors = {}) {
  const out = {};
  for (const [key, message] of Object.entries(fieldErrors)) {
    out[key.replace(/^address\./, '')] = message;
  }
  return out;
}

function DocumentRow({ document, labels, editable, onOpen, onRemove, busy }) {
  return (
    <li className="flex flex-col gap-1 rounded-xl border border-border-subtle p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-ink">{labels[document.type] ?? document.type}</p>
        <p className="truncate text-xs text-muted">{document.originalFilename ?? 'Uploaded file'}</p>
        {document.status === 'NEEDS_CORRECTION' && (
          <p className="mt-1 text-xs text-danger">
            Needs a new copy{document.reviewNote ? `: ${document.reviewNote}` : '.'}
          </p>
        )}
      </div>
      <div className="flex gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={() => onOpen(document.id)} disabled={busy}>
          View
        </Button>
        {editable && document.status !== 'ACCEPTED' && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onRemove(document.id)} disabled={busy}>
            Remove
          </Button>
        )}
      </div>
    </li>
  );
}

function UploadControl({ requirements, onUpload, busy }) {
  const types = [...requirements.requiredDocumentTypes, ...requirements.optionalDocumentTypes];
  const [type, setType] = useState(types[0] ?? 'PAN_CARD');
  const [masked, setMasked] = useState(false);
  const fileRef = useRef(null);
  const isAadhaar = type === 'MASKED_AADHAAR';

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-dashed border-border p-4">
      <label className="flex flex-col gap-1 text-sm font-medium text-ink">
        Document type
        <select
          className="h-11 rounded-xl border border-border bg-surface px-3 text-sm"
          value={type}
          onChange={(event) => setType(event.target.value)}
          data-testid="buyer-document-type"
        >
          {types.map((value) => (
            <option key={value} value={value}>
              {requirements.documentLabels[value] ?? value}
              {requirements.requiredDocumentTypes.includes(value) ? ' (required)' : ''}
            </option>
          ))}
        </select>
      </label>
      {isAadhaar && (
        <Checkbox
          label="This copy is MASKED — only the last 4 digits of the Aadhaar number are visible"
          checked={masked}
          onChange={(event) => setMasked(event.target.checked)}
        />
      )}
      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,image/jpeg,image/png,image/webp"
        className="text-sm"
        data-testid="buyer-document-file"
      />
      <div>
        <Button
          type="button"
          size="sm"
          isLoading={busy}
          disabled={busy || (isAadhaar && !masked)}
          onClick={() => {
            const file = fileRef.current?.files?.[0];
            if (!file) return;
            onUpload({ file, type, maskedConfirmed: isAadhaar && masked }, () => {
              if (fileRef.current) fileRef.current.value = '';
              setMasked(false);
            });
          }}
        >
          Upload
        </Button>
      </div>
      <p className="text-xs text-muted">PDF or image. Files are stored privately and seen only by our review team.</p>
    </div>
  );
}

export default function BusinessBuyer() {
  useDocumentTitle('Business buyer');
  const { hasPermission } = useAuth();
  const mine = useMyBuyerApplication();
  const start = useStartBuyerApplication();
  const update = useUpdateBuyerApplication();
  const submit = useSubmitBuyerApplication();
  const uploadDoc = useUploadBuyerDocument();
  const removeDoc = useDeleteBuyerDocument();
  const link = useBuyerDocumentLink();
  const refreshAfterApproval = useRefreshAfterApproval();

  const application = mine.data?.application ?? null;
  const documents = mine.data?.documents ?? [];
  const requirements = mine.data?.requirements;
  const status = application?.status ?? null;
  const editable = EDITABLE.includes(status);

  const [form, setForm] = useState(emptyForm);
  const [errors, setErrors] = useState({});
  const [notice, setNotice] = useState(null);
  const [problem, setProblem] = useState(null);

  // Load the saved details into the form whenever the saved application changes
  // (adjusted during render, not in an effect, so there is no extra pass).
  const formKey = `${application?.id ?? 'none'}:${application?.updatedAt ?? ''}`;
  const [loadedKey, setLoadedKey] = useState(null);
  if (loadedKey !== formKey) {
    setLoadedKey(formKey);
    setForm(formFrom(application));
  }

  // Approved on the server but this session does not hold the permission yet.
  const approvedButStale = status === 'APPROVED' && !hasPermission(PERMISSIONS.B2B_QUOTE_REQUEST);
  useEffect(() => {
    if (approvedButStale) refreshAfterApproval();
  }, [approvedButStale]); // eslint-disable-line react-hooks/exhaustive-deps

  if (mine.isPending) return <PageLoader label="Loading your application…" />;
  if (mine.isError) {
    return (
      <Container size="form">
        <Alert tone="danger" title="Could not load your application">{mine.error.message}</Alert>
      </Container>
    );
  }

  const set = (key) => (event) => setForm((prev) => ({ ...prev, [key]: event.target.value }));

  const fail = (error) => {
    setNotice(null);
    setProblem(error.message);
    if (error.fieldErrors) setErrors(flatten(error.fieldErrors));
  };

  const saveDetails = async ({ quiet = false } = {}) => {
    const { errors: found, values, ok } = checkDetails(form);
    setErrors(found);
    if (!ok) return false;
    try {
      if (application && editable) await update.mutateAsync(toPayload(values));
      else await start.mutateAsync(toPayload(values));
      if (!quiet) setNotice('Saved.');
      setProblem(null);
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  };

  const onSubmit = async () => {
    if (!(await saveDetails({ quiet: true }))) return;
    try {
      await submit.mutateAsync();
      setNotice('Submitted. We will let you know once it has been reviewed.');
      setProblem(null);
    } catch (error) {
      fail(error);
    }
  };

  const onUpload = async (payload, reset) => {
    try {
      // Upload needs an application to attach to: save the details first.
      if (!application || !editable) {
        if (!(await saveDetails({ quiet: true }))) return;
      }
      await uploadDoc.mutateAsync(payload);
      reset();
      setProblem(null);
    } catch (error) {
      fail(error);
    }
  };

  const onOpen = async (documentId) => {
    try {
      const { url } = await link.mutateAsync(documentId);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (error) {
      fail(error);
    }
  };

  const onRemove = async (documentId) => {
    try {
      await removeDoc.mutateAsync(documentId);
    } catch (error) {
      fail(error);
    }
  };

  const canStartNew = mine.data?.canStartNew;
  const closed = status === 'REJECTED' || status === 'REVOKED';
  const showForm = !application || editable || (closed && canStartNew);
  const busy = start.isPending || update.isPending || submit.isPending || uploadDoc.isPending || removeDoc.isPending;
  const missing = (requirements?.requiredDocumentTypes ?? []).filter(
    (type) => !documents.some((doc) => doc.type === type && doc.status !== 'NEEDS_CORRECTION'),
  );

  return (
    <Container size="form" className="flex flex-col gap-6">
      <div>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
          Business buyer
        </h1>
        <p className="mt-1 text-sm text-muted">
          Apply to buy at wholesale terms on this account. You stay a customer while we review it.
        </p>
      </div>

      {application && (
        <Card>
          <Card.Body className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <span className="text-sm font-semibold text-ink">Status</span>
              <Badge tone={STATUS_TEXT[status]?.tone ?? 'neutral'}>{STATUS_TEXT[status]?.label ?? status}</Badge>
            </div>
            {status === 'PENDING' && (
              <Alert tone="info" title="Your application is being reviewed">
                You can keep shopping as usual. We will notify you once a decision is made.
              </Alert>
            )}
            {status === 'APPROVED' && (
              <Alert tone="success" title="You can buy wholesale">
                <Link to="/b2b" className="font-semibold">Go to the wholesale marketplace</Link>
              </Alert>
            )}
            {status === 'CHANGES_REQUESTED' && (
              <Alert tone="warning" title="Please update your application">
                {application.decisionReason}
              </Alert>
            )}
            {closed && (
              <Alert tone="danger" title={status === 'REJECTED' ? 'Application not approved' : 'Business buyer access withdrawn'}>
                {application.decisionReason}
                {canStartNew ? ' You can submit a new application below.' : ' Please contact support for help.'}
              </Alert>
            )}
            {application.isLegacy && status === 'DRAFT' && (
              <Alert tone="info" title="Verification is now required">
                Business buyer accounts now need to be verified. Your past orders and messages are unchanged,
                and you can still pay for wholesale orders you had already placed.
              </Alert>
            )}
          </Card.Body>
        </Card>
      )}

      {notice && <Alert tone="success" title={notice} />}
      {problem && <Alert tone="danger" title="Something needs attention">{problem}</Alert>}

      {showForm && (
        <Card>
          <Card.Header title="Business details" description="As shown on your GST registration." />
          <Card.Body className="flex flex-col gap-4">
            <Input label="Legal business name" value={form.legalName} onChange={set('legalName')} error={errors.legalName} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Input label="GSTIN" value={form.gstin} onChange={set('gstin')} error={errors.gstin} maxLength={15} autoCapitalize="characters" />
              <Input label="PAN" value={form.pan} onChange={set('pan')} error={errors.pan} maxLength={10} autoCapitalize="characters" />
            </div>
            <Input label="Contact person (optional)" value={form.contactPerson} onChange={set('contactPerson')} error={errors.contactPerson} />
            <Input label="Address line 1" value={form.line1} onChange={set('line1')} error={errors.line1} />
            <Input label="Address line 2 (optional)" value={form.line2} onChange={set('line2')} error={errors.line2} />
            <div className="grid gap-4 sm:grid-cols-3">
              <Input label="City" value={form.city} onChange={set('city')} error={errors.city} />
              <Input label="State" value={form.state} onChange={set('state')} error={errors.state} />
              <Input label="PIN code" value={form.pincode} onChange={set('pincode')} error={errors.pincode} inputMode="numeric" maxLength={6} />
            </div>
          </Card.Body>
          <Card.Footer className="flex justify-end">
            <Button type="button" variant="secondary" onClick={() => saveDetails()} isLoading={start.isPending || update.isPending} disabled={busy}>
              Save details
            </Button>
          </Card.Footer>
        </Card>
      )}

      {(editable || showForm) && requirements && (
        <Card>
          <Card.Header
            title="Documents"
            description="PAN card and GST registration certificate are required. Other proofs are optional."
          />
          <Card.Body className="flex flex-col gap-4">
            {editable && documents.length > 0 && (
              <ul className="flex flex-col gap-2">
                {documents.map((document) => (
                  <DocumentRow
                    key={document.id}
                    document={document}
                    labels={requirements.documentLabels}
                    editable={editable}
                    onOpen={onOpen}
                    onRemove={onRemove}
                    busy={busy}
                  />
                ))}
              </ul>
            )}
            <UploadControl requirements={requirements} onUpload={onUpload} busy={uploadDoc.isPending} />
            {missing.length > 0 && (
              <p className="text-xs text-muted">
                Still needed: {missing.map((type) => requirements.documentLabels[type] ?? type).join(', ')}
              </p>
            )}
            {errors['documents.PAN_CARD'] || errors['documents.GST_CERTIFICATE'] ? (
              <p className="text-xs text-danger">Upload the required documents before submitting.</p>
            ) : null}
          </Card.Body>
          <Card.Footer className="flex justify-end">
            <Button type="button" size="lg" onClick={onSubmit} isLoading={submit.isPending} disabled={busy} data-testid="buyer-application-submit">
              Submit for review
            </Button>
          </Card.Footer>
        </Card>
      )}

      {!editable && !showForm && application && documents.length > 0 && requirements && (
        <Card>
          <Card.Header title="Documents submitted" />
          <Card.Body>
            <ul className="flex flex-col gap-2">
              {documents.map((document) => (
                <DocumentRow key={document.id} document={document} labels={requirements.documentLabels} editable={false} onOpen={onOpen} onRemove={onRemove} busy={busy} />
              ))}
            </ul>
          </Card.Body>
        </Card>
      )}

      <Link to="/account/profile" className="text-sm font-semibold text-muted hover:text-ink">
        Back to your account
      </Link>
    </Container>
  );
}
