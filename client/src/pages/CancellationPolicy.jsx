import { Link } from 'react-router-dom';
import env from '@/config/env';
import { legal, hasContactDetails } from '@/config/legal';
import { REFUND_TIMELINE } from '@/config/business';
import { OperatorContact } from '@/components/legal/OperatorContact';
import { LegalPageLayout, List, P, Term } from '@/components/legal/LegalPageLayout';
import { RelatedPolicies } from '@/components/legal/RelatedPolicies';

/**
 * ==========================================================================
 *  CANCELLATION POLICY
 * ==========================================================================
 *
 * A public page: anybody may read it before they buy.
 *
 * The cancellation sections of the former "Refund & Cancellation Policy",
 * unchanged in substance, on their own page (approved 19 December 2026).
 * EVERY RULE HERE IS ONE THE SERVER ENFORCES:
 *
 *   who may cancel, and until when   order.service `CUSTOMER_CANCELLABLE`,
 *                                    fulfillment.service `BUYER_CANCELLABLE`
 *                                    and `SELLER_CANCELLABLE`
 *   what a cancellation refunds      fulfillment.service `cancelB2BOrder`
 *   cash on delivery                 cashOnDelivery.service
 *
 * A confirmed retail order cannot be cancelled by the customer (owner's
 * decision, 19 December 2026); the customer can contact support about it.
 * There is no cancellation fee, so none is stated.
 *
 * This is a working draft. It is not legal advice and has not been reviewed by
 * a lawyer.
 */

const SECTIONS = [
  {
    id: 'overview',
    title: 'Overview',
    body: (
      <>
        <P>
          This policy explains when an order placed on {env.APP_NAME} can be cancelled, and by
          whom. It applies to retail orders and to wholesale (B2B) orders, which follow different
          rules where stated. Read it together with the{' '}
          <Link to="/terms">Terms &amp; Conditions</Link>, the{' '}
          <Link to="/refund-policy">Refund Policy</Link> and the{' '}
          <Link to="/return-replacement-policy">Return &amp; Replacement Policy</Link>.
        </P>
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
    id: 'before-confirmation',
    title: 'Before the Seller Confirms (Retail)',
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
      </>
    ),
  },
  {
    id: 'after-confirmation',
    title: 'After the Seller Confirms (Retail)',
    body: (
      <P>
        Once a retail order is confirmed — because your online payment was verified, or because you
        chose cash on delivery — it is with the seller and can no longer be cancelled from your
        account. You can contact us with your order number. The seller may still cancel it, as
        described under &ldquo;Seller-Initiated Cancellation&rdquo;.
      </P>
    ),
  },
  {
    id: 'after-dispatch',
    title: 'After Dispatch',
    body: (
      <P>
        An order that has been packed, shipped or delivered cannot be cancelled. For a problem with
        a delivered product, see the{' '}
        <Link to="/return-replacement-policy">Return &amp; Replacement Policy</Link>.
      </P>
    ),
  },
  {
    id: 'customised-products',
    title: 'Customised or Made-to-Order Products',
    body: (
      <P>
        For a product that is customised or made to your order, the seller&rsquo;s terms shown on
        the product page apply.
      </P>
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
          Refunds and Disputes&rdquo; in the <Link to="/refund-policy">Refund Policy</Link> for
          what is available after that.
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
      </>
    ),
  },
  {
    id: 'platform-intervention',
    title: 'Platform Intervention',
    body: (
      <P>
        An order containing items from more than one seller cannot be cancelled by any one of
        those sellers; it is handled by the platform. The platform can review an order and act to
        resolve a problem.
      </P>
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
          stage it has reached. What you can do instead depends on the order: see the{' '}
          <Link to="/return-replacement-policy">Return &amp; Replacement Policy</Link>, the{' '}
          <Link to="/refund-policy">Refund Policy</Link> and &ldquo;Contact / Support&rdquo;
          below.
        </P>
      </>
    ),
  },
  {
    id: 'refund-after-cancellation',
    title: 'Refund After Cancellation',
    body: (
      <P>
        When a paid order is cancelled, the refund follows the{' '}
        <Link to="/refund-policy">Refund Policy</Link>: we initiate it within{' '}
        {REFUND_TIMELINE.initiatedWithinBusinessDays} business days of the cancellation, and once
        the payment provider has processed it, banks usually credit it within{' '}
        {REFUND_TIMELINE.bankCreditBusinessDays} business days.
      </P>
    ),
  },
  {
    id: 'related',
    title: 'Related Policies',
    body: <RelatedPolicies current="/cancellation-policy" />,
  },
  {
    id: 'changes',
    title: 'Changes to This Policy',
    body: (
      <P>
        We may update this policy, for example when the platform changes how cancellations work.
        The current version is always the one published on this page
        {legal.cancellationPolicyLastUpdated ? ', and the date at the top shows when it last changed' : ''}.
        This policy does not limit any right you have under applicable consumer law.
      </P>
    ),
  },
  {
    id: 'contact',
    title: 'Contact / Support',
    body: hasContactDetails ? (
      <>
        <P>Questions about a cancellation can be sent to:</P>
        <OperatorContact />
      </>
    ) : (
      <P>
        Contact details for support will be published here. Until they are, the order page in your
        account shows what can be done with each order.
      </P>
    ),
  },
];

export function CancellationPolicy() {
  return (
    <LegalPageLayout
      eyebrow="Legal"
      title="Cancellation Policy"
      description={`When an order on ${env.APP_NAME} can be cancelled, and by whom.`}
      lastUpdated={legal.cancellationPolicyLastUpdated}
      sections={SECTIONS}
      testId="cancellation-policy"
    />
  );
}

export default CancellationPolicy;
