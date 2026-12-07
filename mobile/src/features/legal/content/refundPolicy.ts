import { APP_NAME, hasContactDetails, legal } from '../config';
import { REFUND_TIMELINE } from '../business';
import type { LegalSection } from '../types';

/**
 * The text of `client/src/pages/RefundPolicy.jsx`, section for section and word for word.
 *
 * GENERATED FROM THE WEB PAGE, NOT RETYPED. The wording is the website's; a
 * change to it is made there first and carried here unchanged, so the two can
 * never say different things about the same rule. Nothing below is paraphrased
 * or shortened. `id` is the web page's anchor for the same section.
 */

export const REFUND_POLICY_SECTIONS: LegalSection[] = [
  {
    id: 'overview',
    title: "Overview",
    blocks: [
    { p: [`This policy explains when an order placed on ${APP_NAME} can be cancelled, when money is refunded, and how returns and replacements work. It applies to retail orders and to wholesale (B2B) orders, which follow different rules where stated.`] },
    { p: [`${APP_NAME} is a marketplace: products are sold by independent sellers. Whether a product can be returned or replaced is set by its seller. Refunds are sent by the platform through the payment provider. This policy should be read together with the `, { link: `Terms & Conditions`, to: '/terms' }, `.`] },
    { p: [`Fees paid by sellers for advertising on the platform are a separate matter between the seller and the platform, and are not covered by this policy.`] },
    ],
  },
  {
    id: 'cancellation',
    title: "Cancellation Policy",
    blocks: [
    { p: [`Whether an order can be cancelled depends on how far it has progressed. An order moves through these stages: awaiting payment, confirmed, processing, packed, ready to ship, shipped, in transit and delivered. The stage an order is at is shown on its page in your account.`] },
    { p: [`When an order can be cancelled, a `, { b: `Cancel` }, ` button is shown on the order. When the button is not shown, the order can no longer be cancelled by you. The platform does not charge a cancellation fee.`] },
    { p: [`Cancelling an order returns its items to the seller’s stock. A cancelled order cannot be reopened; you would need to place a new one.`] },
    ],
  },
  {
    id: 'customer-cancellation',
    title: "Customer Order Cancellation",
    blocks: [
    { p: [`You can cancel a retail order yourself, from the order’s page, while it is `, { b: `awaiting payment` }, `, unless an online payment for it is still being verified. If no payment was taken, there is nothing to refund.`] },
    { p: [`While a payment is being verified, the order cannot be cancelled or paid for again. If money has been debited, please do not pay again while we verify the transaction. We tell you on the order’s page once a payment is confirmed as received, confirmed as failed, or refunded.`] },
    { p: [`Once a retail order is confirmed — because your online payment was verified, or because you chose cash on delivery — it is with the seller and can no longer be cancelled from your account. The seller may still cancel it, as described under “Seller-Initiated Cancellation”.`] },
    ],
  },
  {
    id: 'b2b-cancellation',
    title: "B2B Order Cancellation",
    blocks: [
    { p: [`A business buyer can cancel a wholesale order from the order’s page while it is `, { b: `awaiting payment` }, `, `, { b: `confirmed` }, ` or `, { b: `processing` }, ` — that is, until the seller has packed it.`] },
    { p: [`If the order has already been paid for, cancelling it starts a refund of the full amount paid. Once a wholesale order is packed it can no longer be cancelled; see “B2B Refunds and Disputes” for what is available after that.`] },
    ],
  },
  {
    id: 'seller-cancellation',
    title: "Seller-Initiated Cancellation",
    blocks: [
    { p: [`A seller can cancel an order — retail or wholesale — while it is `, { b: `confirmed` }, ` or `, { b: `processing` }, `, before it is packed. A seller cannot cancel an order after that.`] },
    { list: [
      [`If you paid online, a refund of the full amount paid is started when the seller cancels.`],
      [`If you chose cash on delivery and no cash has been collected, the payment is simply closed. Nothing is owed by you or to you.`],
    ] },
    { p: [`An order containing items from more than one seller cannot be cancelled by any one of those sellers; it is handled by the platform.`] },
    ],
  },
  {
    id: 'cancellation-not-available',
    title: "When Cancellation Is Not Available",
    blocks: [
    { p: [`An order cannot be cancelled from your account when:`] },
    { list: [
      [`it is a retail order that has been confirmed;`],
      [`it is a wholesale order that has been packed, shipped or delivered;`],
      [`it has already been cancelled or refunded.`],
    ] },
    { p: [`When a cancellation is refused, the order is left exactly as it was and you are told the stage it has reached. What you can do instead depends on the order: see “Returns”, “B2B Refunds and Disputes” and “How to Request a Refund / Return / Cancellation”.`] },
    ],
  },
  {
    id: 'returns',
    title: "Returns",
    blocks: [
    { p: [`There is no single return period for the whole platform. Whether a product can be returned, and for how many days after delivery, is set by its seller and shown on the product page under delivery and returns — either as a return window in days or as “Not returnable”. Some products are not returnable.`] },
    { p: [`A seller may also set conditions for a return. Please check the product page before you order; the terms that matter are the ones shown there.`] },
    { p: [`Your account does not currently include a button for requesting a return on a retail order. A return is requested as described under “How to Request a Refund / Return / Cancellation”.`] },
    ],
  },
  {
    id: 'replacements',
    title: "Replacements",
    blocks: [
    { p: [`Whether a replacement is offered for a product is also set by its seller, and is shown on the product page as “Available” or “Not available”. The platform does not guarantee a replacement for any product, and your account does not currently include a button for requesting one; see “How to Request a Refund / Return / Cancellation”.`] },
    ],
  },
  {
    id: 'refund-eligibility',
    title: "Refund Eligibility",
    blocks: [
    { p: [`Only money that has actually been paid can be refunded. A refund is issued when:`] },
    { list: [
      [`a paid order is cancelled, by a business buyer or by the seller, before it is packed;`],
      [`a dispute on a wholesale order is decided in the buyer’s favour, in full or in part;`],
      [`the platform approves a refund on a paid order.`],
    ] },
    { p: [`A refund can never be more than the amount paid for the order, less anything already refunded on it. Not every order is refundable: an order that was never paid for, or a product whose seller does not accept returns, may not qualify.`] },
    ],
  },
  {
    id: 'refund-processing',
    title: "Refund Processing",
    blocks: [
    { p: [`A refund for an order paid online is sent back through the payment provider to the payment method you used. The platform does not refund to a different account or method.`] },
    { p: [`A refund is treated as complete only when the payment provider confirms that it has been processed. Until then it is shown as pending, and the order is not shown as refunded.`] },
    { p: [`We initiate a refund within ${REFUND_TIMELINE.initiatedWithinBusinessDays} business days of the cancellation, or of the refund being approved. Once the payment provider has processed it, banks usually credit it within ${REFUND_TIMELINE.bankCreditBusinessDays} business days. The exact time depends on the payment provider and your bank, which the platform does not control.`] },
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
    id: 'payment-methods',
    title: "Payment Methods and COD",
    blocks: [
    { p: [{ b: `Online payment.` }, ` The methods offered for an order are the ones shown at checkout. If an online payment fails, is cancelled by you, or is not completed before it expires, no order is confirmed and the stock held for it is released. The order stays awaiting payment, so you can try again or cancel it.`] },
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
    { p: [{ b: `How a dispute ends.` }, ` A dispute is decided by the platform’s administrators. The outcome may be in the buyer’s favour, with a refund of what remains refundable; partly in the buyer’s favour, with a refund of an amount the platform decides; or in the seller’s favour, with no refund. No particular outcome is guaranteed.`] },
    ],
  },
  {
    id: 'partial-refunds',
    title: "Partial / Adjusted Refunds",
    blocks: [
    { p: [`When a paid order is cancelled before it is packed, the refund is for the full amount paid for that order, including the tax and any delivery charge that were part of it.`] },
    { p: [`A refund for less than the full amount can be issued by the platform — for example when a dispute is decided partly in the buyer’s favour. The amount of a partial refund is decided by the platform for that order; this policy does not fix a formula for it. More than one refund can be made on an order, but together they can never exceed the amount paid.`] },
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
    id: 'seller-terms',
    title: "Seller-Specific Return and Refund Terms",
    blocks: [
    { p: [`Each seller sets, for each product they sell at retail: whether it can be returned, the number of days after delivery in which a return is accepted, any conditions for a return, and whether a replacement is available. These terms are shown on the product page and can differ from one product to another, and from one seller to another.`] },
    { p: [`A product page may also show a warranty. A warranty is stated by the seller and is provided by the seller or the manufacturer as shown there; where none is shown, none is offered through the platform. For a wholesale order, the terms that apply are the ones agreed in the accepted quotation.`] },
    ],
  },
  {
    id: 'how-to-request',
    title: "How to Request a Refund / Return / Cancellation",
    blocks: [
    { list: [
      [{ b: `To cancel an order` }, ` — open the order from your account and choose Cancel, while that option is shown.`],
      [{ b: `To request a refund on a delivered wholesale order` }, ` — open the order and choose “Request a refund”.`],
      [{ b: `To raise a problem with a shipped or delivered wholesale order` }, ` — open the order and choose “Open a dispute”.`],
      [{ b: `To return a retail product, or to ask about a retail order that can no longer be cancelled` }, ` — ${hasContactDetails
              ? 'contact us using the details in the last section of this policy, with your order number.'
              : 'contact the platform’s support with your order number, once contact details are published in the last section of this policy.'}`],
    ] },
    { p: [`You can follow the status of an order, and of any payment or refund on it, from your account.`] },
    ],
  },
  {
    id: 'changes',
    title: "Changes to This Policy",
    blocks: [
    { p: [`We may update this policy, for example when the platform changes how cancellations or refunds work. The current version is always the one published on this page${legal.refundPolicyLastUpdated ? ', and the date at the top shows when it last changed' : ''}. This policy does not limit any right you have under applicable consumer law.`] },
    ],
  },
  {
    id: 'contact',
    title: "Contact / Support",
    blocks: [
    ...(hasContactDetails ? [{ p: [`Questions about a cancellation, a return or a refund can be sent to:`] }, { contact: 'full' as const }] : [{ p: [`Contact details for support will be published here. Until they are, the order page in your account shows what can be done with each order.`] }]),
    ],
  },
];
