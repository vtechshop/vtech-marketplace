import { Link } from 'react-router-dom';
import env from '@/config/env';
import { legal } from '@/config/legal';
import { OperatorContact } from '@/components/legal/OperatorContact';
import { LegalPageLayout, List, P, Term } from '@/components/legal/LegalPageLayout';

/**
 * ==========================================================================
 *  SHIPPING & DELIVERY POLICY
 * ==========================================================================
 *
 * A public page: anybody may read it before they buy.
 *
 * EVERY STATEMENT HERE IS ABOUT SOMETHING THE APPLICATION DOES:
 *
 *   who delivers               each seller (owner's decision, 5 December 2026);
 *                              there is no carrier integration — a seller
 *                              records the courier and tracking reference
 *                              (`models/Shipment.js`)
 *   retail delivery charge     per product, set by the seller
 *                              (`b2c.deliveryChargeMinor`); per seller in an
 *                              order, the HIGHEST charge among that seller's
 *                              products, waived when that seller's goods total
 *                              (before tax) reaches the LOWEST free-delivery
 *                              amount among them (`order.service` pricing)
 *   retail delivery time       per product, an estimate the seller gives
 *                              (`b2c.estimatedDeliveryDays`, "About N days")
 *   delivery areas             a seller may record PIN codes or areas
 *                              (`b2c.serviceablePincodes/Locations`), but
 *                              checkout does NOT check the address against
 *                              them — so the page says so, and promises no
 *                              coverage
 *   wholesale                  lead time on the listing (`b2b.leadTimeDays`);
 *                              delivery charge, terms and days in the
 *                              accepted quotation (`QuotationVersion.terms`)
 *   cash on delivery           retail only, when enabled
 *
 * WHAT THE PLATFORM DOES NOT DO IS NOT PROMISED: no platform-wide delivery
 * time, no guaranteed delivery date, no free shipping, no delivery-area
 * guarantee, no redelivery or return-to-origin process.
 *
 * This is a working draft. It is not legal advice and has not been reviewed by
 * a lawyer.
 */

const SECTIONS = [
  {
    id: 'overview',
    title: 'Overview',
    body: (
      <>
        <P>
          {env.APP_NAME} is a marketplace: products are sold by independent sellers, and{' '}
          <Term>each seller dispatches and delivers the products they sell</Term>. This policy
          explains how delivery charges, delivery times and delivery areas work for retail orders
          and for wholesale (B2B) orders.
        </P>
        <P>
          Because every seller delivers for themselves, the delivery terms that apply to a product
          are the ones its seller has set and that are shown on the product page or in the
          accepted quotation — not a single rule for the whole platform.
        </P>
      </>
    ),
  },
  {
    id: 'retail-charges',
    title: 'Retail Delivery Charges',
    body: (
      <>
        <P>
          Each seller sets a delivery charge for each product they sell at retail. The product page
          shows it, or shows &ldquo;Free&rdquo; when the seller charges nothing, and may show an
          amount above which the seller delivers free.
        </P>
        <P>
          Delivery is charged per seller, not per product. If your order contains several products
          from the same seller, one delivery charge applies for that seller — the highest charge
          among those products — and it is waived when your total for that seller&rsquo;s products,
          before tax, reaches the free-delivery amount shown. Products from different sellers are
          charged separately.
        </P>
        <P>The delivery charge for your order is shown at checkout, before you place it.</P>
      </>
    ),
  },
  {
    id: 'retail-times',
    title: 'Retail Delivery Times',
    body: (
      <>
        <P>
          Where a seller has given one, the product page shows an estimated delivery time, such as
          &ldquo;About 5 days&rdquo;. It is the seller&rsquo;s estimate, not a guarantee, and
          the platform does not promise a delivery date.
        </P>
        <P>
          The order&rsquo;s page in your account shows its progress — confirmed, processing,
          packed, ready to ship, shipped, in transit and delivered.
        </P>
      </>
    ),
  },
  {
    id: 'delivery-areas',
    title: 'Delivery Areas',
    body: (
      <>
        <P>
          Sellers decide where they deliver and may record the PIN codes or areas they serve. The
          platform does not currently check your delivery address against them when you place an
          order. If you are not sure that a seller delivers to your PIN code, please contact
          support before you order.
        </P>
        <P>
          Delivery is made to the address given with the order. Please check it carefully: it
          cannot be relied on to be changed once the order is confirmed.
        </P>
      </>
    ),
  },
  {
    id: 'dispatch-tracking',
    title: 'Dispatch and Tracking',
    body: (
      <>
        <P>
          The seller packs and dispatches the order. When it ships, the seller records the courier
          and the tracking reference, and may add a tracking link; these are shown on the
          order&rsquo;s page. The platform is not connected to the couriers, so tracking is as up
          to date as the seller and the courier keep it.
        </P>
        <P>
          An order with products from more than one seller may arrive in more than one shipment.
        </P>
      </>
    ),
  },
  {
    id: 'cod',
    title: 'Cash on Delivery',
    body: (
      <P>
        Cash on delivery is offered only for retail orders, only when the platform has switched it
        on, and may be limited to orders below a certain value. Where it is offered, the amount is
        paid to the person delivering the order. It is not offered for wholesale orders.
      </P>
    ),
  },
  {
    id: 'wholesale',
    title: 'Wholesale (B2B) Delivery',
    body: (
      <>
        <P>
          A wholesale listing shows the seller&rsquo;s lead time — how long they need to prepare
          an order. The delivery charge, the delivery terms and the delivery time for a wholesale
          order are part of the quotation, and the ones that apply are those in the quotation you
          accept.
        </P>
        <P>
          The seller dispatches a wholesale order and records its shipment in the same way as a
          retail order, and its progress is shown on the order&rsquo;s page under{' '}
          <Link to="/b2b/orders">Wholesale orders</Link>.
        </P>
      </>
    ),
  },
  {
    id: 'problems',
    title: 'Delayed, Damaged or Missing Deliveries',
    body: (
      <List>
        <li>
          <Term>Retail orders</Term> — contact support with your order number. To ask for a
          replacement of a product that arrived damaged, defective, incorrect or incomplete, see
          the <Link to="/return-replacement-policy">Return &amp; Replacement Policy</Link>.
          Whether a product can be returned for a refund is set by its seller and shown on the
          product page; see the <Link to="/refund-policy">Refund Policy</Link>.
        </li>
        <li>
          <Term>Wholesale orders</Term> — from the time an order is shipped, you can open a dispute
          from the order&rsquo;s page — for example because it was not delivered, arrived damaged,
          was the wrong item, was short in quantity or was late. The seller can respond, and the
          dispute is handled as set out in the Refund Policy.
        </li>
      </List>
    ),
  },
  {
    id: 'changes',
    title: 'Changes to This Policy',
    body: (
      <P>
        We may update this policy, for example when the platform changes how delivery works. The
        current version is always the one published on this page
        {legal.shippingPolicyLastUpdated ? ', and the date at the top shows when it last changed' : ''}.
      </P>
    ),
  },
  {
    id: 'contact',
    title: 'Contact / Support',
    body: (
      <>
        <P>Questions about a delivery, for a retail or a wholesale order, can be sent to:</P>
        <OperatorContact />
      </>
    ),
  },
];

export function ShippingPolicy() {
  return (
    <LegalPageLayout
      eyebrow="Legal"
      title="Shipping & Delivery Policy"
      description={`How delivery works for retail and wholesale orders on ${env.APP_NAME}.`}
      lastUpdated={legal.shippingPolicyLastUpdated}
      sections={SECTIONS}
      testId="shipping-policy"
    />
  );
}

export default ShippingPolicy;
