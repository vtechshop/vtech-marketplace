import { useId, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useOpenConversation, useWholesaleProduct } from '@/features/b2b/useB2B';
import { BecomeBusinessBuyer } from '@/features/b2b/BecomeBusinessBuyer';
import { ProductImage } from '@/features/catalog/ProductImage';
import { warrantyLabel, warrantyProvider } from '@/features/catalog/warranty';
import { ProductReviews } from '@/features/reviews/ProductReviews';
import { publishedPriceFor, tierRange, unitLabel } from '@/features/b2b/wholesale';
import { hasRetailListing, retailPath } from '@/features/catalog/crossMode';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { formatMoney, formatRate } from '@/lib/money';
import { cn } from '@/lib/cn';

/**
 * One wholesale listing, as a B2B buyer sees it — and the way into an RFQ.
 *
 * The terms here are the supplier's PUBLISHED position: a starting point for a
 * quotation, not a price anyone is charged. The minimum order quantity is shown
 * and not enforced — a request may ask below it, and the minimum holds when an
 * agreed quotation becomes an order.
 *
 * There is no "buy now" here, on purpose: wholesale buying on this marketplace
 * goes through a request for quotation, and this page leads into exactly that.
 * The quantity box only works out which published tier a quantity falls in and
 * what that would come to at the published price — an indication, labelled as
 * one, and carried into the RFQ form if the buyer changed it.
 *
 * "Contact supplier": the platform's supplier messaging lives INSIDE an RFQ —
 * a conversation is opened against a request, not against a product. So this
 * page shows whatever contact details the supplier chose to publish on the
 * listing, and otherwise says plainly that the way to talk to them is to
 * request a quote. It never offers a messaging control that does not exist.
 *
 * A retail-only or unpublished listing never reaches this page: the API answers
 * 404 for it, indistinguishable from a missing one.
 */
export function WholesaleProductDetail() {
  const { productId } = useParams();
  const { data: product, isPending, isError, error } = useWholesaleProduct(productId);
  const [activeImage, setActiveImage] = useState(0);
  const [quantityText, setQuantityText] = useState(null);
  const quantityId = useId();
  const { hasPermission } = useAuth();
  const quantityNoteId = useId();

  useDocumentTitle(product?.name ?? 'Wholesale product');

  if (isPending) return <PageLoader label="Loading product…" />;

  if (isError) {
    const notFound = error.status === 404;
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {notFound ? 'Product not available for wholesale' : 'Could not load this product'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {notFound
            ? 'It is no longer offered to wholesale buyers, or the link is wrong.'
            : error.message}
        </p>
        <Link to="/b2b/products">
          <Button variant="secondary">Back to the wholesale catalogue</Button>
        </Link>
      </Container>
    );
  }

  const b2b = product.b2b ?? {};
  const tiers = b2b.tierPrices ?? [];
  const images = product.media?.filter((asset) => asset.kind === 'IMAGE') ?? [];
  const moq = b2b.moq ?? 1;

  // The box starts at the MOQ; what the buyer typed wins once they type.
  const typed = quantityText ?? String(moq);
  const quantity = /^[1-9]\d{0,6}$/.test(typed.trim()) ? Number(typed.trim()) : null;
  const { unitPrice, tier } = quantity ? publishedPriceFor(b2b, quantity) : { unitPrice: null, tier: null };
  const belowMoq = quantity != null && b2b.moq != null && quantity < b2b.moq;
  /**
   * WHO MAY ACT ON WHAT THEY ARE READING.
   *
   * This page is open to every signed-in account now that wholesale browsing
   * is a base right, but `/b2b/rfqs/new` is not: it still answers only to
   * `b2b:quote:request`. Offering the button to everyone would hand a retail
   * shopper a link straight to /forbidden — the page loads, the call to action
   * is right there, and it refuses them. So the action follows the permission
   * while the reading does not.
   */
  const canRequestQuote = hasPermission(PERMISSIONS.B2B_QUOTE_REQUEST);

  /**
   * Same reasoning as the quote button above, for the same reason.
   *
   * The conversation endpoints answer only to `chat:send`, which a plain
   * CUSTOMER does not hold even though they CAN read this page. Showing them a
   * chat button would be a live control that can only ever answer 403.
   */
  const canMessageSupplier = hasPermission(PERMISSIONS.CHAT_SEND);

  const quoteHref =
    quantity != null && quantity !== moq
      ? `/b2b/rfqs/new?productId=${product.id}&quantity=${quantity}`
      : `/b2b/rfqs/new?productId=${product.id}`;

  const contact = Object.entries({
    'Contact person': b2b.contact?.personName,
    Designation: b2b.contact?.designation,
    'Sales manager': b2b.contact?.salesManager,
    'Procurement contact': b2b.contact?.procurementContact,
    Email: b2b.contact?.email,
    Phone: b2b.contact?.phone,
    WhatsApp: b2b.contact?.whatsapp,
    'Business hours': b2b.contact?.businessHours,
  }).filter(([, value]) => value);

  const terms = Object.entries({
    Quality: b2b.terms?.quality,
    Delivery: b2b.terms?.delivery,
    Payment: b2b.terms?.payment,
    Packaging: b2b.terms?.packaging,
    Cancellation: b2b.terms?.cancellation,
    Notes: b2b.terms?.notes,
  }).filter(([, value]) => value);

  return (
    <Container className="flex flex-col gap-8">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/b2b">Wholesale Home</Link>
        <span aria-hidden="true"> / </span>
        <Link to="/b2b/products">Wholesale catalogue</Link>
        <span aria-hidden="true"> / </span>
        <span className="text-ink">{product.name}</span>
      </nav>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-10">
        <div className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-36 lg:self-start">
          <div className="relative aspect-square overflow-hidden rounded-[1.5rem] bg-surface ring-1 ring-trade-200">
            <ProductImage
              src={images[activeImage]?.url}
              alt={images[activeImage]?.alt || product.name}
              loading="eager"
              label="No image available"
              sizes="(min-width: 1024px) 50vw, 100vw"
            />
          </div>
          {images.length > 1 && (
            <ul className="flex flex-wrap gap-2">
              {images.map((image, index) => (
                <li key={image.url}>
                  <button
                    type="button"
                    onClick={() => setActiveImage(index)}
                    aria-label={`View image ${index + 1}`}
                    aria-current={index === activeImage}
                    className={cn(
                      'size-16 cursor-pointer overflow-hidden rounded-lg border-2 bg-surface',
                      index === activeImage ? 'border-trade-700' : 'border-trade-100',
                    )}
                  >
                    <ProductImage src={image.url} compact />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <div>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold uppercase tracking-[0.1em] text-trade-700">
              <span>Wholesale listing</span>
              {product.brand && <span className="text-muted">{product.brand}</span>}
            </p>
            <h1 className="mt-1.5 text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
              {product.name}
            </h1>
            <p className="mt-1 font-mono text-xs text-muted">SKU {product.sku}</p>
            {product.shortDescription && (
              <p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-soft">{product.shortDescription}</p>
            )}
          </div>

          <div className="flex flex-col gap-5 rounded-[1.25rem] border border-trade-200 bg-surface p-5 shadow-soft">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.08em] text-trade-700">Wholesale price</p>
                {b2b.wholesalePrice != null ? (
                  <p className="font-display text-[2rem] leading-tight font-semibold tracking-tight tabular-nums text-ink">
                    {formatMoney(b2b.wholesalePrice)}
                    <span className="text-base font-normal text-muted"> / {unitLabel(b2b)}</span>
                  </p>
                ) : (
                  <p className="text-sm text-muted">Price on request</p>
                )}
                {b2b.taxRateBasisPoints > 0 && (
                  <p className="text-xs text-muted">Plus {formatRate(b2b.taxRateBasisPoints)} tax</p>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {b2b.readyStock && <Chip tone="success">Ready stock</Chip>}
                {b2b.madeToOrder && <Chip tone="trade">Made to order</Chip>}
                {b2b.sampleAvailable && <Chip tone="trade">Samples available</Chip>}
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-trade-100 bg-trade-100 sm:grid-cols-3">
              <Term label="Minimum order" value={b2b.moq != null ? `${b2b.moq} ${unitLabel(b2b, b2b.moq)}` : null} />
              <Term label="Lead time" value={b2b.leadTimeDays != null ? `${b2b.leadTimeDays} days` : null} />
              <Term
                label="Availability"
                value={b2b.readyStock ? 'Ships from stock' : b2b.madeToOrder ? 'Made to order' : null}
              />
            </dl>

            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={quantityId} className="text-sm font-semibold text-ink">
                    Quantity
                  </label>
                  <input
                    id={quantityId}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    step={1}
                    value={typed}
                    onChange={(event) => setQuantityText(event.target.value)}
                    aria-describedby={quantityNoteId}
                    aria-invalid={quantity == null ? true : undefined}
                    className="h-11 w-28 rounded-full border border-border-strong bg-surface px-4 text-center text-[0.9375rem] font-semibold tabular-nums text-ink focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
                  />
                </div>
                {quantity != null && unitPrice != null && (
                  <div className="flex flex-col pb-1">
                    <span className="text-xs text-muted">
                      {tier ? `Tier ${tierRange(tier)}` : 'Base price'} · {formatMoney(unitPrice)} each
                    </span>
                    <span className="font-display text-lg font-semibold tabular-nums text-ink">
                      ≈ {formatMoney(unitPrice * quantity)}
                    </span>
                  </div>
                )}
              </div>
              <p id={quantityNoteId} className={cn('text-xs', quantity == null || belowMoq ? 'text-warning' : 'text-muted')}>
                {quantity == null
                  ? 'Enter a whole number of units.'
                  : belowMoq
                    ? `Below the supplier’s ${b2b.moq}-${unitLabel(b2b)} minimum. A quotation request needs at least ${b2b.moq}.`
                    : 'An indication at the published price. The price you pay is agreed on the quotation.'}
              </p>
            </div>

            {!canRequestQuote ? (
              /*
                Browse-only. The terms above are all readable; the action is
                not this account's. Said plainly, with the supplier details —
                which ARE on this page — still within reach, rather than
                showing a button that leads to /forbidden.
              */
              <div className="flex flex-col gap-3">
                <Alert tone="info">
                  You can compare wholesale terms with this account. Requesting a quote needs a
                  business buyer account.
                </Alert>
                <BecomeBusinessBuyer />
                <a
                  href="#supplier"
                  className="inline-flex h-12 w-fit items-center justify-center rounded-full border border-border-strong bg-surface px-5 text-[0.9375rem] font-semibold text-ink no-underline transition-colors hover:border-ink/35 hover:no-underline"
                >
                  Contact supplier
                </a>
              </div>
            ) : b2b.rfqEnabled ? (
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to={quoteHref}
                  className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-full bg-brand-600 px-7 text-[0.9375rem] font-semibold whitespace-nowrap text-white no-underline shadow-soft transition-colors hover:bg-brand-700 hover:no-underline sm:flex-none"
                >
                  Request a quote
                </Link>
                <a
                  href="#supplier"
                  className="inline-flex h-12 items-center justify-center rounded-full border border-border-strong bg-surface px-5 text-[0.9375rem] font-semibold text-ink no-underline transition-colors hover:border-ink/35 hover:no-underline"
                >
                  Contact supplier
                </a>
              </div>
            ) : (
              <Alert tone="info">This supplier is not taking quotation requests for this product.</Alert>
            )}
          </div>

          {/*
            THE SAME PRODUCT, ON THE STOREFRONT — offered only when this
            product is actually sold retail, which `channels` on the product
            already says. The retail page is public, so there is nothing to
            gate here. Quieter than "Request a quote", which stays this page's
            action.
          */}
          {hasRetailListing(product) && (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[1.25rem] border border-border-subtle bg-surface px-5 py-4">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink">Also available for retail</p>
                <p className="text-xs text-muted">
                  Buy single units at the storefront price, without a quotation.
                </p>
              </div>
              <Link
                to={retailPath(product)}
                className="inline-flex h-10 shrink-0 items-center justify-center rounded-full border border-border-strong bg-surface px-4 text-sm font-semibold text-ink no-underline transition-colors hover:border-ink/35 hover:no-underline"
              >
                View retail pricing
              </Link>
            </div>
          )}

          <ol aria-label="How wholesale buying works" className="grid gap-2 text-sm sm:grid-cols-5">
            {['Request a quote', 'Supplier quotes', 'Review & counter', 'Accept', 'B2B order'].map((step, index) => (
              <li
                key={step}
                className="flex items-center gap-2 rounded-xl border border-trade-200 bg-surface px-3 py-2 sm:flex-col sm:items-start sm:gap-1"
              >
                <span
                  aria-hidden="true"
                  className="grid size-6 shrink-0 place-items-center rounded-full bg-trade-900 text-xs font-bold text-white"
                >
                  {index + 1}
                </span>
                <span className="font-medium text-ink">{step}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {tiers.length > 0 && (
          <Card>
            <Card.Header
              title="Tier pricing"
              description="Published per-unit prices by quantity. A quotation may differ."
            />
            <Card.Body className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">
                    <th scope="col" className="py-2 font-medium">Quantity</th>
                    <th scope="col" className="py-2 text-right font-medium">Unit price</th>
                    <th scope="col" className="py-2 text-right font-medium">Saving vs base</th>
                  </tr>
                </thead>
                <tbody>
                  {tiers.map((band) => {
                    const current = tier?.minQuantity === band.minQuantity;
                    const saving =
                      b2b.wholesalePrice != null && band.unitPrice < b2b.wholesalePrice
                        ? Math.round(((b2b.wholesalePrice - band.unitPrice) / b2b.wholesalePrice) * 100)
                        : 0;
                    return (
                      <tr
                        key={band.minQuantity}
                        aria-current={current ? 'true' : undefined}
                        className={cn('border-t border-border-subtle', current && 'bg-trade-50 font-semibold')}
                      >
                        <td className="py-2.5 pl-1 tabular-nums text-ink">
                          {tierRange(band)} {unitLabel(b2b, 2)}
                          {current && <span className="ml-2 text-xs font-semibold text-trade-700">Your quantity</span>}
                        </td>
                        <td className="py-2.5 text-right tabular-nums text-ink">{formatMoney(band.unitPrice)}</td>
                        <td className="py-2.5 pr-1 text-right tabular-nums text-muted">{saving > 0 ? `${saving}%` : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Card.Body>
          </Card>
        )}

        <Card>
          <Card.Header title="Supply and delivery terms" />
          <Card.Body>
            <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
              <Field label="Lead time" value={b2b.leadTimeDays != null ? `${b2b.leadTimeDays} days` : 'Not stated'} />
              <Field label="Ready stock" value={b2b.readyStock ? 'Yes' : 'No'} />
              <Field
                label="Warranty"
                value={
                  warrantyLabel(product.warranty)
                    ? [warrantyLabel(product.warranty), warrantyProvider(product.warranty)].filter(Boolean).join(' · ')
                    : 'Not specified'
                }
              />
              {b2b.deliveryTimeDays != null && <Field label="Delivery time" value={`${b2b.deliveryTimeDays} days`} />}
              {b2b.maxOrderQuantity != null && (
                <Field label="Largest order" value={`${b2b.maxOrderQuantity} ${unitLabel(b2b, b2b.maxOrderQuantity)}`} />
              )}
              {b2b.deliveryLocations?.length > 0 && <Field label="Delivers to" value={b2b.deliveryLocations.join(', ')} />}
              {b2b.shippingTerms && <Field label="Shipping terms" value={b2b.shippingTerms} />}
              {b2b.minimumShippingQuantity != null && <Field label="Minimum shipment" value={String(b2b.minimumShippingQuantity)} />}
              {b2b.paymentTerms && <Field label="Payment terms" value={b2b.paymentTerms} />}
              {b2b.advancePaymentRequired && (
                <Field
                  label="Advance payment"
                  value={b2b.advancePercentBasisPoints > 0 ? `${formatRate(b2b.advancePercentBasisPoints)} up front` : 'Required'}
                />
              )}
              {b2b.creditAvailable && <Field label="Credit" value={b2b.creditTerms || 'Available'} />}
              {b2b.wholesalePackaging && <Field label="Packaging" value={b2b.wholesalePackaging} />}
              {b2b.packSize && <Field label="Pack size" value={b2b.packSize} />}
              {b2b.unitsPerCarton != null && <Field label="Units per carton" value={String(b2b.unitsPerCarton)} />}
              {b2b.productionCapacity && <Field label="Production capacity" value={b2b.productionCapacity} />}
              {b2b.sampleAvailable && (
                <Field
                  label="Samples"
                  value={b2b.samplePriceMinor != null ? `Available · ${formatMoney(b2b.samplePriceMinor)}` : 'Available'}
                />
              )}
            </dl>
            {product.warranty?.coverage && (
              <p className="mt-4 text-sm leading-relaxed text-ink-soft">
                <span className="font-semibold text-ink">Warranty coverage: </span>
                {product.warranty.coverage}
              </p>
            )}
          </Card.Body>
        </Card>

        <Card id="supplier" className="scroll-mt-40">
          <Card.Header title="Supplier" />
          <Card.Body className="flex flex-col gap-4">
            {contact.length > 0 ? (
              <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                {contact.map(([label, value]) => (
                  <Field key={label} label={label} value={value} />
                ))}
              </dl>
            ) : (
              <p className="text-sm leading-relaxed text-ink-soft">
                This supplier has not published contact details on this listing. Requesting a quote
                opens a conversation with them — you can message the supplier from your RFQ.
              </p>
            )}
            {/*
              THE SUPPLIER ACTION — ONE ACTION, WHICH OPENS THE CHAT.

              It reads "More from this supplier" and it opens the buyer ↔
              supplier thread for THIS listing. It is deliberately not a link:
              there is no destination to put in an href, because the
              conversation id is only known once the server has answered, so
              this asks and then goes where it is told.

              It no longer navigates to `/b2b/products?seller=…`. A buyer on
              this page is already looking at the item they want; the question
              they have is about that item, and it goes to the supplier who
              listed it.
            */}
            {canMessageSupplier && <SupplierChatAction productId={product.id} />}
          </Card.Body>
        </Card>

        {terms.length > 0 && (
          <Card>
            <Card.Header title="Supplier's terms" />
            <Card.Body>
              <dl className="flex flex-col gap-4">
                {terms.map(([label, value]) => (
                  <Field key={label} label={label} value={value} />
                ))}
              </dl>
            </Card.Body>
          </Card>
        )}

        {product.specifications?.length > 0 && (
          <Card>
            <Card.Header title="Specifications" />
            <Card.Body className="overflow-x-auto">
              <table className="w-full text-sm">
                <tbody>
                  {product.specifications.map((spec) => (
                    <tr key={spec.key} className="border-b border-border-subtle last:border-0">
                      <th scope="row" className="py-2.5 pr-4 text-left font-medium text-muted">{spec.key}</th>
                      <td className="py-2.5 text-ink">{spec.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card.Body>
          </Card>
        )}

        {product.features?.length > 0 && (
          <Card>
            <Card.Header title="Key features" />
            <Card.Body>
              <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-ink">
                {product.features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
            </Card.Body>
          </Card>
        )}

        {product.description && (
          <Card className="lg:col-span-2">
            <Card.Header title="About this product" />
            <Card.Body>
              <p className="max-w-3xl whitespace-pre-line text-sm text-ink">{product.description}</p>
            </Card.Body>
          </Card>
        )}
      </div>

      {/* The product's reviews — the same ones the retail page shows. */}
      <ProductReviews productId={product.id} />
    </Container>
  );
}

function Chip({ tone, children }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-bold uppercase tracking-[0.06em]',
        tone === 'success' ? 'bg-success/10 text-success ring-1 ring-success/25' : 'bg-trade-100 text-trade-900 ring-1 ring-trade-200',
      )}
    >
      {children}
    </span>
  );
}

/** One published headline term; a term left blank reads "Not stated". */
/**
 * ==========================================================================
 *  MESSAGE THIS SUPPLIER
 * ==========================================================================
 *
 * Opens the buyer ↔ supplier thread for THIS listing and goes to it.
 *
 * NO SELLER ID IS SENT. Only the product id goes to the server, which reads
 * the supplier from the listing itself — so the thread is always with the
 * exact supplier of the product on screen, and a tampered request cannot name
 * a different one.
 *
 * SAFE TO CLICK TWICE. `POST /conversations` is idempotent against a unique
 * index on `{buyer, seller, product}`: the second click returns the same
 * thread rather than making another. So this does not look for an existing
 * conversation first — asking and then creating would be two round trips and a
 * race, where the server already answers both questions in one.
 */
function SupplierChatAction({ productId }) {
  const navigate = useNavigate();
  const openConversation = useOpenConversation('customer');

  const open = async () => {
    try {
      const { conversation } = await openConversation.mutateAsync({ productId });
      navigate(`/b2b/messages/${conversation.id}`);
    } catch {
      // Rendered below from the mutation's own error; nothing to do here.
    }
  };

  return (
    <div className="flex flex-col gap-2 self-start">
      {/*
        A <button>, styled as the text action it replaces.

        It performs a write and then decides where to go, so it is not a link
        in any sense a browser would recognise: there is no URL to open in a
        new tab and nothing to prefetch. Rendering it as an anchor would
        promise both. `disabled` while the request is open stops a second
        click, which the server would answer with the same thread anyway.
      */}
      <button
        type="button"
        onClick={open}
        disabled={openConversation.isPending}
        className="inline-flex items-center gap-1 self-start text-sm font-semibold hover:underline disabled:opacity-60"
      >
        {openConversation.isPending ? 'Opening chat…' : 'More from this supplier'}
        <span aria-hidden="true">→</span>
      </button>

      {openConversation.isError && (
        <Alert tone="danger">{openConversation.error.message}</Alert>
      )}
    </div>
  );
}

function Term({ label, value }) {
  return (
    <div className="flex flex-col gap-0.5 bg-surface px-3 py-2.5">
      <dt className="text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-muted">{label}</dt>
      <dd className={cn('text-sm font-semibold', value ? 'text-ink' : 'font-normal text-muted')}>{value ?? 'Not stated'}</dd>
    </div>
  );
}

function Field({ label, value }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className="break-words text-sm text-ink">{value}</dd>
    </div>
  );
}

export default WholesaleProductDetail;
