import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { cn } from '@/lib/cn';
import { statusLabel, statusTone } from './orderStatus';
import { trackingSteps } from './trackingSteps';

/**
 * The customer's view of where an order is.
 *
 * A picture of the order's existing status and history — see `trackingSteps.js`
 * for how the steps are read from them. It changes nothing and asks for
 * nothing: every label is the application's own status label, every time is a
 * time the order's history recorded, and every note is the note recorded with
 * it (the seller's dispatch note names the carrier, for instance). Where the
 * history has nothing, nothing is shown.
 *
 * THREE STATES, NOT THREE COLOURS
 * -------------------------------
 * Done is a filled circle with a tick; now is a ringed circle and the word
 * "Current"; not yet is a dashed, hollow circle. The connectors are solid behind
 * the order and dashed ahead of it. Colour follows those shapes rather than
 * carrying the meaning alone, and each step also says its state to a screen
 * reader.
 *
 * A vertical list by default; a horizontal track from `xl` up, where the card
 * spans the page.
 */

const DATE = { day: 'numeric', month: 'short', year: 'numeric' };
const TIME = { hour: '2-digit', minute: '2-digit' };

function When({ at }) {
  const date = at ? new Date(at) : null;
  if (!date || Number.isNaN(date.getTime())) return null;

  return (
    <time dateTime={date.toISOString()} className="block text-xs text-muted tabular-nums">
      {date.toLocaleDateString('en-IN', DATE)}, {date.toLocaleTimeString('en-IN', TIME)}
    </time>
  );
}

function Tick({ className }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  );
}

function Cross({ className }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M7 7l10 10M17 7 7 17" />
    </svg>
  );
}

function Bang({ className }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 6v8M12 18.5h.01" />
    </svg>
  );
}

/** The circle for one step. */
function Marker({ step }) {
  const tone = statusTone(step.status);

  if (step.state === 'complete') {
    return (
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-600 text-white">
        <Tick className="size-4" />
      </span>
    );
  }

  if (step.state === 'current') {
    // Where the order is now. A finished order is ticked; a cancelled or
    // refunded one crossed; one waiting on a refund, return or dispute marked.
    if (tone === 'success') {
      return (
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-success text-white ring-4 ring-success/15">
          <Tick className="size-4" />
        </span>
      );
    }
    if (step.offTrack) {
      return (
        <span
          className={cn(
            'grid size-8 shrink-0 place-items-center rounded-full text-white ring-4',
            tone === 'danger' ? 'bg-danger ring-danger/15' : 'bg-warning ring-warning/15',
          )}
        >
          {['CANCELLED', 'REFUNDED'].includes(step.status) ? (
            <Cross className="size-4" />
          ) : (
            <Bang className="size-4" />
          )}
        </span>
      );
    }
    return (
      <span className="grid size-8 shrink-0 place-items-center rounded-full border-2 border-brand-600 bg-surface ring-4 ring-brand-100">
        <span className="size-2.5 rounded-full bg-brand-600" />
      </span>
    );
  }

  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-full border-2 border-dashed border-border-strong bg-surface" />
  );
}

/** The "Current" label takes the status badge's tone, so the two agree. */
const CURRENT_TONE = {
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  brand: 'text-brand-700',
};

const STATE_TEXT = {
  complete: 'completed',
  current: 'current status',
  upcoming: 'not reached yet',
};

export function OrderTracking({ order }) {
  const steps = trackingSteps(order);
  const history = order.timeline ?? [];

  return (
    <Card>
      <Card.Header
        title="Order Tracking"
        description="Each stage this order has reached, as recorded on the order."
      />
      <Card.Body className="flex flex-col gap-6">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-semibold text-muted">Current Status</span>
          <Badge tone={statusTone(order.status)}>{statusLabel(order.status)}</Badge>
        </div>

        <ol aria-label="Order progress" className="flex flex-col xl:flex-row">
          {steps.map((step, index) => {
            const last = index === steps.length - 1;
            // The connector leaving this step is solid when the order has
            // already travelled it, dashed when it has not.
            const travelled = step.state === 'complete' && steps[index + 1]?.state !== 'upcoming';

            return (
              <li
                key={step.status}
                aria-current={step.state === 'current' ? 'step' : undefined}
                className={cn(
                  'relative flex min-w-0 gap-4 pb-6 last:pb-0',
                  'xl:flex-1 xl:flex-col xl:items-center xl:gap-3 xl:pb-0 xl:text-center',
                )}
              >
                {!last && (
                  <>
                    {/* Vertical connector, below `xl`. */}
                    <span
                      aria-hidden="true"
                      className={cn(
                        'absolute left-[15px] top-9 bottom-1 border-l-2 xl:hidden',
                        travelled ? 'border-solid border-brand-600' : 'border-dashed border-border-strong',
                      )}
                    />
                    {/* Horizontal connector, from `xl`. */}
                    <span
                      aria-hidden="true"
                      className={cn(
                        'absolute top-[15px] left-[calc(50%+1.25rem)] right-[calc(-50%+1.25rem)] hidden border-t-2 xl:block',
                        travelled ? 'border-solid border-brand-600' : 'border-dashed border-border-strong',
                      )}
                    />
                  </>
                )}

                <Marker step={step} />

                <div className="min-w-0 pt-1 xl:px-1 xl:pt-0">
                  <p
                    className={cn(
                      'text-sm leading-snug',
                      step.state === 'upcoming' ? 'text-muted' : 'font-semibold text-ink',
                    )}
                  >
                    {statusLabel(step.status)}
                    <span className="sr-only"> — {STATE_TEXT[step.state]}</span>
                  </p>
                  {step.state === 'current' && (
                    <p className={cn('mt-1 text-xs font-semibold uppercase tracking-[0.08em]', CURRENT_TONE[statusTone(step.status)])}>
                      Current
                    </p>
                  )}
                  <When at={step.at} />
                  {step.note && (
                    <p className="mt-0.5 text-xs text-muted xl:line-clamp-2">{step.note}</p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>

        {history.length > 0 && (
          <details className="group rounded-xl border border-border-subtle bg-surface-muted">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden">
              <span>
                Full status history{' '}
                <span className="font-normal text-muted tabular-nums">
                  ({history.length} {history.length === 1 ? 'update' : 'updates'})
                </span>
              </span>
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </summary>
            {/* Every entry on the order, including repeats and branches. */}
            <ol className="flex flex-col gap-3 border-t border-border-subtle px-4 py-3">
              {history.map((event, index) => (
                <li key={`${event.status}-${index}`} className="flex gap-3">
                  <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-brand-600" />
                  <div>
                    <p className="text-sm font-medium text-ink">{statusLabel(event.status)}</p>
                    <p className="text-xs text-muted">
                      {new Date(event.at).toLocaleString('en-IN')}
                      {event.note ? ` · ${event.note}` : ''}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </details>
        )}
      </Card.Body>
    </Card>
  );
}

export default OrderTracking;
