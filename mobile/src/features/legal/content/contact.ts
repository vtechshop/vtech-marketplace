import { APP_NAME, OPERATOR, hasContactDetails, legal } from '../config';
import type { LegalSection, Run } from '../types';

/**
 * The text of `client/src/pages/Contact.jsx`, section for section and word for word.
 *
 * GENERATED FROM THE WEB PAGE, NOT RETYPED. The wording is the website's; a
 * change to it is made there first and carried here unchanged, so the two can
 * never say different things about the same rule. Nothing below is paraphrased
 * or shortened. `id` is the web page's anchor for the same section.
 */

/** Said wherever a contact detail would be, when the business has supplied none. */
const NOT_PUBLISHED: Run[] = [`A support email address and phone number have not been published yet. They will appear here once ${OPERATOR} has provided them.`];

export const CONTACT_SECTIONS: LegalSection[] = [
  {
    id: 'support',
    title: "Customer Support",
    blocks: [
    ...(legal.supportEmail || legal.supportPhone ? [{ p: [`For a question about the marketplace, an order or your account, you can reach us at:`] }, { contact: 'channels' as const }] : [{ note: NOT_PUBLISHED }]),
    ...(legal.entityName || legal.address ? [{ contact: 'entity' as const }] : []),
    { p: [`Support covers retail orders and wholesale requests, quotations, orders and disputes alike. Many questions can be answered straight from your account, without waiting for a reply. The sections below say where.`] },
    ],
  },
  {
    id: 'orders',
    title: "Order & Delivery Help",
    blocks: [
    { p: [`The status of an order, its shipments and its payment are shown on the order’s page, under `, { link: `Your orders`, to: '/orders' }, ` once you are signed in. Please check there first.`] },
    { p: [`If you contact us about an order, include:`] },
    { list: [
      [`the order number;`],
      [`the email address or phone number registered on your account;`],
      [`what the problem is — for example a late delivery, a wrong or damaged item, or a payment question.`],
    ] },
    { p: [`Please do not send your password or your card, bank or UPI details. They are not needed to help with an order.`] },
    ],
  },
  {
    id: 'returns-refunds',
    title: "Returns, Refunds & Cancellations",
    blocks: [
    { p: [`Whether an order can be cancelled follows the `, { link: `Cancellation Policy`, to: '/cancellation-policy' }, `; returns and replacements follow the `, { link: `Return & Replacement Policy`, to: '/return-replacement-policy' }, `; and refunds follow the `, { link: `Refund Policy`, to: '/refund-policy' }, ` — together with the return terms shown on each product’s page and the stage the order has reached.`] },
    { p: [`An order that can still be cancelled shows a Cancel button on its page. For a retail order that can no longer be cancelled, or to ask about returning a product, ${hasContactDetails
            ? 'use the support contact above with your order number.'
            : 'a support contact is needed; it will be shown at the top of this page once it has been published.'}`] },
    ],
  },
  {
    id: 'b2b',
    title: "B2B / Wholesale Support",
    blocks: [
    { p: [`Wholesale orders are handled between the business buyer and the seller, on the platform itself:`] },
    { list: [
      [{ b: `Questions about a request or quotation` }, ` — message the seller from the request, under `, { link: `RFQs & quotations`, to: '/b2b/rfqs' }, `.`],
      [{ b: `Cancelling or requesting a refund` }, ` — from the order’s page, under `, { link: `Wholesale orders`, to: '/b2b/orders' }, `, while that option is shown.`],
      [{ b: `A problem with a shipped or delivered order` }, ` — open a dispute from the order. The seller can respond, and the platform’s administrators decide it. Your disputes are listed under `, { link: `Disputes`, to: '/b2b/disputes' }, `.`],
    ] },
    { p: [`These pages need a business-buyer account.`] },
    ],
  },
  {
    id: 'sellers',
    title: "Seller / Vendor Support",
    blocks: [
    { p: [`Sellers manage their business from the `, { link: `seller workspace`, to: '/vendor' }, `, and most questions are answered there:`] },
    { list: [
      [{ b: `Applications and documents` }, ` — the outcome of a seller application or a verification review, with any changes asked for, is shown in the workspace.`],
      [{ b: `Listings` }, ` — a product that is under review, approved or rejected shows its status in your product list.`],
      [{ b: `Orders, quotations and disputes` }, ` — each is answered from its own page in the workspace.`],
      [{ b: `Earnings and payouts` }, ` — shown under payments in the workspace.`],
    ] },
    { p: [`Decisions made by the platform are also sent to you as notifications. To apply to sell, sign in and open the seller workspace.`] },
    ],
  },
  {
    id: 'privacy-requests',
    title: "Privacy Requests",
    blocks: [
    { p: [`How your personal information is handled is set out in the `, { link: `Privacy Policy`, to: '/privacy' }, `. You can correct your name, phone number and addresses, and change your notification settings, from your account at any time.`] },
    ...(hasContactDetails ? [{ p: [`For any other request about your personal information, use the support contact above, and tell us the email address registered on your account. To ask for your account to be deleted, follow the steps on the `, { link: `Delete your account`, to: '/account-deletion' }, ` page.`] }] : [{ p: [`Other requests about your personal information, including a request to delete your account, need a contact address. One has not been published yet; this page will show it once ${OPERATOR} has provided it.`] }]),
    ],
  },
  {
    id: 'legal',
    title: "Legal Information",
    blocks: [
    { p: [`The documents that govern the use of ${APP_NAME}:`] },
    { list: [
      [{ link: `Terms & Conditions`, to: '/terms' }],
      [{ link: `Privacy Policy`, to: '/privacy' }],
      [{ link: `Return & Replacement Policy`, to: '/return-replacement-policy' }],
      [{ link: `Refund Policy`, to: '/refund-policy' }],
      [{ link: `Cancellation Policy`, to: '/cancellation-policy' }],
      [{ link: `Shipping & Delivery Policy`, to: '/shipping-policy' }],
      [{ link: `Seller Terms`, to: '/seller-terms' }],
      [{ link: `Delete your account`, to: '/account-deletion' }],
      [{ link: `About ${APP_NAME}`, to: '/about' }],
    ] },
    ],
  },
];
