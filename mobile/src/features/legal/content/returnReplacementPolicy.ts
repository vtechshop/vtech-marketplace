import { APP_NAME, hasContactDetails, legal } from '../config';
import { REPLACEMENT_WINDOW } from '../business';
import type { LegalSection } from '../types';
import { relatedPolicies } from './relatedPolicies';

/**
 * The text of `client/src/pages/ReturnReplacementPolicy.jsx`, section for
 * section and word for word.
 *
 * The wording is the website's; a change to it is made there first and carried
 * here unchanged, so the two can never say different things about the same
 * rule. `id` is the web page's anchor for the same section.
 */

const DAYS = REPLACEMENT_WINDOW.requestCalendarDays;

/** "Khirana Mart (VTech, as the platform)" — or the brand alone when no operator is named. */
const PLATFORM = legal.entityName
  ? `${APP_NAME} (${legal.entityName}, as the platform)`
  : `${APP_NAME} (as the platform)`;

export const RETURN_REPLACEMENT_SECTIONS: LegalSection[] = [
  {
    id: 'overview',
    title: 'Overview',
    blocks: [
      { p: [`${APP_NAME} is a marketplace${legal.entityName ? ` operated by ${legal.entityName}` : ''}. Products are sold and delivered by independent sellers${legal.entityName ? `, not by ${legal.entityName},` : ''} unless a product page says otherwise. This policy explains how to ask for a replacement of a retail product that arrived damaged, defective, incorrect or incomplete, and how returns work. Read it together with the `, { link: 'Terms & Conditions', to: '/terms' }, `, the `, { link: 'Refund Policy', to: '/refund-policy' }, ` and the `, { link: 'Cancellation Policy', to: '/cancellation-policy' }, `.`] },
      { p: [`Wholesale (B2B) orders are not covered by the replacement request described here. They use the refund request and dispute process in the `, { link: 'Refund Policy', to: '/refund-policy' }, `.`] },
    ],
  },
  {
    id: 'responsibilities',
    title: 'Who Is Responsible for What',
    blocks: [
      { list: [
        [{ b: 'You (the customer):' }, ` check your order when it arrives; request a replacement within the time allowed; describe the problem honestly; keep the product, its packaging and any parts or accessories until the request is decided; and follow the seller’s instructions for handing the product back, where asked.`],
        [{ b: 'The seller:' }, ` reviews replacement requests for the products they sold; approves or rejects each one, giving a reason when rejecting; and, when approved, arranges any pickup and sends the replacement.`],
        [{ b: `${PLATFORM}:` }, ` provides the request process; records every request and every change to it; can review any request and step in when needed; and tells you each time your request’s status changes.`],
      ] },
    ],
  },
  {
    id: 'eligibility',
    title: 'When You Can Ask for a Replacement',
    blocks: [
      { p: [`You can submit a replacement request for an item in a retail order when:`] },
      { list: [
        [`the order has been delivered, as recorded by the platform; `, { b: 'and' }],
        [`no more than `, { b: `${DAYS} calendar days` }, ` have passed since the delivery date recorded by the platform; `, { b: 'and' }],
        [`the reason is one of: the product arrived damaged; the product is defective or not working; you received the wrong product; parts or accessories are missing; or another problem, which you describe.`],
      ] },
      { p: [`The ${DAYS} days are counted from the delivery date the platform records, not from the date or time on your phone or computer. The delivery date is recorded when the delivery is confirmed on the order. After the ${DAYS}th day, the option is no longer offered and the order page says the replacement period has ended.`] },
      { p: [`This applies to every retail product, whatever its page says about replacement.`] },
      { p: [`A replacement request cannot be made:`] },
      { list: [
        [`before an order is delivered, or for a cancelled order;`],
        [`for an item that already has a request open; or`],
        [`for an item whose earlier request has already been decided.`],
      ] },
    ],
  },
  {
    id: 'how-to-request',
    title: 'How to Request a Replacement',
    blocks: [
      { list: [
        [`Open `, { b: 'My Orders' }, `, open the order, and choose `, { b: 'Request replacement' }, `.`],
        [`Choose the item, and the quantity affected — from 1 up to the quantity you ordered.`],
        [`Choose the reason and describe the problem.`],
        [`Add photos of the problem where you can. Photos are optional: if photo upload is not available, the form says so and you can still submit the request.`],
        [`Submit the request. You can follow its status and history on the order.`],
      ] },
    ],
  },
  {
    id: 'not-automatic',
    title: 'Submitting a Request Is Not Automatic Approval',
    blocks: [
      { p: [`A request is reviewed by the seller, and may be reviewed by the platform. It can be approved or rejected. A rejection always comes with a reason. Submitting a request does not by itself mean a replacement will be sent, and it does not start a refund.`] },
    ],
  },
  {
    id: 'inspection-approval',
    title: 'Inspection and Approval',
    blocks: [
      { p: [`The seller may ask for more details or photos, and may inspect the product when it is collected, before deciding. The steps a request goes through are:`] },
      { list: [
        [{ b: 'Requested:' }, ` received;`],
        [{ b: 'Under review:' }, ` being checked;`],
        [{ b: 'Approved' }, ` or `, { b: 'Rejected' }, ` (with a reason);`],
        [{ b: 'Pickup scheduled:' }, ` where the product needs to be collected;`],
        [{ b: 'Replacement dispatched:' }, ` the replacement is on its way;`],
        [{ b: 'Completed.' }],
      ] },
      { p: [`You are notified at each step.`] },
    ],
  },
  {
    id: 'used-products',
    title: 'Used, Installed or Customised Products',
    blocks: [
      { p: [`A product that has been used, installed or modified after delivery, or that was made or customised to your order, may be rejected if the problem was caused after delivery or is not covered by the seller’s stated terms. Any such conditions are the ones shown by the seller on the product page.`] },
    ],
  },
  {
    id: 'pickup',
    title: 'Return Shipping and Pickup',
    blocks: [
      { p: [`The seller tells you on the request how the original product is to be handed back.`] },
    ],
  },
  {
    id: 'replacement-not-possible',
    title: 'When a Replacement Cannot Be Sent',
    blocks: [
      { p: [`If an approved replacement cannot be sent (for example, the product is no longer available), the platform will review the order. Any refund is handled under the `, { link: 'Refund Policy', to: '/refund-policy' }, `. No refund is started automatically by a replacement request.`] },
    ],
  },
  {
    id: 'returns',
    title: 'Returns for a Refund',
    blocks: [
      { p: [`There is no single return period for the whole platform. Whether a product can be returned for a refund, and for how many days after delivery, is set by its seller and shown on the product page under delivery and returns — either as a return window in days or as “Not returnable”. Some products are not returnable. The ${DAYS}-day period for a replacement request is separate from a product’s return window.`] },
      { p: [`A seller may also set conditions for a return. Please check the product page before you order; the terms that matter are the ones shown there.`] },
      { p: [`Your account does not currently include a button for requesting a return on a retail order. To return a retail product for a refund, ${hasContactDetails
        ? 'contact us with your order number, using the details in the last section of this policy.'
        : 'contact the platform’s support with your order number, once contact details are published in the last section of this policy.'}`] },
    ],
  },
  {
    id: 'warranty',
    title: 'Warranty',
    blocks: [
      { p: [`A product page may show a warranty. A warranty is stated by the seller and is provided by the seller or the manufacturer as shown there. Where none is shown, none is offered through the platform.`] },
    ],
  },
  {
    id: 'related',
    title: 'Related Policies',
    blocks: [relatedPolicies('/return-replacement-policy')],
  },
  {
    id: 'changes',
    title: 'Changes to This Policy',
    blocks: [
      { p: [`We may update this policy. The current version is always the one published on this page${legal.returnReplacementPolicyLastUpdated ? ', and the date at the top shows when it last changed' : ''}. This policy does not limit any right you have under applicable consumer law.`] },
    ],
  },
  {
    id: 'contact',
    title: 'Contact / Support',
    blocks: [
      ...(hasContactDetails
        ? [{ p: [`Questions about a replacement or a return can be sent to:`] }, { contact: 'full' as const }]
        : [{ p: [`Contact details for support will be published here. Until they are, the order page in your account shows what can be done with each order.`] }]),
    ],
  },
];
