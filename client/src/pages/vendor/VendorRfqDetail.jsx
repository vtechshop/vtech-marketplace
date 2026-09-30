import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import {
  useVendorRfq,
  useRequestClarification,
  useRejectRfq,
  useCreateQuotation,
  useSubmitQuotation,
  useReviseQuotation,
  useWithdrawQuotation,
  useAcceptCounter,
  useDeclineQuotation,
} from '@/features/b2b/useB2B';
import { RfqThreadLayout, NextStepPanel } from '@/features/b2b/rfq/RfqThreadLayout';
import { QuotationCard } from '@/features/b2b/rfq/QuotationTerms';
import { QuestionDialog, QuoteComposerDialog, ReasonDialog } from '@/features/b2b/rfq/RfqDialogs';
import { formatMoney } from '@/lib/money';
import { Modal } from '@/components/ui/Modal';

const LIVE = ['SUBMITTED', 'VIEWED', 'NEGOTIATING', 'REVISED'];
const ENDED = ['WITHDRAWN', 'EXPIRED', 'REJECTED'];

/**
 * One request, supplier side — read it, quote it, and negotiate it on one page.
 *
 * The same layout as the buyer's, from the supplier's side: the request, every
 * move in the negotiation, the terms on the table, and the move that is theirs
 * to make. What that move is depends on where the request stands:
 *
 *   New or under review   Send quotation · Ask for clarification · Reject request
 *   Counter-offer in      Accept · Counter offer · Reject
 *   Quote with the buyer  Revise (unless final) · Decline to continue
 *   Draft not sent        Send to buyer · Discard draft
 *
 * Accepting a counter-offer makes the buyer's terms the supplier's final offer;
 * the buyer then accepts it, which is what creates the order — against the
 * buyer's delivery address, which only the buyer can choose. The page says so.
 */
export function VendorRfqDetail() {
  const { rfqId } = useParams();
  const { data, isPending, isError, error } = useVendorRfq(rfqId);

  const ask = useRequestClarification();
  const rejectRequest = useRejectRfq();
  const create = useCreateQuotation();
  const submit = useSubmitQuotation();
  const revise = useReviseQuotation();
  const withdraw = useWithdrawQuotation();
  const acceptCounter = useAcceptCounter();
  const decline = useDeclineQuotation();

  const [dialog, setDialog] = useState(null);
  const close = () => setDialog(null);

  useDocumentTitle(data?.rfq ? `RFQ ${data.rfq.rfqNumber}` : 'Request');

  if (isPending) return <PageLoader label="Loading the request…" />;

  if (isError) {
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404 ? 'Request not found' : 'Could not load this request'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404 ? 'This request does not exist, or it was not sent to you.' : error.message}
        </p>
        <Link to="/vendor/b2b/rfqs">
          <Button variant="secondary">Back to quotation requests</Button>
        </Link>
      </Container>
    );
  }

  const { rfq, thread, conversationId } = data;
  const primary = thread.quotations.find((entry) => entry.quotation.id === thread.primaryQuotationId) ?? null;
  const quotation = primary?.quotation ?? null;
  const versions = primary?.versions ?? [];
  const current = versions.at(-1) ?? null;
  const lastOwn = [...versions].reverse().find((version) => version.authorType === 'SELLER') ?? null;

  const open = !rfq.isTerminal;
  const live = Boolean(quotation && LIVE.includes(quotation.status));
  const draft = quotation?.status === 'DRAFT';
  const counterIn = live && current?.authorType === 'BUYER';
  const withBuyer = live && current?.authorType === 'SELLER';
  const canQuote = open && (!quotation || ENDED.includes(quotation.status));
  const lapsed = thread.progress.key === 'QUOTE_LAPSED' && live;

  /** The request's own lines, as a first quotation starts from them — no price assumed. */
  const requestSeed = {
    lines: rfq.lines.map((line) => ({
      id: line.id,
      productId: line.productId,
      name: line.name,
      unit: line.moqUnit,
      quantity: line.quantity,
      unitPrice: null,
      targetUnitPrice: line.targetUnitPrice,
    })),
    terms: {},
    totals: {},
  };
  /** A counter or revision starts from what is on the table, with the supplier's own last terms. */
  const tableSeed = current && {
    ...current,
    terms: { ...(lastOwn?.terms ?? {}), ...Object.fromEntries(Object.entries(current.terms ?? {}).filter(([, value]) => value != null && value !== 0)) },
    totals: lastOwn?.totals ?? current.totals,
  };

  let actions = null;
  let mobileBar = null;

  if (counterIn) {
    actions = (
      <>
        <Button fullWidth size="lg" onClick={() => setDialog('accept-counter')}>
          Accept counter-offer
        </Button>
        {!quotation.isFinal && (
          <Button fullWidth variant="secondary" onClick={() => setDialog('counter')}>
            Counter offer
          </Button>
        )}
        <Button fullWidth variant="ghost" className="text-danger! hover:bg-danger/5" onClick={() => setDialog('decline')}>
          Reject
        </Button>
      </>
    );
    mobileBar = (
      <>
        {!quotation.isFinal && (
          <Button variant="secondary" onClick={() => setDialog('counter')}>
            Counter offer
          </Button>
        )}
        <Button onClick={() => setDialog('accept-counter')}>Accept</Button>
      </>
    );
  } else if (withBuyer) {
    actions = (
      <>
        {lapsed ? (
          <Button fullWidth size="lg" onClick={() => setDialog('revise')}>
            Send updated terms
          </Button>
        ) : (
          <p className="text-sm text-ink-soft">
            {thread.progress.key === 'COUNTER_ACCEPTED'
              ? 'You agreed to the buyer’s price. The order is created when the buyer confirms it.'
              : 'Your quotation is with the buyer. You will be notified when they respond.'}
          </p>
        )}
        {!quotation.isFinal && !lapsed && (
          <Button fullWidth variant="secondary" onClick={() => setDialog('revise')}>
            Revise quotation
          </Button>
        )}
        <Button fullWidth variant="ghost" className="text-danger! hover:bg-danger/5" onClick={() => setDialog('decline')}>
          Decline to continue
        </Button>
      </>
    );
  } else if (draft) {
    actions = (
      <>
        <Button fullWidth size="lg" isLoading={submit.isPending} onClick={() => submit.mutate({ quotationId: quotation.id })}>
          Send to buyer
        </Button>
        <Button fullWidth variant="ghost" onClick={() => setDialog('discard')}>
          Discard draft
        </Button>
      </>
    );
    mobileBar = (
      <Button isLoading={submit.isPending} onClick={() => submit.mutate({ quotationId: quotation.id })}>
        Send to buyer
      </Button>
    );
  }

  const requestActions = canQuote && (
    <>
      <Button fullWidth size="lg" onClick={() => setDialog('create')}>
        Send quotation
      </Button>
      <Button fullWidth variant="secondary" onClick={() => setDialog('ask')}>
        Ask for clarification
      </Button>
      <Button fullWidth variant="ghost" className="text-danger! hover:bg-danger/5" onClick={() => setDialog('reject-request')}>
        Reject request
      </Button>
    </>
  );
  if (canQuote) {
    mobileBar = (
      <>
        <Button variant="secondary" onClick={() => setDialog('ask')}>
          Ask a question
        </Button>
        <Button onClick={() => setDialog('create')}>Send quotation</Button>
      </>
    );
  }

  const panel =
    current && (live || draft || rfq.isTerminal) ? (
      <QuotationCard
        audience="SELLER"
        version={current}
        rfq={rfq}
        publishedTerms={thread.publishedTerms}
        counterparty={thread.counterparty}
        eyebrow={draft ? 'Draft — not sent' : live ? 'Current quotation' : 'Last quotation'}
      >
        {actions ??
          (thread.order ? (
            <Link to={`/vendor/b2b/orders/${thread.order.id}`}>
              <Button fullWidth>View order {thread.order.orderNumber}</Button>
            </Link>
          ) : (
            <p className="text-sm text-ink-soft">{thread.progress.message}</p>
          ))}
      </QuotationCard>
    ) : (
      <NextStepPanel
        title={
          rfq.isTerminal
            ? 'This request is closed'
            : thread.progress.key === 'QUESTION_SENT'
              ? 'Waiting for the buyer’s answer'
              : 'Respond to this request'
        }
        actions={requestActions}
      >
        <p>
          {rfq.isTerminal
            ? thread.progress.message
            : 'Send a quotation with your price and terms, ask the buyer a question if you cannot price it yet, or reject the request.'}
        </p>
        {rfq.lines[0]?.targetUnitPrice != null && open && (
          <p>
            Buyer’s target: <strong className="tabular-nums text-ink">{formatMoney(rfq.lines[0].targetUnitPrice)}</strong> per unit
          </p>
        )}
      </NextStepPanel>
    );

  const failure = [submit, withdraw].find((mutation) => mutation.isError)?.error;

  return (
    <>
      <RfqThreadLayout
        audience="SELLER"
        rfq={rfq}
        thread={thread}
        conversationId={conversationId}
        breadcrumb={[
          { to: '/vendor', label: 'Seller hub' },
          { to: '/vendor/b2b/rfqs', label: 'Quotation requests' },
          { label: rfq.rfqNumber },
        ]}
        panel={panel}
        mobileBar={mobileBar}
        notice={failure && dialog === null ? <Alert tone="danger">{failure.message}</Alert> : null}
      />

      <QuoteComposerDialog
        open={dialog === 'create'}
        onClose={close}
        mode="create"
        seed={requestSeed}
        isPending={create.isPending}
        error={create.error}
        onSubmit={async (payload) => {
          const { final: _final, ...body } = payload;
          await create.mutateAsync({ rfqId: rfq.id, ...body, submit: true });
          close();
        }}
      />

      <QuoteComposerDialog
        open={dialog === 'counter' || dialog === 'revise'}
        onClose={close}
        mode={dialog === 'counter' ? 'counter' : 'revise'}
        seed={tableSeed}
        answering={current}
        isPending={revise.isPending}
        error={revise.error}
        onSubmit={async (payload) => {
          await revise.mutateAsync({ quotationId: quotation.id, ...payload });
          close();
        }}
      />

      <QuestionDialog
        open={dialog === 'ask'}
        onClose={close}
        isPending={ask.isPending}
        error={ask.error}
        onSubmit={async (question) => {
          await ask.mutateAsync({ rfqId: rfq.id, question });
          close();
        }}
      />

      <ReasonDialog
        open={dialog === 'reject-request'}
        onClose={close}
        title="Reject this request?"
        description="The buyer will be told you will not be quoting. This cannot be undone."
        confirmLabel="Reject request"
        isPending={rejectRequest.isPending}
        error={rejectRequest.error}
        onConfirm={async (reason) => {
          await rejectRequest.mutateAsync({ rfqId: rfq.id, reason });
          close();
        }}
      />

      <ReasonDialog
        open={dialog === 'decline'}
        onClose={close}
        title={counterIn ? 'Reject the counter-offer?' : 'Decline to continue?'}
        description="This ends the negotiation: your quotation is withdrawn and the request is closed. The buyer is notified."
        confirmLabel={counterIn ? 'Reject and close' : 'Decline and close'}
        isPending={decline.isPending}
        error={decline.error}
        onConfirm={async (reason) => {
          await decline.mutateAsync({ quotationId: quotation.id, reason });
          close();
        }}
      />

      <ReasonDialog
        open={dialog === 'discard'}
        onClose={close}
        title="Discard this draft?"
        description="The draft is withdrawn without ever being sent. You can send a new quotation afterwards."
        confirmLabel="Discard draft"
        isPending={withdraw.isPending}
        error={withdraw.error}
        onConfirm={async (reason) => {
          await withdraw.mutateAsync({ quotationId: quotation.id, reason });
          close();
        }}
      />

      <AcceptCounterDialog
        open={dialog === 'accept-counter'}
        onClose={close}
        version={current}
        isPending={acceptCounter.isPending}
        error={acceptCounter.error}
        onConfirm={async () => {
          await acceptCounter.mutateAsync({ quotationId: quotation.id });
          close();
        }}
      />
    </>
  );
}

/** Agreeing to the buyer's price — and what that does, and does not, do. */
function AcceptCounterDialog({ open, onClose, version, onConfirm, isPending, error }) {
  if (!version) return null;
  const single = version.lines.length === 1;
  return (
    <Modal open={open} onClose={isPending ? undefined : onClose} title="Accept the counter-offer?" size="sm">
      <div className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error.message}</Alert>}
        <p className="text-sm text-ink-soft">
          {single ? (
            <>
              You agree to <strong className="tabular-nums text-ink">{formatMoney(version.lines[0].unitPrice)}</strong> per unit for{' '}
              <strong className="tabular-nums text-ink">{version.lines[0].quantity}</strong> units
            </>
          ) : (
            <>You agree to the buyer’s prices on all {version.lines.length} products</>
          )}
          , <strong className="tabular-nums text-ink">{formatMoney(version.totals.grandTotal)}</strong> in total.
        </p>
        <p className="text-sm text-ink-soft">
          It is sent as your final offer. The buyer then confirms it with their delivery address, which creates the order.
        </p>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button onClick={onConfirm} isLoading={isPending} disabled={isPending}>
            Accept counter-offer
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export default VendorRfqDetail;
