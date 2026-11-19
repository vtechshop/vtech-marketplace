import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import {
  useRfq,
  useSubmitRfq,
  useWithdrawRfq,
  useAnswerClarification,
  useAcceptQuotation,
  useRejectQuotation,
  useCounterQuotation,
} from '@/features/b2b/useB2B';
import { RfqThreadLayout, NextStepPanel } from '@/features/b2b/rfq/RfqThreadLayout';
import { QuotationCard } from '@/features/b2b/rfq/QuotationTerms';
import { AcceptQuoteDialog, CounterOfferDialog, ReasonDialog, TextArea } from '@/features/b2b/rfq/RfqDialogs';
import { requestTitle } from '@/features/b2b/rfq/rfqDisplay';
import { ContactDetailsNotice, ContactDetailsErrors } from '@/features/b2b/ContactDetailsNotice';

const LIVE = ['SUBMITTED', 'VIEWED', 'NEGOTIATING', 'REVISED'];

/**
 * One request for quotation, buyer side — the whole negotiation on one page.
 *
 * The request, every quotation and counter-offer, the supplier's questions and
 * the thread, in the order they happened, with the current terms and the
 * buyer's next move beside them. There is no separate quotation page to find:
 * `/b2b/quotations/:id` now leads here.
 *
 * WHAT THE BUTTONS MAY DO is decided by the server; this page only offers what
 * the current state allows, and shows the server's refusal if it says no.
 *
 *   Accept quote   the supplier's terms are on the table and still valid.
 *                  Creates the order — the dialog says so, and asks where to
 *                  deliver.
 *   Counter offer  the supplier's terms are on the table and are not final.
 *   Reject         any live quotation.
 */
export function RfqDetail() {
  const { rfqId } = useParams();
  const { data, isPending, isError, error } = useRfq(rfqId);

  const accept = useAcceptQuotation();
  const reject = useRejectQuotation();
  const counter = useCounterQuotation();
  const withdraw = useWithdrawRfq();
  const send = useSubmitRfq();

  const [dialog, setDialog] = useState(null);
  const [accepted, setAccepted] = useState(null);

  useDocumentTitle(data?.rfq ? `RFQ ${data.rfq.rfqNumber}` : 'Request');

  if (isPending) return <PageLoader label="Loading your request…" />;

  if (isError) {
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404 ? 'Request not found' : 'Could not load this request'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404 ? 'This request does not exist, or it is not yours.' : error.message}
        </p>
        <Link to="/b2b?tab=rfqs">
          <Button variant="secondary">Back to your requests</Button>
        </Link>
      </Container>
    );
  }

  const { rfq, thread, conversationId } = data;
  const primary = thread.quotations.find((entry) => entry.quotation.id === thread.primaryQuotationId) ?? null;
  const quotation = primary?.quotation ?? null;
  const current = primary?.versions.at(-1) ?? null;

  const live = Boolean(quotation && LIVE.includes(quotation.status));
  const supplierMove = current?.authorType === 'SELLER';
  const lapsed = thread.progress.key === 'QUOTE_LAPSED';
  const canAccept = live && supplierMove && !lapsed;
  const canCounter = live && supplierMove && !quotation.isFinal;
  const canReject = live;
  const canWithdraw = !rfq.isTerminal && !live;
  const isDraft = rfq.status === 'DRAFT';

  const close = () => setDialog(null);

  const actions = (
    <>
      {canAccept && (
        <Button fullWidth size="lg" onClick={() => setDialog('accept')}>
          Accept quote
        </Button>
      )}
      {canCounter && (
        <Button fullWidth variant="secondary" onClick={() => setDialog('counter')}>
          Counter offer
        </Button>
      )}
      {canReject && (
        <Button fullWidth variant="ghost" className="text-danger! hover:bg-danger/5" onClick={() => setDialog('reject')}>
          Reject
        </Button>
      )}
      {live && !supplierMove && (
        <p className="text-sm text-ink-soft">
          Your counter-offer is with the supplier. You can accept once they reply.
        </p>
      )}
      {quotation?.isFinal && live && supplierMove && (
        <p className="text-xs text-muted">This is the supplier’s final offer — it can be accepted or rejected, not countered.</p>
      )}
      {lapsed && live && (
        <p className="text-xs text-muted">This quote’s validity has passed, so it can no longer be accepted.</p>
      )}
    </>
  );

  const panel = current ? (
    <QuotationCard
      audience="BUYER"
      version={current}
      rfq={rfq}
      publishedTerms={thread.publishedTerms}
      counterparty={thread.counterparty}
      eyebrow={live ? 'Current quotation' : 'Last quotation'}
    >
      {live ? actions : <OutcomeLinks thread={thread} />}
    </QuotationCard>
  ) : (
    <NextStepPanel
      title={
        rfq.isTerminal
          ? 'This request is closed'
          : thread.progress.attention === 'REQUIRED'
            ? thread.progress.label
            : 'Waiting for the supplier'
      }
      actions={
        <>
          {isDraft && (
            <Button
              fullWidth
              size="lg"
              isLoading={send.isPending}
              onClick={() => send.mutate(rfq.id)}
              data-testid="submit-rfq"
            >
              Send to supplier
            </Button>
          )}
          {send.isError && <Alert tone="danger">{send.error.message}</Alert>}
          {canWithdraw && (
            <Button variant="secondary" fullWidth onClick={() => setDialog('withdraw')}>
              Withdraw request
            </Button>
          )}
        </>
      }
    >
      <p>
        {rfq.isTerminal || isDraft
          ? thread.progress.message
          : thread.progress.attention === 'REQUIRED'
            ? `${thread.progress.message} Your answer goes under the question in the negotiation.`
            : 'The supplier will reply with a quotation here. You will be notified as soon as they do.'}
      </p>
    </NextStepPanel>
  );

  const mobileBar =
    canAccept || canCounter ? (
      <>
        {canCounter && (
          <Button variant="secondary" onClick={() => setDialog('counter')}>
            Counter offer
          </Button>
        )}
        {canAccept && <Button onClick={() => setDialog('accept')}>Accept quote</Button>}
      </>
    ) : null;

  const failure = [accept, reject, counter, withdraw].find((mutation) => mutation.isError)?.error;

  return (
    <>
      <RfqThreadLayout
        audience="BUYER"
        rfq={rfq}
        thread={thread}
        conversationId={conversationId}
        breadcrumb={[
          { to: '/b2b', label: 'Wholesale Home' },
          { to: '/b2b?tab=rfqs', label: 'RFQs & quotations' },
          { label: rfq.rfqNumber },
        ]}
        panel={panel}
        mobileBar={mobileBar}
        notice={
          <>
            {accepted && (
              <Alert tone="success" title={accepted.alreadyAccepted ? 'Already accepted' : 'Quotation accepted — order created'}>
                <p>
                  {accepted.alreadyAccepted
                    ? 'This quotation had already been accepted. Here is the order it became.'
                    : 'Your order has been created at the agreed terms and the stock is reserved.'}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Link to={`/orders/${accepted.orderId}/pay`}>
                    <Button size="sm">Continue to payment</Button>
                  </Link>
                  <Link to={`/b2b/orders/${accepted.orderId}`}>
                    <Button size="sm" variant="secondary">
                      View order
                    </Button>
                  </Link>
                </div>
              </Alert>
            )}
            {failure && dialog === null && <Alert tone="danger">{failure.message}</Alert>}
          </>
        }
        renderAfter={(event) =>
          event.kind === 'QUESTION' && event.actor === 'SUPPLIER' && !event.answered && !rfq.isTerminal ? (
            <AnswerForm rfqId={rfq.id} clarificationId={event.clarificationId} />
          ) : null
        }
      />

      <AcceptQuoteDialog
        open={dialog === 'accept'}
        onClose={close}
        version={current}
        isPending={accept.isPending}
        error={accept.error}
        onAccept={async (shippingAddressId) => {
          const result = await accept.mutateAsync({ quotationId: quotation.id, shippingAddressId });
          setAccepted(result);
          close();
        }}
      />

      <CounterOfferDialog
        open={dialog === 'counter'}
        onClose={close}
        current={current}
        isPending={counter.isPending}
        error={counter.error}
        onSubmit={async (payload) => {
          await counter.mutateAsync({ quotationId: quotation.id, ...payload });
          close();
        }}
      />

      <ReasonDialog
        open={dialog === 'reject'}
        onClose={close}
        title="Reject this quotation?"
        description={`The supplier will be told you are not going ahead with ${requestTitle(rfq.lines)}. This closes the request.`}
        confirmLabel="Reject quotation"
        contactWarning
        isPending={reject.isPending}
        error={reject.error}
        onConfirm={async (reason) => {
          await reject.mutateAsync({ quotationId: quotation.id, reason });
          close();
        }}
      />

      <ReasonDialog
        open={dialog === 'withdraw'}
        onClose={close}
        title="Withdraw this request?"
        description="The supplier will no longer be able to quote. This cannot be undone."
        confirmLabel="Withdraw request"
        isPending={withdraw.isPending}
        error={withdraw.error}
        onConfirm={async (reason) => {
          await withdraw.mutateAsync({ rfqId: rfq.id, reason });
          close();
        }}
      />
    </>
  );
}

/** Where a closed negotiation led. */
function OutcomeLinks({ thread }) {
  if (thread.order) {
    return (
      <Link to={`/b2b/orders/${thread.order.id}`}>
        <Button fullWidth>View order {thread.order.orderNumber}</Button>
      </Link>
    );
  }
  return <p className="text-sm text-ink-soft">{thread.progress.message}</p>;
}

/** The buyer's answer, under the supplier's question. */
function AnswerForm({ rfqId, clarificationId }) {
  const answer = useAnswerClarification();
  const [text, setText] = useState('');

  return (
    <form
      className="mt-3 flex flex-col gap-2 border-t border-border-subtle pt-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!text.trim()) return;
        await answer.mutateAsync({ rfqId, clarificationId, answer: text.trim() });
        setText('');
      }}
    >
      <ContactDetailsNotice />
      <TextArea label="Your answer" value={text} onChange={setText} rows={2} required />
      {answer.isError && (
        <div role="alert" className="text-xs text-danger">
          <p>{answer.error.message}</p>
          <ContactDetailsErrors error={answer.error} />
        </div>
      )}
      <div>
        <Button type="submit" size="sm" isLoading={answer.isPending} disabled={!text.trim() || answer.isPending}>
          Send answer
        </Button>
      </div>
    </form>
  );
}

export default RfqDetail;
