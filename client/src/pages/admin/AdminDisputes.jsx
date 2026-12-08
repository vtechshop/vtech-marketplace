import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Badge } from '@/components/ui/Badge';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney, toMinor } from '@/lib/money';
import {
  useAdminDisputes,
  useAdminDispute,
  useReviewDispute,
  useResolveDispute,
} from '@/features/admin/useAdmin';
import { disputeStatusLabel, STATUS_TONES } from '@/features/b2b/disputeDisplay';

/**
 * ==========================================================================
 *  DISPUTE ADJUDICATION — the console's one money-moving screen.
 * ==========================================================================
 *
 * WHY THIS SCREEN IS SHAPED LIKE A DECISION, NOT A FORM
 * -----------------------------------------------------
 * Resolving in the buyer's favour issues a real refund. So the outcome is
 * chosen explicitly from three named options rather than defaulted, the
 * confirmation states in words what will happen to the money, and the amount
 * field appears only for the outcome that needs one.
 *
 * WHAT THE ADJUDICATOR IS SHOWN
 * -----------------------------
 * Both sides of the case: the buyer's claim, the seller's responses, the
 * evidence list and the order the case is about. An adjudicator who can see
 * only one party's account of it is not adjudicating.
 *
 * WHAT THE SERVER DOES REGARDLESS OF THIS PAGE
 * --------------------------------------------
 * Caps the refund at what actually remains refundable, refuses a second refund
 * on a resolved case, and settles a race between two administrators so only one
 * decision lands. None of that is enforced here — this page states the
 * consequence clearly and lets the server be right about the arithmetic.
 */

const STATUS_FILTERS = [
  { value: '', label: 'All cases' },
  { value: 'OPEN', label: 'Open' },
  { value: 'SELLER_RESPONDED', label: 'Seller responded' },
  { value: 'UNDER_REVIEW', label: 'Under review' },
  { value: 'RESOLVED', label: 'Resolved' },
  { value: 'REJECTED', label: 'Declined' },
  { value: 'WITHDRAWN', label: 'Withdrawn' },
];

const OUTCOMES = [
  {
    value: 'BUYER_FAVOURED',
    label: 'Find for the buyer — refund in full',
    consequence:
      'The full remaining refundable amount is returned to the buyer. With nothing left to refund, the order is closed as Refunded.',
  },
  {
    value: 'PARTIAL',
    label: 'Partial allowance',
    consequence:
      'An agreed amount is returned. The server caps it at what remains refundable. The order returns to the state it was in — unless this refunds everything that was left, which closes it as Refunded.',
  },
  {
    value: 'SELLER_FAVOURED',
    label: 'Find for the seller — no refund',
    consequence: 'No money moves. The order returns to the state it was in.',
  },
];

/** The decision panel. */
function ResolvePanel({ dispute, open, onClose }) {
  const [outcome, setOutcome] = useState('');
  const [note, setNote] = useState('');
  const [amount, setAmount] = useState('');
  const [restock, setRestock] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const resolve = useResolveDispute();
  const selected = OUTCOMES.find((option) => option.value === outcome);
  const isPartial = outcome === 'PARTIAL';

  // Rupees in the field, integer paise on the wire. The UI never sends a
  // fractional amount and never does money arithmetic of its own.
  const amountMinor = isPartial && amount ? toMinor(amount) : undefined;
  const ready = Boolean(outcome) && (!isPartial || (amountMinor > 0 && Number.isInteger(amountMinor)));

  const submit = async () => {
    await resolve.mutateAsync({
      disputeId: dispute.id,
      outcome,
      note: note.trim() || undefined,
      refundAmount: amountMinor,
      restock,
    });
    setConfirming(false);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Decide ${dispute.disputeNumber}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" disabled={!ready} onClick={() => setConfirming(true)}>
            Record decision
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Select
          label="Outcome"
          value={outcome}
          onChange={(event) => setOutcome(event.target.value)}
          options={[{ value: '', label: 'Choose an outcome…' }, ...OUTCOMES]}
        />

        {selected && <Alert tone="warning">{selected.consequence}</Alert>}

        {isPartial && (
          <Input
            label="Refund amount (₹)"
            type="number"
            min="0"
            step="0.01"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            hint="Anything above what remains refundable is refused by the server."
          />
        )}

        <Input
          label="Note (optional)"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Why this decision was reached"
        />

        {/*
          Opt-in, and off by default. Goods refunded because they arrived
          damaged do not go back on the shelf; a default of "yes" would quietly
          put them back on sale.
        */}
        <Checkbox
          label="Return the goods to stock"
          description="Only if the items came back and can be resold."
          checked={restock}
          onChange={(event) => setRestock(event.target.checked)}
        />

        {resolve.isError && <Alert tone="danger">{resolve.error.message}</Alert>}
      </div>

      {/* The second ask, stating the consequence in money terms. */}
      <Modal
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Confirm this decision"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              Go back
            </Button>
            <Button variant="danger" onClick={submit} isLoading={resolve.isPending}>
              Yes, decide it
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          {outcome === 'BUYER_FAVOURED' &&
            'The buyer will be refunded the full remaining amount on this order. This cannot be undone. Once it is refunded in full the order is closed as Refunded.'}
          {isPartial &&
            `${formatMoney(amountMinor ?? 0)} will be refunded to the buyer. This cannot be undone.`}
          {outcome === 'SELLER_FAVOURED' &&
            'The case will be closed in the seller’s favour and no money will move.'}
          {restock && ' The goods will be returned to sellable stock.'}
        </p>
      </Modal>
    </Modal>
  );
}

/** One case, expanded. */
function DisputeDetail({ disputeId, onClose }) {
  const { data: dispute, isPending } = useAdminDispute(disputeId);
  const review = useReviewDispute();
  const [resolving, setResolving] = useState(false);

  if (isPending) {
    return (
      <Modal open onClose={onClose} title="Loading case…">
        <Spinner size="sm" />
      </Modal>
    );
  }

  return (
    <>
      <Modal
        open={!resolving}
        onClose={onClose}
        title={`${dispute.disputeNumber} — ${disputeStatusLabel(dispute.status)}`}
        size="lg"
        footer={
          dispute.isLive ? (
            <>
              {dispute.status !== 'UNDER_REVIEW' && (
                <Button
                  variant="secondary"
                  isLoading={review.isPending}
                  onClick={() => review.mutate({ disputeId: dispute.id })}
                >
                  Take for review
                </Button>
              )}
              <Button variant="danger" onClick={() => setResolving(true)}>
                Decide
              </Button>
            </>
          ) : (
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          )
        }
      >
        <div className="flex flex-col gap-4 text-sm">
          <div>
            <h3 className="font-medium text-ink">The claim</h3>
            <p className="mt-1 text-muted">{dispute.description}</p>
            <p className="mt-1 text-xs text-muted">
              Reason: {dispute.reason.replace(/_/g, ' ').toLowerCase()}
              {dispute.claimedAmount != null &&
                ` · claimed ${formatMoney(dispute.claimedAmount)}`}
            </p>
          </div>

          {dispute.responses.length > 0 && (
            <div>
              <h3 className="font-medium text-ink">Correspondence</h3>
              <ul className="mt-2 flex flex-col gap-2">
                {dispute.responses.map((response) => (
                  <li key={response.id} className="rounded-xl bg-surface-muted p-4">
                    <p className="text-xs font-medium text-ink">
                      {response.authorType === 'BUYER' ? 'Buyer' : 'Seller'} ·{' '}
                      {new Date(response.at).toLocaleString()}
                    </p>
                    <p className="mt-1 text-muted">{response.body}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {dispute.evidence.length > 0 && (
            <div>
              <h3 className="font-medium text-ink">Evidence</h3>
              <ul className="mt-1 text-xs text-muted">
                {dispute.evidence.map((item) => (
                  <li key={item.id}>
                    {item.filename} — added by{' '}
                    {item.addedByType === 'BUYER' ? 'the buyer' : 'the seller'}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {dispute.resolution && (
            <Alert tone="success" title="Already decided">
              <p>
                {dispute.resolution.outcome.replace(/_/g, ' ').toLowerCase()}
                {dispute.resolution.refundAmount
                  ? ` · ${formatMoney(dispute.resolution.refundAmount)} refunded`
                  : ' · no refund'}
              </p>
              {dispute.resolution.note && <p className="mt-1">{dispute.resolution.note}</p>}
            </Alert>
          )}
        </div>
      </Modal>

      {resolving && (
        <ResolvePanel
          dispute={dispute}
          open
          onClose={() => {
            setResolving(false);
            onClose();
          }}
        />
      )}
    </>
  );
}

export function AdminDisputes() {
  useDocumentTitle('Disputes');

  const [status, setStatus] = useState('');
  const [openId, setOpenId] = useState(null);

  const params = { page: 1, limit: 20, ...(status && { status }) };
  const { data, isPending, isError, error, refetch } = useAdminDisputes(params);

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Disputes</h1>
        <p className="mt-1 text-sm text-muted">
          Deciding a case in the buyer&apos;s favour issues a real refund. Read both sides before
          you decide.
        </p>
      </header>

      <Select
        label="Filter by status"
        value={status}
        onChange={(event) => setStatus(event.target.value)}
        options={STATUS_FILTERS}
        containerClassName="max-w-xs"
      />

      {isPending && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted">
          <Spinner size="sm" /> Loading cases…
        </div>
      )}

      {isError && (
        <Alert tone="danger" title="Could not load disputes">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!isPending && !isError && data.items.length === 0 && (
        <EmptyState title="No disputes" description="Cases appear here when a buyer opens one." />
      )}

      {data?.items.map((dispute) => (
        <Card key={dispute.id}>
          <Card.Body className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink">{dispute.disputeNumber}</span>
                <Badge tone={STATUS_TONES[dispute.status] ?? 'neutral'}>
                  {disputeStatusLabel(dispute.status)}
                </Badge>
              </div>
              <p className="mt-1 text-xs text-muted">
                {dispute.reason.replace(/_/g, ' ').toLowerCase()} · opened{' '}
                {new Date(dispute.openedAt).toLocaleDateString()}
                {dispute.claimedAmount != null &&
                  ` · claiming ${formatMoney(dispute.claimedAmount)}`}
              </p>
              <p className="mt-1 line-clamp-2 text-sm text-muted">{dispute.description}</p>
            </div>

            <Button variant="secondary" size="sm" onClick={() => setOpenId(dispute.id)}>
              {dispute.isLive ? 'Review' : 'View'}
            </Button>
          </Card.Body>
        </Card>
      ))}

      {openId && <DisputeDetail disputeId={openId} onClose={() => setOpenId(null)} />}
    </Container>
  );
}

export default AdminDisputes;
