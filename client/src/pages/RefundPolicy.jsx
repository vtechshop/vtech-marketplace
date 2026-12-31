import { Link } from 'react-router-dom';
import env from '@/config/env';
import { legal, hasContactDetails } from '@/config/legal';
import { REFUND_TIMELINE } from '@/config/business';
import { OperatorContact } from '@/components/legal/OperatorContact';
import { LegalPageLayout, List, P, Term } from '@/components/legal/LegalPageLayout';
import { RelatedPolicies } from '@/components/legal/RelatedPolicies';

/**
 * ==========================================================================
 *  REFUND POLICY
 * ==========================================================================
 *
 * A public page: anybody may read it before they buy.
 *
 * Until 19 December 2026 this was the "Refund & Cancellation Policy". Its
 * cancellation sections are now the Cancellation Policy (`/cancellation-policy`)
 * and its returns and replacements the Return & Replacement Policy
 * (`/return-replacement-policy`); the URL stays, so existing links keep working.
 *
 * EVERY RULE HERE IS ONE THE SERVER ENFORCES, described in plain words:
 *
 *   what a cancellation refunds      fulfillment.service `cancelB2BOrder`
 *   pending / completed / failed     payment.service `refund` and
 *                                    `recordGatewayRefund`
 *   a payment the order no longer    payment.service `settleSurplusCapture`
 *   needs (paid twice)               refunds a second attempt's capture in
 *                                    full; a second capture on the SAME
 *                                    attempt is recorded (`EXTRA_CAPTURE`)
 *                                    and raised for an operator to refund
 *                                    from the gateway
 *   cash on delivery                 cashOnDelivery.service, and
 *                                    payment.service `recordCashRefundDue` /
 *                                    `confirmCashRefund`
 *   disputes                         dispute.service
 *
 * If one of those changes, this page changes with it.
 *
 * THE REFUND TIMELINE is the owner's commitment (5 December 2026,
 * `config/business.js` REFUND_TIMELINE): a refund is initiated within 2
 * business days, and banks usually credit it in 5–7. The bank's part is
 * described as usual, not promised: the platform does not control it.
 *
 * WHO IS RESPONSIBLE (30 December 2026): each seller is responsible for the
 * refunds, returns and replacements of the products it sells, and their costs,
 * subject to applicable law and the payment provider's rules. The platform
 * provides the system, sends refunds through the payment provider and runs the
 * wholesale dispute process; it does not approve or reject a seller's refunds.
 *
 * WHAT THE CODE DOES NOT DO IS NOT PROMISED: no platform-wide return window,
 * no fee, no deduction, and no refund started by a replacement request.
 *
 * This is a working draft. It is not legal advice and has not been reviewed by
 * a lawyer.
 */

/** The sections, in the order they are read. `id` is the anchor; it never changes once published. */
const SECTIONS = [
  {
    id: 'overview',
    title: 'Overview',
    body: (
      <>
        <P>
          This policy explains when money is refunded for an order placed on {env.APP_NAME}, and
          how refunds are sent. It applies to retail orders and to wholesale (B2B) orders, which
          follow different rules where stated.
        </P>
        <P>
          {env.APP_NAME} is a marketplace: products are sold by independent sellers, and each
          seller is responsible for refunds, returns and replacements of the products it sells, and
          for the related costs, subject to applicable law and the payment provider&rsquo;s rules.
          The platform provides the system through which refunds are requested and recorded, and
          sends refunds of online payments through the payment provider. This policy should be read
          together with the <Link to="/terms">Terms &amp; Conditions</Link>, the{' '}
          <Link to="/cancellation-policy">Cancellation Policy</Link> and the{' '}
          <Link to="/return-replacement-policy">Return &amp; Replacement Policy</Link>.
        </P>
        <P>
          Fees paid by sellers for advertising on the platform are a separate matter between the
          seller and the platform, and are not covered by this policy.
        </P>
      </>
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
            a dispute on a wholesale order ends in the buyer&rsquo;s favour, in full or in part;
          </li>
          <li>
            the seller agrees to refund a paid order, or a refund is required by applicable law or
            the payment provider&rsquo;s rules.
          </li>
        </List>
        <P>
          A refund can never be more than the amount paid for the order, less anything already
          refunded on it. Not every order is refundable: an order that was never paid for, or a
          product whose seller does not accept returns, may not qualify.
        </P>
        <P>
          A replacement request does not start a refund. If an approved replacement cannot be sent,
          any refund is decided under this policy.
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
          We initiate a refund within {REFUND_TIMELINE.initiatedWithinBusinessDays} business days
          of the cancellation, or of the refund being agreed. Once the payment provider has
          processed it, banks usually credit it within {REFUND_TIMELINE.bankCreditBusinessDays}{' '}
          business days. The exact time depends on the payment provider and your bank, which the
          platform does not control.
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
    id: 'failed-duplicate-payments',
    title: 'Failed and Duplicate Payments',
    body: (
      <List>
        <li>
          If an online payment fails, is cancelled by you, or is not completed before it expires,
          no order is confirmed and the stock held for it is released. The order stays awaiting
          payment, so you can try again or cancel it.
        </li>
        <li>
          While a payment is being verified, the order cannot be paid for again. If money has been
          debited, please do not pay again while we verify the transaction.
        </li>
        <li>
          Money is recorded as received only when the payment provider confirms it. We tell you on
          the order&rsquo;s page once a payment is confirmed as received, confirmed as failed, or
          refunded.
        </li>
        <li>If an order is accidentally paid twice, the second payment is refunded under this policy.</li>
      </List>
    ),
  },
  {
    id: 'payment-methods',
    title: 'Payment Methods and COD',
    body: (
      <>
        <P>
          <Term>Online payment.</Term> The methods offered for an order are the ones shown at
          checkout.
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
          <Term>How a dispute ends.</Term> The buyer can withdraw a dispute — for example once it
          has been settled with the seller. Otherwise, the platform&rsquo;s administrators review
          what the buyer and the seller have provided and record how the dispute ends, as the
          operator of the dispute process; this does not make the platform the seller of the
          products. The outcome may be in the buyer&rsquo;s favour, with a refund of what remains
          refundable; partly in the buyer&rsquo;s favour, with a refund of part of it; or in the
          seller&rsquo;s favour, with no refund. Any refund that results is the seller&rsquo;s
          responsibility. No particular outcome is guaranteed.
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
          A refund for less than the full amount can be made — for example when the seller agrees
          to refund part of an order, or when a dispute ends partly in the buyer&rsquo;s favour.
          This policy does not fix a formula for the amount of a partial refund. More than one
          refund can be made on an order, but together they can never exceed the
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
    id: 'responsibilities',
    title: 'Responsibilities',
    body: (
      <List>
        <li>
          <Term>Sellers</Term> are responsible for refunds, returns and replacements of the
          products they sell, and for the related costs, subject to applicable law and the payment
          provider&rsquo;s rules. They set, for each product they sell at retail, whether it can be
          returned, the number of days after delivery in which a return is accepted, and any
          conditions for a return. These terms are shown on the product page and can differ from
          one product to another, and from one seller to another. For a wholesale order, the terms
          that apply are the ones agreed in the accepted quotation.
        </li>
        <li>
          <Term>The platform</Term> operates the marketplace: it provides the system through
          which refunds are requested and recorded, sends refunds of online payments through the
          payment provider, and runs the dispute process for wholesale orders. It is not the seller
          of the products sold on it, and this does not limit any responsibility it has under
          applicable law.
        </li>
        <li>
          <Term>You</Term> request a refund through your account, where the option is shown, or
          through support.
        </li>
      </List>
    ),
  },
  {
    id: 'how-to-request',
    title: 'How to Request a Refund',
    body: (
      <>
        <List>
          <li>
            <Term>To cancel an order</Term> — open the order from your account and choose Cancel,
            while that option is shown; see the{' '}
            <Link to="/cancellation-policy">Cancellation Policy</Link>.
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
            <Term>
              To ask for a replacement of a retail product that arrived damaged, defective,
              incorrect or incomplete
            </Term>{' '}
            — open the order and choose &ldquo;Request replacement&rdquo;; see the{' '}
            <Link to="/return-replacement-policy">Return &amp; Replacement Policy</Link>.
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
    id: 'related',
    title: 'Related Policies',
    body: <RelatedPolicies current="/refund-policy" />,
  },
  {
    id: 'changes',
    title: 'Changes to This Policy',
    body: (
      <P>
        We may update this policy, for example when the platform changes how refunds work. The
        current version is always the one published on this page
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
        <P>Questions about a refund or a payment can be sent to:</P>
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

export function RefundPolicy() {
  return (
    <LegalPageLayout
      eyebrow="Legal"
      title="Refund Policy"
      description={`When money is refunded for an order on ${env.APP_NAME}, and how.`}
      lastUpdated={legal.refundPolicyLastUpdated}
      sections={SECTIONS}
      testId="refund-policy"
    />
  );
}

export default RefundPolicy;
