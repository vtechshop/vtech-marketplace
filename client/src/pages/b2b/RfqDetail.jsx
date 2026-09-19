import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { ConfirmDialog } from '@/components/ui/Modal';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useRfq, useWithdrawRfq, useAnswerClarification } from '@/features/b2b/useB2B';
import { rfqTone, rfqLabel } from '@/features/b2b/status';
import { ConversationPanel } from '@/features/b2b/ConversationPanel';

/**
 * One request for quotation, buyer side.
 *
 * Three things live on this page and nowhere else: the request as sent, any
 * questions the supplier asked, and the thread. Quotations are reached from
 * here but rendered on their own page — a quotation is a commercial document
 * and deserves the room.
 */
export function RfqDetail() {
  const { rfqId } = useParams();
  const { data, isPending, isError, error } = useRfq(rfqId);
  const withdrawRfq = useWithdrawRfq();
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);

  useDocumentTitle(data?.rfq ? `Request ${data.rfq.rfqNumber}` : 'Request');

  if (isPending) return <PageLoader label="Loading your request…" />;

  if (isError) {
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404 ? 'Request not found' : 'Could not load this request'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404
            ? 'This request does not exist, or it is not yours.'
            : error.message}
        </p>
        <Link to="/b2b">
          <Button variant="secondary">Back to procurement</Button>
        </Link>
      </Container>
    );
  }

  const { rfq, conversationId } = data;
  const openQuestions = rfq.clarifications.filter(
    (entry) => entry.askedByType === 'SELLER' && !entry.answer,
  );

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/b2b" className="hover:underline">
          Procurement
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
            Sent {rfq.submittedAt ? new Date(rfq.submittedAt).toLocaleString() : 'not yet'}
          </p>
        </div>

        <div className="flex gap-2">
          {rfq.quotationCount > 0 && (
            <Link to={`/b2b/rfqs/${rfq.id}/compare`}>
              <Button variant="secondary">
                Compare {rfq.quotationCount}{' '}
                {rfq.quotationCount === 1 ? 'quotation' : 'quotations'}
              </Button>
            </Link>
          )}
          {!rfq.isTerminal && (
            <Button variant="danger" onClick={() => setConfirmWithdraw(true)}>
              Withdraw
            </Button>
          )}
        </div>
      </header>

      {withdrawRfq.isError && <Alert tone="danger">{withdrawRfq.error.message}</Alert>}

      {rfq.isTerminal && (
        <Alert tone="info">
          This request is closed ({rfqLabel(rfq.status).toLowerCase()}). Nothing further can be
          added to it.
        </Alert>
      )}

      {openQuestions.length > 0 && (
        <Alert tone="warning" title="The supplier has a question">
          <p>Answer it below so they can quote.</p>
        </Alert>
      )}

      <Card>
        <Card.Header title="What you asked for" />
        <Card.Body>
          <ul className="flex flex-col gap-3">
            {rfq.lines.map((line) => (
              <li key={line.id} className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-ink">{line.name}</p>
                  <p className="text-xs text-muted">
                    {line.sku}
                    {line.moqAtRequest ? ` · supplier MOQ ${line.moqAtRequest}` : ''}
                  </p>
                  {line.notes && <p className="mt-1 text-sm text-muted">{line.notes}</p>}
                </div>
                <div className="text-right text-sm">
                  <p className="tabular-nums text-ink">{line.quantity} units</p>
                  {line.targetUnitPrice != null && (
                    <p className="text-xs text-muted">
                      target {formatMoney(line.targetUnitPrice)}/unit
                    </p>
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

      {rfq.clarifications.length > 0 && (
        <Card>
          <Card.Header title="Questions from the supplier" />
          <Card.Body className="flex flex-col gap-4">
            {rfq.clarifications.map((entry) => (
              <Clarification
                key={entry.id}
                entry={entry}
                rfqId={rfq.id}
                canAnswer={!rfq.isTerminal}
              />
            ))}
          </Card.Body>
        </Card>
      )}

      {conversationId && <ConversationPanel scope="customer" conversationId={conversationId} />}

      <ConfirmDialog
        open={confirmWithdraw}
        onCancel={() => setConfirmWithdraw(false)}
        onConfirm={async () => {
          await withdrawRfq.mutateAsync({ rfqId: rfq.id });
          setConfirmWithdraw(false);
        }}
        title="Withdraw this request?"
        description="The supplier will no longer be able to quote. This cannot be undone."
        confirmLabel="Withdraw request"
        isLoading={withdrawRfq.isPending}
      />
    </Container>
  );
}

function Clarification({ entry, rfqId, canAnswer }) {
  const answerClarification = useAnswerClarification();
  const [answer, setAnswer] = useState('');

  return (
    <div className="rounded-xl border border-border-subtle p-4">
      <p className="text-sm text-ink">{entry.question}</p>
      <p className="mt-0.5 text-xs text-muted">
        Asked {new Date(entry.askedAt).toLocaleString()}
      </p>

      {entry.answer ? (
        <div className="mt-2 rounded-lg bg-surface-muted p-3">
          <p className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Your answer</p>
          <p className="mt-0.5 text-sm text-ink">{entry.answer}</p>
        </div>
      ) : (
        canAnswer && (
          <form
            className="mt-2 flex items-end gap-2"
            onSubmit={async (event) => {
              event.preventDefault();
              await answerClarification.mutateAsync({
                rfqId,
                clarificationId: entry.id,
                answer: answer.trim(),
              });
              setAnswer('');
            }}
          >
            <Input
              label="Your answer"
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              containerClassName="flex-1"
              required
            />
            <Button
              type="submit"
              isLoading={answerClarification.isPending}
              disabled={!answer.trim() || answerClarification.isPending}
            >
              Send
            </Button>
          </form>
        )
      )}

      {answerClarification.isError && (
        <p className="mt-1 text-xs text-danger">{answerClarification.error.message}</p>
      )}
    </div>
  );
}

export default RfqDetail;
