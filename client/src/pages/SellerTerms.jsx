import { Link } from 'react-router-dom';
import env from '@/config/env';
import { legal } from '@/config/legal';
import { REPLACEMENT_WINDOW, SELLER_TERMS } from '@/config/business';
import { OperatorContact } from '@/components/legal/OperatorContact';
import { LegalPageLayout, List, P, Term } from '@/components/legal/LegalPageLayout';

/**
 * ==========================================================================
 *  SELLER TERMS
 * ==========================================================================
 *
 * A public page — a prospective seller reads it before applying — and the
 * terms a seller ACCEPTS when they submit their application for review
 * (`POST /vendor/verification/submit` with `acceptSellerTerms`, which records
 * `SELLER_TERMS.version` on the seller profile). Change the wording here and
 * the version in `config/business.js` (and the server's
 * `constants/sellerTerms.js`) changes with it.
 *
 * EVERY RULE IS ONE THE PLATFORM ENFORCES:
 *
 *   application and checklist   seller.service VERIFICATION_REQUIREMENTS
 *   listing review              product.service submit / approve; an edit to a
 *                               live listing returns it for review
 *   cancellation window         fulfillment.service SELLER_CANCELLABLE
 *   product commission          0% on every order and payment method
 *                               (platformSettings.service
 *                               PRODUCT_COMMISSION_BASIS_POINTS; the stored
 *                               platformFeeBasisPoints is ignored)
 *   affiliate commission        commission.service: locked when the payment
 *                               opens, deducted from the seller's earnings
 *                               (AFFILIATE_DEDUCTION), reversed in proportion
 *                               on a refund
 *   holding period              retail: until 00:15 IST on day D+8, the 7-day
 *                               replacement window plus 15 minutes, and while a
 *                               replacement request is active
 *                               (domain/sellerEarningsRelease); wholesale:
 *                               sellerHoldDays 7, counted from DELIVERED
 *   replacement requests        replacement.service: retail only, until the
 *                               end of day D+7 IST
 *   cash on delivery            the seller keeps collected cash; only an
 *                               affiliate commission, if any, is recorded, as an
 *                               amount owed that nets against later earnings
 *   invoices                    invoice.service: one per seller per order, in
 *                               the seller's own numbering, once shipped
 *
 * The 0% product commission is the owner's rule (29 December 2026). The 7 days
 * are the platform's setting today; if an administrator changes it, this page
 * must change with it.
 *
 * This is a working draft. It is not legal advice and has not been reviewed by
 * a lawyer.
 */

const OPERATOR = legal.entityName ?? `the operator of ${env.APP_NAME}`;

const SECTIONS = [
  {
    id: 'introduction',
    title: 'Introduction',
    body: (
      <>
        <P>
          These Seller Terms apply to everybody who sells on {env.APP_NAME}, at retail, at
          wholesale or both. They add to the <Link to="/terms">Terms &amp; Conditions</Link>,
          which also apply to sellers. &ldquo;We&rdquo; and &ldquo;the platform&rdquo; mean{' '}
          {legal.entityName ? `${OPERATOR}, which operates ${env.APP_NAME}` : OPERATOR};
          &ldquo;you&rdquo; means the seller.
        </P>
        <P>
          You accept these Seller Terms when you submit your seller application for review. The
          version you accepted is recorded with your seller account.
        </P>
      </>
    ),
  },
  {
    id: 'application',
    title: 'Applying to Sell',
    body: (
      <>
        <P>
          Any signed-in account can apply to sell from the{' '}
          <Link to="/vendor">seller workspace</Link>. Before an application can be submitted for
          review, it must include:
        </P>
        <List>
          <li>the full name of a contact person, a business email address and a phone number;</li>
          <li>your GST number and a GST certificate;</li>
          <li>your PAN and a PAN card.</li>
        </List>
        <P>
          We review every application. We may approve it, ask for changes, or decline it, at our
          discretion. You cannot list or sell until your application is approved, and you must
          keep your business details and documents accurate and up to date afterwards.
        </P>
      </>
    ),
  },
  {
    id: 'listings',
    title: 'Listings',
    body: (
      <>
        <P>
          Every new listing is reviewed by us before buyers can see it, and a change to a listing
          that is already live — including to its images — sends it back for review. We may reject
          or suspend a listing.
        </P>
        <List>
          <li>List only products you are legally entitled to sell, and describe them accurately.</li>
          <li>
            Set the price, the tax rate and, for retail, the delivery charge, the estimated
            delivery time, and whether the product can be returned or replaced — and honour what
            the listing says.
          </li>
          <li>
            For wholesale, set the minimum order quantity, volume prices and lead time, and keep
            to the terms of any quotation a buyer accepts.
          </li>
          <li>Keep the stock you show in step with the stock you hold.</li>
        </List>
      </>
    ),
  },
  {
    id: 'orders',
    title: 'Orders and Delivery',
    body: (
      <>
        <P>
          You process, pack and dispatch your own orders and deliver them, or arrange their
          delivery, to the address given with the order. When an order ships, record the courier
          and the tracking reference so the buyer can follow it, and keep its status up to date.
          How delivery works for buyers is set out in the{' '}
          <Link to="/shipping-policy">Shipping &amp; Delivery Policy</Link>.
        </P>
        <P>
          You may cancel an order while it is confirmed or processing, but not once it has been
          packed. If the buyer paid online, cancelling starts a full refund to the buyer.
        </P>
        <P>
          Respond to quotation requests, messages and disputes from buyers. A dispute on a
          wholesale order is decided by the platform, and the outcome can include a full or partial
          refund to the buyer.
        </P>
      </>
    ),
  },
  {
    id: 'returns',
    title: 'Returns, Replacements and Refunds',
    body: (
      <>
        <P>
          A buyer may ask for a replacement of an item from a retail order until the end of the{' '}
          <Term>{REPLACEMENT_WINDOW.requestCalendarDays}th calendar day</Term> after delivery, as
          set out in the <Link to="/return-replacement-policy">Return &amp; Replacement Policy</Link>.
          Requests on your orders appear in the seller workspace, where you review them and update
          their progress. The platform may also review a request.
        </P>
        <P>
          The return window and the conditions for a return of each product are set by you and
          shown to buyers; you must honour them.
        </P>
        <P>
          Refunds to buyers follow the <Link to="/refund-policy">Refund Policy</Link>. A refund on
          your order reduces what you earn from it.
        </P>
      </>
    ),
  },
  {
    id: 'fees',
    title: 'Commission and Fees',
    body: (
      <>
        <P>
          There is no commission on your product sales: the platform&rsquo;s product commission
          is <Term>{SELLER_TERMS.commissionPercent}%</Term> on every order you fulfil, retail or
          wholesale, however the buyer pays — online, cash on delivery or otherwise.
        </P>
        <P>
          If the buyer was referred by an affiliate, the affiliate&rsquo;s commission on your goods
          in that order is deducted from your earnings. It is paid to the affiliate, not kept by the
          platform. It is set when the buyer pays and does not change afterwards; if the order is
          later refunded, the deduction is reduced in proportion to the refund.
        </P>
        <P>
          Tax collected on your sales is not part of your earnings. Delivery charges paid by buyers
          are not currently included in your earnings.
        </P>
        <P>
          Advertising — sponsored product campaigns and sponsored placements — is optional and
          charged separately.
        </P>
      </>
    ),
  },
  {
    id: 'payouts',
    title: 'Earnings and Payouts',
    body: (
      <>
        <P>
          Your earnings from an order are the value of your goods in the order before tax, after
          your share of any discount applied to the order, less any affiliate commission on it.
          They are recorded when the order is delivered.
        </P>
        <P>
          Earnings from a retail order are held until the buyer&rsquo;s replacement window has
          closed, and become payable shortly after. The window closes at the end of the{' '}
          <Term>{REPLACEMENT_WINDOW.requestCalendarDays}th calendar day</Term> after the delivery
          date, in India Standard Time. If the buyer asks for a replacement within that window,
          your earnings from that order stay on hold until the request is closed.
        </P>
        <P>
          Earnings from a wholesale order are held for <Term>{SELLER_TERMS.holdDays} days</Term>{' '}
          from delivery and then become payable.
        </P>
        <P>Earnings are reduced if the order is later cancelled or refunded.</P>
        <P>
          Payable earnings are paid to the bank account you have registered for payouts. Your
          earnings, what is on hold and why, the expected release date of each order and your
          payouts are shown in the seller workspace.
        </P>
        <P>
          <Term>Cash on delivery.</Term> When you collect the cash for a cash-on-delivery order,
          you keep it. If an affiliate commission applies to that order, it is recorded as an amount
          you owe, which is deducted from your later earnings.
        </P>
      </>
    ),
  },
  {
    id: 'tax-invoices',
    title: 'Tax and Invoices',
    body: (
      <P>
        You are responsible for the tax on your own sales, including GST, for the tax rates on your
        listings, and for meeting the tax and legal requirements that apply to your business. An
        invoice is issued for your part of each order in your name, with your GSTIN and your own
        invoice numbering, once the order has shipped; keep your billing details in the seller
        workspace up to date.
      </P>
    ),
  },
  {
    id: 'conduct',
    title: 'Conduct',
    body: (
      <List>
        <li>Do not list anything unlawful, counterfeit, stolen or unsafe.</li>
        <li>Do not manipulate prices, stock, reviews or auctions.</li>
        <li>
          Do not arrange to complete outside the platform a sale that began on it, in order to
          avoid its fees.
        </li>
        <li>Use buyers&rsquo; details only to fulfil their orders and answer their requests.</li>
      </List>
    ),
  },
  {
    id: 'suspension',
    title: 'Suspension',
    body: (
      <P>
        We may suspend a seller, or a listing, that breaks these Seller Terms or the Terms &amp;
        Conditions, or that we reasonably believe is involved in fraud or unlawful activity. While
        a seller is suspended, their listings are not sold. A suspension can be lifted. Suspension
        does not cancel orders already confirmed, or obligations already incurred, including
        refunds due and amounts owed.
      </P>
    ),
  },
  {
    id: 'changes',
    title: 'Changes to These Seller Terms',
    body: (
      <P>
        We may update these Seller Terms, for example if the commission or the holding period
        changes. The current version is always the one published on this page
        {legal.sellerTermsLastUpdated ? ', and the date at the top shows when it last changed' : ''}.
      </P>
    ),
  },
  {
    id: 'contact',
    title: 'Contact / Seller Support',
    body: (
      <>
        <P>Questions about selling, fees or payouts can be sent to:</P>
        <OperatorContact />
      </>
    ),
  },
];

export function SellerTerms() {
  return (
    <LegalPageLayout
      eyebrow="Legal"
      title="Seller Terms"
      description={`The terms for selling on ${env.APP_NAME}, at retail and at wholesale.`}
      lastUpdated={legal.sellerTermsLastUpdated}
      sections={SECTIONS}
      testId="seller-terms"
    />
  );
}

export default SellerTerms;
