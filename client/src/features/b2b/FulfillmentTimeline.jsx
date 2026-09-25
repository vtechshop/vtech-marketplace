import { Badge } from '@/components/ui/Badge';
import { statusLabel, statusTone } from '@/features/orders/orderStatus';
import { safeExternalUrl } from '@/lib/safeUrl';

/**
 * The order's own history, shared by both audiences.
 *
 * Renders `statusHistory` as it actually is rather than as a fixed set of
 * milestones with ticks. A designed stepper would have to decide in advance
 * which states exist, and would then quietly mislead on the orders that took an
 * unusual route — cancelled after payment, disputed in transit, refunded
 * without a return. The history is the record; this shows it.
 */
export function FulfillmentTimeline({ timeline = [], className }) {
  if (timeline.length === 0) return null;

  return (
    <ol className={className}>
      {timeline.map((event, index) => (
        <li
          // The history is append-only and never reordered, so the index is a
          // stable key here in a way it would not be in an editable list.
          // eslint-disable-next-line react/no-array-index-key
          key={`${event.status}-${index}`}
          className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border-subtle py-2 last:border-0"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Badge tone={statusTone(event.status)}>{statusLabel(event.status)}</Badge>
            {event.note && <span className="truncate text-sm text-muted">{event.note}</span>}
          </div>
          <time className="shrink-0 text-xs tabular-nums text-muted">
            {new Date(event.at).toLocaleString()}
          </time>
        </li>
      ))}
    </ol>
  );
}

/**
 * One consignment.
 *
 * The carrier and tracking reference are shown exactly as the supplier typed
 * them, and the page says so: no logistics integration exists, so a reference
 * that looked live would be a promise the system cannot keep. `trackingUrl` is
 * a link the supplier supplied, opened in a new tab and marked `noreferrer`.
 */
export function ShipmentCard({ shipment }) {
  return (
    <div className="rounded-xl border border-border-subtle p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-ink">{shipment.shipmentNumber}</p>
          <p className="text-xs text-muted">
            {shipment.lines.map((line) => `${line.name} × ${line.quantity}`).join(', ')}
          </p>
        </div>
        <Badge tone={statusTone(shipment.status)}>{statusLabel(shipment.status)}</Badge>
      </div>

      <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
        <Field label="Carrier" value={shipment.carrier} />
        <Field label="Tracking reference" value={shipment.trackingReference} mono />
        <Field
          label="Dispatched"
          value={shipment.dispatchedAt ? new Date(shipment.dispatchedAt).toLocaleString() : null}
        />
        <Field
          label="Delivered"
          value={shipment.deliveredAt ? new Date(shipment.deliveredAt).toLocaleString() : null}
        />
      </dl>

      {safeExternalUrl(shipment.trackingUrl) && (
        <a
          href={safeExternalUrl(shipment.trackingUrl)}
          target="_blank"
          rel="noreferrer noopener"
          className="mt-2 inline-block text-sm underline"
        >
          Open the carrier’s tracking page
        </a>
      )}

      {shipment.events.length > 0 && (
        <ol className="mt-3 flex flex-col gap-1 border-t border-border-subtle pt-2">
          {shipment.events.map((event) => (
            <li key={event.id} className="flex items-baseline justify-between gap-2 text-xs">
              <span className="text-ink">
                {statusLabel(event.status)}
                {event.location ? ` · ${event.location}` : ''}
                {event.note ? ` — ${event.note}` : ''}
              </span>
              <time className="shrink-0 tabular-nums text-muted">
                {new Date(event.at).toLocaleString()}
              </time>
            </li>
          ))}
        </ol>
      )}

      <p className="mt-2 text-xs text-muted">
        Tracking is entered by the supplier. This marketplace is not connected to the carrier’s
        systems.
      </p>
    </div>
  );
}

function Field({ label, value, mono }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className={`mt-0.5 text-ink ${mono ? 'font-mono text-xs' : ''}`}>{value ?? '—'}</dd>
    </div>
  );
}

export default FulfillmentTimeline;
