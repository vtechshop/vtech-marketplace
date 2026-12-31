import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Input, Select } from '@/components/ui/Input';
import { Spinner } from '@/components/ui/Spinner';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import {
  FEE_STATE_LABEL,
  FEE_STATE_TONE,
  feeDate,
  useAdminFeePayments,
  useAdminFeeRevenue,
  useAdminFeeSeller,
  useAdminFeeSellers,
  useAdminFeeSettings,
  useExtendFee,
  useRefundFee,
  useSetFirstDue,
  useUpdateFeeSettings,
  useWaiveFee,
} from '@/features/vendor/usePlatformFee';

/**
 * Admin: the annual vendor platform fee.
 *
 * Settings, every approved seller's fee state, waive / extend / first due date,
 * payment history with refunds, and fee revenue. Every change is checked and
 * audited by the server; this page only collects the decision. Turning the fee
 * on or off is the `vendorPlatformFee` switch on the Feature controls page.
 */

const STATE_OPTIONS = [
  { value: '', label: 'All states' },
  ...Object.entries(FEE_STATE_LABEL)
    .filter(([key]) => key !== 'NOT_REQUIRED')
    .map(([value, label]) => ({ value, label })),
];

const toDateInput = (iso) => (iso ? new Date(iso).toISOString().slice(0, 10) : '');

function SettingsCard() {
  const settings = useAdminFeeSettings();
  const value = settings.data?.settings;
  if (!value) return <Spinner size="sm" />;
  return <SettingsForm value={value} />;
}

/** Mounted once the settings are loaded, so the form starts from them. */
function SettingsForm({ value }) {
  const update = useUpdateFeeSettings();
  const [form, setForm] = useState(() => ({
    amountRupees: String(value.annualAmount / 100),
    renewalWindowDays: String(value.renewalWindowDays),
    graceDays: String(value.graceDays),
    newSellerWindowDays: String(value.newSellerWindowDays),
    firstDueAt: toDateInput(value.firstDueAt),
  }));
  const set = (key) => (event) => setForm((previous) => ({ ...previous, [key]: event.target.value }));

  const save = (event) => {
    event.preventDefault();
    const rupees = Number(form.amountRupees);
    update.mutate({
      annualAmount: Math.round(rupees * 100),
      renewalWindowDays: Number(form.renewalWindowDays),
      graceDays: Number(form.graceDays),
      newSellerWindowDays: Number(form.newSellerWindowDays),
      firstDueAt: form.firstDueAt || null,
    });
  };

  return (
    <Card className="p-6" data-testid="fee-settings">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Settings</h2>
        <Badge tone={value.enabled ? 'success' : 'neutral'} data-testid="fee-switch">
          {value.enabled ? 'Collecting (switch on)' : 'Not collecting (switch off)'}
        </Badge>
      </div>
      <p className="mt-1 text-sm text-muted">
        Turn collection on or off on <Link to="/admin/features" className="underline">Feature controls</Link>.
        Each period is {value.periodMonths} months. Sellers who never paid are not paused until a first
        due date is set.
      </p>
      <form onSubmit={save} className="mt-4 grid gap-4 sm:grid-cols-2">
        <Input label="Annual fee (₹)" type="number" min="1" step="1" value={form.amountRupees} onChange={set('amountRupees')} />
        <Input label="Renewal window (days)" type="number" min="1" max="120" value={form.renewalWindowDays} onChange={set('renewalWindowDays')} />
        <Input label="Grace period (days)" type="number" min="0" max="60" value={form.graceDays} onChange={set('graceDays')} />
        <Input
          label="New seller first-payment window (days)"
          type="number"
          min="0"
          max="120"
          value={form.newSellerWindowDays}
          onChange={set('newSellerWindowDays')}
        />
        <Input
          label="First due date (sellers who never paid)"
          type="date"
          value={form.firstDueAt}
          onChange={set('firstDueAt')}
          hint="Leave empty for no date: nobody who never paid is paused."
        />
        <div className="flex items-end">
          <Button type="submit" isLoading={update.isPending}>
            Save settings
          </Button>
        </div>
      </form>
      {update.isError && <Alert tone="danger" className="mt-3">{update.error?.message}</Alert>}
      {update.isSuccess && <Alert tone="success" className="mt-3">Settings saved.</Alert>}
    </Card>
  );
}

function RevenueCard() {
  const revenue = useAdminFeeRevenue();
  const value = revenue.data?.revenue;
  return (
    <Card className="p-6" data-testid="fee-revenue">
      <h2 className="text-base font-semibold">Fee revenue</h2>
      {!value ? (
        <Spinner size="sm" />
      ) : (
        <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div><dt className="text-muted">Collected</dt><dd className="font-semibold">{formatMoney(value.collected)}</dd></div>
          <div><dt className="text-muted">Refunded</dt><dd className="font-semibold">{formatMoney(value.refunded)}</dd></div>
          <div><dt className="text-muted">Net</dt><dd className="font-semibold" data-testid="fee-revenue-net">{formatMoney(value.net)}</dd></div>
          <div><dt className="text-muted">Payments</dt><dd className="font-semibold">{value.payments}</dd></div>
        </dl>
      )}
      <p className="mt-2 text-xs text-muted">Gross of the payment gateway&rsquo;s charges. Not seller earnings.</p>
    </Card>
  );
}

function SellerDetail({ sellerId, onClose }) {
  const detail = useAdminFeeSeller(sellerId);
  const waive = useWaiveFee();
  const extend = useExtendFee();
  const firstDue = useSetFirstDue();
  const [days, setDays] = useState('30');
  const [waiveUntil, setWaiveUntil] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [reason, setReason] = useState('');

  if (detail.isLoading) return <Spinner size="sm" />;
  if (!detail.data) return null;
  const { seller, fee, history } = detail.data;
  const error = waive.error ?? extend.error ?? firstDue.error;
  const withReason = reason.trim().length >= 3 ? { reason: reason.trim() } : {};

  return (
    <Card className="p-6" data-testid="fee-seller-detail">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">{seller.businessName}</h2>
        <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
      </div>
      <p className="mt-1 text-sm">
        <Badge tone={FEE_STATE_TONE[fee.state]}>{FEE_STATE_LABEL[fee.state]}</Badge>{' '}
        Paid through {feeDate(fee.paidThrough)} · Due {feeDate(fee.dueAt)} · Grace ends {feeDate(fee.graceEndsAt)}
      </p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Input label="Reason (recorded in the audit log)" value={reason} onChange={(event) => setReason(event.target.value)} />
        <div />
        <div className="flex items-end gap-2">
          <Input label="Extend by (days)" type="number" min="1" max="400" value={days} onChange={(event) => setDays(event.target.value)} />
          <Button size="sm" isLoading={extend.isPending} onClick={() => extend.mutate({ sellerId, days: Number(days), ...withReason })}>
            Extend
          </Button>
        </div>
        <div className="flex items-end gap-2">
          <Input label="Waive until" type="date" value={waiveUntil} onChange={(event) => setWaiveUntil(event.target.value)} />
          <Button size="sm" disabled={!waiveUntil} isLoading={waive.isPending} onClick={() => waive.mutate({ sellerId, until: waiveUntil, ...withReason })}>
            Waive
          </Button>
          {fee.waivedUntil && (
            <Button size="sm" variant="secondary" onClick={() => waive.mutate({ sellerId, until: null, ...withReason })}>
              Clear waiver
            </Button>
          )}
        </div>
        <div className="flex items-end gap-2">
          <Input label="Seller's own first due date" type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
          <Button size="sm" isLoading={firstDue.isPending} onClick={() => firstDue.mutate({ sellerId, firstDueAt: dueDate || null, ...withReason })}>
            {dueDate ? 'Set' : 'Clear'}
          </Button>
        </div>
      </div>
      {error && <Alert tone="danger" className="mt-3">{error.message}</Alert>}
      <h3 className="mt-5 text-sm font-semibold">History</h3>
      {history.length === 0 ? (
        <p className="text-sm text-muted">Nothing yet.</p>
      ) : (
        <ul className="mt-1 text-sm">
          {history.map((entry, index) => (
            <li key={`${entry.at}-${index}`}>
              {feeDate(entry.at)} — {entry.kind}
              {entry.to ? ` → ${feeDate(entry.to)}` : ''}
              {entry.note ? ` (${entry.note})` : ''}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function SellersCard({ onSelect }) {
  const [state, setState] = useState('');
  const [search, setSearch] = useState('');
  const params = { page: 1, limit: 50, ...(state ? { state } : {}), ...(search ? { search } : {}) };
  const sellers = useAdminFeeSellers(params);
  return (
    <Card className="p-6" data-testid="fee-sellers">
      <h2 className="text-base font-semibold">Sellers</h2>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Select label="State" value={state} options={STATE_OPTIONS} onChange={(event) => setState(event.target.value)} />
        <Input label="Search by business name" value={search} onChange={(event) => setSearch(event.target.value)} />
      </div>
      {sellers.isLoading ? (
        <Spinner size="sm" />
      ) : (
        <table className="mt-3 w-full text-left text-sm">
          <thead className="text-muted">
            <tr><th className="py-1 font-medium">Seller</th><th className="py-1 font-medium">State</th><th className="py-1 font-medium">Paid through</th><th className="py-1 font-medium">Due</th><th /></tr>
          </thead>
          <tbody>
            {(sellers.data?.items ?? []).map((row) => (
              <tr key={row.sellerId} className="border-t border-border-subtle" data-fee-seller={row.sellerId}>
                <td className="py-1.5">{row.businessName}</td>
                <td className="py-1.5"><Badge tone={FEE_STATE_TONE[row.fee.state]}>{FEE_STATE_LABEL[row.fee.state]}</Badge></td>
                <td className="py-1.5">{feeDate(row.fee.paidThrough)}</td>
                <td className="py-1.5">{feeDate(row.fee.dueAt)}</td>
                <td className="py-1.5 text-right"><Button size="sm" variant="secondary" onClick={() => onSelect(row.sellerId)}>Manage</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function PaymentsCard() {
  const payments = useAdminFeePayments({ page: 1, limit: 50 });
  const refund = useRefundFee();
  const startRefund = (payment) => {
    const reason = window.prompt(`Refund ${formatMoney(payment.amount)} to ${payment.sellerName ?? 'this seller'}? Reason:`);
    if (!reason || reason.trim().length < 3) return;
    refund.mutate({ paymentId: payment.id, reason: reason.trim() });
  };
  return (
    <Card className="p-6" data-testid="fee-payments">
      <h2 className="text-base font-semibold">Payment history</h2>
      {refund.isError && <Alert tone="danger" className="mt-2">{refund.error?.message}</Alert>}
      {payments.isLoading ? (
        <Spinner size="sm" />
      ) : (
        <table className="mt-3 w-full text-left text-sm">
          <thead className="text-muted">
            <tr><th className="py-1 font-medium">Date</th><th className="py-1 font-medium">Seller</th><th className="py-1 font-medium">Amount</th><th className="py-1 font-medium">Status</th><th className="py-1 font-medium">Period</th><th /></tr>
          </thead>
          <tbody>
            {(payments.data?.items ?? []).map((payment) => (
              <tr key={payment.id} className="border-t border-border-subtle">
                <td className="py-1.5">{feeDate(payment.paidAt ?? payment.createdAt)}</td>
                <td className="py-1.5">{payment.sellerName ?? '—'}</td>
                <td className="py-1.5">{formatMoney(payment.amount)}</td>
                <td className="py-1.5">{payment.status}{payment.duplicateCapture ? ' (duplicate)' : ''}</td>
                <td className="py-1.5">{payment.periodFrom ? `${feeDate(payment.periodFrom)} – ${feeDate(payment.periodTo)}` : '—'}</td>
                <td className="py-1.5 text-right">
                  {payment.status === 'PAID' && (
                    <Button size="sm" variant="danger" isLoading={refund.isPending} onClick={() => startRefund(payment)}>Refund</Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

export function AdminPlatformFee() {
  useDocumentTitle('Annual platform fee');
  const [selected, setSelected] = useState(null);
  return (
    <Container className="flex flex-col gap-6 py-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Annual platform fee</h1>
        <p className="mt-1 text-sm text-muted">
          Vendors pay this to VTECH. It is never split, never part of seller earnings or payouts, and
          separate from the 0% product commission and from advertising.
        </p>
      </header>
      <RevenueCard />
      <SettingsCard />
      {selected && <SellerDetail sellerId={selected} onClose={() => setSelected(null)} />}
      <SellersCard onSelect={setSelected} />
      <PaymentsCard />
    </Container>
  );
}

export default AdminPlatformFee;
