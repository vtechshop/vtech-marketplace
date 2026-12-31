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
    { p: [`Respond to quotation requests, messages and disputes from buyers. A buyer can withdraw a dispute on a wholesale order once it has been settled with you; otherwise the platform, as the operator of the dispute process, records how it ends, and the outcome can include a full or partial refund to the buyer. You are responsible for any refund that results.`] },
    ],
  },
  {
    id: 'returns',
    title: "Returns, Replacements and Refunds",
    blocks: [
    { p: [`A buyer may ask for a replacement of an item from a retail order until the end of the `, { b: `${REPLACEMENT_WINDOW.requestCalendarDays}th calendar day` }, ` after delivery, as set out in the `, { link: `Return & Replacement Policy`, to: '/return-replacement-policy' }, `. Requests on your orders appear in the seller workspace, where you review them and update their progress. The platform may also review a request.`] },
    { p: [`The return window and the conditions for a return of each product are set by you and shown to buyers; you must honour them.`] },
    { p: [`Refunds to buyers follow the `, { link: `Refund Policy`, to: '/refund-policy' }, `. A refund on your order is borne by you: it is taken from your share of the payment for that order, through the payment gateway.`] },
    { p: [`You remain responsible, subject to applicable law, for fulfilling your orders and for the shipping, returns, refunds, replacements and support of the products you sell.`] },
    ],
  },
  {
    id: 'fees',
    title: "Commission and Fees",
    blocks: [
    { p: [`There is no commission on your product sales: the platform’s product commission is `, { b: `${SELLER_TERMS.commissionPercent}%` }, ` on every order you fulfil, retail or wholesale, however the buyer pays — online, cash on delivery or otherwise.`] },
    { p: [`If the buyer was referred by an affiliate, the affiliate’s commission on your goods in that order is deducted from your share of the payment for that order. It is paid to the affiliate, not kept by the platform. It is set when the buyer pays and does not change afterwards; if the order is later refunded, the deduction is reduced in proportion to the refund.`] },
    { p: [`The payment gateway’s processing charges on the payments for your sales are borne by you, according to the payment gateway’s configuration.`] },
    { p: [`The annual platform fee, described in the next section, and advertising — sponsored product campaigns and sponsored placements, which are optional and charged separately — are separate from the payments buyers make for your products, and separate from each other. Neither is deducted from your share of an order, and neither is a product commission.`] },
    ],
  },
  {
    id: 'platform-fee',
    title: "Annual Platform Fee",
    blocks: [
    { p: [`Selling on the platform is subject to an annual platform fee of `, { b: `${SELLER_TERMS.annualFee}` }, `, paid by you to the platform. It is separate from your product sales: it is not a commission and it is not deducted from the payments for your sales. When the fee applies to you, the seller workspace shows the amount and the date it is due.`] },
    { p: [`Each payment covers `, { b: `${SELLER_TERMS.annualFeePeriodMonths} months` }, `. You can renew from `, { b: `${SELLER_TERMS.annualFeeRenewalWindowDays} days` }, ` before your current period ends; if you renew early, the new period starts when the current one ends, so no paid time is lost. We send reminders before the due date.`] },
    { p: [`If the fee is not paid by the due date, you can keep selling for a further `, { b: `${SELLER_TERMS.annualFeeGraceDays} days` }, `. After that, new selling is paused until the fee is paid: you cannot add or change listings, stock, your store or advertising, or respond to new requests for quotation, and buyers cannot place new orders with you or pay for orders not yet paid. Paying the fee restores selling straight away.`] },
    { p: [`A pause for an unpaid fee is not a suspension. Orders already paid for are not affected: you can still fulfil and ship them, handle cancellations, refunds, replacements and disputes, and receive the payments for them.`] },
    { p: [`The fee is paid online through the platform’s payment gateway. A fee payment is refunded only if we decide to refund it, or where the same period was paid twice, unless applicable law requires otherwise. Advertising already paid for is not refunded because selling is paused.`] },
    ],
  },
  {
    id: 'payments',
    title: "Payments for Your Sales",
    blocks: [
    { p: [`Buyers pay for products online through the platform’s payment gateway, Cashfree. Using Cashfree’s Easy Split service, the payment for an order is divided at the payment gateway, and your share is allocated by Cashfree directly to you, to the bank account you have registered with it for receiving these payments, and settled according to Cashfree’s settlement terms. Apart from any affiliate commission, which the platform receives only to pay it to the affiliate, the platform does not receive, hold or pay out the money for your product sales.`] },
    { p: [`Your share of an order is the price of your goods in it, after your share of any discount applied to the order, plus the tax and the delivery charge for your part of the order, less any affiliate commission on it.`] },
    { p: [`Your share includes the tax collected on your sales; you are responsible for that tax, as set out under Tax and Invoices. If an order is cancelled or refunded, the refund to the buyer is taken from your share of the payment for it.`] },
    { p: [{ b: `Cash on delivery.` }, ` When you collect the cash for a cash-on-delivery order, you keep it. If an affiliate commission applies to that order, it is recorded as an amount you owe.`] },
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
    { p: [`We may update these Seller Terms, for example if the commission or the way payments for sales are made changes. The current version is always the one published on this page${legal.sellerTermsLastUpdated ? ', and the date at the top shows when it last changed' : ''}.`] },
    ],
  },
  {
    id: 'contact',
    title: "Contact / Seller Support",
    blocks: [{ p: [`Questions about selling, fees or payments can be sent to:`] }, { contact: 'full' as const }],
  },
];
