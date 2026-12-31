import { APP_NAME, hasContactDetails, legal } from '../config';
import { REFUND_TIMELINE } from '../business';
import type { LegalSection } from '../types';
import { relatedPolicies } from './relatedPolicies';

/**
 * The text of `client/src/pages/RefundPolicy.jsx`, section for section and word for word.
 *
 * GENERATED FROM THE WEB PAGE, NOT RETYPED. The wording is the website's; a
 * change to it is made there first and carried here unchanged, so the two can
 * never say different things about the same rule. Nothing below is paraphrased
 * or shortened. `id` is the web page's anchor for the same section.
 *
 * Until 19 December 2026 this was the "Refund & Cancellation Policy"; its
 * cancellation sections are now `cancellationPolicy.ts`, and its returns and
 * replacements `returnReplacementPolicy.ts`.
 */

export const REFUND_POLICY_SECTIONS: LegalSection[] = [
  {
    id: 'overview',
    title: "Overview",
    blocks: [
    { p: [`This policy explains when money is refunded for an order placed on ${APP_NAME}, and how refunds are sent. It applies to retail orders and to wholesale (B2B) orders, which follow different rules where stated.`] },
    { p: [`${APP_NAME} is a marketplace: products are sold by independent sellers, and each seller is responsible for refunds, returns and replacements of the products it sells, and for the related costs, subject to applicable law and the payment provider’s rules. The platform provides the system through which refunds are requested and recorded, and sends refunds of online payments through the payment provider. This policy should be read together with the `, { link: `Terms & Conditions`, to: '/terms' }, `, the `, { link: `Cancellation Policy`, to: '/cancellation-policy' }, ` and the `, { link: `Return & Replacement Policy`, to: '/return-replacement-policy' }, `.`] },
    { p: [`Fees paid by sellers for advertising on the platform are a separate matter between the seller and the platform, and are not covered by this policy.`] },
    ],
  },
  {
    id: 'refund-eligibility',
    title: "Refund Eligibility",
    blocks: [
    { p: [`Only money that has actually been paid can be refunded. A refund is issued when:`] },
    { list: [
      [`a paid order is cancelled, by a business buyer or by the seller, before it is packed;`],
      [`a dispute on a wholesale order ends in the buyer’s favour, in full or in part;`],
      [`the seller agrees to refund a paid order, or a refund is required by applicable law or the payment provider’s rules.`],
    ] },
    { p: [`A refund can never be more than the amount paid for the order, less anything already refunded on it. Not every order is refundable: an order that was never paid for, or a product whose seller does not accept returns, may not qualify.`] },
    { p: [`A replacement request does not start a refund. If an approved replacement cannot be sent, any refund is decided under this policy.`] },
    ],
  },
  {
    id: 'refund-processing',
    title: "Refund Processing",
    blocks: [
    { p: [`A refund for an order paid online is sent back through the payment provider to the payment method you used. The platform does not refund to a different account or method.`] },
    { p: [`A refund is treated as complete only when the payment provider confirms that it has been processed. Until then it is shown as pending, and the order is not shown as refunded.`] },
    { p: [`We initiate a refund within ${REFUND_TIMELINE.initiatedWithinBusinessDays} business days of the cancellation, or of the refund being agreed. Once the payment provider has processed it, banks usually credit it within ${REFUND_TIMELINE.bankCreditBusinessDays} business days. The exact time depends on the payment provider and your bank, which the platform does not control.`] },
    { p: [`The same refund is never sent twice: if a cancellation or a decision is submitted more than once, the refund already made is the one that stands.`] },
    ],
  },
  {
    id: 'pending-refunds',
    title: "Pending Refunds",
    blocks: [
    { p: [`A refund is pending when the payment provider has accepted the request but has not yet confirmed that the money has been sent. Nothing further is needed from you while a refund is pending. It is marked complete when the provider confirms it, and the amount is counted as refunded only from that point.`] },
    ],
  },
  {
    id: 'failed-refunds',
    title: "Failed Refunds",
    blocks: [
    { p: [`If the payment provider reports that a refund failed, no money has moved and the platform records the refund as failed rather than as paid. The amount remains owed and refundable: the platform can issue the refund again. A failed refund does not complete on its own later, so if a refund you were expecting is shown as failed, please contact us.`] },
    ],
  },
  {
    id: 'failed-duplicate-payments',
    title: "Failed and Duplicate Payments",
    blocks: [
    { list: [
      [`If an online payment fails, is cancelled by you, or is not completed before it expires, no order is confirmed and the stock held for it is released. The order stays awaiting payment, so you can try again or cancel it.`],
      [`While a payment is being verified, the order cannot be paid for again. If money has been debited, please do not pay again while we verify the transaction.`],
      [`Money is recorded as received only when the payment provider confirms it. We tell you on the order’s page once a payment is confirmed as received, confirmed as failed, or refunded.`],
      [`If an order is accidentally paid twice, the second payment is refunded under this policy.`],
    ] },
    ],
  },
  {
    id: 'payment-methods',
    title: "Payment Methods and COD",
    blocks: [
    { p: [{ b: `Online payment.` }, ` The methods offered for an order are the ones shown at checkout.`] },
    { p: [{ b: `Cash on delivery.` }, ` Cash on delivery is not always available. It is offered only for retail orders, only when the platform has switched it on, and may be limited to orders below a certain value. It is not offered for wholesale orders.`] },
    { p: [`A cash-on-delivery order has no online payment to reverse. If it is cancelled before any cash is collected, nothing is owed. If cash has been collected and a refund becomes due, the refund is recorded as owed to you and is returned in cash by whoever collected it — the seller or the platform. It is marked complete only when that person confirms the cash has been handed back.`] },
    ],
  },
  {
    id: 'b2b-refunds-disputes',
    title: "B2B Refunds and Disputes",
    blocks: [
    { p: [{ b: `Requesting a refund.` }, ` Once a wholesale order that has been paid for is `, { b: `delivered` }, `, the business buyer can request a refund from the order’s page, giving a reason. A request does not move any money by itself: it marks the order as “refund requested” so that it can be reviewed.`] },
    { p: [{ b: `Opening a dispute.` }, ` From the time a wholesale order is shipped, the buyer can open a dispute on it — for example because it was not delivered, arrived damaged, was the wrong item, was short in quantity, was of poor quality or was late. The buyer describes the problem and can add evidence. The seller can respond, and the buyer can reply or withdraw the dispute. Only one dispute can be open on an order at a time.`] },
    { p: [{ b: `How a dispute ends.` }, ` The buyer can withdraw a dispute — for example once it has been settled with the seller. Otherwise, the platform’s administrators review what the buyer and the seller have provided and record how the dispute ends, as the operator of the dispute process; this does not make the platform the seller of the products. The outcome may be in the buyer’s favour, with a refund of what remains refundable; partly in the buyer’s favour, with a refund of part of it; or in the seller’s favour, with no refund. Any refund that results is the seller’s responsibility. No particular outcome is guaranteed.`] },
    ],
  },
  {
    id: 'partial-refunds',
    title: "Partial / Adjusted Refunds",
    blocks: [
    { p: [`When a paid order is cancelled before it is packed, the refund is for the full amount paid for that order, including the tax and any delivery charge that were part of it.`] },
    { p: [`A refund for less than the full amount can be made — for example when the seller agrees to refund part of an order, or when a dispute ends partly in the buyer’s favour. This policy does not fix a formula for the amount of a partial refund. More than one refund can be made on an order, but together they can never exceed the amount paid.`] },
    ],
  },
  {
    id: 'restricted-cases',
    title: "Non-Refundable / Restricted Cases",
    blocks: [
    { list: [
      [`A product marked “Not returnable” on its page is not accepted for return.`],
      [`An order that was never paid for has nothing to refund.`],
      [`A refund cannot be requested on a wholesale order before it is delivered; before that, the order is cancelled (until it is packed) or disputed (once it is shipped).`],
      [`A dispute cannot be opened before an order is shipped, and a second dispute cannot be opened while one is already open on the same order.`],
      [`A refund is not paid to a payment method other than the one used for the order.`],
    ] },
    ],
  },
  {
    id: 'responsibilities',
    title: "Responsibilities",
    blocks: [
    { list: [
      [{ b: `Sellers` }, ` are responsible for refunds, returns and replacements of the products they sell, and for the related costs, subject to applicable law and the payment provider’s rules. They set, for each product they sell at retail, whether it can be returned, the number of days after delivery in which a return is accepted, and any conditions for a return. These terms are shown on the product page and can differ from one product to another, and from one seller to another. For a wholesale order, the terms that apply are the ones agreed in the accepted quotation.`],
      [{ b: `The platform` }, ` operates the marketplace: it provides the system through which refunds are requested and recorded, sends refunds of online payments through the payment provider, and runs the dispute process for wholesale orders. It is not the seller of the products sold on it, and this does not limit any responsibility it has under applicable law.`],
      [{ b: `You` }, ` request a refund through your account, where the option is shown, or through support.`],
    ] },
    ],
  },
  {
    id: 'how-to-request',
    title: "How to Request a Refund",
    blocks: [
    { list: [
      [{ b: `To cancel an order` }, ` — open the order from your account and choose Cancel, while that option is shown; see the `, { link: `Cancellation Policy`, to: '/cancellation-policy' }, `.`],
      [{ b: `To request a refund on a delivered wholesale order` }, ` — open the order and choose “Request a refund”.`],
      [{ b: `To raise a problem with a shipped or delivered wholesale order` }, ` — open the order and choose “Open a dispute”.`],
      [{ b: `To ask for a replacement of a retail product that arrived damaged, defective, incorrect or incomplete` }, ` — open the order and choose “Request replacement”; see the `, { link: `Return & Replacement Policy`, to: '/return-replacement-policy' }, `.`],
      [{ b: `To return a retail product, or to ask about a retail order that can no longer be cancelled` }, ` — ${hasContactDetails
              ? 'contact us using the details in the last section of this policy, with your order number.'
              : 'contact the platform’s support with your order number, once contact details are published in the last section of this policy.'}`],
    ] },
    { p: [`You can follow the status of an order, and of any payment or refund on it, from your account.`] },
    ],
  },
  {
    id: 'related',
    title: "Related Policies",
    blocks: [relatedPolicies('/refund-policy')],
  },
  {
    id: 'changes',
    title: "Changes to This Policy",
    blocks: [
    { p: [`We may update this policy, for example when the platform changes how refunds work. The current version is always the one published on this page${legal.refundPolicyLastUpdated ? ', and the date at the top shows when it last changed' : ''}. This policy does not limit any right you have under applicable consumer law.`] },
    ],
  },
  {
    id: 'contact',
    title: "Contact / Support",
    blocks: [
    ...(hasContactDetails ? [{ p: [`Questions about a refund or a payment can be sent to:`] }, { contact: 'full' as const }] : [{ p: [`Contact details for support will be published here. Until they are, the order page in your account shows what can be done with each order.`] }]),
    ],
  },
];
