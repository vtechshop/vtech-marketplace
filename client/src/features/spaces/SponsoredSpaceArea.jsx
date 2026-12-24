import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { formatMoney } from '@/lib/money';
import { ProductImage } from '@/features/catalog/ProductImage';
import { useSpacePlacements } from '@/features/spaces/useSpaces';

/**
 * The reserved sponsored area on a storefront page.
 *
 * A FIXED PLACEMENT, NOT A RANKING
 * --------------------------------
 * One vendor bought this exact space for this exact month at auction. Nothing
 * here filters, reorders or reweights the organic listing below it — the two
 * are independent requests rendering independent lists, which is what keeps a
 * paid placement from quietly becoming a search result.
 *
 * NOTHING IS REPORTED BACK
 * ------------------------
 * Unlike the pay-per-click strip beside it, there is no impression beacon and
 * no click event, because there is nothing to bill: the month was paid for in
 * advance. No viewer identity is collected here at all.
 *
 * AN EMPTY MONTH RENDERS NOTHING
 * ------------------------------
 * A space that did not sell — or whose winner had their product unpublished —
 * comes back with `sponsored: null`, and the whole area disappears. It is never
 * filled with another space's booking; every entry carries the space it belongs
 * to, and this component only ever renders the pairing the server sent.
 */
export function SponsoredSpaceArea({ placement, categoryId, className }) {
  const { data, isPending, isError } = useSpacePlacements({ placement, categoryId });

  // No skeleton and no error state: an advertisement is decoration. A shopper
  // who sees nothing has lost nothing, and a spinner in a reserved banner slot
  // is worse than an empty one.
  if (isPending || isError) return null;

  const filled = (data?.spaces ?? []).filter((entry) => entry.sponsored);
  if (filled.length === 0) return null;

  return (
    <section aria-label="Sponsored" className={className}>
      {filled.map(({ space, sponsored }) => {
        // The seller's artwork; without any, the product's own first picture —
        // the same choice the mobile app makes. No picture at all draws none,
        // rather than a "No image" tile inside an advertisement.
        const picture =
          sponsored.imageUrl ??
          sponsored.product?.media?.find((asset) => asset.kind === 'IMAGE')?.url ??
          null;

        return (
          <article
            key={space.id}
            className="flex flex-col gap-3 rounded-card border border-border-subtle bg-surface p-4 sm:flex-row sm:items-center"
          >
            {picture && (
              <div className="h-32 w-full overflow-hidden rounded-lg sm:h-24 sm:w-48">
                <ProductImage src={picture} alt="" sizes="(min-width: 640px) 192px, 100vw" />
              </div>
            )}

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                {/*
                  Labelled, always. The server states the disclosure in the
                  payload too, so a client that renders this cannot claim it did
                  not know what it was showing.
                */}
                <Badge tone="neutral">Sponsored</Badge>
                {sponsored.headline && (
                  <span className="font-medium text-ink">{sponsored.headline}</span>
                )}
              </div>

              {sponsored.subtext && <p className="mt-1 text-sm text-muted">{sponsored.subtext}</p>}

              {sponsored.product && (
                <p className="mt-1 truncate text-sm text-ink">
                  {sponsored.product.name}
                  {sponsored.product.b2c?.retailPrice != null && (
                    <span className="ml-2 text-muted">
                      {formatMoney(sponsored.product.b2c.retailPrice)}
                    </span>
                  )}
                </p>
              )}
            </div>

            {sponsored.product && (
              <Link to={`/products/${sponsored.product.id}`} className="text-sm font-medium">
                View product
              </Link>
            )}
          </article>
        );
      })}
    </section>
  );
}

export default SponsoredSpaceArea;
