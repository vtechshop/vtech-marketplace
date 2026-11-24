import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import env from '@/config/env';
import { legal, hasContactDetails } from '@/config/legal';

/**
 * ==========================================================================
 *  REFUND & CANCELLATION POLICY
 * ==========================================================================
 *
 * A public page: anybody may read it before they buy.
 *
 * EVERY RULE HERE IS ONE THE SERVER ENFORCES, described in plain words:
 *
 *   who may cancel, and until when   order.service `CUSTOMER_CANCELLABLE`,
 *                                    fulfillment.service `BUYER_CANCELLABLE`
 *                                    and `SELLER_CANCELLABLE`
 *   what a cancellation refunds      fulfillment.service `cancelB2BOrder`
 *   pending / completed / failed     payment.service `refund` and
 *                                    `recordGatewayRefund`
 *   cash on delivery                 cashOnDelivery.service, and
 *                                    payment.service `recordCashRefundDue` /
 *                                    `confirmCashRefund`
 *   returns and replacements         the seller's own `b2c` terms on a product
 *   disputes                         dispute.service
 *
 * If one of those changes, this page changes with it.
 *
 * WHAT THE CODE DOES NOT DO IS NOT PROMISED. There is no refund deadline, no
 * platform-wide return window, no cancellation fee and no in-app return
 * request for a retail order, so the page states none. The order states are
 * named as the buyer sees them, because "before it is packed" is the rule and
 * "before dispatch" is not.
 *
 * This is a working draft. It is not legal advice and has not been reviewed by
 * a lawyer.
 */

const P = ({ children }) => <p className="text-[0.9375rem] leading-relaxed text-ink-soft">{children}</p>;

const List = ({ children }) => (
  <ul className="flex list-disc flex-col gap-2 pl-5 text-[0.9375rem] leading-relaxed text-ink-soft marker:text-muted">
    {children}
  </ul>
);

const Term = ({ children }) => <strong className="font-semibold text-ink">{children}</strong>;

/** The operator's contact block, or nothing at all when none has been supplied. */
const ContactDetails = () => (
  <address className="flex flex-col gap-1 text-[0.9375rem] not-italic leading-relaxed text-ink-soft">
    {legal.entityName && <span className="font-semibold text-ink">{legal.entityName}</span>}
    {legal.address && <span>{legal.address}</span>}
    {legal.supportEmail && (
      <span>
        Email: <a href={`mailto:${legal.supportEmail}`}>{legal.supportEmail}</a>
      </span>
    )}
    {legal.supportPhone && (
      <span>
        Phone: <a href={`tel:${legal.supportPhone.replace(/[^\d+]/g, '')}`}>{legal.supportPhone}</a>
      </span>
    )}
  </address>
);

/** The sections, in the order they are read. `id` is the anchor; it never changes once published. */
const SECTIONS = [
  {
    id: 'overview',
    title: 'Overview',
    body: (
      <>
        <P>
          This policy explains when an order placed on {env.APP_NAME} can be cancelled, when
          money is refunded, and how returns and replacements work. It applies to retail orders
          and to wholesale (B2B) orders, which follow different rules where stated.
        </P>
        <P>
          {env.APP_NAME} is a marketplace: products are sold by independent sellers. Whether a
          product can be returned or replaced is set by its seller. Refunds are sent by the
          platform through the payment provider. This policy should be read together with the{' '}
          <Link to="/terms">Terms &amp; Conditions</Link>.
        </P>
        <P>
          Fees paid by sellers for advertising on the platform are a separate matter between the
          seller and the platform, and are not covered by this policy.
        </P>
      </>
    ),
  },
  {
    id: 'cancellation',
    title: 'Cancellation Policy',
    body: (
      <>
        <P>
          Whether an order can be cancelled depends on how far it has progressed. An order moves
          through these stages: awaiting payment, confirmed, processing, packed, ready to ship,
          shipped, in transit and delivered. The stage an order is at is shown on its page in
          your account.
        </P>
        <P>
          When an order can be cancelled, a <Term>Cancel</Term> button is shown on the order. When
          the button is not shown, the order can no longer be cancelled by you. The platform does
          not charge a cancellation fee.
        </P>
        <P>
          Cancelling an order returns its items to the seller&rsquo;s stock. A cancelled order
          cannot be reopened; you would need to place a new one.
        </P>
      </>
    ),
  },
  {
    id: 'customer-cancellation',
    title: 'Customer Order Cancellation',
    body: (
      <>
        <P>
          You can cancel a retail order yourself, from the order&rsquo;s page, while it is{' '}
          <Term>awaiting payment</Term>, unless an online payment for it is still being verified.
          If no payment was taken, there is nothing to refund.
        </P>
        <P>
          While a payment is being verified, the order cannot be cancelled or paid for again. If
          money has been debited, please do not pay again while we verify the transaction. We tell
          you on the order&rsquo;s page once a payment is confirmed as received, confirmed as
          failed, or refunded.
        </P>
        <P>
          Once a retail order is confirmed — because your online payment was verified, or because
          you chose cash on delivery — it is with the seller and can no longer be cancelled from
          your account. The seller may still cancel it, as described under &ldquo;Seller-Initiated
          Cancellation&rdquo;.
        </P>
      </>
    ),
  },
  {
    id: 'b2b-cancellation',
    title: 'B2B Order Cancellation',
    body: (
      <>
        <P>
          A business buyer can cancel a wholesale order from the order&rsquo;s page while it is{' '}
          <Term>awaiting payment</Term>, <Term>confirmed</Term> or <Term>processing</Term> — that
          is, until the seller has packed it.
        </P>
        <P>
          If the order has already been paid for, cancelling it starts a refund of the full amount
          paid. Once a wholesale order is packed it can no longer be cancelled; see &ldquo;B2B
          Refunds and Disputes&rdquo; for what is available after that.
        </P>
      </>
    ),
  },
  {
    id: 'seller-cancellation',
    title: 'Seller-Initiated Cancellation',
    body: (
      <>
        <P>
          A seller can cancel an order — retail or wholesale — while it is{' '}
          <Term>confirmed</Term> or <Term>processing</Term>, before it is packed. A seller cannot
          cancel an order after that.
        </P>
        <List>
          <li>
            If you paid online, a refund of the full amount paid is started when the seller
            cancels.
          </li>
          <li>
            If you chose cash on delivery and no cash has been collected, the payment is simply
            closed. Nothing is owed by you or to you.
          </li>
        </List>
        <P>
          An order containing items from more than one seller cannot be cancelled by any one of
          those sellers; it is handled by the platform.
        </P>
      </>
    ),
  },
  {
    id: 'cancellation-not-available',
    title: 'When Cancellation Is Not Available',
    body: (
      <>
        <P>An order cannot be cancelled from your account when:</P>
        <List>
          <li>it is a retail order that has been confirmed;</li>
          <li>it is a wholesale order that has been packed, shipped or delivered;</li>
          <li>it has already been cancelled or refunded.</li>
        </List>
        <P>
          When a cancellation is refused, the order is left exactly as it was and you are told the
          stage it has reached. What you can do instead depends on the order: see
          &ldquo;Returns&rdquo;, &ldquo;B2B Refunds and Disputes&rdquo; and &ldquo;How to Request
          a Refund / Return / Cancellation&rdquo;.
        </P>
      </>
    ),
  },
  {
    id: 'returns',
    title: 'Returns',
    body: (
      <>
        <P>
          There is no single return period for the whole platform. Whether a product can be
          returned, and for how many days after delivery, is set by its seller and shown on the
          product page under delivery and returns — either as a return window in days or as
          &ldquo;Not returnable&rdquo;. Some products are not returnable.
        </P>
        <P>
          A seller may also set conditions for a return. Please check the product page before
          you order; the terms that matter are the ones shown there.
        </P>
        <P>
          Your account does not currently include a button for requesting a return on a retail
          order. A return is requested as described under &ldquo;How to Request a Refund / Return
          / Cancellation&rdquo;.
        </P>
      </>
    ),
  },
  {
    id: 'replacements',
    title: 'Replacements',
    body: (
      <P>
        Whether a replacement is offered for a product is also set by its seller, and is shown on
        the product page as &ldquo;Available&rdquo; or &ldquo;Not available&rdquo;. The platform
        does not guarantee a replacement for any product, and your account does not currently
        include a button for requesting one; see &ldquo;How to Request a Refund / Return /
        Cancellation&rdquo;.
      </P>
    ),
  },
  {
    id: 'refund-eligibility',
    title: 'Refund Eligibility',
    body: (
      <>
        <P>Only money that has actually been paid can be refunded. A refund is issued when:</P>
        <List>
          <li>a paid order is cancelled, by a business buyer or by the seller, before it is packed;</li>
          <li>
            a dispute on a wholesale order is decided in the buyer&rsquo;s favour, in full or in
            part;
          </li>
          <li>the platform approves a refund on a paid order.</li>
        </List>
        <P>
          A refund can never be more than the amount paid for the order, less anything already
          refunded on it. Not every order is refundable: an order that was never paid for, or a
          product whose seller does not accept returns, may not qualify.
        </P>
      </>
    ),
  },
  {
    id: 'refund-processing',
    title: 'Refund Processing',
    body: (
      <>
        <P>
          A refund for an order paid online is sent back through the payment provider to the
          payment method you used. The platform does not refund to a different account or method.
        </P>
        <P>
          A refund is treated as complete only when the payment provider confirms that it has been
          processed. Until then it is shown as pending, and the order is not shown as refunded.
        </P>
        <P>
          How long a completed refund then takes to appear in your account depends on the payment
          provider and your bank. The platform does not control that time and does not promise a
          date.
        </P>
        <P>
          The same refund is never sent twice: if a cancellation or a decision is submitted more
          than once, the refund already made is the one that stands.
        </P>
      </>
    ),
  },
  {
    id: 'pending-refunds',
    title: 'Pending Refunds',
    body: (
      <P>
        A refund is pending when the payment provider has accepted the request but has not yet
        confirmed that the money has been sent. Nothing further is needed from you while a refund
        is pending. It is marked complete when the provider confirms it, and the amount is counted
        as refunded only from that point.
      </P>
    ),
  },
  {
    id: 'failed-refunds',
    title: 'Failed Refunds',
    body: (
      <P>
        If the payment provider reports that a refund failed, no money has moved and the platform
        records the refund as failed rather than as paid. The amount remains owed and refundable:
        the platform can issue the refund again. A failed refund does not complete on its own
        later, so if a refund you were expecting is shown as failed, please contact us.
      </P>
    ),
  },
  {
    id: 'payment-methods',
    title: 'Payment Methods and COD',
    body: (
      <>
        <P>
          <Term>Online payment.</Term> The methods offered for an order are the ones shown at
          checkout. If an online payment fails, is cancelled by you, or is not completed before it
          expires, no order is confirmed and the stock held for it is released. The order stays
          awaiting payment, so you can try again or cancel it.
        </P>
        <P>
          <Term>Cash on delivery.</Term> Cash on delivery is not always available. It is offered
          only for retail orders, only when the platform has switched it on, and may be limited to
          orders below a certain value. It is not offered for wholesale orders.
        </P>
        <P>
          A cash-on-delivery order has no online payment to reverse. If it is cancelled before any
          cash is collected, nothing is owed. If cash has been collected and a refund becomes due,
          the refund is recorded as owed to you and is returned in cash by whoever collected it —
          the seller or the platform. It is marked complete only when that person confirms the
          cash has been handed back.
        </P>
      </>
    ),
  },
  {
    id: 'b2b-refunds-disputes',
    title: 'B2B Refunds and Disputes',
    body: (
      <>
        <P>
          <Term>Requesting a refund.</Term> Once a wholesale order that has been paid for is{' '}
          <Term>delivered</Term>, the business buyer can request a refund from the order&rsquo;s
          page, giving a reason. A request does not move any money by itself: it marks the order
          as &ldquo;refund requested&rdquo; so that it can be reviewed.
        </P>
        <P>
          <Term>Opening a dispute.</Term> From the time a wholesale order is shipped, the buyer
          can open a dispute on it — for example because it was not delivered, arrived damaged,
          was the wrong item, was short in quantity, was of poor quality or was late. The buyer
          describes the problem and can add evidence. The seller can respond, and the buyer can
          reply or withdraw the dispute. Only one dispute can be open on an order at a time.
        </P>
        <P>
          <Term>How a dispute ends.</Term> A dispute is decided by the platform&rsquo;s
          administrators. The outcome may be in the buyer&rsquo;s favour, with a refund of what
          remains refundable; partly in the buyer&rsquo;s favour, with a refund of an amount the
          platform decides; or in the seller&rsquo;s favour, with no refund. No particular outcome
          is guaranteed.
        </P>
      </>
    ),
  },
  {
    id: 'partial-refunds',
    title: 'Partial / Adjusted Refunds',
    body: (
      <>
        <P>
          When a paid order is cancelled before it is packed, the refund is for the full amount
          paid for that order, including the tax and any delivery charge that were part of it.
        </P>
        <P>
          A refund for less than the full amount can be issued by the platform — for example when
          a dispute is decided partly in the buyer&rsquo;s favour. The amount of a partial refund
          is decided by the platform for that order; this policy does not fix a formula for it.
          More than one refund can be made on an order, but together they can never exceed the
          amount paid.
        </P>
      </>
    ),
  },
  {
    id: 'restricted-cases',
    title: 'Non-Refundable / Restricted Cases',
    body: (
      <List>
        <li>A product marked &ldquo;Not returnable&rdquo; on its page is not accepted for return.</li>
        <li>An order that was never paid for has nothing to refund.</li>
        <li>
          A refund cannot be requested on a wholesale order before it is delivered; before that,
          the order is cancelled (until it is packed) or disputed (once it is shipped).
        </li>
        <li>
          A dispute cannot be opened before an order is shipped, and a second dispute cannot be
          opened while one is already open on the same order.
        </li>
        <li>A refund is not paid to a payment method other than the one used for the order.</li>
      </List>
    ),
  },
  {
    id: 'seller-terms',
    title: 'Seller-Specific Return and Refund Terms',
    body: (
      <>
        <P>
          Each seller sets, for each product they sell at retail: whether it can be returned, the
          number of days after delivery in which a return is accepted, any conditions for a
          return, and whether a replacement is available. These terms are shown on the product
          page and can differ from one product to another, and from one seller to another.
        </P>
        <P>
          A product page may also show a warranty. A warranty is stated by the seller and is
          provided by the seller or the manufacturer as shown there; where none is shown, none is
          offered through the platform. For a wholesale order, the terms that apply are the ones
          agreed in the accepted quotation.
        </P>
      </>
    ),
  },
  {
    id: 'how-to-request',
    title: 'How to Request a Refund / Return / Cancellation',
    body: (
      <>
        <List>
          <li>
            <Term>To cancel an order</Term> — open the order from your account and choose Cancel,
            while that option is shown.
          </li>
          <li>
            <Term>To request a refund on a delivered wholesale order</Term> — open the order and
            choose &ldquo;Request a refund&rdquo;.
          </li>
          <li>
            <Term>To raise a problem with a shipped or delivered wholesale order</Term> — open the
            order and choose &ldquo;Open a dispute&rdquo;.
          </li>
          <li>
            <Term>To return a retail product, or to ask about a retail order that can no longer be
            cancelled</Term> —{' '}
            {hasContactDetails
              ? 'contact us using the details in the last section of this policy, with your order number.'
              : 'contact the platform’s support with your order number, once contact details are published in the last section of this policy.'}
          </li>
        </List>
        <P>
          You can follow the status of an order, and of any payment or refund on it, from your
          account.
        </P>
      </>
    ),
  },
  {
    id: 'changes',
    title: 'Changes to This Policy',
    body: (
      <P>
        We may update this policy, for example when the platform changes how cancellations or
        refunds work. The current version is always the one published on this page
        {legal.refundPolicyLastUpdated ? ', and the date at the top shows when it last changed' : ''}.
        This policy does not limit any right you have under applicable consumer law.
      </P>
    ),
  },
  {
    id: 'contact',
    title: 'Contact / Support',
    body: hasContactDetails ? (
      <>
        <P>Questions about a cancellation, a return or a refund can be sent to:</P>
        <ContactDetails />
      </>
    ) : (
      <P>
        Contact details for support will be published here. Until they are, the order page in your
        account shows what can be done with each order.
      </P>
    ),
  },
];

export function RefundPolicy() {
  useDocumentTitle('Refund & Cancellation Policy');

  return (
    <Container>
      <div className="mx-auto flex max-w-3xl flex-col gap-6">
        <PageHeader
          eyebrow="Legal"
          title="Refund & Cancellation Policy"
          description={`When an order on ${env.APP_NAME} can be cancelled, returned or refunded.`}
        />

        {legal.refundPolicyLastUpdated && (
          <p className="text-sm text-muted">
            Last updated:{' '}
            <time className="font-semibold text-ink-soft">{legal.refundPolicyLastUpdated}</time>
          </p>
        )}

        <Card>
          <nav aria-labelledby="refund-policy-contents" className="px-5 py-5 sm:px-6">
            <h2
              id="refund-policy-contents"
              className="text-sm font-semibold uppercase tracking-[0.08em] text-muted"
            >
              On this page
            </h2>
            <ol className="mt-3 grid list-decimal gap-x-8 gap-y-1.5 pl-5 text-sm marker:text-muted sm:grid-cols-2">
              {SECTIONS.map((section) => (
                <li key={section.id} className="min-w-0 pl-1">
                  <a href={`#${section.id}`} className="break-words font-medium">
                    {section.title}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        </Card>

        <Card>
          <article className="flex flex-col divide-y divide-border-subtle">
            {SECTIONS.map((section, index) => (
              <section
                key={section.id}
                id={section.id}
                aria-labelledby={`${section.id}-heading`}
                // Clears the sticky header when reached from the contents list.
                className="flex scroll-mt-32 flex-col gap-3 px-5 py-6 sm:px-6"
              >
                <h2
                  id={`${section.id}-heading`}
                  className="text-lg font-semibold leading-snug tracking-tight text-ink sm:text-xl"
                >
                  <span className="mr-2 tabular-nums text-muted">{index + 1}.</span>
                  {section.title}
                </h2>
                {section.body}
              </section>
            ))}
          </article>
        </Card>

        <p className="text-sm text-muted">
          <Link to="/">Back to the storefront</Link>
        </p>
      </div>
    </Container>
  );
}

export default RefundPolicy;
