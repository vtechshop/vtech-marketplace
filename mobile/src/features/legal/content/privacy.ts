import { APP_NAME, OPERATOR, OPERATOR_PHRASE, hasContactDetails, legal } from '../config';
import type { LegalSection } from '../types';

/**
 * The text of `client/src/pages/Privacy.jsx`, section for section and word for word.
 *
 * GENERATED FROM THE WEB PAGE, NOT RETYPED. The wording is the website's; a
 * change to it is made there first and carried here unchanged, so the two can
 * never say different things about the same rule. Nothing below is paraphrased
 * or shortened. `id` is the web page's anchor for the same section.
 */

export const PRIVACY_SECTIONS: LegalSection[] = [
  {
    id: 'introduction',
    title: "Introduction",
    blocks: [
    { p: [`This Privacy Policy explains what personal information ${APP_NAME} handles, why, and who it is shared with. It applies to everybody who uses the platform: visitors, customers, business buyers, sellers and affiliates.`] },
    { p: [`In this policy, “we”, “us” and “the platform” mean ${OPERATOR_PHRASE}. “You” means anybody who visits or uses ${APP_NAME}, with or without an account. “Vendor” and “seller” mean the independent businesses that sell their products on ${APP_NAME}.`] },
    ],
  },
  {
    id: 'marketplace-model',
    title: "How the Marketplace and Payments Work",
    blocks: [
    { p: [`${APP_NAME} is a marketplace. ${OPERATOR} operates the platform and provides the marketplace technology and related services. Vendors sell their own products to customers independently, and each vendor is responsible for the quality and availability of their products, for fulfilling, shipping and delivering their orders — through their own delivery partner or a supported shipping provider — and for returns, replacements and product-related customer support.`] },
    { list: [
      [`${OPERATOR} does not charge a product-sale commission to vendors, and does not take a percentage of product sales.`],
      [`${OPERATOR}’s revenue from vendors is based on the applicable annual platform fee. That fee is billed to vendors separately and is not part of a customer’s payment for products. Optional advertising that a vendor chooses to buy is also charged to the vendor separately.`],
      [`Product payments are processed through the applicable payment provider. For marketplace orders involving multiple vendors, the payment provider may allocate the relevant amounts to the respective vendors, according to the marketplace’s payment configuration.`],
      [`The money a customer pays for a vendor’s products is that vendor’s sale proceeds, not ${OPERATOR}’s revenue. Payment-gateway charges on product sales are intended to be borne by the respective vendor, according to the payment provider’s configuration.`],
      [`Product refunds are handled and financially borne by the relevant vendor, subject to applicable law and the payment provider’s settlement/refund rules. A refund on a vendor’s product is recovered from, or adjusted against, that vendor through the payment provider or the platform’s settlement process. How refunds are requested and decided is set out in the `, { link: `Refund Policy`, to: '/refund-policy' }, `.`],
    ] },
    { p: [`To the maximum extent permitted by applicable law, ${OPERATOR} acts as a marketplace/platform and does not assume the vendor’s contractual responsibility for the sale, quality, fulfilment, delivery, return or refund of vendor products. Nothing in this Privacy Policy removes any rights or protections that you have under applicable law and that cannot legally be excluded.`] },
    { p: [`This section explains the setting in which your information is used. The terms of buying and selling are in the `, { link: `Terms & Conditions`, to: '/terms' }, ` and the `, { link: `Seller Terms`, to: '/seller-terms' }, `.`] },
    ],
  },
  {
    id: 'information-we-collect',
    title: "Information We Collect",
    blocks: [
    { p: [`The information the platform handles falls into three groups:`] },
    { list: [
      [{ b: `Information you give us` }, ` — when you register, add an address, place an order, request a quotation, apply to sell or to become an affiliate, write a review or send a message.`],
      [{ b: `Information created as you use the platform` }, ` — your cart, saved items, orders, payments and notifications, and a record of your sign-in sessions.`],
      [{ b: `Information from our service providers` }, ` — for example, confirmation from the payment provider that a payment succeeded, failed or was refunded, or a shipping provider’s tracking updates for a shipment.`],
    ] },
    { p: [`The sections that follow describe each kind of information separately: your personal and account information, order and transaction information, payment information, shipping and delivery information, vendor and business information, support and communication information, and cookies and analytics.`] },
    { p: [`You can browse the storefront without an account. We do not build a profile of visitors who are not signed in.`] },
    ],
  },
  {
    id: 'information-you-provide',
    title: "Information You Provide",
    blocks: [
    { list: [
      [{ b: `Account details` }, ` — your first and last name, email address, a password, and a phone number if you choose to give one.`],
      [{ b: `Addresses` }, ` — the recipient’s name and phone number, the address itself (including city, state, country and PIN code), and any label or landmark you add.`],
      [{ b: `Reviews` }, ` — the rating and text you write. A review is shown publicly with your first name and the initial of your last name.`],
      [{ b: `Requests, messages and disputes` }, ` — what you write in a request for quotation, in messages with a seller or buyer, and in a dispute, together with any files you attach.`],
      [{ b: `Seller and affiliate applications` }, ` — described under “Vendor and Affiliate Information” below.`],
    ] },
    { p: [`Your password is stored only as a one-way hash. We cannot read it, and nobody at the platform can tell you what it is.`] },
    ],
  },
  {
    id: 'information-from-use',
    title: "Information Collected Through Use of the Platform",
    blocks: [
    { list: [
      [{ b: `Your activity on your account` }, ` — the contents of your cart, the products you save, the orders you place and the notifications sent to you.`],
      [{ b: `Sign-in sessions` }, ` — each time you register, sign in or your session is renewed, we record the IP address and the browser description (user agent) the request came from, with the time. We also record when you last signed in.`],
      [{ b: `Password reset requests` }, ` — the IP address and browser description of the request are recorded with it.`],
      [{ b: `Audit records` }, ` — significant actions on the platform, such as changes to an account, a seller, an order or a payout, are logged with who took the action and when. These records can include the IP address and browser description of the request.`],
    ] },
    { p: [`Your IP address is also used, at the moment of a request, to limit how many requests can be made in a short time. This protects the platform from abuse.`] },
    { p: [`The platform does not use analytics or behavioural-tracking tools, does not collect your precise location, and does not record which sponsored listings you were shown or clicked against your identity.`] },
    ],
  },
  {
    id: 'how-we-use-information',
    title: "How We Use Information",
    blocks: [
    { p: [`We use the information described above to:`] },
    { list: [
      [`create and secure your account, and keep you signed in;`],
      [`run checkout, and have your payment processed by the payment provider;`],
      [`pass your order to the vendor who fulfils it, and coordinate its delivery and any cancellation, return, replacement or refund;`],
      [`run wholesale requests, quotations, negotiations and disputes;`],
      [`review and approve sellers, affiliates and product listings;`],
      [`record what sellers and affiliates have earned, and pay or settle it to them;`],
      [`send you notifications about your account and your orders, and answer your support requests;`],
      [`prevent fraud and misuse, investigate problems, and keep a record of significant actions;`],
      [`meet legal, tax and accounting obligations that apply to the platform.`],
    ] },
    { p: [`We do not sell your personal information, and the platform does not use it to show you advertising based on your behaviour.`] },
    ],
  },
  {
    id: 'orders-payments',
    title: "Order and Transaction Information",
    blocks: [
    { p: [`An order records what you bought and from which vendor, the prices, tax and delivery charge, and a copy of the delivery and billing addresses as they were when you placed it. That copy stays with the order even if you later change or remove the address in your account.`] },
    { p: [`The order also keeps its history: its status, any cancellation, return, replacement or refund, and the invoice issued for each vendor’s part of it.`] },
    ],
  },
  {
    id: 'payment-information',
    title: "Payment Information",
    blocks: [
    { p: [`Payment processing is performed by third-party payment providers, and is subject to their own terms and privacy policies. You give your card, bank or UPI details to the payment provider, not to us, and the platform does not store them.`] },
    { p: [`To set up a payment, we send the provider the amount to collect, the order’s reference and the contact details it needs for the payment — your name, email address and phone number. Where the payment is allocated to vendors, the provider is also told how much of it belongs to each vendor. We keep the payment method you chose (for example card or UPI), the provider’s references for the payment, its amount and status, how it was allocated, and the details of any refund.`] },
    { p: [`For an order paid in cash on delivery, the platform records when the cash was collected, and by whom.`] },
    ],
  },
  {
    id: 'shipping-delivery',
    title: "Shipping and Delivery Information",
    blocks: [
    { p: [`Vendors make their own delivery arrangements. To deliver an order, the vendor fulfilling it receives the recipient’s name, phone number and delivery address.`] },
    { p: [`If the vendor books the delivery through a shipping provider supported by the platform, that provider receives what it needs to deliver the parcel: the recipient’s name, phone number and delivery address, the items and their value, the parcel’s size and weight, and whether the order is prepaid or cash on delivery. If the vendor uses their own delivery partner, the vendor passes on the delivery details under their own responsibility.`] },
    { p: [`The platform keeps each shipment’s courier, tracking reference and delivery status so that you and the vendor can follow it.`] },
    ],
  },
  {
    id: 'b2b-marketplace',
    title: "B2B and Marketplace Information",
    blocks: [
    { p: [`${APP_NAME} is a marketplace, so some of your information is necessarily seen by the other party to a transaction:`] },
    { list: [
      [`A seller sees the orders placed for their products, including the recipient’s name, phone number and delivery address, so that the order can be delivered.`],
      [`A request for quotation — the products, quantities, target prices, requirements, delivery details and notes you enter — is sent to the seller you address it to.`],
      [`Quotations, counter-offers, clarification questions and messages are visible to the buyer and the seller in that conversation.`],
      [`A dispute, with the description, responses and evidence added to it, is visible to the buyer, the seller and the platform’s administrators who decide it.`],
    ] },
    { p: [`Sellers receive this information to fulfil orders and answer requests. What a seller then does with it is the seller’s own responsibility.`] },
    ],
  },
  {
    id: 'vendor-affiliate',
    title: "Vendor and Affiliate Information",
    blocks: [
    { p: [{ b: `Sellers.` }, ` A seller application and profile hold the business name and type, a description of the business, a contact person, a business email and phone number, the business address, a GST number, a PAN, a business registration number where given, and the documents uploaded for verification. The business name and the public parts of the profile are shown to buyers. Verification documents, PAN and registration numbers are seen only by the seller and by administrators.`] },
    { p: [{ b: `Affiliates.` }, ` An affiliate profile holds a display name, a website if given, a description of how the affiliate promotes the platform, and a referral code.`] },
    { p: [{ b: `Payout and settlement details.` }, ` To be paid, a seller or affiliate gives a bank account. For a seller to receive customer payments allocated by the payment provider, the seller is registered with that provider: it receives the seller’s bank account, business name, PAN, GST number where given, business email and phone number. The full account number is passed to the provider and is not stored by the platform. We keep the account holder’s name, the bank’s name, the last four digits of the account number, the IFSC code, the provider’s reference for the account, and a one-way fingerprint of the number that lets us detect the same account being registered twice.`] },
    { p: [{ b: `Delivery accounts.` }, ` If a seller connects their own account with a supported shipping provider, the sign-in details for that account are stored encrypted and are never shown back, even to the seller.`] },
    { p: [{ b: `Referrals.` }, ` When somebody follows an affiliate’s link, the platform counts the visit without recording who the visitor is. If that person then signs in or registers, a referral is recorded linking their account to the affiliate, with the page they arrived on. The affiliate is told that a referral was made and whether it led to an order; the affiliate is not told who the customer is.`] },
    { p: [`Vendor and business information is shared with payment providers, shipping providers and other service providers only where that is needed to provide the marketplace’s services or to comply with the law.`] },
    ],
  },
  {
    id: 'media-documents',
    title: "Product Media and Uploaded Documents",
    blocks: [
    { p: [`Files uploaded to the platform are held with a media-storage provider.`] },
    { list: [
      [{ b: `Product images` }, ` are public. They are shown on the storefront to anybody.`],
      [{ b: `Seller verification documents` }, `, `, { b: `attachments to messages` }, ` and `, { b: `dispute evidence` }, ` are private. They have no public address; each is opened through a short-lived link that is issued only after the platform has checked that the person asking is allowed to see it.`],
    ] },
    { p: [`Please do not upload a document that contains more personal information than is needed for its purpose.`] },
    ],
  },
  {
    id: 'communications',
    title: "Support, Communications and Notifications",
    blocks: [
    { p: [`When you contact support — by email, phone or WhatsApp, or through a message or dispute on the platform — we use what you send us, and your contact details, to answer you and to keep a record of the request.`] },
    { p: [`The platform sends notifications about things that concern you — for example an order, a quotation, a dispute, a seller application or a payout. They appear in your account, and may also be sent to your email address through an email-delivery provider. A password reset link is sent by email when you ask for one.`] },
    { p: [`We keep a record of each notification and of whether it was delivered. You can choose which kinds of notification you receive, and whether they are emailed to you, in your notification settings.`] },
    { p: [`The platform can also send push notifications to a mobile device that has been registered for them. A push shows only a short, general message — never an order number, an amount, a name or the details of a notification — because it can appear on a locked screen. The details are in the app once you are signed in. Signing out on a device stops its push notifications. This website does not register your browser for push notifications.`] },
    ],
  },
  {
    id: 'cookies',
    title: "Cookies and Similar Technologies",
    blocks: [
    { p: [`The platform uses the browser’s storage only to make the service work:`] },
    { list: [
      [{ b: `One sign-in cookie.` }, ` When you sign in, a single cookie is set that keeps you signed in. It cannot be read by scripts on the page, is sent only to the platform’s sign-in service, and is removed when you sign out or when it expires.`],
      [{ b: `A referral code, for the length of your visit.` }, ` If you arrive through an affiliate’s link, the referral code is kept in your browser’s session storage until you sign in, and is cleared when you close the tab.`],
    ] },
    { p: [`The platform sets no advertising cookies and no analytics cookies, and loads no third-party tracking scripts. When you are sent to the payment provider to pay, that provider’s own pages may set their own cookies, under that provider’s policy.`] },
    { p: [`If you block cookies, you can still browse the storefront, but you will not stay signed in.`] },
    ],
  },
  {
    id: 'sharing',
    title: "Sharing of Information",
    blocks: [
    { p: [`Your information is shared only in these ways:`] },
    { list: [
      [{ b: `With the other party to a transaction` }, ` — as described under “B2B and Marketplace Information” above.`],
      [{ b: `With the platform’s administrators` }, ` — members of the platform’s staff with administrator access can see accounts, seller and affiliate applications, orders, payments, payouts, disputes and audit records, in order to run the marketplace.`],
      [{ b: `With service providers` }, ` — such as payment providers, shipping providers and the others described in the next section, and only what each needs to do its job.`],
      [{ b: `Publicly` }, ` — product listings, a seller’s public profile, and reviews with the reviewer’s first name and last initial.`],
      [{ b: `Where the law requires it` }, ` — if we are legally required to disclose information, or need to do so to protect the platform or its users from fraud or harm.`],
    ] },
    ],
  },
  {
    id: 'service-providers',
    title: "Service Providers / Third Parties",
    blocks: [
    { p: [`The platform relies on other companies to provide parts of the service. Depending on how the platform is configured, these are:`] },
    { list: [
      [{ b: `Payment providers (Cashfree, Razorpay)` }, ` — receive the amount, the order’s reference and the payer’s contact details, and collect your payment details directly from you. Where Cashfree allocates a payment to vendors (its “Easy Split” service), it also receives each vendor’s share and the vendor registration details described under “Vendor and Affiliate Information”.`],
      [{ b: `A payout provider (RazorpayX)` }, ` — receives a seller’s or affiliate’s account holder name, bank account number and IFSC code in order to pay them.`],
      [{ b: `A shipping provider (Shiprocket)` }, ` — when a vendor books a delivery through it, receives the delivery details described under “Shipping and Delivery Information”, and the vendor’s pickup location and contact email.`],
      [{ b: `An email-delivery provider (Resend)` }, ` — receives your email address and the content of the email being sent to you.`],
      [{ b: `A media-storage provider (Cloudinary)` }, ` — holds uploaded product images, documents and attachments.`],
      [{ b: `A push-notification service (Expo)` }, ` — receives a registered device’s push token and a short, general message with no personal or order details.`],
      [{ b: `An AI assistant provider (Google Gemini)` }, ` — when you ask “Ask AI” a question about shopping, it receives what you type, with the earlier messages of the same chat, and, to answer it, products from the catalogue, the platform’s published policies and — when you ask about your orders — your own orders’ numbers, items, amounts, status and dates. Greetings, and questions the platform can tell are not about shopping, are answered by the platform itself and are not sent to it. It does not receive your address, phone number or payment details. The platform does not save your chat; it keeps only how many questions you asked each day, for the daily limit.`],
      [{ b: `Hosting and database providers` }, ` — on whose infrastructure the platform and its data are held.`],
    ] },
    { p: [`Each of these providers handles information under its own terms and privacy policy. Some may process information outside India.`] },
    ],
  },
  {
    id: 'security',
    title: "Data Security",
    blocks: [
    { p: [`The platform protects information in these ways:`] },
    { list: [
      [`passwords are stored only as a one-way hash, never in readable form;`],
      [`the sign-in cookie cannot be read by page scripts, and on the live service is sent only over an encrypted (HTTPS) connection;`],
      [`sign-in sessions and password reset links are stored as hashes, expire, and can be revoked — changing your password signs your other devices out;`],
      [`card, bank and UPI details are handled by the payment provider, not stored by the platform;`],
      [`bank account numbers are not stored by the platform;`],
      [`private documents are reachable only through short-lived, permission-checked links;`],
      [`access is limited by role, so that a customer, a seller and an administrator each see only what their role allows;`],
      [`repeated sign-in and password reset attempts are rate-limited.`],
    ] },
    { p: [`No system can be guaranteed to be completely secure. Please choose a strong password, keep it to yourself, and tell us promptly if you think somebody else has used your account.`] },
    ],
  },
  {
    id: 'retention',
    title: "Data Retention",
    blocks: [
    { p: [`Sign-in sessions and password reset links are removed automatically once they expire.`] },
    { p: [`Other information — your account, addresses, orders, payments, shipments, requests, quotations, messages, disputes, reviews, notifications and audit records — is kept for as long as your account exists and for as long afterwards as is needed to run the marketplace, resolve disputes, and meet legal, tax and accounting obligations. The platform does not currently delete these records automatically on a fixed schedule.`] },
    { p: [`An address you remove is hidden from your account. The copy of an address held with an order you have already placed stays with that order.`] },
    ],
  },
  {
    id: 'your-rights',
    title: "Your Rights and Choices",
    blocks: [
    { p: [`From your account you can, at any time:`] },
    { list: [
      [`see and correct your name and phone number;`],
      [`add, change and remove addresses;`],
      [`change your password, which also signs your other devices out;`],
      [`choose which notifications you receive and whether they are emailed to you;`],
      [`empty your cart and remove saved items.`],
    ] },
    { p: [`Under applicable law, including Indian law on information technology and the protection of personal data, you may also have rights over your personal information — such as to ask for a summary or a copy of it, to have it corrected, completed or deleted, to withdraw a consent you have given, or to raise a complaint about how it is handled. You can exercise these rights by contacting us, and we will respond as that law requires. How to ask for your account to be deleted is set out on the `, { link: `Delete your account`, to: '/account-deletion' }, ` page.`] },
    ],
  },
  {
    id: 'deletion',
    title: "Account Deletion / Data Deletion",
    blocks: [
    { p: [`The platform does not currently offer a way to delete your account yourself. You can ask for it to be deleted by contacting us from the email address registered on your account, or using the details in the last section of this policy. The steps are on the `, { link: `Delete your account`, to: '/account-deletion' }, ` page.`] },
    { p: [`When we act on a deletion request, we remove or anonymise your name, phone number, saved addresses and sign-in details, and the account can no longer be used to sign in.`] },
    { p: [`Records of orders, invoices, payments, refunds, payouts and disputes are kept, as applicable tax and other legal retention requirements require, and where they are needed to complete a transaction, resolve a dispute or prevent fraud. A copy of a delivery address held with an order stays with that order. Information that other people have already received, such as a message you sent to a seller, remains with them.`] },
    ],
  },
  {
    id: 'children',
    title: "Children's Privacy",
    blocks: [
    { p: [`${APP_NAME} is a marketplace for adults who are legally able to enter into a contract under Indian law. It is not directed at anybody under 18, and we do not knowingly collect personal information from them. The platform does not ask for a date of birth and so cannot verify age. If you believe a person under 18 has given us personal information, please contact us so that it can be removed.`] },
    ],
  },
  {
    id: 'changes',
    title: "Changes to This Privacy Policy",
    blocks: [
    { p: [`We may update this Privacy Policy, for example when the platform changes what information it handles. The current version is always the one published on this page${legal.privacyLastUpdated ? ', and the date at the top shows when it last changed' : ''}.`] },
    ],
  },
  {
    id: 'contact',
    title: "Contact / Privacy Requests",
    blocks: [
    ...(hasContactDetails ? [{ p: [`Questions about this policy, and requests about your personal information, can be sent to:`] }, { contact: 'full' as const }] : [{ p: [`Contact details for privacy requests will be published here. Until they are, the choices listed under “Your Rights and Choices” are available from your account.`] }]),
    ],
  },
];
