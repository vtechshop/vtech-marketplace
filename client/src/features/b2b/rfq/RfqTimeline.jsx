import { Link } from 'react-router-dom';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { TermsBreakdown } from './QuotationTerms';
import { TERMS_EVENTS, actorLabel, dateTime, eventTitle, unitWord } from './rfqDisplay';

/**
 * THE NEGOTIATION, AS A CONVERSATION.
 *
 * Every move in order: the request, each question and answer, every set of
 * terms either side put forward, and how it ended. It is built by the server
 * from the records themselves, so it is the history rather than a log that
 * could drift from it — and nothing in it can be edited.
 *
 * Each move is marked with who made it, in words ("You", "Supplier", "Buyer")
 * and with a marker of its own, so the two voices read apart at a glance
 * without relying on colour. The reader's own moves sit on a tinted card.
 *
 * `renderAfter(event)` lets a page put an action under one event — the buyer's
 * answer box under an open question.
 */
export function RfqTimeline({ events, audience, rfq, renderAfter }) {
  return (
    <section aria-labelledby="rfq-timeline" className="flex flex-col gap-3">
      <h2 id="rfq-timeline" className="text-base font-semibold text-ink">
        Negotiation
      </h2>
      <ol className="relative flex flex-col gap-4 before:absolute before:bottom-2 before:left-[1.0625rem] before:top-2 before:w-px before:bg-border-strong">
        {events.map((event) => (
          <TimelineEvent key={event.id} event={event} audience={audience} rfq={rfq} after={renderAfter?.(event)} />
        ))}
      </ol>
    </section>
  );
}

function TimelineEvent({ event, audience, rfq, after }) {
  const mine =
    (event.actor === 'BUYER' && audience === 'BUYER') || (event.actor === 'SUPPLIER' && audience === 'SELLER');
  const system = event.actor === 'SYSTEM';

  return (
    <li className="relative flex gap-3">
      <Marker actor={event.actor} mine={mine} />
      <article
        className={cn(
          'min-w-0 flex-1 rounded-xl border px-3.5 py-3 sm:px-4',
          mine ? 'border-brand-200 bg-brand-50/50' : system ? 'border-dashed border-border-strong bg-surface' : 'border-border-subtle bg-surface',
        )}
      >
        <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <h3 className="font-sans text-sm font-semibold tracking-normal text-ink">{eventTitle(event, audience)}</h3>
          <p className="text-xs text-muted">
            <span className="font-semibold text-ink-soft">{actorLabel(event.actor, audience)}</span>
            <span aria-hidden="true"> · </span>
            <time dateTime={new Date(event.at).toISOString()}>{dateTime(event.at)}</time>
          </p>
        </header>

        <EventBody event={event} audience={audience} rfq={rfq} />
        {after}
      </article>
    </li>
  );
}

/** A round marker: an initial for each side, a dot for the marketplace. */
function Marker({ actor, mine }) {
  const initial = actor === 'BUYER' ? 'B' : actor === 'SUPPLIER' ? 'S' : null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative z-10 grid size-[2.125rem] shrink-0 place-items-center rounded-full text-xs font-bold ring-4 ring-surface-muted',
        mine && 'bg-brand-600 text-white',
        !mine && actor === 'SUPPLIER' && 'bg-trade-900 text-white',
        !mine && actor === 'BUYER' && 'bg-ink text-surface',
        actor === 'SYSTEM' && 'border border-border-strong bg-surface text-muted',
      )}
    >
      {initial ?? <span className="size-2 rounded-full bg-current" />}
    </span>
  );
}

function EventBody({ event, audience, rfq }) {
  if (event.kind === 'REQUESTED') return <RequestBody rfq={rfq} />;

  if (TERMS_EVENTS.includes(event.kind) && event.version) {
    return (
      <div className="mt-2 flex flex-col gap-2">
        {event.version.message && <Quote>{event.version.message}</Quote>}
        <details className="group rounded-lg border border-border-subtle bg-surface" open={event.kind !== 'QUOTE' || undefined}>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
            <span className="min-w-0 tabular-nums text-ink [overflow-wrap:anywhere]">
              {event.version.lines.length === 1 ? (
                <>
                  <span className="whitespace-nowrap">
                    <span className="font-bold">{formatMoney(event.version.lines[0].unitPrice)}</span>
                    <span className="text-muted"> / {unitWord(event.version.lines[0].unit, 1)}</span>
                  </span>
                  <span className="text-muted"> · </span>
                  <span className="whitespace-nowrap">
                    {event.version.lines[0].quantity} {unitWord(event.version.lines[0].unit, event.version.lines[0].quantity)}
                  </span>
                </>
              ) : (
                `${event.version.lines.length} products`
              )}
            </span>
            <span className="flex shrink-0 items-center gap-2 text-sm font-semibold tabular-nums text-ink">
              {formatMoney(event.version.totals.grandTotal)}
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="size-4 text-muted transition-transform group-open:rotate-180">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </span>
          </summary>
          <TermsBreakdown version={event.version} className="border-t border-border-subtle px-3 py-3" />
        </details>
      </div>
    );
  }

  if (event.kind === 'ORDER_CREATED') {
    const href = audience === 'SELLER' ? `/vendor/b2b/orders/${event.orderId}` : `/b2b/orders/${event.orderId}`;
    return (
      <p className="mt-1.5 text-sm text-ink-soft">
        The agreed terms became order{' '}
        <Link to={href} className="font-mono font-semibold">
          {event.orderNumber}
        </Link>
        .
      </p>
    );
  }

  if (event.text) return <Quote className="mt-2">{event.text}</Quote>;
  return null;
}

/** What was asked for, as the buyer sent it. */
function RequestBody({ rfq }) {
  const place = [rfq.delivery?.city, rfq.delivery?.state, rfq.delivery?.pincode].filter(Boolean).join(', ');
  return (
    <div className="mt-2 flex flex-col gap-2 text-sm">
      <ul className="flex flex-col gap-1">
        {rfq.lines.map((line) => (
          <li key={line.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="min-w-0 break-words text-ink">{line.name}</span>
            <span className="tabular-nums text-ink-soft">
              {line.quantity} {unitWord(line.moqUnit, line.quantity)}
              {line.targetUnitPrice != null && ` · target ${formatMoney(line.targetUnitPrice)}`}
            </span>
          </li>
        ))}
      </ul>
      {(rfq.requirements || rfq.notes) && <Quote>{[rfq.requirements, rfq.notes].filter(Boolean).join('\n\n')}</Quote>}
      {(place || rfq.delivery?.expectedBy) && (
        <p className="text-xs text-muted">
          {place && <>Deliver to {place}</>}
          {place && rfq.delivery?.expectedBy && ' · '}
          {rfq.delivery?.expectedBy && <>needed by {new Date(rfq.delivery.expectedBy).toLocaleDateString('en-IN')}</>}
        </p>
      )}
    </div>
  );
}

function Quote({ children, className }) {
  return (
    <p className={cn('whitespace-pre-line break-words rounded-lg bg-surface-muted px-3 py-2 text-sm text-ink-soft', className)}>
      {children}
    </p>
  );
}

export default RfqTimeline;
