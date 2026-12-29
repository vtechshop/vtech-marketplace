import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { Spinner } from '@/components/ui/Spinner';
import {
  useSellerEasySplit,
  useSubmitSellerEasySplit,
  useRefreshSellerEasySplit,
} from '@/features/settlement/useSettlement';

/**
 * ==========================================================================
 *  CASHFREE EASY SPLIT — the seller's registration, inside "Get paid"
 * ==========================================================================
 *
 * Customer payments for products are split by Cashfree and settled straight to
 * the seller's bank. Cashfree must verify the seller first, and until it does
 * the seller cannot receive those settlements. This section shows where that
 * verification stands and collects the bank account for it.
 *
 * WHAT THIS NEVER DOES
 *   - Show or keep the full account number. It is typed into the form, sent
 *     once, and cleared; everything shown afterwards is the server's masked copy.
 *   - Touch the payout destination above it (RazorpayX payouts). That is a
 *     separate record with its own form.
 *   - Appear on a deployment without Easy Split (`enabled: false`).
 *
 * Name, PAN, GSTIN and contact details come from the seller's reviewed
 * registration on the server; only the bank account is asked for here.
 */

const STATUS = Object.freeze({
  NOT_SUBMITTED: { label: 'Not submitted', tone: 'neutral' },
  PENDING: { label: 'Pending verification', tone: 'warning' },
  ACTIVE: { label: 'Verified', tone: 'success' },
  REJECTED: { label: 'Rejected', tone: 'danger' },
  FAILED: { label: 'Failed', tone: 'danger' },
});

const ACCOUNT_NUMBER = /^\d{6,20}$/;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;

const EMPTY_FORM = { accountHolderName: '', accountNumber: '', confirmAccountNumber: '', ifsc: '' };

const formatDate = (value) =>
  value ? new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : null;

/* -------------------------------------------------------------------------- *
 * The form
 * -------------------------------------------------------------------------- */

function EasySplitForm({ record, open, onClose }) {
  const [form, setForm] = useState(() => ({
    ...EMPTY_FORM,
    accountHolderName: record?.bank?.accountHolderName ?? '',
    ifsc: record?.bank?.ifsc ?? '',
  }));
  const submit = useSubmitSellerEasySplit();

  const set = (field) => (event) => setForm((current) => ({ ...current, [field]: event.target.value }));

  const mismatch = form.confirmAccountNumber.length > 0 && form.accountNumber !== form.confirmAccountNumber;
  const badNumber = form.accountNumber.length > 0 && !ACCOUNT_NUMBER.test(form.accountNumber);
  const badIfsc = form.ifsc.length > 0 && !IFSC.test(form.ifsc);
  const ready =
    form.accountHolderName.trim().length > 1 &&
    ACCOUNT_NUMBER.test(form.accountNumber) &&
    form.accountNumber === form.confirmAccountNumber &&
    IFSC.test(form.ifsc);

  // The account number never outlives the form.
  const close = () => {
    setForm((current) => ({ ...current, accountNumber: '', confirmAccountNumber: '' }));
    submit.reset();
    onClose();
  };

  const send = async () => {
    try {
      await submit.mutateAsync({
        accountHolderName: form.accountHolderName.trim(),
        accountNumber: form.accountNumber,
        confirmAccountNumber: form.confirmAccountNumber,
        ifsc: form.ifsc,
      });
      setForm((current) => ({ ...current, accountNumber: '', confirmAccountNumber: '' }));
      onClose();
    } catch {
      // Shown below from `submit.error`; the numbers are cleared so a retry is retyped.
      setForm((current) => ({ ...current, accountNumber: '', confirmAccountNumber: '' }));
    }
  };

  const fieldErrors = submit.error?.fieldErrors ?? {};

  return (
    <Modal
      open={open}
      onClose={close}
      title={record?.status === 'NOT_SUBMITTED' ? 'Register with Cashfree' : 'Resubmit to Cashfree'}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button onClick={send} disabled={!ready} isLoading={submit.isPending} data-testid="easy-split-send">
            Send for verification
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="easy-split-form">
        <p className="text-sm text-muted">
          Cashfree verifies this bank account before it settles product payments to you. Your business
          name, PAN{record?.kyc?.panMasked ? ` (${record.kyc.panMasked})` : ''}
          {record?.kyc?.gstin ? `, GSTIN ${record.kyc.gstin}` : ''} and contact details are taken from your
          seller profile.
        </p>

        <Input
          label="Account holder name"
          value={form.accountHolderName}
          onChange={set('accountHolderName')}
          hint="Exactly as it appears on the bank account."
          error={fieldErrors.accountHolderName}
        />
        <Input
          label="Account number"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={form.accountNumber}
          onChange={(event) => setForm((c) => ({ ...c, accountNumber: event.target.value.replace(/\s/g, '') }))}
          error={badNumber ? 'Enter 6 to 20 digits' : fieldErrors.accountNumber}
        />
        <Input
          label="Confirm account number"
          inputMode="numeric"
          autoComplete="off"
          value={form.confirmAccountNumber}
          onChange={(event) =>
            setForm((c) => ({ ...c, confirmAccountNumber: event.target.value.replace(/\s/g, '') }))
          }
          error={mismatch ? 'The account numbers do not match' : fieldErrors.confirmAccountNumber}
        />
        <Input
          label="IFSC"
          value={form.ifsc}
          onChange={(event) => setForm((c) => ({ ...c, ifsc: event.target.value.toUpperCase().trim() }))}
          error={badIfsc ? 'Enter a valid IFSC, for example HDFC0001234' : fieldErrors.ifsc}
        />

        <p className="text-xs text-muted">
          Your account number goes to Cashfree and is never stored by this platform. We keep only the
          last four digits so you can recognise the account.
        </p>

        {submit.isError && <Alert tone="danger">{submit.error.message}</Alert>}
      </div>
    </Modal>
  );
}

/* -------------------------------------------------------------------------- *
 * The section
 * -------------------------------------------------------------------------- */

export function EasySplitOnboarding() {
  const query = useSellerEasySplit();
  const refresh = useRefreshSellerEasySplit();
  const [formOpen, setFormOpen] = useState(false);

  if (query.isPending) {
    return (
      <div className="flex items-center gap-2 border-t border-border-subtle pt-3 text-sm text-muted">
        <Spinner size="sm" /> Checking your Cashfree registration…
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="border-t border-border-subtle pt-3">
        <Alert tone="danger" title="Your Cashfree registration could not be loaded">
          <p>{query.error.message}</p>
          <Button size="sm" variant="secondary" className="mt-2" onClick={() => query.refetch()}>
            Try again
          </Button>
        </Alert>
      </div>
    );
  }

  // No Easy Split on this deployment (it runs on Razorpay): nothing to show.
  if (!query.data?.enabled) return null;

  const record = query.data.easySplit;
  const status = STATUS[record.status] ?? STATUS.PENDING;
  const canRefresh = record.status !== 'NOT_SUBMITTED';
  const notChecked = refresh.isSuccess && refresh.data?.checked === false;

  return (
    <section className="flex flex-col gap-3 border-t border-border-subtle pt-3" data-testid="easy-split" aria-labelledby="easy-split-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="easy-split-title" className="font-medium text-ink">
          Product payment settlements (Cashfree)
        </h3>
        <Badge tone={status.tone} data-testid="easy-split-status">
          {status.label}
        </Badge>
      </div>

      <p className="text-xs text-muted">
        Customer payments for your products are split by Cashfree and settled straight to your bank.
        Cashfree must verify your bank account before you can receive these settlements.
      </p>

      {record.bank && (
        <div className="text-sm" data-testid="easy-split-bank">
          <p className="text-ink">Bank account ••••{record.bank.last4}</p>
          <p className="text-xs text-muted">
            {record.bank.accountHolderName} · {record.bank.ifsc}
          </p>
        </div>
      )}

      {record.status === 'NOT_SUBMITTED' && (
        <Alert tone="warning" title="Not registered yet">
          Register your bank account with Cashfree to receive payments for your product sales.
        </Alert>
      )}

      {record.status === 'PENDING' && (
        <Alert tone="info" title="Cashfree is verifying your details">
          This can take up to a day. You cannot receive product-payment settlements until it is verified.
        </Alert>
      )}

      {record.status === 'ACTIVE' && (
        <Alert tone="success" title="Verified by Cashfree">
          You can receive product-payment settlements
          {record.activatedAt ? ` (verified ${formatDate(record.activatedAt)})` : ''}.
        </Alert>
      )}

      {(record.status === 'REJECTED' || record.status === 'FAILED') && (
        <Alert tone="danger" title={record.status === 'REJECTED' ? 'Cashfree did not accept these details' : 'The submission did not go through'}>
          <p>{record.reason ?? 'Please check your bank details and submit again.'}</p>
          <p className="mt-1">You cannot receive product-payment settlements until this is fixed.</p>
        </Alert>
      )}

      {notChecked && (
        <p className="text-xs text-muted" role="status">
          Cashfree could not be checked right now. Please try again in a few minutes.
        </p>
      )}
      {refresh.isError && <Alert tone="danger">{refresh.error.message}</Alert>}

      <div className="flex flex-wrap gap-2">
        {record.canSubmit && (
          <Button size="sm" onClick={() => setFormOpen(true)} data-testid="easy-split-submit">
            {record.status === 'NOT_SUBMITTED' ? 'Register with Cashfree' : 'Resubmit details'}
          </Button>
        )}
        {canRefresh && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => refresh.mutate()}
            isLoading={refresh.isPending}
            data-testid="easy-split-refresh"
          >
            Refresh status
          </Button>
        )}
      </div>

      {record.lastCheckedAt && (
        <p className="text-xs text-muted">Last checked {formatDate(record.lastCheckedAt)}</p>
      )}

      {formOpen && <EasySplitForm record={record} open={formOpen} onClose={() => setFormOpen(false)} />}
    </section>
  );
}

export default EasySplitOnboarding;
