import { APP_NAME, legal } from '../config';
import type { LegalSection } from '../types';

/**
 * The text of `client/src/pages/About.jsx`, word for word: what the
 * marketplace is, and who operates it. Nothing this page cannot back up — no
 * founding story, no counts, no ratings, no guarantees.
 */
export const ABOUT_SECTIONS: LegalSection[] = [
  {
    id: 'what-it-is',
    title: `What ${APP_NAME} Is`,
    blocks: [
    { p: [`${APP_NAME} is an online marketplace. Independent sellers list their products on it, and buyers purchase them in two ways:`] },
    { list: [
      [{ b: `Retail` }, ` — individual buyers order products at the prices shown, and pay online or, where it is offered, by cash on delivery.`],
      [{ b: `Wholesale` }, ` — business buyers send a request for quotation, negotiate with the seller, and order on the terms of the quotation they accept.`],
    ] },
    { p: [`Every seller applies and is reviewed before they can sell, and every listing is reviewed before buyers can see it. Each seller sells and delivers their own products.`] },
    ],
  },
  {
    id: 'who-operates-it',
    title: "Who Operates It",
    blocks: [
    { p: [legal.entityName ? `${APP_NAME} is operated by ${legal.entityName}. Its details are below.` : `${APP_NAME} is operated by the business named in its Terms & Conditions.`] },
    { contact: 'full' as const },
    ],
  },
  {
    id: 'policies',
    title: "Policies",
    blocks: [
    { list: [
      [{ link: `Terms & Conditions`, to: '/terms' }],
      [{ link: `Privacy Policy`, to: '/privacy' }],
      [{ link: `Return & Replacement Policy`, to: '/return-replacement-policy' }],
      [{ link: `Refund Policy`, to: '/refund-policy' }],
      [{ link: `Cancellation Policy`, to: '/cancellation-policy' }],
      [{ link: `Shipping & Delivery Policy`, to: '/shipping-policy' }],
      [{ link: `Seller Terms`, to: '/seller-terms' }],
      [{ link: `Contact Us`, to: '/contact' }],
    ] },
    ],
  },
];
