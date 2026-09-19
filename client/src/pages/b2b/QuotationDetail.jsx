import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney, toMinor } from '@/lib/money';
import { useAddresses } from '@/features/address/useAddresses';
import {
  useQuotation,
  useAcceptQuotation,
  useRejectQuotation,
  useCounterQuotation,
} from '@/features/b2b/useB2B';
import { quoteTone, quoteLabel, authorLabel } from '@/features/b2b/status';
import { ConversationPanel } from '@/features/b2b/ConversationPanel';

/**
 * One quotation, buyer side, with its full negotiation history.
 *
 * WHY THE HISTORY IS ON THIS PAGE
 * -------------------------------
 * A buyer deciding whether to accept needs to see what was offered before —
 * their own counter, the supplier's first price, how far the terms moved. The
 * server returns the whole chain with the quotation for exactly that reason;
 * a screen that fetched it separately would sometimes render without it, at the
 * moment it matters most.
 *
 * WHAT "ACCEPT" DOES
 * ------------------
 * It creates an order, reserves the stock and closes the RFQ, atomically. The
 * dialog says so, because a button labelled "Accept" that silently commits
 * spend is the kind of thing people click twice.
 */
export function QuotationDetail() {
  const { quotationId } = useParams();
  const navigate = useNavigate();

  const { data, isPending, isError, error } = useQuotation(quotationId);
  const accept = useAcceptQuotation();
  const reject = useRejectQuotation();

  const [showAccept, setShowAccept] = useState(false);
  const [showCounter, setShowCounter] = useState(false);
  const [accepted, setAccepted] = useState(null);

  useDocumentTitle(data?.quotation ? `Quotation ${data.quotation.quotationNumber}` : 'Quotation');

  if (isPending) return <PageLoader label="Loading the quotation…" />;

  if (isError) {
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404 ? 'Quotation not found' : 'Could not load this quotation'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404
            ? 'This quotation does not exist, or it is not yours.'
            : error.message}
        </p>
        <Link to="/b2b">
          <Button variant="secondary">Back to procurement</Button>
        </Link>
      </Container>
    );
  }

  const { quotation, versions, conversationId } = data;
  const current = versions[versions.length - 1] ?? null;
  const mineIsLatest = current?.authorType === 'BUYER';
  const canAct = !quotation.isTerminal;

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/b2b" className="hover:underline">
          Procurement
        </Link>{' '}
        /{' '}
        <Link to={`/b2b/rfqs/${quotation.rfqId}`} className="hover:underline">
          Request
        </Link>{' '}
        / {quotation.quotationNumber}
      </nav>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">{quotation.quotationNumber}</h1>
            <Badge tone={quoteTone(quotation.status)}>{quoteLabel(quotation.status)}</Badge>
            {quotation.isFinal && <Badge tone="warning">Final offer</Badge>}
          </div>
          {quotation.validUntil && (
            <p className="mt-1 text-sm text-muted">
              Valid until {new Date(quotation.validUntil).toLocaleDateString()}
            </p>
          )}
        </div>

        {quotation.orderId && (
          <Link to={`/orders/${quotation.orderId}`}>
            <Button>View the order</Button>
          </Link>
        )}
      </header>

      {accepted && (
        <Alert tone="success" title={accepted.alreadyAccepted ? 'Already accepted' : 'Quotation accepted'}>
          <p>
            {accepted.alreadyAccepted
              ? 'This quotation had already been accepted. Here is the order it became.'
              : 'An order has been created and the stock reserved for you.'}
          </p>
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            onClick={() => navigate(`/orders/${accepted.orderId}/pay`)}
          >
            Continue to payment
          </Button>
        </Alert>
      )}

      {(accept.isError || reject.isError) && (
        <Alert tone="danger">{(accept.error ?? reject.error).message}</Alert>
      )}

      {quotation.isTerminal && !accepted && (
        <Alert tone="info">
          This quotation is {quoteLabel(quotation.status).toLowerCase()} and can no longer be
          changed.
        </Alert>
      )}

      {quotation.isFinal && canAct && (
        <Alert tone="warning" title="This is the supplier’s final offer">
          <p>You can accept it or decline it, but no further counter-offers are possible.</p>
        </Alert>
      )}

      {mineIsLatest && canAct && (
        <Alert tone="info">
          Your counter-offer is the latest word. Wait for the supplier to respond before accepting.
        </Alert>
      )}

      {current && (
        <Card>
          <Card.Header title="Current terms" description={authorLabel(current.authorType, current.kind)} />
          <Card.Body>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead>
                  <tr className="border-b border-border-subtle bg-surface-muted text-left text-xs font-semibold uppercase tracking-[0.08em] text-muted">
                    <th className="py-2">Item</th>
                    <th className="py-2 text-right">Qty</th>
                    <th className="py-2 text-right">Unit price</th>
                    <th className="py-2 text-right">Line total</th>
                  </tr>
                </thead>
                <tbody>
                  {current.lines.map((line) => (
                    <tr key={line.id} className="border-b border-border-subtle last:border-0">
                      <td className="py-2">
                        <span className="block text-ink">{line.name}</span>
                        <span className="text-xs text-muted">{line.sku}</span>
                      </td>
                      <td className="py-2 text-right tabular-nums">{line.quantity}</td>
                      <td className="py-2 text-right tabular-nums">{formatMoney(line.unitPrice)}</td>
                      <td className="py-2 text-right tabular-nums">{formatMoney(line.lineTotal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <dl className="mt-4 flex flex-col gap-1 border-t border-border-subtle pt-3 text-sm">
              <Row label="Subtotal" value={formatMoney(current.totals.subtotal)} />
              <Row label="Tax" value={formatMoney(current.totals.taxTotal)} />
              {current.totals.deliveryTotal > 0 && (
                <Row label="Delivery" value={formatMoney(current.totals.deliveryTotal)} />
              )}
              {current.totals.discountTotal > 0 && (
                <Row label="Discount" value={`− ${formatMoney(current.totals.discountTotal)}`} />
              )}
              <div className="mt-1 flex items-baseline justify-between border-t border-border-subtle pt-2">
                <span className="font-medium text-ink">Total</span>
                <span className="font-display text-xl font-semibold tabular-nums text-ink">
                  {formatMoney(current.totals.grandTotal)}
                </span>
              </div>
            </dl>

            <Terms terms={current.terms} />
          </Card.Body>

          {canAct && (
            <Card.Footer className="flex flex-wrap justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => reject.mutate({ quotationId: quotation.id })}
                isLoading={reject.isPending}
                disabled={reject.isPending || accept.isPending}
              >
                Decline
              </Button>
              {!quotation.isFinal && (
                <Button variant="secondary" onClick={() => setShowCounter(true)}>
                  Counter-offer
                </Button>
              )}
              <Button
                onClick={() => setShowAccept(true)}
                disabled={mineIsLatest || accept.isPending}
              >
                Accept and order
              </Button>
            </Card.Footer>
          )}
        </Card>
      )}

      <Card>
        <Card.Header
          title="Negotiation history"
          description="Every offer is kept. Nothing here can be edited or removed."
        />
        <Card.Body>
          <ol className="flex flex-col gap-3">
            {versions.map((version) => (
              <li
                key={version.id}
                className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border-subtle pb-2 last:border-0"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">
                    v{version.version} · {authorLabel(version.authorType, version.kind)}
                  </p>
                  <p className="text-xs text-muted">
                    {new Date(version.createdAt).toLocaleString()}
                  </p>
                  {version.message && (
                    <p className="mt-1 text-sm text-muted">“{version.message}”</p>
                  )}
                </div>
                <span className="tabular-nums text-sm font-semibold text-ink">
                  {formatMoney(version.totals.grandTotal)}
                </span>
              </li>
            ))}
          </ol>
        </Card.Body>
      </Card>

      {conversationId && <ConversationPanel scope="customer" conversationId={conversationId} />}

      <AcceptDialog
        open={showAccept}
        onClose={() => setShowAccept(false)}
        quotation={quotation}
        total={current?.totals.grandTotal}
        onAccept={async (shippingAddressId) => {
          const result = await accept.mutateAsync({ quotationId: quotation.id, shippingAddressId });
          setShowAccept(false);
          setAccepted(result);
        }}
        isLoading={accept.isPending}
      />

      <CounterDialog
        open={showCounter}
        onClose={() => setShowCounter(false)}
        quotationId={quotation.id}
        current={current}
      />
    </Container>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="tabular-nums text-ink">{value}</span>
    </div>
  );
}

function Terms({ terms }) {
  const entries = [
    ['Delivery', terms.deliveryTerms],
    ['Lead time', terms.deliveryDays != null ? `${terms.deliveryDays} days` : null],
    ['Payment', terms.paymentTerms],
    ['Packaging', terms.packaging],
    ['Warranty', terms.warranty],
    ['Notes', terms.notes],
  ].filter(([, value]) => value);

  if (entries.length === 0) return null;

  return (
    <dl className="mt-4 grid gap-2 border-t border-border-subtle pt-3 text-sm sm:grid-cols-2">
      {entries.map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
          <dd className="mt-0.5 text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Acceptance needs a delivery address, and says plainly what it will do.
 *
 * The confirm button is disabled while the request is in flight — the plain
 * double-click guard. Behind it the server is idempotent anyway, and reports
 * `alreadyAccepted` rather than erroring, so a repeat resolves to one order.
 */
function AcceptDialog({ open, onClose, quotation, total, onAccept, isLoading }) {
  const { data: addresses, isPending } = useAddresses();
  const [addressId, setAddressId] = useState('');

  const list = addresses?.addresses ?? [];
  const selected = addressId || list.find((address) => address.isDefault)?.id || list[0]?.id || '';

  return (
    <Modal
      open={open}
      onClose={isLoading ? undefined : onClose}
      title="Accept this quotation?"
      description={`Quotation ${quotation.quotationNumber}`}
      size="md"
    >
      <div className="flex flex-col gap-4">
        <Alert tone="info">
          <p className="text-sm">
            Accepting creates an order for{' '}
            <strong className="tabular-nums">{total != null ? formatMoney(total) : '—'}</strong>,
            reserves the stock, and closes the request. The agreed prices are fixed at that point
            and cannot change afterwards.
          </p>
        </Alert>

        {isPending ? (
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

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={isLoading}>
            Cancel
          </Button>
          <Button
            onClick={() => onAccept(selected)}
            isLoading={isLoading}
            disabled={isLoading || !selected}
          >
            Accept and create the order
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Counter-offer.
 *
 * Pre-filled from the supplier's current terms, because a counter is almost
 * always "the same order at a different price" — starting from an empty form
 * would make the buyer retype what they already agree with.
 */
function CounterDialog({ open, onClose, quotationId, current }) {
  const counter = useCounterQuotation();
  const [prices, setPrices] = useState({});
  const [message, setMessage] = useState('');

  if (!current) return null;

  const priceFor = (line) =>
    prices[line.id] ?? (line.unitPrice / 100).toFixed(2);

  const submit = async (event) => {
    event.preventDefault();

    const lines = current.lines.map((line) => ({
      productId: line.productId,
      quantity: line.quantity,
      unitPrice: toMinor(priceFor(line)),
    }));

    if (lines.some((line) => line.unitPrice === null || line.unitPrice <= 0)) return;

    await counter.mutateAsync({
      quotationId,
      lines,
      ...(message.trim() && { message: message.trim() }),
    });
    setMessage('');
    onClose();
  };

  return (
    <Modal open={open} onClose={onClose} title="Make a counter-offer" size="lg">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {counter.isError && <Alert tone="danger">{counter.error.message}</Alert>}

        <p className="text-sm text-muted">
          Propose your own unit prices. The supplier can accept, revise again, or issue a final
          offer.
        </p>

        {current.lines.map((line) => (
          <div key={line.id} className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-ink">{line.name}</p>
              <p className="text-xs text-muted">
                {line.quantity} units · supplier asked {formatMoney(line.unitPrice)}/unit
              </p>
            </div>
            <Input
              label="Your price per unit"
              inputMode="decimal"
              value={priceFor(line)}
              onChange={(event) => setPrices({ ...prices, [line.id]: event.target.value })}
              containerClassName="w-40"
              required
            />
          </div>
        ))}

        <Input
          label="Message"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          hint="Optional. Explain your position — it usually helps."
        />

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" isLoading={counter.isPending} disabled={counter.isPending}>
            Send counter-offer
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default QuotationDetail;
