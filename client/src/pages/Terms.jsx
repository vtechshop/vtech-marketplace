import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import env from '@/config/env';
import { legal, hasContactDetails } from '@/config/legal';
import { OperatorContact } from '@/components/legal/OperatorContact';

/**
 * ==========================================================================
 *  TERMS & CONDITIONS
 * ==========================================================================
 *
 * A public page: anybody may read the terms before they have an account.
 *
 * EVERY STATEMENT HERE IS ABOUT SOMETHING THE APPLICATION ACTUALLY DOES. Who
 * may cancel an order and until when, how a refund is issued, what happens to
 * a listing that is edited after approval — each is the rule the server
 * enforces, described in plain words. Where the platform makes no promise
 * (a delivery time, a refund in every case) these terms make none either.
 *
 * WHAT IS NOT KNOWN IS NOT INVENTED. The operator's name, address, contact
 * details and governing law come from `config/legal.js` (VTech's published
 * details, `config/business.js`), and one that is blank is left out — never
 * filled with a placeholder.
 *
 * This is a working draft of the platform's own rules. It is not legal advice
 * and has not been reviewed by a lawyer.
 */

/** "the operator" until the business gives its name. */
const OPERATOR = legal.entityName ?? `the operator of ${env.APP_NAME}`;

const P = ({ children }) => <p className="text-[0.9375rem] leading-relaxed text-ink-soft">{children}</p>;

const List = ({ children }) => (
  <ul className="flex list-disc flex-col gap-2 pl-5 text-[0.9375rem] leading-relaxed text-ink-soft marker:text-muted">
    {children}
  </ul>
);

const Term = ({ children }) => <strong className="font-semibold text-ink">{children}</strong>;

/** The sections, in the order they are read. `id` is the anchor; it never changes once published. */
const SECTIONS = [
  {
    id: 'introduction',
    title: 'Introduction',
    body: (
      <>
        <P>
          {env.APP_NAME} is an online marketplace. Independent sellers list products on it, and
          buyers purchase them either as retail customers or, for a business, through wholesale
          quotations. These Terms &amp; Conditions (the &ldquo;Terms&rdquo;) set out the rules for
          using it.
        </P>
        <P>
          In these Terms, &ldquo;we&rdquo;, &ldquo;us&rdquo; and &ldquo;the platform&rdquo; mean{' '}
          {legal.entityName ? `${OPERATOR}, which operates ${env.APP_NAME}` : OPERATOR}. &ldquo;You&rdquo; means anybody who visits or uses {env.APP_NAME}, with or
          without an account.
        </P>
      </>
    ),
  },
  {
    id: 'acceptance',
    title: 'Acceptance of Terms',
    body: (
      <>
        <P>
          By browsing {env.APP_NAME}, creating an account, placing an order, listing a product or
          using any other part of the platform, you agree to these Terms. If you do not agree, do
          not use the platform.
        </P>
        <P>
          If you use {env.APP_NAME} on behalf of a business, you confirm that you are authorised to
          accept these Terms for that business.
        </P>
      </>
    ),
  },
  {
    id: 'eligibility',
    title: 'Eligibility',
    body: (
      <>
        <P>
          You may use {env.APP_NAME} only if you are legally able to enter into a binding contract
          under the law that applies to you. If you are below the age at which you can do so, you
          may use the platform only through a parent or guardian who accepts these Terms.
        </P>
        <P>
          Selling on the platform, and promoting it as an affiliate, each require a separate
          application that we review. Registering an account does not by itself entitle anybody to
          sell or to earn commission.
        </P>
      </>
    ),
  },
  {
    id: 'accounts',
    title: 'Account Registration & Account Security',
    body: (
      <>
        <P>
          Anybody can browse the storefront without an account. An account is needed to add to a
          cart, place an order, request a quotation, sell or take part in the affiliate programme.
        </P>
        <List>
          <li>Give accurate information when you register, and keep it up to date.</li>
          <li>
            Keep your password confidential. You are responsible for what is done through your
            account.
          </li>
          <li>
            Tell us promptly if you believe somebody else has used your account. Changing your
            password signs your other devices out.
          </li>
          <li>One person or business should not hold several accounts in order to avoid a restriction.</li>
        </List>
        <P>The platform has these kinds of account:</P>
        <List>
          <li>
            <Term>Customer</Term> — buys products at retail prices.
          </li>
          <li>
            <Term>Business buyer</Term> — buys in bulk through requests for quotation.
          </li>
          <li>
            <Term>Seller</Term> — lists and sells products, once approved.
          </li>
          <li>
            <Term>Affiliate</Term> — refers customers and may earn commission, once approved.
          </li>
          <li>
            <Term>Administrator</Term> — a member of the platform&rsquo;s own staff. Administrator
            access cannot be obtained by registering.
          </li>
        </List>
      </>
    ),
  },
  {
    id: 'customers',
    title: 'Customer Responsibilities',
    body: (
      <List>
        <li>Read a product&rsquo;s description, price, tax and delivery charge before you order.</li>
        <li>Provide a delivery address and contact number that are correct and reachable.</li>
        <li>Pay for what you order, by one of the payment methods offered at checkout.</li>
        <li>Be available to receive the delivery, or arrange for somebody to receive it.</li>
        <li>
          Write reviews only about products you have received, and keep them honest and free of
          abusive or unlawful content.
        </li>
      </List>
    ),
  },
  {
    id: 'sellers',
    title: 'Vendor/Seller Responsibilities',
    body: (
      <>
        <P>
          A seller account is opened by application. We may ask for business and verification
          documents, and we approve, ask for changes to, or decline an application at our
          discretion. A seller whose account is not approved, or is suspended, cannot list or sell.
        </P>
        <List>
          <li>
            Sell only products you are legally entitled to sell, and describe them accurately —
            including price, tax, warranty, and whether they can be returned or replaced.
          </li>
          <li>Keep the stock you show in step with the stock you hold.</li>
          <li>Process, dispatch and deliver confirmed orders, and keep their status up to date.</li>
          <li>Respond to quotation requests and to disputes raised by buyers.</li>
          <li>
            Comply with the tax, consumer-protection, product-safety and other laws that apply to
            your business and your products.
          </li>
        </List>
        <P>
          There is no commission on product sales: the platform currently charges sellers a 0%
          product-sale commission, and does not take a percentage of the price of the products they
          sell. Customers pay for products online through the platform&rsquo;s payment gateway,
          Cashfree. Using Cashfree&rsquo;s Easy Split service, each seller&rsquo;s share of a
          payment — the price of its goods after its share of any discount, plus the tax and the
          delivery charge for its part of the order — is allocated by Cashfree directly to that
          seller. If a buyer was referred by an affiliate, the affiliate&rsquo;s commission on that
          order is deducted from the seller&rsquo;s share and paid to the affiliate.
          Payment-gateway processing charges on product sales are borne by the respective seller.
          Apart from any affiliate commission, which the platform receives only to pay it to the
          affiliate, the platform does not receive, hold or pay out the money for sellers&rsquo;
          product sales. A refund on a seller&rsquo;s order is taken from that seller&rsquo;s share.
          These and the other rules for selling are set out in the{' '}
          <Link to="/seller-terms">Seller Terms</Link>, which a seller accepts when applying.
        </P>
        <P>
          Any annual platform fee for sellers is separate from the payments customers make for
          products. Where such a fee applies, it is billed to the seller separately, on the terms
          notified to the seller, and it is not part of, or deducted from, a customer&rsquo;s
          payment for products.
        </P>
        <P>
          Advertising on the platform — sponsored product campaigns and sponsored placements won
          at auction — is optional, is charged separately from product sales and from any annual
          platform fee, and is subject to our review of what is shown.
        </P>
      </>
    ),
  },
  {
    id: 'listings',
    title: 'Product Listings',
    body: (
      <>
        <P>
          Products are listed by sellers, not by the platform. A new listing is reviewed by us
          before it appears, and we may reject or suspend a listing. A change to a listing that is
          already live — including to its images — returns it for review, and it is not shown to
          buyers again until it is approved.
        </P>
        <P>
          Our review is of the listing as submitted. It is not a guarantee of a product&rsquo;s
          quality, safety, authenticity or fitness for any purpose; the seller is responsible for
          the product and for what the listing says about it.
        </P>
        <P>
          A product may be offered at retail, at wholesale, or both, with different prices and
          terms for each.
        </P>
      </>
    ),
  },
  {
    id: 'orders',
    title: 'Orders & Pricing',
    body: (
      <>
        <P>
          Prices are set by sellers and shown in Indian rupees. Tax and any delivery charge are
          shown before you place an order. A price shown as reduced is the seller&rsquo;s own
          comparison with their usual price.
        </P>
        <P>
          Placing an order is an offer to buy. For an order paid online, stock is held while you
          pay and the order is confirmed when payment is verified; if payment fails, is cancelled
          or is not completed in time, the order is not confirmed and the stock is released.
        </P>
        <P>
          An order is a contract between the buyer and the seller of each product in it. Listings
          can contain mistakes: if a product was listed at an obviously incorrect price or cannot
          be supplied, the order may be cancelled and any amount paid for it refunded.
        </P>
      </>
    ),
  },
  {
    id: 'payments',
    title: 'Payments',
    body: (
      <>
        <P>
          Online payments are processed by a third-party payment provider. We do not store your
          card, bank or UPI credentials. A payment is treated as made only when the provider
          confirms it to us.
        </P>
        <P>
          Cash on delivery is offered only when the platform has enabled it, and may be limited to
          orders below a certain value. Where it is offered, the amount is due when the goods are
          delivered.
        </P>
        <P>
          The payment methods available for an order are the ones shown at checkout for that
          order.
        </P>
      </>
    ),
  },
  {
    id: 'shipping',
    title: 'Shipping & Delivery',
    body: (
      <>
        <P>
          Sellers are responsible for dispatching and delivering the products they sell. Any
          delivery time shown or given is an estimate, not a guarantee.
        </P>
        <P>
          You can follow an order&rsquo;s progress from your account. Delivery is made to the
          address given with the order; please check it carefully, because it cannot be relied on
          to be changed after the order is confirmed.
        </P>
        <P>
          How delivery charges, delivery areas and delivery times work for retail and wholesale
          orders is set out in the <Link to="/shipping-policy">Shipping &amp; Delivery Policy</Link>.
        </P>
      </>
    ),
  },
  {
    id: 'cancellation-returns-refunds',
    title: 'Cancellation, Returns & Refunds',
    body: (
      <>
        <P>
          <Term>Cancelling a retail order.</Term> You can cancel a retail order yourself until it
          has been paid for, unless an online payment for it is still being verified. Once payment
          is confirmed, the order is with the seller and can no longer be cancelled from your
          account. The <Link to="/cancellation-policy">Cancellation Policy</Link> sets out when an
          order can be cancelled, and by whom.
        </P>
        <P>
          <Term>Cancellation by the seller.</Term> A seller may cancel a retail or wholesale order
          while it is confirmed or processing, but not once it has been packed. An order
          containing items from more than one seller cannot be cancelled by any one of those
          sellers. If the order was paid for online, a full refund is started when the seller
          cancels; if it was a cash-on-delivery order and no cash has been collected, the payment
          is closed and no refund is owed.
        </P>
        <P>
          <Term>Cancelling a wholesale order.</Term> A business buyer can cancel a wholesale order
          while it is awaiting payment, confirmed or processing. Cancellation is no longer
          available once the order has been packed. If a paid wholesale order is cancelled within
          that time, a refund of the full amount paid is started automatically.
        </P>
        <P>
          <Term>Refund requests and disputes on a wholesale order.</Term> A refund can be
          requested from the order only once a wholesale order that has been paid for is
          delivered. Between the order being packed and being shipped, no refund request is
          available to the buyer. From the time the order is shipped, the buyer may be able to
          raise a dispute on it, as described under &ldquo;B2B Purchases&rdquo;.
        </P>
        <P>
          <Term>Returns and replacements.</Term> Whether a product can be returned for a refund,
          and for how long after delivery, is set by its seller and shown on the product page.
          Some products are not returnable. How to ask for a replacement of a retail product that
          arrived damaged, defective, incorrect or incomplete is set out in the{' '}
          <Link to="/return-replacement-policy">Return &amp; Replacement Policy</Link>.
        </P>
        <P>
          <Term>Refunds.</Term> Each seller is responsible for refunds of the products it sells,
          subject to applicable law and the payment provider&rsquo;s rules. The platform sends
          refunds of online payments through the payment provider. Cancelling a paid order in a way
          that qualifies for a refund starts the refund automatically; any other refund is started
          once the seller has agreed to it, or once a dispute ends with a refund. The amount is
          sent back to the method used to pay, and is complete when the provider confirms it. When
          a refund is started, and how long it usually takes to reach you, are set out in the{' '}
          <Link to="/refund-policy">Refund Policy</Link>. For an order paid in
          cash, the refund is returned by whoever collected the cash.
        </P>
        <P>These Terms do not limit any right you have under applicable consumer law.</P>
      </>
    ),
  },
  {
    id: 'b2b',
    title: 'B2B Purchases',
    body: (
      <>
        <P>
          Wholesale buying is for businesses and requires a business-buyer account. Wholesale
          listings show the seller&rsquo;s published terms, such as a minimum order quantity,
          volume pricing and lead time.
        </P>
        <P>
          A wholesale purchase starts with a request for quotation. The seller may answer with a
          quotation, ask for clarification, or decline. A quotation can be negotiated, and it is
          valid only until the date it states. Accepting a quotation creates an order on the terms
          agreed in it.
        </P>
        <P>
          Messages exchanged about a request are between the buyer and the seller. If a wholesale
          order goes wrong, the buyer can raise a dispute; the seller can respond, and the
          platform may decide the outcome, which can include a full or partial refund.
        </P>
      </>
    ),
  },
  {
    id: 'intellectual-property',
    title: 'Intellectual Property',
    body: (
      <>
        <P>
          The {env.APP_NAME} name, the design of the platform and its software belong to {OPERATOR}{' '}
          or its licensors. You may not copy, modify or redistribute them except as the law
          allows.
        </P>
        <P>
          Sellers keep ownership of the content they upload — product names, descriptions and
          images — and give the platform permission to display it in order to operate the
          marketplace and promote their listings. A seller must have the right to use everything
          they upload. Reviews you write may be displayed on the platform.
        </P>
      </>
    ),
  },
  {
    id: 'prohibited',
    title: 'Prohibited Activities',
    body: (
      <>
        <P>You must not:</P>
        <List>
          <li>list, sell or buy anything that is unlawful, counterfeit, stolen or unsafe;</li>
          <li>give false information, or impersonate another person or business;</li>
          <li>manipulate prices, stock, reviews, auctions or referral commissions;</li>
          <li>refer yourself, or use an affiliate link to earn commission on your own purchases;</li>
          <li>
            arrange to complete outside the platform a sale that began on it, in order to avoid
            its fees;
          </li>
          <li>
            attempt to access another person&rsquo;s account or data, or interfere with the
            platform&rsquo;s security or operation;
          </li>
          <li>collect data from the platform by automated means without our permission;</li>
          <li>use the platform to send spam or abusive, defamatory or unlawful content.</li>
        </List>
      </>
    ),
  },
  {
    id: 'availability',
    title: 'Platform Availability',
    body: (
      <P>
        We aim to keep {env.APP_NAME} available, but we do not promise that it will be
        uninterrupted or free of errors. The platform, or parts of it, may be unavailable during
        maintenance or for reasons outside our control, and features may be added, changed or
        withdrawn.
      </P>
    ),
  },
  {
    id: 'suspension',
    title: 'Account Suspension / Termination',
    body: (
      <>
        <P>
          We may suspend or restrict an account, a seller, an affiliate or a listing that breaks
          these Terms, that we reasonably believe is involved in fraud or unlawful activity, or
          that puts other users or the platform at risk. A suspended account cannot sign in, and
          a suspended seller&rsquo;s listings are not sold. A suspension can be lifted.
        </P>
        <P>
          You may stop using the platform at any time. Suspending or closing an account does not
          cancel orders already confirmed, or remove obligations already incurred — including
          amounts owed, refunds due, and records we are required to keep.
        </P>
      </>
    ),
  },
  {
    id: 'liability',
    title: 'Limitation of Liability',
    body: (
      <>
        <P>
          {env.APP_NAME} is a marketplace: products are sold by independent sellers, who are
          responsible for them and for fulfilling orders. To the extent the law allows, the
          platform is provided &ldquo;as is&rdquo;, and we are not liable for a seller&rsquo;s
          products, descriptions or conduct, for a buyer&rsquo;s conduct, or for indirect or
          consequential loss arising from use of the platform.
        </P>
        <P>
          Nothing in these Terms excludes or limits liability that cannot be excluded or limited
          under applicable law.
        </P>
      </>
    ),
  },
  {
    id: 'indemnification',
    title: 'Indemnification',
    body: (
      <P>
        To the extent the law allows, you agree to compensate {OPERATOR} for losses, claims and
        reasonable costs that arise from your breach of these Terms, from your breach of any law,
        or — if you are a seller — from the products you list or sell on the platform.
      </P>
    ),
  },
  {
    id: 'changes',
    title: 'Changes to These Terms',
    body: (
      <>
        <P>
          We may update these Terms. The current version is always the one published on this page
          {legal.termsLastUpdated ? ', and the date at the top shows when it last changed' : ''}.
          Continuing to use {env.APP_NAME} after a change means you accept the updated Terms.
        </P>
        {legal.governingLaw && (
          <P>
            <Term>Governing law.</Term> {legal.governingLaw}
          </P>
        )}
      </>
    ),
  },
  {
    id: 'contact',
    title: 'Contact Information',
    body: hasContactDetails ? (
      <>
        <P>
          Questions about these Terms, a retail or wholesale order, or your account can be sent
          to:
        </P>
        <OperatorContact />
      </>
    ) : (
      <P>
        If you have an account, questions about a wholesale order can be raised with its seller
        from the order or request itself, and a problem with a wholesale order can be raised as a
        dispute there.
      </P>
    ),
  },
];

export function Terms() {
  useDocumentTitle('Terms & Conditions');

  return (
    <Container>
      <div className="mx-auto flex max-w-3xl flex-col gap-6">
        <PageHeader
          eyebrow="Legal"
          title="Terms & Conditions"
          description={`The rules for buying, selling and promoting on ${env.APP_NAME}.`}
        />

        {legal.termsLastUpdated && (
          <p className="text-sm text-muted">
            Last updated: <time className="font-semibold text-ink-soft">{legal.termsLastUpdated}</time>
          </p>
        )}

        <Card>
          <nav aria-labelledby="terms-contents" className="px-5 py-5 sm:px-6">
            <h2 id="terms-contents" className="text-sm font-semibold uppercase tracking-[0.08em] text-muted">
              On this page
            </h2>
            <ol className="mt-3 grid list-decimal gap-x-8 gap-y-1.5 pl-5 text-sm marker:text-muted sm:grid-cols-2">
              {SECTIONS.map((section) => (
                <li key={section.id} className="min-w-0 pl-1">
                  <a href={`#${section.id}`} className="break-words font-medium">
                    {section.title}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        </Card>

        <Card>
          <article className="flex flex-col divide-y divide-border-subtle">
            {SECTIONS.map((section, index) => (
              <section
                key={section.id}
                id={section.id}
                aria-labelledby={`${section.id}-heading`}
                // Clears the sticky header when reached from the contents list.
                className="flex scroll-mt-32 flex-col gap-3 px-5 py-6 sm:px-6"
              >
                <h2
                  id={`${section.id}-heading`}
                  className="text-lg font-semibold leading-snug tracking-tight text-ink sm:text-xl"
                >
                  <span className="mr-2 tabular-nums text-muted">{index + 1}.</span>
                  {section.title}
                </h2>
                {section.body}
              </section>
            ))}
          </article>
        </Card>

        <p className="text-sm text-muted">
          <Link to="/">Back to the storefront</Link>
        </p>
      </div>
    </Container>
  );
}

export default Terms;
