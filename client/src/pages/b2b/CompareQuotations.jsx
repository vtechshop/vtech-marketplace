import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/feedback/EmptyState';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useQuotationComparison, useWholesaleProduct } from '@/features/b2b/useB2B';
import { publishedPriceFor, tierRange, unitLabel } from '@/features/b2b/wholesale';
import { quoteTone, quoteLabel } from '@/features/b2b/status';

/**
 * Compare every quotation received against one request.
 *
 * Deliberately a TABLE rather than a set of cards. Comparison is the whole
 * purpose of the page, and comparison means reading down a column: total beside
 * total, lead time beside lead time. Cards would put the same numbers at
 * different heights and make the eye do work the layout should be doing.
 *
 * The cheapest total is marked, and only the total — not "best offer". Lead
 * time and payment terms routinely matter more than price in procurement, and
 * a badge that declares a winner would be the page making a commercial judgment
 * it is not entitled to make.
 */
export function CompareQuotations() {
  const { rfqId } = useParams();
  const { data, isPending, isError, error } = useQuotationComparison(rfqId);

  useDocumentTitle('Compare quotations');

  if (isPending) return <PageLoader label="Loading quotations…" />;

  if (isError) {
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404 ? 'Request not found' : 'Could not load the comparison'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404 ? 'This request does not exist, or it is not yours.' : error.message}
        </p>
        <Link to="/b2b">
          <Button variant="secondary">Back to procurement</Button>
        </Link>
      </Container>
    );
  }

  const { rfq, entries } = data;
  const priced = entries.filter((entry) => entry.currentVersion);
  const cheapest = priced.length
    ? Math.min(...priced.map((entry) => entry.currentVersion.totals.grandTotal))
    : null;

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/b2b?tab=compare" className="hover:underline">
          Procurement
        </Link>{' '}
        /{' '}
        <Link to={`/b2b/rfqs/${rfq.id}`} className="hover:underline">
          {rfq.rfqNumber}
        </Link>{' '}
        / Compare
      </nav>

      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Compare quotations</h1>
        <p className="mt-1 text-sm text-muted">
          {entries.length} {entries.length === 1 ? 'quotation' : 'quotations'} for {rfq.rfqNumber}
        </p>
      </header>

      {entries.length === 0 ? (
        <EmptyState
          title="No quotations yet"
          description="Nothing to compare until a supplier responds to this request."
          action={
            <Link to={`/b2b/rfqs/${rfq.id}`}>
              <Button variant="secondary">Back to the request</Button>
            </Link>
          }
        />
      ) : (
        <Card>
          <Card.Body className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-border-subtle bg-surface-muted text-left text-xs font-semibold uppercase tracking-[0.08em] text-muted">
                  <th className="py-2 pr-4">Quotation</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">Quoted unit prices</th>
                  <th className="py-2 pr-4 text-right">Total</th>
                  <th className="py-2 pr-4 text-right">Lead time</th>
                  <th className="py-2 pr-4">Payment terms</th>
                  <th className="py-2 pr-4">Valid until</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {entries.map(({ quotation, currentVersion }) => {
                  const total = currentVersion?.totals.grandTotal ?? null;
                  return (
                    <tr key={quotation.id} className="border-b border-border-subtle last:border-0">
                      <td className="py-3 pr-4">
                        <Link
                          to={`/b2b/quotations/${quotation.id}`}
                          className="font-medium text-ink hover:underline"
                        >
                          {quotation.quotationNumber}
                        </Link>
                        <span className="block text-xs text-muted">
                          v{quotation.versionCount}
                          {quotation.isFinal ? ' · final' : ''}
                        </span>
                      </td>
                      <td className="py-3 pr-4">
                        <Badge tone={quoteTone(quotation.status)}>
                          {quoteLabel(quotation.status)}
                        </Badge>
                      </td>
                      <td className="py-3 pr-4 align-top">
                        {currentVersion?.lines?.length ? (
                          <ul className="flex flex-col gap-0.5 text-xs">
                            {currentVersion.lines.map((line) => (
                              <li key={line.id} className="tabular-nums text-ink">
                                <span className="font-semibold">{formatMoney(line.unitPrice)}</span>
                                <span className="text-muted"> × {line.quantity} · {line.name}</span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-3 pr-4 text-right">
                        <span
                          className={`tabular-nums ${
                            total === cheapest ? 'font-semibold text-ink' : 'text-ink'
                          }`}
                        >
                          {total != null ? formatMoney(total) : '—'}
                        </span>
                        {total === cheapest && total != null && (
                          <span className="ml-2 align-middle">
                            <Badge tone="success">Lowest total</Badge>
                          </span>
                        )}
                      </td>
                      <td className="py-3 pr-4 text-right tabular-nums text-ink">
                        {currentVersion?.terms.deliveryDays != null
                          ? `${currentVersion.terms.deliveryDays} days`
                          : '—'}
                      </td>
                      <td className="py-3 pr-4 text-ink">
                        {currentVersion?.terms.paymentTerms ?? '—'}
                      </td>
                      <td className="py-3 pr-4 text-ink">
                        {quotation.validUntil
                          ? new Date(quotation.validUntil).toLocaleDateString()
                          : '—'}
                      </td>
                      <td className="py-3 text-right">
                        <Link to={`/b2b/quotations/${quotation.id}`}>
                          <Button variant="secondary" size="sm">
                            Open
                          </Button>
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card.Body>
        </Card>
      )}

      {rfq.lines?.length > 0 && (
        <section aria-labelledby="published-terms" className="flex flex-col gap-3">
          <div>
            <h2 id="published-terms" className="text-lg font-semibold text-ink">
              Published wholesale terms
            </h2>
            <p className="text-sm text-muted">
              What each supplier listing publishes, at the quantity you asked for — the baseline to
              measure a quotation against.
            </p>
          </div>
          <ul className="grid gap-4 lg:grid-cols-2">
            {rfq.lines.map((line) => (
              <li key={line.id}>
                <PublishedTerms line={line} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="text-xs text-muted">
        Only the lowest total is marked. Lead time, payment terms and packaging often matter more
        than price — this page does not rank them for you.
      </p>
    </Container>
  );
}

/**
 * One requested product's PUBLISHED terms, read from the wholesale listing
 * itself: base price, MOQ, the tier the requested quantity falls in, ready
 * stock, lead time and the listed specifications. A listing that is no longer
 * offered for wholesale says so rather than showing stale numbers.
 */
function PublishedTerms({ line }) {
  const { data: product, isPending, isError } = useWholesaleProduct(line.productId);

  if (isPending) {
    return <Card><Card.Body className="text-sm text-muted">Loading {line.name}…</Card.Body></Card>;
  }
  if (isError || !product) {
    return (
      <Card>
        <Card.Body className="text-sm text-muted">
          <span className="font-semibold text-ink">{line.name}</span> is no longer listed for wholesale.
        </Card.Body>
      </Card>
    );
  }

  const b2b = product.b2b ?? {};
  const { unitPrice, tier } = publishedPriceFor(b2b, line.quantity);
  const specs = product.specifications ?? [];

  return (
    <Card className="h-full">
      <Card.Body className="flex flex-col gap-4">
        <div>
          <Link to={`/b2b/products/${product.id}`} className="font-semibold text-ink hover:underline">
            {product.name}
          </Link>
          <p className="text-xs text-muted">
            You asked for {line.quantity} {unitLabel(b2b, line.quantity)}
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
          <Term label="Wholesale price" value={b2b.wholesalePrice != null ? formatMoney(b2b.wholesalePrice) : '—'} />
          <Term
            label={`At ${line.quantity}`}
            value={unitPrice != null ? `${formatMoney(unitPrice)}${tier ? ` (${tierRange(tier)})` : ''}` : '—'}
          />
          <Term
            label="MOQ"
            value={b2b.moq != null ? `${b2b.moq}${line.quantity < b2b.moq ? ' — above your quantity' : ''}` : '—'}
          />
          <Term label="Ready stock" value={b2b.readyStock ? 'Yes' : b2b.madeToOrder ? 'Made to order' : 'No'} />
          <Term label="Lead time" value={b2b.leadTimeDays != null ? `${b2b.leadTimeDays} days` : '—'} />
          <Term label="Price tiers" value={b2b.tierPrices?.length ? String(b2b.tierPrices.length) : 'None'} />
        </dl>
        {specs.length > 0 && (
          <table className="w-full text-xs">
            <caption className="sr-only">Specifications of {product.name}</caption>
            <tbody>
              {specs.slice(0, 6).map((spec) => (
                <tr key={spec.key} className="border-t border-border-subtle">
                  <th scope="row" className="py-1.5 pr-3 text-left font-medium text-muted">{spec.key}</th>
                  <td className="py-1.5 text-ink">{spec.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card.Body>
    </Card>
  );
}

function Term({ label, value }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs font-semibold uppercase tracking-[0.06em] text-muted">{label}</dt>
      <dd className="font-semibold tabular-nums text-ink">{value}</dd>
    </div>
  );
}

export default CompareQuotations;
