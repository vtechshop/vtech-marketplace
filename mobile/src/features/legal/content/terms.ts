import { APP_NAME, OPERATOR, OPERATOR_PHRASE, hasContactDetails, legal } from '../config';
import type { LegalSection } from '../types';

/**
 * The text of `client/src/pages/Terms.jsx`, section for section and word for word.
 *
 * GENERATED FROM THE WEB PAGE, NOT RETYPED. The wording is the website's; a
 * change to it is made there first and carried here unchanged, so the two can
 * never say different things about the same rule. Nothing below is paraphrased
 * or shortened. `id` is the web page's anchor for the same section.
 */

export const TERMS_SECTIONS: LegalSection[] = [
  {
    id: 'introduction',
    title: "Introduction",
    blocks: [
    { p: [`${APP_NAME} is an online marketplace. Independent sellers list products on it, and buyers purchase them either as retail customers or, for a business, through wholesale quotations. These Terms & Conditions (the “Terms”) set out the rules for using it.`] },
    { p: [`In these Terms, “we”, “us” and “the platform” mean ${OPERATOR_PHRASE}. “You” means anybody who visits or uses ${APP_NAME}, with or without an account.`] },
    ],
  },
  {
    id: 'acceptance',
    title: "Acceptance of Terms",
    blocks: [
    { p: [`By browsing ${APP_NAME}, creating an account, placing an order, listing a product or using any other part of the platform, you agree to these Terms. If you do not agree, do not use the platform.`] },
    { p: [`If you use ${APP_NAME} on behalf of a business, you confirm that you are authorised to accept these Terms for that business.`] },
    ],
  },
  {
    id: 'eligibility',
    title: "Eligibility",
    blocks: [
    { p: [`You may use ${APP_NAME} only if you are legally able to enter into a binding contract under the law that applies to you. If you are below the age at which you can do so, you may use the platform only through a parent or guardian who accepts these Terms.`] },
    { p: [`Selling on the platform, and promoting it as an affiliate, each require a separate application that we review. Registering an account does not by itself entitle anybody to sell or to earn commission.`] },
    ],
  },
  {
    id: 'accounts',
    title: "Account Registration & Account Security",
    blocks: [
    { p: [`Anybody can browse the storefront without an account. An account is needed to add to a cart, place an order, request a quotation, sell or take part in the affiliate programme.`] },
    { list: [
      [`Give accurate information when you register, and keep it up to date.`],
      [`Keep your password confidential. You are responsible for what is done through your account.`],
      [`Tell us promptly if you believe somebody else has used your account. Changing your password signs your other devices out.`],
      [`One person or business should not hold several accounts in order to avoid a restriction.`],
    ] },
    { p: [`The platform has these kinds of account:`] },
    { list: [
      [{ b: `Customer` }, ` — buys products at retail prices.`],
      [{ b: `Business buyer` }, ` — buys in bulk through requests for quotation.`],
      [{ b: `Seller` }, ` — lists and sells products, once approved.`],
      [{ b: `Affiliate` }, ` — refers customers and may earn commission, once approved.`],
      [{ b: `Administrator` }, ` — a member of the platform’s own staff. Administrator access cannot be obtained by registering.`],
    ] },
    ],
  },
  {
    id: 'customers',
    title: "Customer Responsibilities",
    blocks: [
    { list: [
      [`Read a product’s description, price, tax and delivery charge before you order.`],
      [`Provide a delivery address and contact number that are correct and reachable.`],
      [`Pay for what you order, by one of the payment methods offered at checkout.`],
      [`Be available to receive the delivery, or arrange for somebody to receive it.`],
      [`Write reviews only about products you have received, and keep them honest and free of abusive or unlawful content.`],
    ] },
    ],
  },
  {
    id: 'sellers',
    title: "Vendor/Seller Responsibilities",
    blocks: [
    { p: [`A seller account is opened by application. We may ask for business and verification documents, and we approve, ask for changes to, or decline an application at our discretion. A seller whose account is not approved, or is suspended, cannot list or sell.`] },
    { list: [
      [`Sell only products you are legally entitled to sell, and describe them accurately — including price, tax, warranty, and whether they can be returned or replaced.`],
      [`Keep the stock you show in step with the stock you hold.`],
      [`Process, dispatch and deliver confirmed orders, and keep their status up to date.`],
      [`Respond to quotation requests and to disputes raised by buyers.`],
      [`Comply with the tax, consumer-protection, product-safety and other laws that apply to your business and your products.`],
    ] },
    { p: [`There is no commission on product sales: the platform currently charges sellers a 0% product-sale commission, and does not take a percentage of the price of the products they sell. Customers pay for products online through the platform’s payment gateway, Cashfree. Using Cashfree’s Easy Split service, each seller’s share of a payment — the price of its goods after its share of any discount, plus the tax and the delivery charge for its part of the order — is allocated by Cashfree directly to that seller. If a buyer was referred by an affiliate, the affiliate’s commission on that order is deducted from the seller’s share and paid to the affiliate. Payment-gateway processing charges on product sales are borne by the respective seller. Apart from any affiliate commission, which the platform receives only to pay it to the affiliate, the platform does not receive, hold or pay out the money for sellers’ product sales. A refund on a seller’s order is taken from that seller’s share. These and the other rules for selling are set out in the `, { link: `Seller Terms`, to: '/seller-terms' }, `, which a seller accepts when applying.`] },
    { p: [`Any annual platform fee for sellers is separate from the payments customers make for products. Where such a fee applies, it is billed to the seller separately, on the terms notified to the seller, and it is not part of, or deducted from, a customer’s payment for products.`] },
    { p: [`Advertising on the platform — sponsored product campaigns and sponsored placements won at auction — is optional, is charged separately from product sales and from any annual platform fee, and is subject to our review of what is shown.`] },
    ],
  },
  {
    id: 'listings',
    title: "Product Listings",
    blocks: [
    { p: [`Products are listed by sellers, not by the platform. A new listing is reviewed by us before it appears, and we may reject or suspend a listing. A change to a listing that is already live — including to its images — returns it for review, and it is not shown to buyers again until it is approved.`] },
    { p: [`Our review is of the listing as submitted. It is not a guarantee of a product’s quality, safety, authenticity or fitness for any purpose; the seller is responsible for the product and for what the listing says about it.`] },
    { p: [`A product may be offered at retail, at wholesale, or both, with different prices and terms for each.`] },
    ],
  },
  {
    id: 'orders',
    title: "Orders & Pricing",
    blocks: [
    { p: [`Prices are set by sellers and shown in Indian rupees. Tax and any delivery charge are shown before you place an order. A price shown as reduced is the seller’s own comparison with their usual price.`] },
    { p: [`Placing an order is an offer to buy. For an order paid online, stock is held while you pay and the order is confirmed when payment is verified; if payment fails, is cancelled or is not completed in time, the order is not confirmed and the stock is released.`] },
    { p: [`An order is a contract between the buyer and the seller of each product in it. Listings can contain mistakes: if a product was listed at an obviously incorrect price or cannot be supplied, the order may be cancelled and any amount paid for it refunded.`] },
    ],
  },
  {
    id: 'payments',
    title: "Payments",
    blocks: [
    { p: [`Online payments are processed by a third-party payment provider. We do not store your card, bank or UPI credentials. A payment is treated as made only when the provider confirms it to us.`] },
    { p: [`Cash on delivery is offered only when the platform has enabled it, and may be limited to orders below a certain value. Where it is offered, the amount is due when the goods are delivered.`] },
    { p: [`The payment methods available for an order are the ones shown at checkout for that order.`] },
    ],
  },
  {
    id: 'shipping',
    title: "Shipping & Delivery",
    blocks: [
    { p: [`Sellers are responsible for dispatching and delivering the products they sell. Any delivery time shown or given is an estimate, not a guarantee.`] },
    { p: [`You can follow an order’s progress from your account. Delivery is made to the address given with the order; please check it carefully, because it cannot be relied on to be changed after the order is confirmed.`] },
    { p: [`How delivery charges, delivery areas and delivery times work for retail and wholesale orders is set out in the `, { link: `Shipping & Delivery Policy`, to: '/shipping-policy' }, `.`] },
    ],
  },
  {
    id: 'cancellation-returns-refunds',
    title: "Cancellation, Returns & Refunds",
    blocks: [
    { p: [{ b: `Cancelling a retail order.` }, ` You can cancel a retail order yourself until it has been paid for, unless an online payment for it is still being verified. Once payment is confirmed, the order is with the seller and can no longer be cancelled from your account. The `, { link: `Cancellation Policy`, to: '/cancellation-policy' }, ` sets out when an order can be cancelled, and by whom.`] },
    { p: [{ b: `Cancellation by the seller.` }, ` A seller may cancel a retail or wholesale order while it is confirmed or processing, but not once it has been packed. An order containing items from more than one seller cannot be cancelled by any one of those sellers. If the order was paid for online, a full refund is started when the seller cancels; if it was a cash-on-delivery order and no cash has been collected, the payment is closed and no refund is owed.`] },
    { p: [{ b: `Cancelling a wholesale order.` }, ` A business buyer can cancel a wholesale order while it is awaiting payment, confirmed or processing. Cancellation is no longer available once the order has been packed. If a paid wholesale order is cancelled within that time, a refund of the full amount paid is started automatically.`] },
    { p: [{ b: `Refund requests and disputes on a wholesale order.` }, ` A refund can be requested from the order only once a wholesale order that has been paid for is delivered. Between the order being packed and being shipped, no refund request is available to the buyer. From the time the order is shipped, the buyer may be able to raise a dispute on it, as described under “B2B Purchases”.`] },
    { p: [{ b: `Returns and replacements.` }, ` Whether a product can be returned for a refund, and for how long after delivery, is set by its seller and shown on the product page. Some products are not returnable. How to ask for a replacement of a retail product that arrived damaged, defective, incorrect or incomplete is set out in the `, { link: `Return & Replacement Policy`, to: '/return-replacement-policy' }, `.`] },
    { p: [{ b: `Refunds.` }, ` Each seller is responsible for refunds of the products it sells, subject to applicable law and the payment provider’s rules. The platform sends refunds of online payments through the payment provider. Cancelling a paid order in a way that qualifies for a refund starts the refund automatically; any other refund is started once the seller has agreed to it, or once a dispute ends with a refund. The amount is sent back to the method used to pay, and is complete when the provider confirms it. When a refund is started, and how long it usually takes to reach you, are set out in the `, { link: `Refund Policy`, to: '/refund-policy' }, `. For an order paid in cash, the refund is returned by whoever collected the cash.`] },
    { p: [`These Terms do not limit any right you have under applicable consumer law.`] },
    ],
  },
  {
    id: 'b2b',
    title: "B2B Purchases",
    blocks: [
    { p: [`Wholesale buying is for businesses and requires a business-buyer account. Wholesale listings show the seller’s published terms, such as a minimum order quantity, volume pricing and lead time.`] },
    { p: [`A wholesale purchase starts with a request for quotation. The seller may answer with a quotation, ask for clarification, or decline. A quotation can be negotiated, and it is valid only until the date it states. Accepting a quotation creates an order on the terms agreed in it.`] },
    { p: [`Messages exchanged about a request are between the buyer and the seller. If a wholesale order goes wrong, the buyer can raise a dispute; the seller can respond, and the platform may decide the outcome, which can include a full or partial refund.`] },
    ],
  },
  {
    id: 'intellectual-property',
    title: "Intellectual Property",
    blocks: [
    { p: [`The ${APP_NAME} name, the design of the platform and its software belong to ${OPERATOR} or its licensors. You may not copy, modify or redistribute them except as the law allows.`] },
    { p: [`Sellers keep ownership of the content they upload — product names, descriptions and images — and give the platform permission to display it in order to operate the marketplace and promote their listings. A seller must have the right to use everything they upload. Reviews you write may be displayed on the platform.`] },
    ],
  },
  {
    id: 'prohibited',
    title: "Prohibited Activities",
    blocks: [
    { p: [`You must not:`] },
    { list: [
      [`list, sell or buy anything that is unlawful, counterfeit, stolen or unsafe;`],
      [`give false information, or impersonate another person or business;`],
      [`manipulate prices, stock, reviews, auctions or referral commissions;`],
      [`refer yourself, or use an affiliate link to earn commission on your own purchases;`],
      [`arrange to complete outside the platform a sale that began on it, in order to avoid its fees;`],
      [`attempt to access another person’s account or data, or interfere with the platform’s security or operation;`],
      [`collect data from the platform by automated means without our permission;`],
      [`use the platform to send spam or abusive, defamatory or unlawful content.`],
    ] },
    ],
  },
  {
    id: 'availability',
    title: "Platform Availability",
    blocks: [
    { p: [`We aim to keep ${APP_NAME} available, but we do not promise that it will be uninterrupted or free of errors. The platform, or parts of it, may be unavailable during maintenance or for reasons outside our control, and features may be added, changed or withdrawn.`] },
    ],
  },
  {
    id: 'suspension',
    title: "Account Suspension / Termination",
    blocks: [
    { p: [`We may suspend or restrict an account, a seller, an affiliate or a listing that breaks these Terms, that we reasonably believe is involved in fraud or unlawful activity, or that puts other users or the platform at risk. A suspended account cannot sign in, and a suspended seller’s listings are not sold. A suspension can be lifted.`] },
    { p: [`You may stop using the platform at any time. Suspending or closing an account does not cancel orders already confirmed, or remove obligations already incurred — including amounts owed, refunds due, and records we are required to keep.`] },
    ],
  },
  {
    id: 'liability',
    title: "Limitation of Liability",
    blocks: [
    { p: [`${APP_NAME} is a marketplace: products are sold by independent sellers, who are responsible for them and for fulfilling orders. To the extent the law allows, the platform is provided “as is”, and we are not liable for a seller’s products, descriptions or conduct, for a buyer’s conduct, or for indirect or consequential loss arising from use of the platform.`] },
    { p: [`Nothing in these Terms excludes or limits liability that cannot be excluded or limited under applicable law.`] },
    ],
  },
  {
    id: 'indemnification',
    title: "Indemnification",
    blocks: [
    { p: [`To the extent the law allows, you agree to compensate ${OPERATOR} for losses, claims and reasonable costs that arise from your breach of these Terms, from your breach of any law, or — if you are a seller — from the products you list or sell on the platform.`] },
    ],
  },
  {
    id: 'changes',
    title: "Changes to These Terms",
    blocks: [
    { p: [`We may update these Terms. The current version is always the one published on this page${legal.termsLastUpdated ? ', and the date at the top shows when it last changed' : ''}. Continuing to use ${APP_NAME} after a change means you accept the updated Terms.`] },
    ...(legal.governingLaw ? [{ p: [{ b: `Governing law.` }, ` ${legal.governingLaw}`] }] : []),
    ],
  },
  {
    id: 'contact',
    title: "Contact Information",
    blocks: [
    ...(hasContactDetails ? [{ p: [`Questions about these Terms, a retail or wholesale order, or your account can be sent to:`] }, { contact: 'full' as const }] : [{ p: [`If you have an account, questions about a wholesale order can be raised with its seller from the order or request itself, and a problem with a wholesale order can be raised as a dispute there.`] }]),
    ],
  },
];
