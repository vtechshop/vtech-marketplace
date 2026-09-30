import { formatMoney, formatRate } from '@/lib/money';
import { cn } from '@/lib/cn';
import { tierRange } from '@/features/b2b/wholesale';
import { counterpartyLabel, shortDate, totalQuantity, unitWord } from './rfqDisplay';

/**
 * A set of commercial terms — one version in the negotiation — as a reader
 * checks it: what each line costs, what is added, the total, and the terms that
 * came with the price.
 *
 * Every figure is the server's. Nothing here multiplies or adds: the version
 * already carries each line's subtotal and tax and the totals, computed from the
 * product's own tax rate, so this can never disagree with the order it becomes.
 */
export function TermsBreakdown({ version, className }) {
  const { totals, terms } = version;

  return (
    <div className={cn('flex flex-col gap-3 text-sm', className)}>
      <ul className="flex flex-col divide-y divide-border-subtle">
        {version.lines.map((line) => (
          <li key={line.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5 first:pt-0">
            <span className="min-w-0 break-words text-ink">
              {version.lines.length > 1 && <span className="block font-medium">{line.name}</span>}
              <span className="tabular-nums text-ink-soft">
                {line.quantity} {unitWord(line.unit, line.quantity)} × {formatMoney(line.unitPrice)}
              </span>
            </span>
            <span className="tabular-nums font-medium text-ink">{formatMoney(line.lineSubtotal)}</span>
          </li>
        ))}
      </ul>

      <dl className="flex flex-col gap-1 border-t border-border-subtle pt-2">
        <Row label="Subtotal" value={formatMoney(totals.subtotal)} />
        <Row
          label={taxLabel(version)}
          value={formatMoney(totals.taxTotal)}
        />
        <Row label="Shipping" value={totals.deliveryTotal > 0 ? formatMoney(totals.deliveryTotal) : 'Included'} />
        {totals.discountTotal > 0 && <Row label="Discount" value={`− ${formatMoney(totals.discountTotal)}`} />}
        <div className="mt-1 flex items-baseline justify-between gap-3 border-t border-border-subtle pt-2">
          <dt className="font-semibold text-ink">Total</dt>
          <dd className="text-base font-bold tabular-nums text-ink">{formatMoney(totals.grandTotal)}</dd>
        </div>
      </dl>

      <TermsList terms={terms} />
    </div>
  );
}

/** "Tax (18%)" when every line shares one rate, "Tax" otherwise. */
function taxLabel(version) {
  const rates = [...new Set(version.lines.map((line) => line.taxRateBasisPoints))];
  return rates.length === 1 && rates[0] > 0 ? `Tax (${formatRate(rates[0])})` : 'Tax';
}

function Row({ label, value }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className="tabular-nums text-ink">{value}</dd>
    </div>
  );
}

/** The terms that came with the price. Only those that were set — nothing is shown as blank. */
export function TermsList({ terms, className }) {
  const entries = [
    ['Lead time', terms.deliveryDays != null ? `${terms.deliveryDays} days` : null],
    ['Valid until', terms.validUntil ? shortDate(terms.validUntil) : null],
    ['Payment', terms.paymentTerms],
    ['Delivery', terms.deliveryTerms],
    ['Advance', terms.advancePercentBasisPoints > 0 ? formatRate(terms.advancePercentBasisPoints) : null],
    ['Packaging', terms.packaging],
    ['Warranty', terms.warranty],
    ['Notes', terms.notes],
  ].filter(([, value]) => value);

  if (entries.length === 0) return null;

  return (
    <dl className={cn('grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border-subtle pt-2', className)}>
      {entries.map(([label, value]) => (
        <div key={label} className={cn('min-w-0', String(value).length > 28 && 'col-span-2')}>
          <dt className="text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-muted">{label}</dt>
          <dd className="break-words text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * THE CURRENT QUOTATION — the terms on the table, and the actions on them.
 *
 * Leads with what a buyer compares first — the unit price and the total — then
 * everything that makes up the total, the published MOQ and volume pricing for
 * reference, and who is offering it. `children` are the actions, so each side
 * puts its own buttons under the same card.
 */
export function QuotationCard({ audience, version, rfq, publishedTerms, counterparty, eyebrow, children }) {
  const first = version.lines[0];
  const single = version.lines.length === 1;
  const quantity = totalQuantity(version.lines);
  const rfqLine = rfq.lines.find((line) => line.productId === first.productId) ?? rfq.lines[0];
  const published = publishedTerms?.[first.productId] ?? null;
  const moq = published?.moq ?? rfqLine?.moqAtRequest ?? null;
  const unit = first.unit ?? rfqLine?.moqUnit;

  const byline =
    version.authorType === 'BUYER'
      ? audience === 'BUYER'
        ? 'Your counter-offer'
        : 'Buyer’s counter-offer'
      : version.kind === 'FINAL'
        ? audience === 'SELLER'
          ? 'Your final offer'
          : 'Final offer'
        : audience === 'SELLER'
          ? 'Your quotation'
          : 'Supplier’s quotation';

  return (
    <section
      aria-labelledby="current-quotation"
      className="flex flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-soft"
    >
      <header className="flex flex-col gap-0.5 border-b border-border-subtle bg-surface-muted px-4 py-3 sm:px-5">
        <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-trade-700">{eyebrow ?? 'Current quotation'}</p>
        <h2 id="current-quotation" className="font-sans text-base font-semibold tracking-normal text-ink">
          {byline} <span className="font-normal text-muted">· v{version.version}</span>
        </h2>
      </header>

      <div className="flex flex-col gap-4 px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            {single ? (
              <p className="text-2xl font-bold tabular-nums tracking-tight text-ink">
                {formatMoney(first.unitPrice)}
                <span className="text-sm font-medium text-muted"> / {unitWord(unit, 1)}</span>
              </p>
            ) : (
              <p className="text-sm text-ink-soft">{version.lines.length} products</p>
            )}
            <p className="text-sm tabular-nums text-ink-soft">
              {quantity} {unitWord(unit, quantity)}
            </p>
          </div>
          <div className="text-right">
            <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-muted">Estimated total</p>
            <p className="text-lg font-bold tabular-nums text-ink">{formatMoney(version.totals.grandTotal)}</p>
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border-subtle bg-border-subtle text-sm">
          <Fact label="MOQ" value={moq != null ? `${moq} ${unitWord(unit, moq)}` : null} />
          <Fact label="Lead time" value={version.terms.deliveryDays != null ? `${version.terms.deliveryDays} days` : null} />
          <Fact label={taxLabel(version)} value={formatMoney(version.totals.taxTotal)} />
          <Fact label="Shipping" value={version.totals.deliveryTotal > 0 ? formatMoney(version.totals.deliveryTotal) : 'Included'} />
          <Fact label="Valid until" value={version.terms.validUntil ? shortDate(version.terms.validUntil) : null} wide />
        </dl>

        {!single && <TermsBreakdown version={version} />}
        {single && (
          <TermsList
            terms={{ ...version.terms, deliveryDays: null, validUntil: null }}
            className="border-t-0 pt-0"
          />
        )}

        {published?.tierPrices?.length > 0 && (
          <div className="flex flex-col gap-1">
            <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-muted">
              Published volume pricing
            </p>
            <table className="w-full text-sm">
              <caption className="sr-only">The supplier’s published price bands for this product</caption>
              <thead className="sr-only">
                <tr>
                  <th scope="col">Quantity</th>
                  <th scope="col">Unit price</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {published.tierPrices.map((tier) => (
                  <tr key={`${tier.minQuantity}-${tier.maxQuantity ?? 'up'}`}>
                    <td className="py-1 tabular-nums text-ink-soft">{tierRange(tier)}</td>
                    <td className="py-1 text-right tabular-nums text-ink">{formatMoney(tier.unitPrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {version.message && (
          <blockquote className="rounded-lg border-l-4 border-trade-300 bg-surface-muted px-3 py-2 text-sm text-ink-soft">
            “{version.message}”
          </blockquote>
        )}

        {audience === 'BUYER' && (
          <p className="text-xs text-muted">
            Supplier: <span className="font-semibold text-ink-soft">{counterpartyLabel(counterparty, audience)}</span>
          </p>
        )}
      </div>

      {children && <div className="flex flex-col gap-2 border-t border-border-subtle px-4 py-4 sm:px-5">{children}</div>}
    </section>
  );
}

function Fact({ label, value, wide = false }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-0.5 bg-surface px-3 py-2', wide && 'col-span-2')}>
      <dt className="text-[0.625rem] font-semibold uppercase tracking-[0.06em] text-muted">{label}</dt>
      <dd className={cn('break-words tabular-nums', value ? 'font-semibold text-ink' : 'text-muted')}>{value ?? 'Not stated'}</dd>
    </div>
  );
}
