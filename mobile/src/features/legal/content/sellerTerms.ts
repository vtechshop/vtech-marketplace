import { APP_NAME, OPERATOR_PHRASE, legal } from '../config';
import { REPLACEMENT_WINDOW, SELLER_TERMS } from '../business';
import type { LegalSection } from '../types';

/**
 * The text of `client/src/pages/SellerTerms.jsx`, section for section and word for word.
 *
 * These are the terms a seller ACCEPTS when submitting an application for
 * review; the version accepted is `SELLER_TERMS.version`, recorded by the
 * server. Change the wording on the website first, then here, and change the
 * version in both `business` files and the server's `constants/sellerTerms.js`.
 */
export const SELLER_TERMS_SECTIONS: LegalSection[] = [
  {
    id: 'introduction',
    title: "Introduction",
    blocks: [
    { p: [`These Seller Terms apply to everybody who sells on ${APP_NAME}, at retail, at wholesale or both. They add to the `, { link: `Terms & Conditions`, to: '/terms' }, `, which also apply to sellers. “We” and “the platform” mean ${OPERATOR_PHRASE}; “you” means the seller.`] },
    { p: [`You accept these Seller Terms when you submit your seller application for review. The version you accepted is recorded with your seller account.`] },
    ],
  },
  {
    id: 'application',
    title: "Applying to Sell",
    blocks: [
    { p: [`Any signed-in account can apply to sell from the `, { link: `seller workspace`, to: '/vendor' }, `. Before an application can be submitted for review, it must include:`] },
    { list: [
      [`the full name of a contact person, a business email address and a phone number;`],
      [`your GST number and a GST certificate;`],
      [`your PAN and a PAN card.`],
    ] },
    { p: [`We review every application. We may approve it, ask for changes, or decline it, at our discretion. You cannot list or sell until your application is approved, and you must keep your business details and documents accurate and up to date afterwards.`] },
    ],
  },
  {
    id: 'listings',
    title: "Listings",
    blocks: [
    { p: [`Every new listing is reviewed by us before buyers can see it, and a change to a listing that is already live — including to its images — sends it back for review. We may reject or suspend a listing.`] },
    { list: [
      [`List only products you are legally entitled to sell, and describe them accurately.`],
      [`Set the price, the tax rate and, for retail, the delivery charge, the estimated delivery time, and whether the product can be returned or replaced — and honour what the listing says.`],
      [`For wholesale, set the minimum order quantity, volume prices and lead time, and keep to the terms of any quotation a buyer accepts.`],
      [`Keep the stock you show in step with the stock you hold.`],
    ] },
    ],
  },
  {
    id: 'orders',
    title: "Orders and Delivery",
    blocks: [
    { p: [`You process, pack and dispatch your own orders and deliver them, or arrange their delivery, to the address given with the order. When an order ships, record the courier and the tracking reference so the buyer can follow it, and keep its status up to date. How delivery works for buyers is set out in the `, { link: `Shipping & Delivery Policy`, to: '/shipping-policy' }, `.`] },
    { p: [`You may cancel an order while it is confirmed or processing, but not once it has been packed. If the buyer paid online, cancelling starts a full refund to the buyer.`] },
    { p: [`Respond to quotation requests, messages and disputes from buyers. A dispute on a wholesale order is decided by the platform, and the outcome can include a full or partial refund to the buyer.`] },
    ],
  },
  {
    id: 'returns',
    title: "Returns, Replacements and Refunds",
    blocks: [
    { p: [`A buyer may ask for a replacement of an item from a retail order until the end of the `, { b: `${REPLACEMENT_WINDOW.requestCalendarDays}th calendar day` }, ` after delivery, as set out in the `, { link: `Return & Replacement Policy`, to: '/return-replacement-policy' }, `. Requests on your orders appear in the seller workspace, where you review them and update their progress. The platform may also review a request.`] },
    { p: [`The return window and the conditions for a return of each product are set by you and shown to buyers; you must honour them.`] },
    { p: [`Refunds to buyers follow the `, { link: `Refund Policy`, to: '/refund-policy' }, `. A refund on your order reduces what you earn from it.`] },
    ],
  },
  {
    id: 'fees',
    title: "Commission and Fees",
    blocks: [
    { p: [`There is no commission on your product sales: the platform’s product commission is `, { b: `${SELLER_TERMS.commissionPercent}%` }, ` on every order you fulfil, retail or wholesale, however the buyer pays — online, cash on delivery or otherwise.`] },
    { p: [`If the buyer was referred by an affiliate, the affiliate’s commission on your goods in that order is deducted from your earnings. It is paid to the affiliate, not kept by the platform. It is set when the buyer pays and does not change afterwards; if the order is later refunded, the deduction is reduced in proportion to the refund.`] },
    { p: [`Tax collected on your sales is not part of your earnings. Delivery charges paid by buyers are not currently included in your earnings.`] },
    { p: [`Advertising — sponsored product campaigns and sponsored placements — is optional and charged separately.`] },
    ],
  },
  {
    id: 'payouts',
    title: "Earnings and Payouts",
    blocks: [
    { p: [`Your earnings from an order are the value of your goods in the order before tax, after your share of any discount applied to the order, less any affiliate commission on it. They are recorded when the order is delivered.`] },
    { p: [`Earnings from a retail order are held until the buyer’s replacement window has closed, and become payable shortly after. The window closes at the end of the `, { b: `${REPLACEMENT_WINDOW.requestCalendarDays}th calendar day` }, ` after the delivery date, in India Standard Time. If the buyer asks for a replacement within that window, your earnings from that order stay on hold until the request is closed.`] },
    { p: [`Earnings from a wholesale order are held for `, { b: `${SELLER_TERMS.holdDays} days` }, ` from delivery and then become payable.`] },
    { p: [`Earnings are reduced if the order is later cancelled or refunded.`] },
    { p: [`Payable earnings are paid to the bank account you have registered for payouts. Your earnings, what is on hold and why, the expected release date of each order and your payouts are shown in the seller workspace.`] },
    { p: [{ b: `Cash on delivery.` }, ` When you collect the cash for a cash-on-delivery order, you keep it. If an affiliate commission applies to that order, it is recorded as an amount you owe, which is deducted from your later earnings.`] },
    ],
  },
  {
    id: 'tax-invoices',
    title: "Tax and Invoices",
    blocks: [
    { p: [`You are responsible for the tax on your own sales, including GST, for the tax rates on your listings, and for meeting the tax and legal requirements that apply to your business. An invoice is issued for your part of each order in your name, with your GSTIN and your own invoice numbering, once the order has shipped; keep your billing details in the seller workspace up to date.`] },
    ],
  },
  {
    id: 'conduct',
    title: "Conduct",
    blocks: [
    { list: [
      [`Do not list anything unlawful, counterfeit, stolen or unsafe.`],
      [`Do not manipulate prices, stock, reviews or auctions.`],
      [`Do not arrange to complete outside the platform a sale that began on it, in order to avoid its fees.`],
      [`Use buyers’ details only to fulfil their orders and answer their requests.`],
    ] },
    ],
  },
  {
    id: 'suspension',
    title: "Suspension",
    blocks: [
    { p: [`We may suspend a seller, or a listing, that breaks these Seller Terms or the Terms & Conditions, or that we reasonably believe is involved in fraud or unlawful activity. While a seller is suspended, their listings are not sold. A suspension can be lifted. Suspension does not cancel orders already confirmed, or obligations already incurred, including refunds due and amounts owed.`] },
    ],
  },
  {
    id: 'changes',
    title: "Changes to These Seller Terms",
    blocks: [
    { p: [`We may update these Seller Terms, for example if the commission or the holding period changes. The current version is always the one published on this page${legal.sellerTermsLastUpdated ? ', and the date at the top shows when it last changed' : ''}.`] },
    ],
  },
  {
    id: 'contact',
    title: "Contact / Seller Support",
    blocks: [{ p: [`Questions about selling, fees or payouts can be sent to:`] }, { contact: 'full' as const }],
  },
];
