import { APP_NAME, hasContactDetails, legal } from '../config';
import { REFUND_TIMELINE } from '../business';
import type { LegalSection } from '../types';
import { relatedPolicies } from './relatedPolicies';

/**
 * The text of `client/src/pages/CancellationPolicy.jsx`, section for section
 * and word for word.
 *
 * The wording is the website's; a change to it is made there first and carried
 * here unchanged, so the two can never say different things about the same
 * rule. `id` is the web page's anchor for the same section.
 */

export const CANCELLATION_SECTIONS: LegalSection[] = [
  {
    id: 'overview',
    title: 'Overview',
    blocks: [
      { p: [`This policy explains when an order placed on ${APP_NAME} can be cancelled, and by whom. It applies to retail orders and to wholesale (B2B) orders, which follow different rules where stated. Read it together with the `, { link: 'Terms & Conditions', to: '/terms' }, `, the `, { link: 'Refund Policy', to: '/refund-policy' }, ` and the `, { link: 'Return & Replacement Policy', to: '/return-replacement-policy' }, `.`] },
      { p: [`Whether an order can be cancelled depends on how far it has progressed. An order moves through these stages: awaiting payment, confirmed, processing, packed, ready to ship, shipped, in transit and delivered. The stage an order is at is shown on its page in your account.`] },
      { p: [`When an order can be cancelled, a `, { b: 'Cancel' }, ` button is shown on the order. When the button is not shown, the order can no longer be cancelled by you. The platform does not charge a cancellation fee.`] },
      { p: [`Cancelling an order returns its items to the seller’s stock. A cancelled order cannot be reopened; you would need to place a new one.`] },
    ],
  },
  {
    id: 'before-confirmation',
    title: 'Before the Seller Confirms (Retail)',
    blocks: [
      { p: [`You can cancel a retail order yourself, from the order’s page, while it is `, { b: 'awaiting payment' }, `, unless an online payment for it is still being verified. If no payment was taken, there is nothing to refund.`] },
      { p: [`While a payment is being verified, the order cannot be cancelled or paid for again. If money has been debited, please do not pay again while we verify the transaction. We tell you on the order’s page once a payment is confirmed as received, confirmed as failed, or refunded.`] },
    ],
  },
  {
    id: 'after-confirmation',
    title: 'After the Seller Confirms (Retail)',
    blocks: [
      { p: [`Once a retail order is confirmed — because your online payment was verified, or because you chose cash on delivery — it is with the seller and can no longer be cancelled from your account. You can contact us with your order number. The seller may still cancel it, as described under “Seller-Initiated Cancellation”.`] },
    ],
  },
  {
    id: 'after-dispatch',
    title: 'After Dispatch',
    blocks: [
      { p: [`An order that has been packed, shipped or delivered cannot be cancelled. For a problem with a delivered product, see the `, { link: 'Return & Replacement Policy', to: '/return-replacement-policy' }, `.`] },
    ],
  },
  {
    id: 'customised-products',
    title: 'Customised or Made-to-Order Products',
    blocks: [
      { p: [`For a product that is customised or made to your order, the seller’s terms shown on the product page apply.`] },
    ],
  },
  {
    id: 'b2b-cancellation',
    title: 'B2B Order Cancellation',
    blocks: [
      { p: [`A business buyer can cancel a wholesale order from the order’s page while it is `, { b: 'awaiting payment' }, `, `, { b: 'confirmed' }, ` or `, { b: 'processing' }, ` — that is, until the seller has packed it.`] },
      { p: [`If the order has already been paid for, cancelling it starts a refund of the full amount paid. Once a wholesale order is packed it can no longer be cancelled; see “B2B Refunds and Disputes” in the `, { link: 'Refund Policy', to: '/refund-policy' }, ` for what is available after that.`] },
    ],
  },
  {
    id: 'seller-cancellation',
    title: 'Seller-Initiated Cancellation',
    blocks: [
      { p: [`A seller can cancel an order — retail or wholesale — while it is `, { b: 'confirmed' }, ` or `, { b: 'processing' }, `, before it is packed. A seller cannot cancel an order after that.`] },
      { list: [
        [`If you paid online, a refund of the full amount paid is started when the seller cancels.`],
        [`If you chose cash on delivery and no cash has been collected, the payment is simply closed. Nothing is owed by you or to you.`],
      ] },
    ],
  },
  {
    id: 'platform-intervention',
    title: 'Platform Intervention',
    blocks: [
      { p: [`An order containing items from more than one seller cannot be cancelled by any one of those sellers; it is handled by the platform. The platform can review an order and act to resolve a problem.`] },
    ],
  },
  {
    id: 'cancellation-not-available',
    title: 'When Cancellation Is Not Available',
    blocks: [
      { p: [`An order cannot be cancelled from your account when:`] },
      { list: [
        [`it is a retail order that has been confirmed;`],
        [`it is a wholesale order that has been packed, shipped or delivered;`],
        [`it has already been cancelled or refunded.`],
      ] },
      { p: [`When a cancellation is refused, the order is left exactly as it was and you are told the stage it has reached. What you can do instead depends on the order: see the `, { link: 'Return & Replacement Policy', to: '/return-replacement-policy' }, `, the `, { link: 'Refund Policy', to: '/refund-policy' }, ` and “Contact / Support” below.`] },
    ],
  },
  {
    id: 'refund-after-cancellation',
    title: 'Refund After Cancellation',
    blocks: [
      { p: [`When a paid order is cancelled, the refund follows the `, { link: 'Refund Policy', to: '/refund-policy' }, `: we initiate it within ${REFUND_TIMELINE.initiatedWithinBusinessDays} business days of the cancellation, and once the payment provider has processed it, banks usually credit it within ${REFUND_TIMELINE.bankCreditBusinessDays} business days.`] },
    ],
  },
  {
    id: 'related',
    title: 'Related Policies',
    blocks: [relatedPolicies('/cancellation-policy')],
  },
  {
    id: 'changes',
    title: 'Changes to This Policy',
    blocks: [
      { p: [`We may update this policy, for example when the platform changes how cancellations work. The current version is always the one published on this page${legal.cancellationPolicyLastUpdated ? ', and the date at the top shows when it last changed' : ''}. This policy does not limit any right you have under applicable consumer law.`] },
    ],
  },
  {
    id: 'contact',
    title: 'Contact / Support',
    blocks: [
      ...(hasContactDetails
        ? [{ p: [`Questions about a cancellation can be sent to:`] }, { contact: 'full' as const }]
        : [{ p: [`Contact details for support will be published here. Until they are, the order page in your account shows what can be done with each order.`] }]),
    ],
  },
];
