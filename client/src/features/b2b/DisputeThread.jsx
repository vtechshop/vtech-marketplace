import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { formatMoney } from '@/lib/money';
import { useDispute, useRespondToDispute, useWithdrawDispute } from '@/features/b2b/useFulfillment';
import {
  REASON_LABELS,
  STATUS_TONES,
  disputeStatusLabel as statusLabel,
} from '@/features/b2b/disputeDisplay';

/**
 * A dispute, rendered for whichever side is looking at it.
 *
 * ONE COMPONENT, BOTH AUDIENCES
 * -----------------------------
 * Buyer and supplier see the same case. A dispute one side can read differently
 * from the other is not a process — it is two arguments. `scope` picks the URL
 * prefix and decides which actions are offered; nothing about the content
 * differs.
 *
 * Evidence shows a filename and never a link. There is no upload endpoint in
 * Phase G, and the files are stored privately with no public URL — a signed
 * link is minted per request by an endpoint that checks participation first.
 */

export function DisputeThread({ scope, disputeId }) {
  const { data, isPending, isError, error } = useDispute(scope, disputeId);
  const respond = useRespondToDispute(scope);
  const withdrawDispute = useWithdrawDispute();

  const [body, setBody] = useState('');
  const [proposal, setProposal] = useState('');

  if (isPending) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted">
        <Spinner size="sm" /> Loading the dispute…
      </div>
    );
  }

  if (isError) {
    return (
      <Alert tone="danger" title="Could not load this dispute">
        <p>
          {error.status === 404
            ? 'This dispute does not exist, or it is not yours.'
            : error.message}
        </p>
      </Alert>
    );
  }

  const { dispute } = data;
  const isBuyer = scope === 'customer';

  const submit = async (event) => {
    event.preventDefault();
    const text = body.trim();
    if (!text) return;

    // Cleared BEFORE the await so a second Enter cannot resend the same text
    // while the first request is still open.
    setBody('');
    const proposedResolution = proposal.trim();
    setProposal('');

    try {
      await respond.mutateAsync({
        disputeId,
        body: text,
        ...(!isBuyer && proposedResolution && { proposedResolution }),
      });
    } catch {
      setBody(text);
      setProposal(proposedResolution);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <Card.Header
          title={dispute.disputeNumber}
          description={`Raised ${new Date(dispute.openedAt).toLocaleString()}`}
        />
        <Card.Body className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATUS_TONES[dispute.status] ?? 'neutral'}>
              {statusLabel(dispute.status)}
            </Badge>
            <Badge>{REASON_LABELS[dispute.reason] ?? dispute.reason}</Badge>
            {dispute.claimedAmount != null && (
              <Badge tone="warning">{formatMoney(dispute.claimedAmount)} claimed</Badge>
            )}
          </div>

          <p className="whitespace-pre-line text-sm text-ink">{dispute.description}</p>

          <Link to={`${isBuyer ? '/b2b/orders' : '/vendor/b2b/orders'}/${dispute.orderId}`}>
            <Button variant="secondary" size="sm">
              Open the order
            </Button>
          </Link>

          {dispute.evidence.length > 0 && (
            <div className="border-t border-border-subtle pt-3">
              <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Evidence</h3>
              <ul className="mt-1 flex flex-col gap-1">
                {dispute.evidence.map((item) => (
                  <li key={item.id} className="text-sm text-ink">
                    {item.filename ?? 'Attachment'}{' '}
                    <span className="text-xs text-muted">
                      · added by the {item.addedByType.toLowerCase()}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {dispute.resolution && (
            <Alert tone={dispute.resolution.outcome === 'SELLER_FAVOURED' ? 'info' : 'success'}>
              <p className="text-sm">
                {statusLabel(dispute.resolution.outcome)}
                {dispute.resolution.refundAmount
                  ? ` · ${formatMoney(dispute.resolution.refundAmount)} refunded`
                  : ''}
              </p>
              {dispute.resolution.note && (
                <p className="mt-1 text-sm">{dispute.resolution.note}</p>
              )}
            </Alert>
          )}
        </Card.Body>
      </Card>

      <Card>
        <Card.Header title="Correspondence" description="Every message is kept. Nothing can be edited." />
        <Card.Body className="flex flex-col gap-3">
          {dispute.responses.length === 0 && (
            <p className="py-2 text-sm text-muted">
              {isBuyer ? 'The supplier has not responded yet.' : 'No response from you yet.'}
            </p>
          )}

          {dispute.responses.map((response) => {
            const mine = isBuyer ? response.authorType === 'BUYER' : response.authorType === 'SELLER';
            return (
              <div
                key={response.id}
                className={`max-w-2xl rounded-lg px-3 py-2 text-sm ${
                  mine ? 'self-end bg-brand-50 text-brand-900' : 'self-start bg-surface-muted text-ink'
                }`}
              >
                <p className="whitespace-pre-line">{response.body}</p>
                {response.proposedResolution && (
                  <p className="mt-1 border-t border-border-subtle pt-1 text-xs">
                    Proposed: {response.proposedResolution}
                  </p>
                )}
                <p className="mt-0.5 text-[11px] text-muted">
                  {response.authorType.toLowerCase()} · {new Date(response.at).toLocaleString()}
                </p>
              </div>
            );
          })}

          {respond.isError && <Alert tone="danger">{respond.error.message}</Alert>}
        </Card.Body>

        {dispute.isLive && (
          <Card.Footer>
            <form onSubmit={submit} className="flex w-full flex-col gap-2">
              <Input
                label="Your response"
                value={body}
                onChange={(event) => setBody(event.target.value)}
                required
              />
              {!isBuyer && (
                <Input
                  label="Proposed resolution"
                  value={proposal}
                  onChange={(event) => setProposal(event.target.value)}
                  hint="Optional. A replacement, a credit note, a partial refund — it binds nobody until agreed."
                />
              )}
              <div className="flex justify-end gap-2">
                {isBuyer && (
                  <Button
                    type="button"
                    variant="secondary"
                    isLoading={withdrawDispute.isPending}
                    onClick={() => withdrawDispute.mutate({ disputeId })}
                  >
                    Withdraw the dispute
                  </Button>
                )}
                <Button type="submit" isLoading={respond.isPending} disabled={!body.trim()}>
                  Send
                </Button>
              </div>
            </form>
          </Card.Footer>
        )}
      </Card>
    </div>
  );
}

export default DisputeThread;
