import { Link } from 'react-router-dom';
import env from '@/config/env';
import { legal, hasContactDetails } from '@/config/legal';
import { REPLACEMENT_WINDOW } from '@/config/business';
import { OperatorContact } from '@/components/legal/OperatorContact';
import { LegalPageLayout, List, P, Term } from '@/components/legal/LegalPageLayout';
import { RelatedPolicies } from '@/components/legal/RelatedPolicies';

/**
 * ==========================================================================
 *  RETURN & REPLACEMENT POLICY
 * ==========================================================================
 *
 * A public page: anybody may read it before they buy.
 *
 * The wording is the one the owner approved on 19 December 2026, with the
 * decisions taken that day:
 *
 *   every retail product, five reasons     the seller decides each request
 *   7 calendar days                        from the delivery date the platform
 *                                          records (`fulfillment.deliveredAt`);
 *                                          `config/business.js` REPLACEMENT_WINDOW
 *   one request per order item, ever       open or decided
 *   quantity                               1 up to the quantity ordered
 *   photos                                 optional
 *   handing the product back               the seller says how, on the request;
 *                                          no charge is stated either way
 *   no automatic refund                    a refund follows the Refund Policy
 *   wholesale (B2B)                        excluded: refund request and dispute
 *
 * Returns for a refund stay as before: set by each seller per product, and
 * requested by contacting support. The replacement period is separate from a
 * product's return window.
 *
 * WHAT IS NOT CONFIRMED IS NOT STATED: no pickup or shipping charge, no
 * restocking fee, no other return period, no warranty beyond the seller's.
 *
 * This is a working draft. It is not legal advice and has not been reviewed by
 * a lawyer.
 */

const DAYS = REPLACEMENT_WINDOW.requestCalendarDays;

/** "Khirana Mart (VTech, as the platform)" — or the brand alone when no operator is named. */
const PLATFORM = legal.entityName
  ? `${env.APP_NAME} (${legal.entityName}, as the platform)`
  : `${env.APP_NAME} (as the platform)`;

const SECTIONS = [
  {
    id: 'overview',
    title: 'Overview',
    body: (
      <>
        <P>
          {env.APP_NAME} is a marketplace{legal.entityName ? ` operated by ${legal.entityName}` : ''}.
          Products are sold and delivered by independent sellers
          {legal.entityName ? `, not by ${legal.entityName},` : ''} unless a product page says
          otherwise. This policy
          explains how to ask for a replacement of a retail product that arrived damaged,
          defective, incorrect or incomplete, and how returns work. Read it together with the{' '}
          <Link to="/terms">Terms &amp; Conditions</Link>, the{' '}
          <Link to="/refund-policy">Refund Policy</Link> and the{' '}
          <Link to="/cancellation-policy">Cancellation Policy</Link>.
        </P>
        <P>
          Wholesale (B2B) orders are not covered by the replacement request described here. They
          use the refund request and dispute process in the{' '}
          <Link to="/refund-policy">Refund Policy</Link>.
        </P>
      </>
    ),
  },
  {
    id: 'responsibilities',
    title: 'Who Is Responsible for What',
    body: (
      <List>
        <li>
          <Term>You (the customer):</Term> check your order when it arrives; request a replacement
          within the time allowed; describe the problem honestly; keep the product, its packaging
          and any parts or accessories until the request is decided; and follow the seller&rsquo;s
          instructions for handing the product back, where asked.
        </li>
        <li>
          <Term>The seller:</Term> reviews replacement requests for the products they sold;
          approves or rejects each one, giving a reason when rejecting; and, when approved,
          arranges any pickup and sends the replacement.
        </li>
        <li>
          <Term>{PLATFORM}:</Term> provides the request process; records every request and every
          change to it; can review any request and step in when needed; and tells you each time
          your request&rsquo;s status changes.
        </li>
      </List>
    ),
  },
  {
    id: 'eligibility',
    title: 'When You Can Ask for a Replacement',
    body: (
      <>
        <P>You can submit a replacement request for an item in a retail order when:</P>
        <List>
          <li>
            the order has been delivered, as recorded by the platform; <Term>and</Term>
          </li>
          <li>
            no more than <Term>{DAYS} calendar days</Term> have passed since the delivery date
            recorded by the platform; <Term>and</Term>
          </li>
          <li>
            the reason is one of: the product arrived damaged; the product is defective or not
            working; you received the wrong product; parts or accessories are missing; or another
            problem, which you describe.
          </li>
        </List>
        <P>
          The {DAYS} days are counted from the delivery date the platform records, not from the
          date or time on your phone or computer. The delivery date is recorded when the delivery
          is confirmed on the order. After the {DAYS}th day, the option is no longer offered and
          the order page says the replacement period has ended.
        </P>
        <P>This applies to every retail product, whatever its page says about replacement.</P>
        <P>A replacement request cannot be made:</P>
        <List>
          <li>before an order is delivered, or for a cancelled order;</li>
          <li>for an item that already has a request open; or</li>
          <li>for an item whose earlier request has already been decided.</li>
        </List>
      </>
    ),
  },
  {
    id: 'how-to-request',
    title: 'How to Request a Replacement',
    body: (
      <List>
        <li>
          Open <Term>My Orders</Term>, open the order, and choose{' '}
          <Term>Request replacement</Term>.
        </li>
        <li>Choose the item, and the quantity affected — from 1 up to the quantity you ordered.</li>
        <li>Choose the reason and describe the problem.</li>
        <li>
          Add photos of the problem where you can. Photos are optional: if photo upload is not
          available, the form says so and you can still submit the request.
        </li>
        <li>Submit the request. You can follow its status and history on the order.</li>
      </List>
    ),
  },
  {
    id: 'not-automatic',
    title: 'Submitting a Request Is Not Automatic Approval',
    body: (
      <P>
        A request is reviewed by the seller, and may be reviewed by the platform. It can be
        approved or rejected. A rejection always comes with a reason. Submitting a request does not
        by itself mean a replacement will be sent, and it does not start a refund.
      </P>
    ),
  },
  {
    id: 'inspection-approval',
    title: 'Inspection and Approval',
    body: (
      <>
        <P>
          The seller may ask for more details or photos, and may inspect the product when it is
          collected, before deciding. The steps a request goes through are:
        </P>
        <List>
          <li>
            <Term>Requested:</Term> received;
          </li>
          <li>
            <Term>Under review:</Term> being checked;
          </li>
          <li>
            <Term>Approved</Term> or <Term>Rejected</Term> (with a reason);
          </li>
          <li>
            <Term>Pickup scheduled:</Term> where the product needs to be collected;
          </li>
          <li>
            <Term>Replacement dispatched:</Term> the replacement is on its way;
          </li>
          <li>
            <Term>Completed.</Term>
          </li>
        </List>
        <P>You are notified at each step.</P>
      </>
    ),
  },
  {
    id: 'used-products',
    title: 'Used, Installed or Customised Products',
    body: (
      <P>
        A product that has been used, installed or modified after delivery, or that was made or
        customised to your order, may be rejected if the problem was caused after delivery or is
        not covered by the seller&rsquo;s stated terms. Any such conditions are the ones shown by
        the seller on the product page.
      </P>
    ),
  },
  {
    id: 'pickup',
    title: 'Return Shipping and Pickup',
    body: <P>The seller tells you on the request how the original product is to be handed back.</P>,
  },
  {
    id: 'replacement-not-possible',
    title: 'When a Replacement Cannot Be Sent',
    body: (
      <P>
        If an approved replacement cannot be sent (for example, the product is no longer
        available), the platform will review the order. Any refund is handled under the{' '}
        <Link to="/refund-policy">Refund Policy</Link>. No refund is started automatically by a
        replacement request.
      </P>
    ),
  },
  {
    id: 'returns',
    title: 'Returns for a Refund',
    body: (
      <>
        <P>
          There is no single return period for the whole platform. Whether a product can be
          returned for a refund, and for how many days after delivery, is set by its seller and
          shown on the product page under delivery and returns — either as a return window in days
          or as &ldquo;Not returnable&rdquo;. Some products are not returnable. The {DAYS}-day
          period for a replacement request is separate from a product&rsquo;s return window.
        </P>
        <P>
          A seller may also set conditions for a return. Please check the product page before you
          order; the terms that matter are the ones shown there.
        </P>
        <P>
          Your account does not currently include a button for requesting a return on a retail
          order. To return a retail product for a refund,{' '}
          {hasContactDetails
            ? 'contact us with your order number, using the details in the last section of this policy.'
            : 'contact the platform’s support with your order number, once contact details are published in the last section of this policy.'}
        </P>
      </>
    ),
  },
  {
    id: 'warranty',
    title: 'Warranty',
    body: (
      <P>
        A product page may show a warranty. A warranty is stated by the seller and is provided by
        the seller or the manufacturer as shown there. Where none is shown, none is offered through
        the platform.
      </P>
    ),
  },
  {
    id: 'related',
    title: 'Related Policies',
    body: <RelatedPolicies current="/return-replacement-policy" />,
  },
  {
    id: 'changes',
    title: 'Changes to This Policy',
    body: (
      <P>
        We may update this policy. The current version is always the one published on this page
        {legal.returnReplacementPolicyLastUpdated ? ', and the date at the top shows when it last changed' : ''}.
        This policy does not limit any right you have under applicable consumer law.
      </P>
    ),
  },
  {
    id: 'contact',
    title: 'Contact / Support',
    body: hasContactDetails ? (
      <>
        <P>Questions about a replacement or a return can be sent to:</P>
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

export function ReturnReplacementPolicy() {
  return (
    <LegalPageLayout
      eyebrow="Legal"
      title="Return & Replacement Policy"
      description={`How to ask for a replacement of a retail product on ${env.APP_NAME}, and how returns work.`}
      lastUpdated={legal.returnReplacementPolicyLastUpdated}
      sections={SECTIONS}
      testId="return-replacement-policy"
    />
  );
}

export default ReturnReplacementPolicy;
