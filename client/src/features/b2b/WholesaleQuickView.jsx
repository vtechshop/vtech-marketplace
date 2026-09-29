import { QuickViewDetailsLink, QuickViewShell } from '@/features/catalog/QuickView';
import { formatMoney, formatRate } from '@/lib/money';
import { RequestQuoteAction } from './RequestQuoteAction';
import { WholesaleBadges, WholesaleTerm } from './WholesaleProductCard';
import { tierRange, unitLabel } from './wholesale';

/**
 * A wholesale listing's terms without leaving the catalogue — the retail quick
 * view's dialog (`QuickViewShell`), carrying the supplier's published position:
 * unit price, tax, minimum order, lead time, availability and the volume
 * tiers, then "Request a quote" and "View details".
 *
 * Everything shown is the listing's own product object, the one its card was
 * drawn from, so opening it costs no request and cannot disagree with the
 * card. Nothing here is a price anyone is charged: what a buyer pays is agreed
 * on the quotation.
 */
export function WholesaleQuickView({ product, onClose }) {
  const b2b = product.b2b ?? {};
  const tiers = b2b.tierPrices ?? [];
  const summary = product.shortDescription || product.description;

  return (
    <QuickViewShell product={product} onClose={onClose}>
      <div className="flex flex-col gap-1">
        <p className="text-xs font-semibold uppercase tracking-[0.08em] text-trade-700">Wholesale price</p>
        {b2b.wholesalePrice != null ? (
          <p className="text-2xl font-bold tabular-nums tracking-tight text-ink">
            {formatMoney(b2b.wholesalePrice)}
            <span className="text-sm font-normal text-muted"> / {unitLabel(b2b)}</span>
          </p>
        ) : (
          <p className="text-sm text-muted">Price on request</p>
        )}
        {b2b.taxRateBasisPoints > 0 && (
          <p className="text-xs text-muted">Plus {formatRate(b2b.taxRateBasisPoints)} tax</p>
        )}
        <WholesaleBadges b2b={b2b} className="mt-1" />
      </div>

      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-trade-100 bg-trade-100 text-xs">
        <WholesaleTerm label="Minimum order" value={b2b.moq != null ? `${b2b.moq} ${unitLabel(b2b, b2b.moq)}` : null} />
        <WholesaleTerm label="Lead time" value={b2b.leadTimeDays != null ? `${b2b.leadTimeDays} days` : null} />
      </dl>

      {tiers.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Volume pricing</p>
          <table className="w-full text-sm">
            <thead className="sr-only">
              <tr>
                <th scope="col">Quantity</th>
                <th scope="col">Unit price</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {tiers.map((tier) => (
                <tr key={`${tier.minQuantity}-${tier.maxQuantity ?? 'up'}`}>
                  <td className="py-1.5 text-ink-soft tabular-nums">
                    {tierRange(tier)} {unitLabel(b2b, 2)}
                  </td>
                  <td className="py-1.5 text-right font-semibold text-ink tabular-nums">{formatMoney(tier.unitPrice)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {product.sku && (
        <p className="text-xs text-muted">
          SKU <span className="font-mono text-ink-soft">{product.sku}</span>
        </p>
      )}

      {summary && <p className="line-clamp-4 text-sm leading-relaxed text-ink-soft">{summary}</p>}

      <RequestQuoteAction product={product} />

      <QuickViewDetailsLink to={`/b2b/products/${product.id}`} />
    </QuickViewShell>
  );
}

export default WholesaleQuickView;
