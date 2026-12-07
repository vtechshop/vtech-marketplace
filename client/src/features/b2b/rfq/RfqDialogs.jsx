import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Checkbox } from '@/components/ui/Checkbox';
import { formatMoney, toMinor } from '@/lib/money';
import { cn } from '@/lib/cn';
import { useAddresses } from '@/features/address/useAddresses';
import { totalQuantity, unitWord } from './rfqDisplay';
import { ContactDetailsNotice, ContactDetailsErrors } from '@/features/b2b/ContactDetailsNotice';

/**
 * The dialogs of the procurement conversation.
 *
 * Every one of them is the shared `Modal` — a bottom sheet on a phone, a
 * centred dialog from `sm` — so focus, Escape, the backdrop and the page's
 * scroll behave the same in all of them.
 *
 * VALIDATION IS HERE AND ON THE SERVER. These check what they can before a
 * request is sent — a whole number of units, a price above zero — so the
 * person is told at the field. The server checks all of it again and is the
 * authority: nothing here decides whether a counter-offer is allowed.
 *
 * NO MONEY IS COMPUTED. A price is converted once, rupees to paise, at the
 * boundary; totals come back from the server.
 */

/** A multi-line text box that looks and behaves like `Input`. */
export function TextArea({ label, hint, value, onChange, rows = 3, maxLength = 2000, required, ...props }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold text-ink">
        {label}
        {required && <span className="ml-0.5 text-danger">*</span>}
      </label>
      <textarea
        id={id}
        rows={rows}
        value={value}
        maxLength={maxLength}
        required={required}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
        className="w-full resize-y rounded-xl border border-border-strong bg-surface px-3.5 py-2.5 text-sm text-ink placeholder:text-muted/80 transition-[border-color,box-shadow] hover:border-ink/30 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
        {...props}
      />
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Whole units, one or more. */
const parseQuantity = (text) => (/^[1-9]\d{0,6}$/.test(String(text).trim()) ? Number(String(text).trim()) : null);
/** Rupees to paise; null when it is not a price above zero. */
const parsePrice = (text) => {
  const minor = toMinor(text);
  return minor != null && minor > 0 ? minor : null;
};
const rupees = (minor) => (minor != null ? (minor / 100).toFixed(2) : '');

/** "₹92.00 / piece · 100 pieces · ₹10,856.00 total" — the terms a dialog is answering. */
function CurrentTerms({ version, title = 'Current offer' }) {
  const first = version.lines[0];
  const quantity = totalQuantity(version.lines);
  return (
    <div className="rounded-xl border border-border-subtle bg-surface-muted px-4 py-3">
      <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">{title}</p>
      {version.lines.length === 1 ? (
        <p className="mt-0.5 text-base font-bold tabular-nums text-ink">
          {formatMoney(first.unitPrice)}
          <span className="text-sm font-medium text-muted"> / {unitWord(first.unit, 1)}</span>
        </p>
      ) : (
        <p className="mt-0.5 text-sm text-ink">{version.lines.length} products</p>
      )}
      <p className="text-sm tabular-nums text-ink-soft">
        Quantity: {quantity} {unitWord(first.unit, quantity)} · Total: {formatMoney(version.totals.grandTotal)}
      </p>
    </div>
  );
}

/**
 * THE COUNTER-OFFER — one focused sheet.
 *
 * The current terms sit above the form, so the buyer never has to remember
 * them. Each line takes a quantity and a unit price, pre-filled from what is on
 * the table: a counter is usually "the same order at a different price", and
 * retyping what they already agree with is how mistakes get in.
 */
export function CounterOfferDialog({ open, onClose, current, onSubmit, isPending, error }) {
  const [values, setValues] = useState({});
  const [message, setMessage] = useState('');
  const [touched, setTouched] = useState(false);

  if (!current) return null;

  const valueOf = (line, key) =>
    values[line.id]?.[key] ?? (key === 'quantity' ? String(line.quantity) : rupees(line.unitPrice));
  const set = (line, key, value) => setValues((all) => ({ ...all, [line.id]: { ...all[line.id], [key]: value } }));

  const lines = current.lines.map((line) => ({
    line,
    quantity: parseQuantity(valueOf(line, 'quantity')),
    unitPrice: parsePrice(valueOf(line, 'unitPrice')),
  }));
  const valid = lines.every((entry) => entry.quantity != null && entry.unitPrice != null);

  const submit = async (event) => {
    event.preventDefault();
    setTouched(true);
    if (!valid) return;
    await onSubmit({
      lines: lines.map(({ line, quantity, unitPrice }) => ({
        productId: line.productId,
        ...(line.rfqLine && { rfqLine: line.rfqLine }),
        quantity,
        unitPrice,
      })),
      ...(message.trim() && { message: message.trim() }),
    });
    setValues({});
    setMessage('');
    setTouched(false);
  };

  return (
    <Modal open={open} onClose={isPending ? undefined : onClose} title="Counter offer" size="md">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error && (
          <Alert tone="danger">
            {error.message}
            <ContactDetailsErrors error={error} />
          </Alert>
        )}

        <CurrentTerms version={current} title="Current" />

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">New offer</legend>
          {lines.map(({ line, quantity, unitPrice }) => (
            <div key={line.id} className="flex flex-col gap-2">
              {current.lines.length > 1 && <p className="text-sm font-medium text-ink">{line.name}</p>}
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Quantity"
                  inputMode="numeric"
                  value={valueOf(line, 'quantity')}
                  onChange={(event) => set(line, 'quantity', event.target.value)}
                  error={touched && quantity == null ? 'Enter a whole number of units.' : undefined}
                  hint={unitWord(line.unit, 2)}
                />
                <Input
                  label="Proposed unit price (₹)"
                  inputMode="decimal"
                  value={valueOf(line, 'unitPrice')}
                  onChange={(event) => set(line, 'unitPrice', event.target.value)}
                  error={touched && unitPrice == null ? 'Enter a price above zero.' : undefined}
                  hint={`Now ${formatMoney(line.unitPrice)}`}
                />
              </div>
            </div>
          ))}
        </fieldset>

        <ContactDetailsNotice />
        <TextArea
          label="Message"
          value={message}
          onChange={setMessage}
          placeholder="Can you offer a better price for this quantity?"
          hint="Optional. Explaining your offer usually helps."
        />

        <p className="text-xs text-muted">
          The supplier can accept your offer, counter it, or decline. Tax and totals are worked out by the
          marketplace from the product’s tax rate.
        </p>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button type="submit" isLoading={isPending} disabled={isPending}>
            Send counter offer
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Accepting creates an order, so it needs a delivery address and says plainly
 * what it will do. The server is idempotent behind the button anyway, and
 * reports `alreadyAccepted` rather than erroring.
 */
export function AcceptQuoteDialog({ open, onClose, version, onAccept, isPending, error }) {
  const { data: addresses, isPending: loadingAddresses } = useAddresses();
  const [addressId, setAddressId] = useState('');

  const list = addresses?.addresses ?? [];
  const selected = addressId || list.find((address) => address.isDefault)?.id || list[0]?.id || '';

  return (
    <Modal open={open} onClose={isPending ? undefined : onClose} title="Accept this quote?" size="md">
      <div className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error.message}</Alert>}
        {version && <CurrentTerms version={version} title="You are accepting" />}
        <p className="text-sm text-ink-soft">
          Accepting creates your order at these terms, reserves the stock and closes the request. The agreed
          prices are fixed from then on.
        </p>

        {loadingAddresses ? (
          <p className="text-sm text-muted">Loading your addresses…</p>
        ) : list.length === 0 ? (
          <Alert tone="warning">
            <p>You need a delivery address before you can order.</p>
            <Link to="/account/addresses">
              <Button variant="secondary" size="sm" className="mt-2">
                Add an address
              </Button>
            </Link>
          </Alert>
        ) : (
          <Select
            label="Deliver to"
            value={selected}
            onChange={(event) => setAddressId(event.target.value)}
            options={list.map((address) => ({
              value: address.id,
              label: `${address.recipientName} — ${address.singleLine}`,
            }))}
          />
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button onClick={() => onAccept(selected)} isLoading={isPending} disabled={isPending || !selected}>
            Accept and create order
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** Reject, decline, withdraw: a confirmation with an optional reason for the other side. */
export function ReasonDialog({
  open,
  onClose,
  title,
  description,
  confirmLabel,
  reasonLabel = 'Reason (optional)',
  onConfirm,
  isPending,
  error,
  /** The buyer's reason reaches the supplier before any order: warn about contact details. */
  contactWarning = false,
}) {
  const [reason, setReason] = useState('');

  return (
    <Modal open={open} onClose={isPending ? undefined : onClose} title={title} size="sm">
      <form
        className="flex flex-col gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          await onConfirm(reason.trim() || undefined);
          setReason('');
        }}
      >
        {error && (
          <Alert tone="danger">
            {error.message}
            <ContactDetailsErrors error={error} />
          </Alert>
        )}
        {description && <p className="text-sm text-ink-soft">{description}</p>}
        {contactWarning && <ContactDetailsNotice />}
        <TextArea label={reasonLabel} value={reason} onChange={setReason} rows={2} maxLength={500} />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" isLoading={isPending} disabled={isPending}>
            {confirmLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** One question to the buyer. */
export function QuestionDialog({ open, onClose, onSubmit, isPending, error }) {
  const [question, setQuestion] = useState('');
  return (
    <Modal open={open} onClose={isPending ? undefined : onClose} title="Ask for clarification" size="md">
      <form
        className="flex flex-col gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!question.trim()) return;
          await onSubmit(question.trim());
          setQuestion('');
        }}
      >
        {error && <Alert tone="danger">{error.message}</Alert>}
        <TextArea
          label="Your question"
          value={question}
          onChange={setQuestion}
          required
          placeholder="For example: which certification do you need?"
          hint="Use this when you cannot price the request as it stands. The buyer is notified."
        />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button type="submit" isLoading={isPending} disabled={isPending || !question.trim()}>
            Send question
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * The supplier's quotation: a first quote, a revision, or a counter to the
 * buyer's counter-offer. One form for all three, because they collect the same
 * thing — prices, quantities and terms.
 *
 * `seed` is what it starts from: the request's own lines for a first quote, the
 * current version (the buyer's counter, or their own last terms) otherwise.
 */
export function QuoteComposerDialog({ open, onClose, mode, seed, answering, onSubmit, isPending, error }) {
  const [values, setValues] = useState({});
  const [terms, setTerms] = useState(null);
  const [message, setMessage] = useState('');
  const [final, setFinal] = useState(false);
  const [touched, setTouched] = useState(false);

  if (!seed) return null;

  const seedTerms = seed.terms ?? {};
  const formTerms = terms ?? {
    deliveryDays: seedTerms.deliveryDays != null ? String(seedTerms.deliveryDays) : '',
    validUntil: seedTerms.validUntil ? new Date(seedTerms.validUntil).toISOString().slice(0, 10) : '',
    paymentTerms: seedTerms.paymentTerms ?? '',
    deliveryTerms: seedTerms.deliveryTerms ?? '',
    shipping: seed.totals?.deliveryTotal ? rupees(seed.totals.deliveryTotal) : '',
  };
  const setTerm = (key, value) => setTerms({ ...formTerms, [key]: value });

  const valueOf = (line, key) =>
    values[line.id]?.[key] ??
    (key === 'quantity' ? String(line.quantity) : line.unitPrice != null ? rupees(line.unitPrice) : '');
  const set = (line, key, value) => setValues((all) => ({ ...all, [line.id]: { ...all[line.id], [key]: value } }));

  const lines = seed.lines.map((line) => ({
    line,
    quantity: parseQuantity(valueOf(line, 'quantity')),
    unitPrice: parsePrice(valueOf(line, 'unitPrice')),
  }));
  // Empty is "not stated"; otherwise a whole number of days, zero included.
  const leadText = formTerms.deliveryDays.trim();
  const leadTime = leadText === '' ? undefined : /^\d{1,4}$/.test(leadText) ? Number(leadText) : null;
  const shipping = formTerms.shipping.trim() === '' ? 0 : toMinor(formTerms.shipping);
  const valid =
    lines.every((entry) => entry.quantity != null && entry.unitPrice != null) &&
    leadTime !== null &&
    shipping != null &&
    shipping >= 0;

  const submit = async (event) => {
    event.preventDefault();
    setTouched(true);
    if (!valid) return;
    await onSubmit({
      lines: lines.map(({ line, quantity, unitPrice }) => ({
        productId: line.productId,
        // A first quote answers the request's lines; a revision keeps the link it had.
        ...(mode === 'create' ? { rfqLine: line.id } : line.rfqLine ? { rfqLine: line.rfqLine } : {}),
        quantity,
        unitPrice,
      })),
      terms: {
        ...(leadTime !== undefined && { deliveryDays: leadTime }),
        ...(formTerms.validUntil && { validUntil: new Date(`${formTerms.validUntil}T23:59:59`).toISOString() }),
        ...(formTerms.paymentTerms.trim() && { paymentTerms: formTerms.paymentTerms.trim() }),
        ...(formTerms.deliveryTerms.trim() && { deliveryTerms: formTerms.deliveryTerms.trim() }),
      },
      deliveryTotal: shipping,
      ...(message.trim() && { message: message.trim() }),
      ...(mode !== 'create' && { final }),
    });
    setValues({});
    setTerms(null);
    setMessage('');
    setFinal(false);
    setTouched(false);
  };

  const title = mode === 'create' ? 'Send quotation' : mode === 'counter' ? 'Counter offer' : 'Revise quotation';
  const today = new Date().toISOString().slice(0, 10);

  return (
    <Modal open={open} onClose={isPending ? undefined : onClose} title={title} size="lg">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error.message}</Alert>}

        {answering && <CurrentTerms version={answering} title={mode === 'counter' ? 'Buyer proposed' : 'Current'} />}

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">
            {mode === 'create' ? 'Your prices' : 'Your new offer'}
          </legend>
          {lines.map(({ line, quantity, unitPrice }) => (
            <div key={line.id} className="flex flex-col gap-2">
              <p className="text-sm font-medium text-ink">
                {line.name}
                {line.targetUnitPrice != null && (
                  <span className="font-normal text-muted"> · buyer’s target {formatMoney(line.targetUnitPrice)}</span>
                )}
              </p>
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Quantity"
                  inputMode="numeric"
                  value={valueOf(line, 'quantity')}
                  onChange={(event) => set(line, 'quantity', event.target.value)}
                  error={touched && quantity == null ? 'Enter a whole number of units.' : undefined}
                />
                <Input
                  label="Unit price (₹)"
                  inputMode="decimal"
                  value={valueOf(line, 'unitPrice')}
                  onChange={(event) => set(line, 'unitPrice', event.target.value)}
                  error={touched && unitPrice == null ? 'Enter a price above zero.' : undefined}
                />
              </div>
            </div>
          ))}
        </fieldset>

        <fieldset className="grid gap-3 border-t border-border-subtle pt-3 sm:grid-cols-2">
          <legend className="sr-only">Terms</legend>
          <Input
            label="Lead time (days)"
            inputMode="numeric"
            value={formTerms.deliveryDays}
            onChange={(event) => setTerm('deliveryDays', event.target.value)}
            error={touched && leadTime === null ? 'Enter a whole number of days.' : undefined}
          />
          <Input
            label="Valid until"
            type="date"
            min={today}
            value={formTerms.validUntil}
            onChange={(event) => setTerm('validUntil', event.target.value)}
          />
          <Input
            label="Shipping charge (₹)"
            inputMode="decimal"
            value={formTerms.shipping}
            onChange={(event) => setTerm('shipping', event.target.value)}
            hint="Leave empty if shipping is included."
            error={touched && (shipping == null || shipping < 0) ? 'Enter an amount, or leave it empty.' : undefined}
          />
          <Input
            label="Payment terms"
            value={formTerms.paymentTerms}
            onChange={(event) => setTerm('paymentTerms', event.target.value)}
            placeholder="e.g. 30 days net"
          />
          <Input
            label="Delivery terms"
            value={formTerms.deliveryTerms}
            onChange={(event) => setTerm('deliveryTerms', event.target.value)}
            placeholder="e.g. FOB Chennai"
            containerClassName="sm:col-span-2"
          />
        </fieldset>

        <TextArea label="Message to the buyer" value={message} onChange={setMessage} rows={2} />

        {mode !== 'create' && (
          <Checkbox
            label="This is my final offer"
            description="The buyer can accept or reject it, but not counter again."
            checked={final}
            onChange={(event) => setFinal(event.target.checked)}
          />
        )}

        <p className={cn('text-xs text-muted')}>
          Tax is added from your listing’s tax rate, and totals are worked out by the marketplace.
        </p>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button type="submit" isLoading={isPending} disabled={isPending}>
            {mode === 'create' ? 'Send quotation' : final ? 'Send final offer' : mode === 'counter' ? 'Send counter offer' : 'Send revised quote'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
