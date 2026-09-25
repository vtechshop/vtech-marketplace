import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Modal, ConfirmDialog } from '@/components/ui/Modal';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney, toMinor } from '@/lib/money';
import {
  useVendorRfq,
  useVendorQuotation,
  useRequestClarification,
  useRejectRfq,
  useCreateQuotation,
  useSubmitQuotation,
  useReviseQuotation,
  useWithdrawQuotation,
} from '@/features/b2b/useB2B';
import { rfqTone, rfqLabel, quoteTone, quoteLabel, authorLabel } from '@/features/b2b/status';
import { ConversationPanel } from '@/features/b2b/ConversationPanel';

/**
 * One request, supplier side: read it, ask a question, quote it, negotiate it.
 *
 * WHY QUOTING LIVES HERE RATHER THAN ON ITS OWN PAGE
 * --------------------------------------------------
 * A quotation is an answer to a specific request, and pricing it well means
 * reading the requirements and the buyer's target while typing. Splitting them
 * across two screens would make the supplier flip back and forth at exactly the
 * moment they are committing to a price.
 *
 * PRICES ARE ENTERED IN RUPEES AND CONVERTED ONCE
 * -----------------------------------------------
 * `toMinor` at the form boundary. Nothing between the input and the API sees a
 * decimal, and no total is computed here — the server returns them.
 */
export function VendorRfqDetail() {
  const { rfqId } = useParams();
  const { data, isPending, isError, error } = useVendorRfq(rfqId);

  const requestClarification = useRequestClarification();
  const rejectRfq = useRejectRfq();

  const [question, setQuestion] = useState('');
  const [showQuote, setShowQuote] = useState(false);
  const [confirmReject, setConfirmReject] = useState(false);

  useDocumentTitle(data?.rfq ? `Request ${data.rfq.rfqNumber}` : 'Request');

  if (isPending) return <PageLoader label="Loading the request…" />;

  if (isError) {
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404 ? 'Request not found' : 'Could not load this request'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404
            ? 'This request does not exist, or it was not sent to you.'
            : error.message}
        </p>
        <Link to="/vendor/b2b/rfqs">
          <Button variant="secondary">Back to your inbox</Button>
        </Link>
      </Container>
    );
  }

  const { rfq, quotations, conversationId } = data;
  const liveQuotation = quotations.find((quotation) => !quotation.isTerminal) ?? null;

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/vendor/b2b/rfqs" className="hover:underline">
          Quotation requests
        </Link>{' '}
        / {rfq.rfqNumber}
      </nav>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">{rfq.rfqNumber}</h1>
            <Badge tone={rfqTone(rfq.status)}>{rfqLabel(rfq.status)}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted">
            Received {new Date(rfq.createdAt).toLocaleString()}
          </p>
        </div>

        {!rfq.isTerminal && (
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setConfirmReject(true)}>
              Decline
            </Button>
            {!liveQuotation && <Button onClick={() => setShowQuote(true)}>Send a quotation</Button>}
          </div>
        )}
      </header>

      {(requestClarification.isError || rejectRfq.isError) && (
        <Alert tone="danger">{(requestClarification.error ?? rejectRfq.error).message}</Alert>
      )}

      {rfq.isTerminal && (
        <Alert tone="info">
          This request is closed ({rfqLabel(rfq.status).toLowerCase()}). You can no longer respond.
        </Alert>
      )}

      <Card>
        <Card.Header title="What the buyer needs" />
        <Card.Body>
          <ul className="flex flex-col gap-3">
            {rfq.lines.map((line) => (
              <li key={line.id} className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-ink">{line.name}</p>
                  <p className="text-xs text-muted">{line.sku}</p>
                  {line.notes && <p className="mt-1 text-sm text-muted">{line.notes}</p>}
                </div>
                <div className="text-right text-sm">
                  <p className="tabular-nums text-ink">{line.quantity} units</p>
                  {line.targetUnitPrice != null && (
                    <p className="text-xs text-muted">
                      buyer’s target {formatMoney(line.targetUnitPrice)}/unit
                    </p>
                  )}
                  {line.moqAtRequest != null && line.quantity < line.moqAtRequest && (
                    <p className="text-xs text-warning">below your MOQ of {line.moqAtRequest}</p>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {rfq.requirements && (
            <div className="mt-4 border-t border-border-subtle pt-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Requirements</h3>
              <p className="mt-1 whitespace-pre-line text-sm text-ink">{rfq.requirements}</p>
            </div>
          )}

          {(rfq.delivery.city || rfq.delivery.pincode) && (
            <div className="mt-4 border-t border-border-subtle pt-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Deliver to</h3>
              <p className="mt-1 text-sm text-ink">
                {[rfq.delivery.city, rfq.delivery.state, rfq.delivery.pincode]
                  .filter(Boolean)
                  .join(', ')}
              </p>
            </div>
          )}
        </Card.Body>
      </Card>

      {!rfq.isTerminal && (
        <Card>
          <Card.Header
            title="Ask a question"
            description="Use this when you cannot price the request as it stands."
          />
          <Card.Body>
            <form
              className="flex items-end gap-2"
              onSubmit={async (event) => {
                event.preventDefault();
                await requestClarification.mutateAsync({ rfqId: rfq.id, question: question.trim() });
                setQuestion('');
              }}
            >
              <Input
                label="Your question"
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                containerClassName="flex-1"
                required
              />
              <Button
                type="submit"
                isLoading={requestClarification.isPending}
                disabled={!question.trim() || requestClarification.isPending}
              >
                Ask
              </Button>
            </form>
          </Card.Body>
        </Card>
      )}

      {rfq.clarifications.length > 0 && (
        <Card>
          <Card.Header title="Questions and answers" />
          <Card.Body className="flex flex-col gap-3">
            {rfq.clarifications.map((entry) => (
              <div key={entry.id} className="rounded-xl border border-border-subtle p-4">
                <p className="text-sm text-ink">{entry.question}</p>
                {entry.answer ? (
                  <p className="mt-2 rounded-lg bg-surface-muted p-3 text-sm text-ink">
                    {entry.answer}
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-muted">Waiting for the buyer to answer.</p>
                )}
              </div>
            ))}
          </Card.Body>
        </Card>
      )}

      {quotations.map((quotation) => (
        <QuotationPanel key={quotation.id} quotationId={quotation.id} rfq={rfq} />
      ))}

      {conversationId && <ConversationPanel scope="vendor" conversationId={conversationId} />}

      <QuotationDialog
        open={showQuote}
        onClose={() => setShowQuote(false)}
        rfq={rfq}
      />

      <ConfirmDialog
        open={confirmReject}
        onCancel={() => setConfirmReject(false)}
        onConfirm={async () => {
          await rejectRfq.mutateAsync({ rfqId: rfq.id });
          setConfirmReject(false);
        }}
        title="Decline this request?"
        description="The buyer will be told you cannot quote. This cannot be undone."
        confirmLabel="Decline request"
        isLoading={rejectRfq.isPending}
      />
    </Container>
  );
}

/** One quotation on this request, with its history and the actions still open. */
function QuotationPanel({ quotationId, rfq }) {
  const { data, isPending } = useVendorQuotation(quotationId);
  const submitQuotation = useSubmitQuotation();
  const withdrawQuotation = useWithdrawQuotation();
  const [showRevise, setShowRevise] = useState(false);

  if (isPending || !data) return null;

  const { quotation, versions } = data;
  const current = versions[versions.length - 1] ?? null;
  const buyerIsWaiting = current?.authorType === 'BUYER';

  return (
    <Card>
      <Card.Header
        title={quotation.quotationNumber}
        description={`v${quotation.versionCount} · ${quoteLabel(quotation.status)}`}
      />
      <Card.Body className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={quoteTone(quotation.status)}>{quoteLabel(quotation.status)}</Badge>
          {quotation.isFinal && <Badge tone="warning">Final offer sent</Badge>}
          {quotation.orderId && <Badge tone="success">Converted to an order</Badge>}
        </div>

        {buyerIsWaiting && !quotation.isTerminal && (
          <Alert tone="warning">
            The buyer has countered. Their price is the latest word — revise to respond, or issue a
            final offer.
          </Alert>
        )}

        {current && (
          <ol className="flex flex-col gap-2">
            {versions.map((version) => (
              <li
                key={version.id}
                className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border-subtle pb-2 last:border-0"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">
                    v{version.version} · {authorLabel(version.authorType === 'SELLER' ? 'BUYER' : 'SELLER', version.kind)
                      .replace('You', 'Buyer')
                      .replace('Supplier', 'You')}
                  </p>
                  <p className="text-xs text-muted">
                    {new Date(version.createdAt).toLocaleString()}
                  </p>
                  {version.message && <p className="mt-1 text-sm text-muted">“{version.message}”</p>}
                </div>
                <span className="tabular-nums text-sm font-semibold text-ink">
                  {formatMoney(version.totals.grandTotal)}
                </span>
              </li>
            ))}
          </ol>
        )}
      </Card.Body>

      {!quotation.isTerminal && (
        <Card.Footer className="flex flex-wrap justify-end gap-2">
          {quotation.status === 'DRAFT' ? (
            <Button
              onClick={() => submitQuotation.mutate({ quotationId })}
              isLoading={submitQuotation.isPending}
            >
              Send to the buyer
            </Button>
          ) : (
            <>
              <Button
                variant="secondary"
                onClick={() => withdrawQuotation.mutate({ quotationId })}
                isLoading={withdrawQuotation.isPending}
              >
                Withdraw
              </Button>
              {!quotation.isFinal && (
                <Button variant="secondary" onClick={() => setShowRevise(true)}>
                  Revise
                </Button>
              )}
            </>
          )}
        </Card.Footer>
      )}

      <QuotationDialog
        open={showRevise}
        onClose={() => setShowRevise(false)}
        rfq={rfq}
        quotationId={quotationId}
        current={current}
      />
    </Card>
  );
}

/**
 * Compose or revise a quotation.
 *
 * One dialog for both, because they collect exactly the same thing — a set of
 * prices and terms. `quotationId` decides which endpoint it posts to.
 */
function QuotationDialog({ open, onClose, rfq, quotationId, current }) {
  const createQuotation = useCreateQuotation();
  const reviseQuotation = useReviseQuotation();
  const isRevision = Boolean(quotationId);
  const mutation = isRevision ? reviseQuotation : createQuotation;

  const seedLines = current?.lines ?? rfq.lines;

  const [prices, setPrices] = useState({});
  const [terms, setTerms] = useState({ deliveryDays: '', paymentTerms: '', deliveryTerms: '' });
  const [message, setMessage] = useState('');
  const [final, setFinal] = useState(false);

  const priceFor = (line) =>
    prices[line.id] ?? (line.unitPrice != null ? (line.unitPrice / 100).toFixed(2) : '');

  const submit = async (event) => {
    event.preventDefault();

    const lines = seedLines.map((line) => ({
      productId: line.productId,
      quantity: line.quantity,
      unitPrice: toMinor(priceFor(line)),
    }));

    if (lines.some((line) => line.unitPrice === null || line.unitPrice <= 0)) return;

    const payload = {
      lines,
      terms: {
        ...(terms.deliveryDays && { deliveryDays: Number(terms.deliveryDays) }),
        ...(terms.paymentTerms.trim() && { paymentTerms: terms.paymentTerms.trim() }),
        ...(terms.deliveryTerms.trim() && { deliveryTerms: terms.deliveryTerms.trim() }),
      },
      ...(message.trim() && { message: message.trim() }),
    };

    if (isRevision) {
      await reviseQuotation.mutateAsync({ quotationId, ...payload, final });
    } else {
      await createQuotation.mutateAsync({ rfqId: rfq.id, ...payload, submit: true });
    }

    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isRevision ? 'Revise your quotation' : 'Send a quotation'}
      size="lg"
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        {mutation.isError && <Alert tone="danger">{mutation.error.message}</Alert>}

        <p className="text-sm text-muted">
          Enter your price per unit in rupees. Totals and tax are calculated by the server from your
          listing’s tax rate.
        </p>

        {seedLines.map((line) => (
          <div key={line.id} className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-ink">{line.name}</p>
              <p className="text-xs text-muted">
                {line.quantity} units
                {line.targetUnitPrice != null &&
                  ` · buyer’s target ${formatMoney(line.targetUnitPrice)}`}
              </p>
            </div>
            <Input
              label="Price per unit"
              inputMode="decimal"
              value={priceFor(line)}
              onChange={(event) => setPrices({ ...prices, [line.id]: event.target.value })}
              containerClassName="w-40"
              required
            />
          </div>
        ))}

        <div className="grid gap-3 border-t border-border-subtle pt-3 sm:grid-cols-3">
          <Input
            label="Lead time (days)"
            inputMode="numeric"
            value={terms.deliveryDays}
            onChange={(event) => setTerms({ ...terms, deliveryDays: event.target.value })}
          />
          <Input
            label="Payment terms"
            value={terms.paymentTerms}
            onChange={(event) => setTerms({ ...terms, paymentTerms: event.target.value })}
            placeholder="e.g. 30 days net"
          />
          <Input
            label="Delivery terms"
            value={terms.deliveryTerms}
            onChange={(event) => setTerms({ ...terms, deliveryTerms: event.target.value })}
            placeholder="e.g. FOB Chennai"
          />
        </div>

        <Input
          label="Message to the buyer"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
        />

        {isRevision && (
          <label className="flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={final}
              onChange={(event) => setFinal(event.target.checked)}
              className="mt-0.5 size-[1.125rem] shrink-0 cursor-pointer accent-brand-600"
            />
            <span>
              This is my final offer.
              <span className="block text-xs text-muted">
                Neither side can counter afterwards. The buyer can only accept or decline.
              </span>
            </span>
          </label>
        )}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" isLoading={mutation.isPending} disabled={mutation.isPending}>
            {isRevision ? (final ? 'Send final offer' : 'Send revision') : 'Send quotation'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default VendorRfqDetail;
