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
 *   product payments            Cashfree Easy Split (services/easySplit/
 *                               splitPlan.js): the vendor's share is goods −
 *                               discount + tax + delivery − affiliate, sent to
 *                               the vendor's Cashfree vendor account; gateway
 *                               charges are vendor-borne (Cashfree account
 *                               configuration); refunds reverse the vendor's
 *                               share (refund_splits)
 *   affiliate commission        commission.service: locked when the payment
 *                               opens, deducted from the vendor's share (the
 *                               platform's part of the split), paid to the
 *                               affiliate, reversed in proportion on a refund
 *   replacement requests        replacement.service: retail only, until the
 *                               end of day D+7 IST
 *   cash on delivery            the seller keeps collected cash; an affiliate
 *                               commission, if any, is recorded as owed
 *
 * These terms describe the Cashfree Easy Split model only (owner's decision,
 * 31 December 2026). The seller-ledger hold and payout code
 * (domain/sellerEarningsRelease, payouts) still exists for the Razorpay lane;
 * it is deliberately not described here.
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
          Respond to quotation requests, messages and disputes from buyers. A buyer can withdraw a
          dispute on a wholesale order once it has been settled with you; otherwise the platform,
          as the operator of the dispute process, records how it ends, and the outcome can include
          a full or partial refund to the buyer. You are responsible for any refund that results.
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
          your order is borne by you: it is taken from your share of the payment for that order,
          through the payment gateway.
        </P>
        <P>
          You remain responsible, subject to applicable law, for fulfilling your orders and for the
          shipping, returns, refunds, replacements and support of the products you sell.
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
          in that order is deducted from your share of the payment for that order. It is paid to the
          affiliate, not kept by the platform. It is set when the buyer pays and does not change
          afterwards; if the order is later refunded, the deduction is reduced in proportion to the
          refund.
        </P>
        <P>
          The payment gateway&rsquo;s processing charges on the payments for your sales are borne by
          you, according to the payment gateway&rsquo;s configuration.
        </P>
        <P>
          The annual platform fee, described in the next section, and advertising — sponsored
          product campaigns and sponsored placements, which are optional and charged separately —
          are separate from the payments buyers make for your products, and separate from each
          other. Neither is deducted from your share of an order, and neither is a product
          commission.
        </P>
      </>
    ),
  },
  {
    id: 'platform-fee',
    title: 'Annual Platform Fee',
    body: (
      <>
        <P>
          Selling on the platform is subject to an annual platform fee of{' '}
          <Term>{SELLER_TERMS.annualFee}</Term>, paid by you to the platform. It is separate from
          your product sales: it is not a commission and it is not deducted from the payments for
          your sales. When the fee applies to you, the seller workspace shows the amount and the
          date it is due.
        </P>
        <P>
          Each payment covers <Term>{SELLER_TERMS.annualFeePeriodMonths} months</Term>. You can
          renew from <Term>{SELLER_TERMS.annualFeeRenewalWindowDays} days</Term> before your
          current period ends; if you renew early, the new period starts when the current one ends,
          so no paid time is lost. We send reminders before the due date.
        </P>
        <P>
          If the fee is not paid by the due date, you can keep selling for a further{' '}
          <Term>{SELLER_TERMS.annualFeeGraceDays} days</Term>. After that, new selling is paused
          until the fee is paid: you cannot add or change listings, stock, your store or
          advertising, or respond to new requests for quotation, and buyers cannot place new orders
          with you or pay for orders not yet paid. Paying the fee restores selling straight away.
        </P>
        <P>
          A pause for an unpaid fee is not a suspension. Orders already paid for are not affected:
          you can still fulfil and ship them, handle cancellations, refunds, replacements and
          disputes, and receive the payments for them.
        </P>
        <P>
          The fee is paid online through the platform&rsquo;s payment gateway. A fee payment is
          refunded only if we decide to refund it, or where the same period was paid twice, unless
          applicable law requires otherwise. Advertising already paid for is not refunded because
          selling is paused.
        </P>
      </>
    ),
  },
  {
    id: 'payments',
    title: 'Payments for Your Sales',
    body: (
      <>
        <P>
          Buyers pay for products online through the platform&rsquo;s payment gateway, Cashfree.
          Using Cashfree&rsquo;s Easy Split service, the payment for an order is divided at the
          payment gateway, and your share is allocated by Cashfree directly to you, to the bank
          account you have registered with it for receiving these payments, and settled according
          to Cashfree&rsquo;s settlement terms. Apart from any affiliate commission, which the
          platform receives only to pay it to the affiliate, the platform does not receive, hold or
          pay out the money for your product sales.
        </P>
        <P>
          Your share of an order is the price of your goods in it, after your share of any discount
          applied to the order, plus the tax and the delivery charge for your part of the order,
          less any affiliate commission on it.
        </P>
        <P>
          Your share includes the tax collected on your sales; you are responsible for that tax, as
          set out under Tax and Invoices. If an order is cancelled or refunded, the refund to the
          buyer is taken from your share of the payment for it.
        </P>
        <P>
          <Term>Cash on delivery.</Term> When you collect the cash for a cash-on-delivery order,
          you keep it. If an affiliate commission applies to that order, it is recorded as an amount
          you owe.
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
        We may update these Seller Terms, for example if the commission or the way payments for
        sales are made changes. The current version is always the one published on this page
        {legal.sellerTermsLastUpdated ? ', and the date at the top shows when it last changed' : ''}.
      </P>
    ),
  },
  {
    id: 'contact',
    title: 'Contact / Seller Support',
    body: (
      <>
        <P>Questions about selling, fees or payments can be sent to:</P>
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
