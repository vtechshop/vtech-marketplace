import { APP_NAME, legal } from '../config';
import type { LegalSection } from '../types';

/**
 * The text of `client/src/pages/ShippingPolicy.jsx`, section for section and word for word.
 *
 * The wording is the website's; a change to it is made there first and carried
 * here unchanged. `id` is the web page's anchor for the same section. Why each
 * statement is true of the platform is set out at the top of the web page.
 */
export const SHIPPING_SECTIONS: LegalSection[] = [
  {
    id: 'overview',
    title: "Overview",
    blocks: [
    { p: [`${APP_NAME} is a marketplace: products are sold by independent sellers, and `, { b: `each seller dispatches and delivers the products they sell` }, `. This policy explains how delivery charges, delivery times and delivery areas work for retail orders and for wholesale (B2B) orders.`] },
    { p: [`Because every seller delivers for themselves, the delivery terms that apply to a product are the ones its seller has set and that are shown on the product page or in the accepted quotation — not a single rule for the whole platform.`] },
    ],
  },
  {
    id: 'retail-charges',
    title: "Retail Delivery Charges",
    blocks: [
    { p: [`Each seller sets a delivery charge for each product they sell at retail. The product page shows it, or shows “Free” when the seller charges nothing, and may show an amount above which the seller delivers free.`] },
    { p: [`Delivery is charged per seller, not per product. If your order contains several products from the same seller, one delivery charge applies for that seller — the highest charge among those products — and it is waived when your total for that seller’s products, before tax, reaches the free-delivery amount shown. Products from different sellers are charged separately.`] },
    { p: [`The delivery charge for your order is shown at checkout, before you place it.`] },
    ],
  },
  {
    id: 'retail-times',
    title: "Retail Delivery Times",
    blocks: [
    { p: [`Where a seller has given one, the product page shows an estimated delivery time, such as “About 5 days”. It is the seller’s estimate, not a guarantee, and the platform does not promise a delivery date.`] },
    { p: [`The order’s page in your account shows its progress — confirmed, processing, packed, ready to ship, shipped, in transit and delivered.`] },
    ],
  },
  {
    id: 'delivery-areas',
    title: "Delivery Areas",
    blocks: [
    { p: [`Sellers decide where they deliver and may record the PIN codes or areas they serve. The platform does not currently check your delivery address against them when you place an order. If you are not sure that a seller delivers to your PIN code, please contact support before you order.`] },
    { p: [`Delivery is made to the address given with the order. Please check it carefully: it cannot be relied on to be changed once the order is confirmed.`] },
    ],
  },
  {
    id: 'dispatch-tracking',
    title: "Dispatch and Tracking",
    blocks: [
    { p: [`The seller packs and dispatches the order. When it ships, the seller records the courier and the tracking reference, and may add a tracking link; these are shown on the order’s page. The platform is not connected to the couriers, so tracking is as up to date as the seller and the courier keep it.`] },
    { p: [`An order with products from more than one seller may arrive in more than one shipment.`] },
    ],
  },
  {
    id: 'cod',
    title: "Cash on Delivery",
    blocks: [
    { p: [`Cash on delivery is offered only for retail orders, only when the platform has switched it on, and may be limited to orders below a certain value. Where it is offered, the amount is paid to the person delivering the order. It is not offered for wholesale orders.`] },
    ],
  },
  {
    id: 'wholesale',
    title: "Wholesale (B2B) Delivery",
    blocks: [
    { p: [`A wholesale listing shows the seller’s lead time — how long they need to prepare an order. The delivery charge, the delivery terms and the delivery time for a wholesale order are part of the quotation, and the ones that apply are those in the quotation you accept.`] },
    { p: [`The seller dispatches a wholesale order and records its shipment in the same way as a retail order, and its progress is shown on the order’s page under `, { link: `Wholesale orders`, to: '/b2b/orders' }, `.`] },
    ],
  },
  {
    id: 'problems',
    title: "Delayed, Damaged or Missing Deliveries",
    blocks: [
    { list: [
      [{ b: `Retail orders` }, ` — contact support with your order number. To ask for a replacement of a product that arrived damaged, defective, incorrect or incomplete, see the `, { link: `Return & Replacement Policy`, to: '/return-replacement-policy' }, `. Whether a product can be returned for a refund is set by its seller and shown on the product page; see the `, { link: `Refund Policy`, to: '/refund-policy' }, `.`],
      [{ b: `Wholesale orders` }, ` — from the time an order is shipped, you can open a dispute from the order’s page — for example because it was not delivered, arrived damaged, was the wrong item, was short in quantity or was late. The seller can respond, and the dispute is handled as set out in the Refund Policy.`],
    ] },
    ],
  },
  {
    id: 'changes',
    title: "Changes to This Policy",
    blocks: [
    { p: [`We may update this policy, for example when the platform changes how delivery works. The current version is always the one published on this page${legal.shippingPolicyLastUpdated ? ', and the date at the top shows when it last changed' : ''}.`] },
    ],
  },
  {
    id: 'contact',
    title: "Contact / Support",
    blocks: [{ p: [`Questions about a delivery, for a retail or a wholesale order, can be sent to:`] }, { contact: 'full' as const }],
  },
];
