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
 *  PRIVACY POLICY
 * ==========================================================================
 *
 * A public page: anybody may read it before they have an account.
 *
 * EVERY STATEMENT HERE DESCRIBES WHAT THE APPLICATION ACTUALLY DOES, and was
 * written against the code that does it: the models say what is stored, the
 * provider adapters say what leaves the platform, `utils/token.js` says what
 * the one cookie is. If the code changes, this page has to change with it —
 * a field added to a model is a line owed here.
 *
 * WHAT IS NOT IN THE CODE IS NOT CLAIMED. There is no analytics and no
 * advertising tracker, so the page says so. There is no self-service account
 * deletion and no retention schedule, so the page promises neither. Which
 * providers are switched on is a deployment setting, so they are named as the
 * ones the platform is built to use, not as ones certainly in use.
 *
 * The operator's name and contact details come from `config/legal.js` (VTech's
 * published details, `config/business.js`); one that is blank is left out —
 * never filled with a placeholder.
 *
 * ACCOUNT DELETION is by request, as the owner decided on 5 December 2026:
 * name, phone, addresses and sign-in details are removed or anonymised, and
 * order, invoice and payment records are kept as tax and legal retention
 * requires. There is still no self-service deletion, so the page says so. No
 * statute, certification or jurisdiction is named, because none is established.
 *
 * THE MARKETPLACE AND PAYMENT MODEL (owner's decision, 30 December 2026) is
 * stated in "How the Marketplace and Payments Work": no product-sale
 * commission, vendor revenue from the annual platform fee, product payments
 * through the payment provider (Cashfree Easy Split allocates them to
 * vendors), refunds borne by the vendor. It is stated in the provider-neutral
 * words the owner chose; it does not promise a checkout feature the code has
 * not switched on.
 *
 * This is a working draft. It is not legal advice and has not been reviewed by
 * a lawyer.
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
          This Privacy Policy explains what personal information {env.APP_NAME} handles, why, and
          who it is shared with. It applies to everybody who uses the platform: visitors,
          customers, business buyers, sellers and affiliates.
        </P>
        <P>
          In this policy, &ldquo;we&rdquo;, &ldquo;us&rdquo; and &ldquo;the platform&rdquo; mean{' '}
          {legal.entityName ? `${OPERATOR}, which operates ${env.APP_NAME}` : OPERATOR}. &ldquo;You&rdquo; means anybody who visits or uses {env.APP_NAME}, with or
          without an account. &ldquo;Vendor&rdquo; and &ldquo;seller&rdquo; mean the independent
          businesses that sell their products on {env.APP_NAME}.
        </P>
      </>
    ),
  },
  {
    id: 'marketplace-model',
    title: 'How the Marketplace and Payments Work',
    body: (
      <>
        <P>
          {env.APP_NAME} is a marketplace. {OPERATOR} operates the platform and provides the
          marketplace technology and related services. Vendors sell their own products to
          customers independently, and each vendor is responsible for the quality and
          availability of their products, for fulfilling, shipping and delivering their orders
          — through their own delivery partner or a supported shipping provider — and for
          returns, replacements and product-related customer support.
        </P>
        <List>
          <li>
            {OPERATOR} does not charge a product-sale commission to vendors, and does not take a
            percentage of product sales.
          </li>
          <li>
            {OPERATOR}&rsquo;s revenue from vendors is based on the applicable annual platform fee.
            That fee is billed to vendors separately and is not part of a customer&rsquo;s payment
            for products. Optional advertising that a vendor chooses to buy is also charged to the
            vendor separately.
          </li>
          <li>
            Product payments are processed through the applicable payment provider. For
            marketplace orders involving multiple vendors, the payment provider may allocate the
            relevant amounts to the respective vendors, according to the marketplace&rsquo;s payment
            configuration.
          </li>
          <li>
            The money a customer pays for a vendor&rsquo;s products is that vendor&rsquo;s sale
            proceeds, not {OPERATOR}&rsquo;s revenue. Payment-gateway charges on product sales are
            intended to be borne by the respective vendor, according to the payment
            provider&rsquo;s configuration.
          </li>
          <li>
            Product refunds are handled and financially borne by the relevant vendor, subject to
            applicable law and the payment provider&rsquo;s settlement/refund rules. A refund on a
            vendor&rsquo;s product is recovered from, or adjusted against, that vendor through the
            payment provider or the platform&rsquo;s settlement process. How refunds are requested
            and decided is set out in the <Link to="/refund-policy">Refund Policy</Link>.
          </li>
        </List>
        <P>
          To the maximum extent permitted by applicable law, {OPERATOR} acts as a
          marketplace/platform and does not assume the vendor&rsquo;s contractual responsibility
          for the sale, quality, fulfilment, delivery, return or refund of vendor products.
          Nothing in this Privacy Policy removes any rights or protections that you have under
          applicable law and that cannot legally be excluded.
        </P>
        <P>
          This section explains the setting in which your information is used. The terms of
          buying and selling are in the <Link to="/terms">Terms &amp; Conditions</Link> and the{' '}
          <Link to="/seller-terms">Seller Terms</Link>.
        </P>
      </>
    ),
  },
  {
    id: 'information-we-collect',
    title: 'Information We Collect',
    body: (
      <>
        <P>The information the platform handles falls into three groups:</P>
        <List>
          <li>
            <Term>Information you give us</Term> — when you register, add an address, place an
            order, request a quotation, apply to sell or to become an affiliate, write a review or
            send a message.
          </li>
          <li>
            <Term>Information created as you use the platform</Term> — your cart, saved items,
            orders, payments and notifications, and a record of your sign-in sessions.
          </li>
          <li>
            <Term>Information from our service providers</Term> — for example, confirmation from
            the payment provider that a payment succeeded, failed or was refunded, or a shipping
            provider&rsquo;s tracking updates for a shipment.
          </li>
        </List>
        <P>
          The sections that follow describe each kind of information separately: your personal
          and account information, order and transaction information, payment information,
          shipping and delivery information, vendor and business information, support and
          communication information, and cookies and analytics.
        </P>
        <P>
          You can browse the storefront without an account. We do not build a profile of visitors
          who are not signed in.
        </P>
      </>
    ),
  },
  {
    id: 'information-you-provide',
    title: 'Information You Provide',
    body: (
      <>
        <List>
          <li>
            <Term>Account details</Term> — your first and last name, email address, a password,
            and a phone number if you choose to give one.
          </li>
          <li>
            <Term>Addresses</Term> — the recipient&rsquo;s name and phone number, the address
            itself (including city, state, country and PIN code), and any label or landmark you
            add.
          </li>
          <li>
            <Term>Reviews</Term> — the rating and text you write. A review is shown publicly with
            your first name and the initial of your last name.
          </li>
          <li>
            <Term>Requests, messages and disputes</Term> — what you write in a request for
            quotation, in messages with a seller or buyer, and in a dispute, together with any
            files you attach.
          </li>
          <li>
            <Term>Seller and affiliate applications</Term> — described under &ldquo;Vendor and
            Affiliate Information&rdquo; below.
          </li>
        </List>
        <P>
          Your password is stored only as a one-way hash. We cannot read it, and nobody at the
          platform can tell you what it is.
        </P>
      </>
    ),
  },
  {
    id: 'information-from-use',
    title: 'Information Collected Through Use of the Platform',
    body: (
      <>
        <List>
          <li>
            <Term>Your activity on your account</Term> — the contents of your cart, the products
            you save, the orders you place and the notifications sent to you.
          </li>
          <li>
            <Term>Sign-in sessions</Term> — each time you register, sign in or your session is
            renewed, we record the IP address and the browser description (user agent) the request
            came from, with the time. We also record when you last signed in.
          </li>
          <li>
            <Term>Password reset requests</Term> — the IP address and browser description of the
            request are recorded with it.
          </li>
          <li>
            <Term>Audit records</Term> — significant actions on the platform, such as changes to
            an account, a seller, an order or a payout, are logged with who took the action and
            when. These records can include the IP address and browser description of the request.
          </li>
        </List>
        <P>
          Your IP address is also used, at the moment of a request, to limit how many requests can
          be made in a short time. This protects the platform from abuse.
        </P>
        <P>
          The platform does not use analytics or behavioural-tracking tools, does not collect your
          precise location, and does not record which sponsored listings you were shown or
          clicked against your identity.
        </P>
      </>
    ),
  },
  {
    id: 'how-we-use-information',
    title: 'How We Use Information',
    body: (
      <>
        <P>We use the information described above to:</P>
        <List>
          <li>create and secure your account, and keep you signed in;</li>
          <li>run checkout, and have your payment processed by the payment provider;</li>
          <li>
            pass your order to the vendor who fulfils it, and coordinate its delivery and any
            cancellation, return, replacement or refund;
          </li>
          <li>run wholesale requests, quotations, negotiations and disputes;</li>
          <li>review and approve sellers, affiliates and product listings;</li>
          <li>record what sellers and affiliates have earned, and pay or settle it to them;</li>
          <li>send you notifications about your account and your orders, and answer your support requests;</li>
          <li>
            prevent fraud and misuse, investigate problems, and keep a record of significant
            actions;
          </li>
          <li>meet legal, tax and accounting obligations that apply to the platform.</li>
        </List>
        <P>
          We do not sell your personal information, and the platform does not use it to show you
          advertising based on your behaviour.
        </P>
      </>
    ),
  },
  {
    id: 'orders-payments',
    title: 'Order and Transaction Information',
    body: (
      <>
        <P>
          An order records what you bought and from which vendor, the prices, tax and delivery
          charge, and a copy of the delivery and billing addresses as they were when you placed
          it. That copy stays with the order even if you later change or remove the address in
          your account.
        </P>
        <P>
          The order also keeps its history: its status, any cancellation, return, replacement or
          refund, and the invoice issued for each vendor&rsquo;s part of it.
        </P>
      </>
    ),
  },
  {
    id: 'payment-information',
    title: 'Payment Information',
    body: (
      <>
        <P>
          Payment processing is performed by third-party payment providers, and is subject to
          their own terms and privacy policies. You give your card, bank or UPI details to the
          payment provider, not to us, and the platform does not store them.
        </P>
        <P>
          To set up a payment, we send the provider the amount to collect, the order&rsquo;s
          reference and the contact details it needs for the payment — your name, email address
          and phone number. Where the payment is allocated to vendors, the provider is also told
          how much of it belongs to each vendor. We keep the payment method you chose (for example
          card or UPI), the provider&rsquo;s references for the payment, its amount and status,
          how it was allocated, and the details of any refund.
        </P>
        <P>
          For an order paid in cash on delivery, the platform records when the cash was collected,
          and by whom.
        </P>
      </>
    ),
  },
  {
    id: 'shipping-delivery',
    title: 'Shipping and Delivery Information',
    body: (
      <>
        <P>
          Vendors make their own delivery arrangements. To deliver an order, the vendor
          fulfilling it receives the recipient&rsquo;s name, phone number and delivery address.
        </P>
        <P>
          If the vendor books the delivery through a shipping provider supported by the platform,
          that provider receives what it needs to deliver the parcel: the recipient&rsquo;s name,
          phone number and delivery address, the items and their value, the parcel&rsquo;s size
          and weight, and whether the order is prepaid or cash on delivery. If the vendor uses
          their own delivery partner, the vendor passes on the delivery details under their own
          responsibility.
        </P>
        <P>
          The platform keeps each shipment&rsquo;s courier, tracking reference and delivery status
          so that you and the vendor can follow it.
        </P>
      </>
    ),
  },
  {
    id: 'b2b-marketplace',
    title: 'B2B and Marketplace Information',
    body: (
      <>
        <P>
          {env.APP_NAME} is a marketplace, so some of your information is necessarily seen by the
          other party to a transaction:
        </P>
        <List>
          <li>
            A seller sees the orders placed for their products, including the recipient&rsquo;s
            name, phone number and delivery address, so that the order can be delivered.
          </li>
          <li>
            A request for quotation — the products, quantities, target prices, requirements,
            delivery details and notes you enter — is sent to the seller you address it to.
          </li>
          <li>
            Quotations, counter-offers, clarification questions and messages are visible to the
            buyer and the seller in that conversation.
          </li>
          <li>
            A dispute, with the description, responses and evidence added to it, is visible to
            the buyer, the seller and the platform&rsquo;s administrators who decide it.
          </li>
        </List>
        <P>
          Sellers receive this information to fulfil orders and answer requests. What a seller
          then does with it is the seller&rsquo;s own responsibility.
        </P>
      </>
    ),
  },
  {
    id: 'vendor-affiliate',
    title: 'Vendor and Affiliate Information',
    body: (
      <>
        <P>
          <Term>Sellers.</Term> A seller application and profile hold the business name and type,
          a description of the business, a contact person, a business email and phone number, the
          business address, a GST number, a PAN, a business registration number where given, and
          the documents uploaded for verification. The business name and the public parts of the
          profile are shown to buyers. Verification documents, PAN and registration numbers are
          seen only by the seller and by administrators.
        </P>
        <P>
          <Term>Affiliates.</Term> An affiliate profile holds a display name, a website if given,
          a description of how the affiliate promotes the platform, and a referral code.
        </P>
        <P>
          <Term>Payout and settlement details.</Term> To be paid, a seller or affiliate gives a
          bank account. For a seller to receive customer payments allocated by the payment
          provider, the seller is registered with that provider: it receives the seller&rsquo;s
          bank account, business name, PAN, GST number where given, business email and phone
          number. The full account number is passed to the provider and is not stored by the
          platform. We keep the account holder&rsquo;s name, the bank&rsquo;s name, the last four
          digits of the account number, the IFSC code, the provider&rsquo;s reference for the
          account, and a one-way fingerprint of the number that lets us detect the same account
          being registered twice.
        </P>
        <P>
          <Term>Delivery accounts.</Term> If a seller connects their own account with a supported
          shipping provider, the sign-in details for that account are stored encrypted and are
          never shown back, even to the seller.
        </P>
        <P>
          <Term>Referrals.</Term> When somebody follows an affiliate&rsquo;s link, the platform
          counts the visit without recording who the visitor is. If that person then signs in or
          registers, a referral is recorded linking their account to the affiliate, with the page
          they arrived on. The affiliate is told that a referral was made and whether it led to an
          order; the affiliate is not told who the customer is.
        </P>
        <P>
          Vendor and business information is shared with payment providers, shipping providers
          and other service providers only where that is needed to provide the marketplace&rsquo;s
          services or to comply with the law.
        </P>
      </>
    ),
  },
  {
    id: 'media-documents',
    title: 'Product Media and Uploaded Documents',
    body: (
      <>
        <P>Files uploaded to the platform are held with a media-storage provider.</P>
        <List>
          <li>
            <Term>Product images</Term> are public. They are shown on the storefront to anybody.
          </li>
          <li>
            <Term>Seller verification documents</Term>, <Term>attachments to messages</Term> and{' '}
            <Term>dispute evidence</Term> are private. They have no public address; each is
            opened through a short-lived link that is issued only after the platform has checked
            that the person asking is allowed to see it.
          </li>
        </List>
        <P>
          Please do not upload a document that contains more personal information than is needed
          for its purpose.
        </P>
      </>
    ),
  },
  {
    id: 'communications',
    title: 'Support, Communications and Notifications',
    body: (
      <>
        <P>
          When you contact support — by email, phone or WhatsApp, or through a message or dispute
          on the platform — we use what you send us, and your contact details, to answer you and
          to keep a record of the request.
        </P>
        <P>
          The platform sends notifications about things that concern you — for example an order,
          a quotation, a dispute, a seller application or a payout. They appear in your account,
          and may also be sent to your email address through an email-delivery provider. A
          password reset link is sent by email when you ask for one.
        </P>
        <P>
          We keep a record of each notification and of whether it was delivered. You can choose
          which kinds of notification you receive, and whether they are emailed to you, in your
          notification settings.
        </P>
        <P>
          The platform can also send push notifications to a mobile device that has been
          registered for them. A push shows only a short, general message — never an order
          number, an amount, a name or the details of a notification — because it can appear
          on a locked screen. The details are in the app once you are signed in. Signing out
          on a device stops its push notifications. This website does not register your
          browser for push notifications.
        </P>
      </>
    ),
  },
  {
    id: 'cookies',
    title: 'Cookies and Similar Technologies',
    body: (
      <>
        <P>The platform uses the browser&rsquo;s storage only to make the service work:</P>
        <List>
          <li>
            <Term>One sign-in cookie.</Term> When you sign in, a single cookie is set that keeps
            you signed in. It cannot be read by scripts on the page, is sent only to the
            platform&rsquo;s sign-in service, and is removed when you sign out or when it expires.
          </li>
          <li>
            <Term>A referral code, for the length of your visit.</Term> If you arrive through an
            affiliate&rsquo;s link, the referral code is kept in your browser&rsquo;s session
            storage until you sign in, and is cleared when you close the tab.
          </li>
        </List>
        <P>
          The platform sets no advertising cookies and no analytics cookies, and loads no
          third-party tracking scripts. When you are sent to the payment provider to pay, that
          provider&rsquo;s own pages may set their own cookies, under that provider&rsquo;s
          policy.
        </P>
        <P>
          If you block cookies, you can still browse the storefront, but you will not stay signed
          in.
        </P>
      </>
    ),
  },
  {
    id: 'sharing',
    title: 'Sharing of Information',
    body: (
      <>
        <P>Your information is shared only in these ways:</P>
        <List>
          <li>
            <Term>With the other party to a transaction</Term> — as described under &ldquo;B2B
            and Marketplace Information&rdquo; above.
          </li>
          <li>
            <Term>With the platform&rsquo;s administrators</Term> — members of the
            platform&rsquo;s staff with administrator access can see accounts, seller and
            affiliate applications, orders, payments, payouts, disputes and audit records, in
            order to run the marketplace.
          </li>
          <li>
            <Term>With service providers</Term> — such as payment providers, shipping providers
            and the others described in the next section, and only what each needs to do its job.
          </li>
          <li>
            <Term>Publicly</Term> — product listings, a seller&rsquo;s public profile, and reviews
            with the reviewer&rsquo;s first name and last initial.
          </li>
          <li>
            <Term>Where the law requires it</Term> — if we are legally required to disclose
            information, or need to do so to protect the platform or its users from fraud or
            harm.
          </li>
        </List>
      </>
    ),
  },
  {
    id: 'service-providers',
    title: 'Service Providers / Third Parties',
    body: (
      <>
        <P>
          The platform relies on other companies to provide parts of the service. Depending on
          how the platform is configured, these are:
        </P>
        <List>
          <li>
            <Term>Payment providers (Cashfree, Razorpay)</Term> — receive the amount, the
            order&rsquo;s reference and the payer&rsquo;s contact details, and collect your payment
            details directly from you. Where Cashfree allocates a payment to vendors (its
            &ldquo;Easy Split&rdquo; service), it also receives each vendor&rsquo;s share and the
            vendor registration details described under &ldquo;Vendor and Affiliate
            Information&rdquo;.
          </li>
          <li>
            <Term>A payout provider (RazorpayX)</Term> — receives a seller&rsquo;s or
            affiliate&rsquo;s account holder name, bank account number and IFSC code in order to
            pay them.
          </li>
          <li>
            <Term>A shipping provider (Shiprocket)</Term> — when a vendor books a delivery through
            it, receives the delivery details described under &ldquo;Shipping and Delivery
            Information&rdquo;, and the vendor&rsquo;s pickup location and contact email.
          </li>
          <li>
            <Term>An email-delivery provider (Resend)</Term> — receives your email address and the
            content of the email being sent to you.
          </li>
          <li>
            <Term>A media-storage provider (Cloudinary)</Term> — holds uploaded product images,
            documents and attachments.
          </li>
          <li>
            <Term>A push-notification service (Expo)</Term> — receives a registered
            device&rsquo;s push token and a short, general message with no personal or order
            details.
          </li>
          <li>
            <Term>An AI assistant provider (Google Gemini)</Term> — when you ask &ldquo;Ask AI&rdquo;
            a question about shopping, it receives what you type, with the earlier messages of the
            same chat, and, to answer it, products from the catalogue, the platform&rsquo;s
            published policies and — when you ask about your orders — your own orders&rsquo;
            numbers, items, amounts, status and dates. Greetings, and questions the platform can
            tell are not about shopping, are answered by the platform itself and are not sent to
            it. It does not receive your address, phone number or payment details. The platform
            does not save your chat; it keeps only how many questions you asked each day, for the
            daily limit.
          </li>
          <li>
            <Term>Hosting and database providers</Term> — on whose infrastructure the platform and
            its data are held.
          </li>
        </List>
        <P>
          Each of these providers handles information under its own terms and privacy policy.
          Some may process information outside India.
        </P>
      </>
    ),
  },
  {
    id: 'security',
    title: 'Data Security',
    body: (
      <>
        <P>The platform protects information in these ways:</P>
        <List>
          <li>passwords are stored only as a one-way hash, never in readable form;</li>
          <li>
            the sign-in cookie cannot be read by page scripts, and on the live service is sent
            only over an encrypted (HTTPS) connection;
          </li>
          <li>
            sign-in sessions and password reset links are stored as hashes, expire, and can be
            revoked — changing your password signs your other devices out;
          </li>
          <li>card, bank and UPI details are handled by the payment provider, not stored by the platform;</li>
          <li>bank account numbers are not stored by the platform;</li>
          <li>private documents are reachable only through short-lived, permission-checked links;</li>
          <li>
            access is limited by role, so that a customer, a seller and an administrator each see
            only what their role allows;
          </li>
          <li>repeated sign-in and password reset attempts are rate-limited.</li>
        </List>
        <P>
          No system can be guaranteed to be completely secure. Please choose a strong password,
          keep it to yourself, and tell us promptly if you think somebody else has used your
          account.
        </P>
      </>
    ),
  },
  {
    id: 'retention',
    title: 'Data Retention',
    body: (
      <>
        <P>
          Sign-in sessions and password reset links are removed automatically once they expire.
        </P>
        <P>
          Other information — your account, addresses, orders, payments, shipments, requests,
          quotations, messages, disputes, reviews, notifications and audit records — is kept for
          as long as your account exists and for as long afterwards as is needed to run the
          marketplace, resolve disputes, and meet legal, tax and accounting obligations. The
          platform does not currently delete these records automatically on a fixed schedule.
        </P>
        <P>
          An address you remove is hidden from your account. The copy of an address held with an
          order you have already placed stays with that order.
        </P>
      </>
    ),
  },
  {
    id: 'your-rights',
    title: 'Your Rights and Choices',
    body: (
      <>
        <P>From your account you can, at any time:</P>
        <List>
          <li>see and correct your name and phone number;</li>
          <li>add, change and remove addresses;</li>
          <li>change your password, which also signs your other devices out;</li>
          <li>choose which notifications you receive and whether they are emailed to you;</li>
          <li>empty your cart and remove saved items.</li>
        </List>
        <P>
          Under applicable law, including Indian law on information technology and the
          protection of personal data, you may also have rights over your personal information —
          such as to ask for a summary or a copy of it, to have it corrected, completed or
          deleted, to withdraw a consent you have given, or to raise a complaint about how it is
          handled. You can exercise these rights by contacting us, and we will respond as that law
          requires. How to ask for your account to be deleted is set out on the{' '}
          <Link to="/account-deletion">Delete your account</Link> page.
        </P>
      </>
    ),
  },
  {
    id: 'deletion',
    title: 'Account Deletion / Data Deletion',
    body: (
      <>
        <P>
          The platform does not currently offer a way to delete your account yourself. You can
          ask for it to be deleted by contacting us from the email address registered on your
          account, or using the details in the last section of this policy. The steps are on the{' '}
          <Link to="/account-deletion">Delete your account</Link> page.
        </P>
        <P>
          When we act on a deletion request, we remove or anonymise your name, phone number,
          saved addresses and sign-in details, and the account can no longer be used to sign in.
        </P>
        <P>
          Records of orders, invoices, payments, refunds, payouts and disputes are kept, as
          applicable tax and other legal retention requirements require, and where they are
          needed to complete a transaction, resolve a dispute or prevent fraud. A copy of a
          delivery address held with an order stays with that order. Information that other
          people have already received, such as a message you sent to a seller, remains with
          them.
        </P>
      </>
    ),
  },
  {
    id: 'children',
    title: "Children's Privacy",
    body: (
      <P>
        {env.APP_NAME} is a marketplace for adults who are legally able to enter into a contract
        under Indian law. It is not directed at anybody under 18, and we do not knowingly collect
        personal information from them. The platform does not ask for a date of birth and so
        cannot verify age. If you believe a person under 18 has given us personal information,
        please contact us so that it can be removed.
      </P>
    ),
  },
  {
    id: 'changes',
    title: 'Changes to This Privacy Policy',
    body: (
      <P>
        We may update this Privacy Policy, for example when the platform changes what information
        it handles. The current version is always the one published on this page
        {legal.privacyLastUpdated ? ', and the date at the top shows when it last changed' : ''}.
      </P>
    ),
  },
  {
    id: 'contact',
    title: 'Contact / Privacy Requests',
    body: hasContactDetails ? (
      <>
        <P>
          Questions about this policy, and requests about your personal information, can be sent
          to:
        </P>
        <OperatorContact />
      </>
    ) : (
      <P>
        Contact details for privacy requests will be published here. Until they are, the choices
        listed under &ldquo;Your Rights and Choices&rdquo; are available from your account.
      </P>
    ),
  },
];

export function Privacy() {
  useDocumentTitle('Privacy Policy');

  return (
    <Container>
      <div className="mx-auto flex max-w-3xl flex-col gap-6">
        <PageHeader
          eyebrow="Legal"
          title="Privacy Policy"
          description={`What personal information ${env.APP_NAME} handles, and why.`}
        />

        {legal.privacyLastUpdated && (
          <p className="text-sm text-muted">
            Last updated: <time className="font-semibold text-ink-soft">{legal.privacyLastUpdated}</time>
          </p>
        )}

        <Card>
          <nav aria-labelledby="privacy-contents" className="px-5 py-5 sm:px-6">
            <h2 id="privacy-contents" className="text-sm font-semibold uppercase tracking-[0.08em] text-muted">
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

export default Privacy;
