import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { formatMoney } from '@/lib/money';
import { useSponsored, useReportAdEvent } from '@/features/ads/useAds';

/**
 * Sponsored placements, rendered as their own labelled row.
 *
 * WHY THIS IS A SEPARATE ROW AND NOT MIXED INTO THE GRID
 * -----------------------------------------------------
 * A sponsored result slipped into an organic grid looks like a ranking. It is
 * not — it is a payment. Keeping the two visually separate, with a heading that
 * says "Sponsored" and a badge on every card, is the difference between
 * disclosure and a dark pattern, and it costs nothing to do properly.
 *
 * The organic listing is fetched and rendered by the page as before; this
 * component adds to the page rather than filtering it. Nothing here can reorder
 * or hide an organic result.
 *
 * IMPRESSIONS FIRE ONCE PER PLACEMENT
 * -----------------------------------
 * A `useRef` set guards against React re-rendering the same placement into a
 * second impression. The server has its own guard — the placement id is inside
 * a signed token and the unique index refuses a replay — but sending a request
 * that will be rejected is still waste, and double-counting in a report a
 * seller is billed from is the kind of thing that erodes trust in the whole
 * figure.
 *
 * CLICKS DO NOT BLOCK NAVIGATION
 * ------------------------------
 * The report is fired and the link follows immediately. A shopper must never
 * wait on ad measurement, and a failed beacon must never stop them reaching the
 * product they clicked.
 */
/**
 * A module-level constant, not `?? []` inline.
 *
 * A fresh array literal on every render would give the impression effect a new
 * dependency each time and fire it in a loop — the exact bug the exhaustive-deps
 * rule is pointing at. One frozen empty array is referentially stable.
 */
const NO_PLACEMENTS = Object.freeze([]);

/**
 * @param {Array} [placements]  Phase M. Placements the SEARCH response already
 *   returned in its own `meta.sponsored` field. Passing them avoids a second
 *   request for something the page just fetched — and, more importantly, keeps
 *   the strip showing exactly what the server selected for THIS query rather
 *   than for a separate one that could disagree.
 *
 *   Omitted, the component fetches for itself, so every existing caller is
 *   unchanged.
 */
export function SponsoredStrip({ categoryId, limit = 3, className, placements }) {
  // Only fetch when the caller has not already supplied them.
  const provided = Array.isArray(placements);
  const { data, isPending, isError } = useSponsored({
    categoryId,
    limit,
    enabled: !provided,
  });
  const { mutate: reportEvent } = useReportAdEvent();

  // One impression per placement, however many times React renders it.
  const seen = useRef(new Set());

  const sponsored = provided ? placements : (data?.sponsored ?? NO_PLACEMENTS);

  useEffect(() => {
    for (const entry of sponsored) {
      const key = entry.placement?.placementId;
      if (!key || seen.current.has(key)) continue;
      seen.current.add(key);
      reportEvent({ placement: entry.placement, type: 'IMPRESSION' });
    }
  }, [sponsored, reportEvent]);

  // An ad strip is decoration. A failure renders nothing rather than an error —
  // the page below it is a perfectly good catalogue without it.
  if ((!provided && (isPending || isError)) || sponsored.length === 0) return null;

  return (
    <section
      aria-label="Sponsored products"
      className={`flex flex-col gap-3 rounded-card border border-border-subtle bg-surface-muted p-4 ${className ?? ''}`}
    >
      <header className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Sponsored</h2>
        <p className="text-xs text-muted">
          Paid placement by the seller. It does not affect the ranking below.
        </p>
      </header>

      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {sponsored.map((entry) => (
          <li key={entry.placement.placementId}>
            <Link
              to={`/products/${entry.product.id}`}
              className="flex h-full flex-col gap-2 rounded-lg border border-border-subtle bg-surface p-3 no-underline transition-colors hover:border-brand-200"
              onClick={() => {
                // Fired, not awaited — navigation happens immediately.
                reportEvent({ placement: entry.placement, type: 'CLICK' });
              }}
            >
              <span className="aspect-square w-full overflow-hidden rounded-md bg-surface-muted">
                {entry.product.media?.[0]?.url && (
                  <img
                    src={entry.product.media[0].url}
                    alt=""
                    loading="lazy"
                    className="size-full object-cover"
                  />
                )}
              </span>

              <span className="flex items-start justify-between gap-2">
                <span className="line-clamp-2 text-sm font-medium text-ink">
                  {entry.product.name}
                </span>
                {/* On every card, not only in the heading. A card that gets
                    screenshotted or shared still says what it is. */}
                <Badge tone="neutral">Sponsored</Badge>
              </span>

              {entry.product.b2c && (
                <span className="tabular-nums text-sm font-semibold text-ink">
                  {formatMoney(entry.product.b2c.offerPrice ?? entry.product.b2c.retailPrice)}
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default SponsoredStrip;
