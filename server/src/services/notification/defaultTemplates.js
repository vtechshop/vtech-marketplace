/**
 * ==========================================================================
 *  BUILT-IN TEMPLATES — the fallback that means a fresh deployment works.
 * ==========================================================================
 *
 * `notificationTemplate.service.js` uses a database row when one exists and
 * these otherwise. That fallback is why an empty `notificationtemplates`
 * collection still notifies people.
 *
 * The alternative — requiring a seed — fails in the quietest possible way: no
 * error, no log, just a platform where nobody is ever told anything, and a
 * cause three layers away from the symptom.
 *
 * -------------------------------------------------------------------------
 * THE SAME SYNTAX RULES APPLY HERE
 * -------------------------------------------------------------------------
 * `{{variable}}` and nothing else. Every name below appears in that type's
 * `variables` allowlist in `constants/notifications.js`, and the test suite
 * asserts it — a template here that referenced something undeclared would
 * render blank forever without anyone noticing.
 *
 * Bodies are PLAIN TEXT. Email HTML is produced by escaping this same body, so
 * there is no second version to keep in sync and no markup for a variable to
 * break out of. An email that is text is also an email that renders in every
 * client and never lands in spam for having a malformed table.
 *
 * -------------------------------------------------------------------------
 * TONE
 * -------------------------------------------------------------------------
 * Short, factual, and specific about what happened rather than how we feel
 * about it. A notification is read in three seconds on a phone; "Your payout of
 * ₹4,000 failed" is useful and "We're sorry for any inconvenience" is not.
 *
 * Amounts arrive already formatted by the subscriber — the notification domain
 * never does money arithmetic or currency formatting of its own.
 */

const inApp = (title, body) => ({ IN_APP: { title, body } });
const both = (title, body, subject) => ({
  IN_APP: { title, body },
  EMAIL: { title, body, subject: subject ?? title },
});

export const DEFAULT_TEMPLATES = Object.freeze({
  /* --- Account ---------------------------------------------------------- */
  ACCOUNT_CREATED: both(
    'Welcome to {{platformName}}',
    'Hello {{name}}, your account is ready. You can start browsing straight away.',
  ),
  ACCOUNT_STATUS_CHANGED: both(
    'Your account status changed',
    'Hello {{name}}, your account is now {{status}}. {{reason}}',
    'Your account status has changed',
  ),

  /* --- Seller onboarding ------------------------------------------------ */
  SELLER_SUBMITTED: inApp(
    'Verification submitted',
    'We have received the documents for {{businessName}} and will review them shortly.',
  ),
  SELLER_APPROVED: both(
    'You are approved to sell',
    '{{businessName}} has been approved. You can list products and start selling now.',
    'Your seller account is approved',
  ),
  SELLER_REJECTED: both(
    'Seller application not approved',
    'We could not approve {{businessName}}. {{reason}}',
    'About your seller application',
  ),
  SELLER_CHANGES_REQUESTED: both(
    'Changes needed on your application',
    'Before we can approve {{businessName}} we need a few things put right. {{reason}}',
    'Changes needed on your seller application',
  ),
  SELLER_SUSPENDED: both(
    'Your seller account is suspended',
    'Selling on {{businessName}} is paused. {{reason}} Your existing orders and earnings are unaffected.',
    'Your seller account has been suspended',
  ),
  SELLER_REACTIVATED: both(
    'Your seller account is active again',
    '{{businessName}} can sell again. Everything is back where you left it.',
    'Your seller account is active again',
  ),
  STORE_DESIGN_REMOVED: inApp(
    'Your store design was removed',
    'An administrator removed your store design: {{reason}} Shoppers see the standard store look until you publish a design again.',
  ),

  /* --- Catalogue -------------------------------------------------------- */
  CATEGORY_APPROVED: inApp(
    'Category approved',
    '{{categoryName}} is now a category. You can choose it for your products.',
  ),
  CATEGORY_REJECTED: both(
    'Category not approved',
    'Your request for the category {{categoryName}} was not approved. {{reason}}',
    'Your category request',
  ),
  PRODUCT_APPROVED: inApp('Product approved', '{{productName}} is now live and visible to buyers.'),
  PRODUCT_HELD_FOR_REVIEW: both(
    'Product waiting for an admin check',
    '{{productName}} needs an admin check before it goes live. {{reasons}} An admin will approve it or tell you what to change. To fix something now, withdraw it to draft, correct it and submit it again.',
    'A product is waiting for an admin check',
  ),
  PRODUCT_REJECTED: both(
    'Product not approved',
    'We could not publish {{productName}}. {{reason}}',
    'A product needs your attention',
  ),
  PRODUCT_SUSPENDED: both(
    'Product suspended',
    '{{productName}} has been taken down. {{reason}} You can correct it: saving a change returns it to draft, and it goes live again only after you submit it and it is reviewed.',
    'A product has been suspended',
  ),
  PRODUCT_REINSTATED: both(
    'Product reinstated',
    '{{productName}} has been reinstated and is visible to buyers again.',
    'A product has been reinstated',
  ),

  /* --- Orders, buyer ---------------------------------------------------- */
  ORDER_PAYMENT_SUCCESS: both(
    'Payment received',
    'We have received {{amount}} for order {{orderNumber}}. Your order is confirmed.',
    'Payment received for {{orderNumber}}',
  ),
  ORDER_COD_CONFIRMED: both(
    'Order confirmed — pay on delivery',
    'Order {{orderNumber}} is confirmed. Please keep {{amount}} ready to pay in cash when it is delivered.',
    'Order {{orderNumber}} confirmed — cash on delivery',
  ),
  ORDER_SHIPPED: both(
    'Your order is on its way',
    'Order {{orderNumber}} has been dispatched with {{carrier}}. Tracking reference: {{trackingReference}}.',
    'Order {{orderNumber}} has shipped',
  ),
  ORDER_DELIVERED: both(
    'Your order has arrived',
    'Order {{orderNumber}} has been delivered. If anything is wrong, you can raise it from the order page.',
    'Order {{orderNumber}} delivered',
  ),
  ORDER_CANCELLED: both(
    'Order cancelled',
    'Order {{orderNumber}} has been cancelled. {{reason}}',
    'Order {{orderNumber}} cancelled',
  ),
  ORDER_REFUNDED: both(
    'Refund issued',
    'We have refunded {{amount}} for order {{orderNumber}}. It usually reaches your account within a few working days.',
    'Refund issued for {{orderNumber}}',
  ),

  /* --- Orders, seller --------------------------------------------------- */
  SELLER_ORDER_RECEIVED: both(
    'New order',
    'Order {{orderNumber}} came in with {{itemCount}} item(s). It is ready for you to process.',
    'New order {{orderNumber}}',
  ),
  SELLER_ORDER_CANCELLED: inApp(
    'Order cancelled',
    'Order {{orderNumber}} was cancelled. {{reason}}',
  ),

  /* --- Retail replacement requests --------------------------------------
   *
   * The request number, the product and a reason or status — never the
   * customer's description, the photos or a note. Those are on the request.
   */
  SELLER_REPLACEMENT_REQUESTED: both(
    'Replacement requested',
    'A customer asked for a replacement of {{productName}} on order {{orderNumber}} ({{reason}}). Request {{requestNumber}} is waiting for your review.',
    'Replacement request {{requestNumber}} on order {{orderNumber}}',
  ),
  SELLER_REPLACEMENT_UPDATED: inApp(
    'Replacement request updated',
    'An administrator changed replacement request {{requestNumber}} for {{productName}} (order {{orderNumber}}) to: {{status}}.',
  ),
  REPLACEMENT_STATUS_CHANGED: both(
    'Replacement request update',
    'Your replacement request {{requestNumber}} for {{productName}} (order {{orderNumber}}) is now: {{status}}. Open the order for details.',
    'Replacement request {{requestNumber}}: {{status}}',
  ),

  /* --- B2B -------------------------------------------------------------- */
  B2B_RFQ_SUBMITTED: both(
    'New RFQ received',
    'New quotation request for {{productName}} ({{rfqNumber}}). Send a quotation to win the business.',
    'New quotation request for {{productName}}',
  ),
  /**
   * `productLabel` carries the SKU when the listing has one and is just the
   * name when it does not. A missing variable renders as the empty string, so
   * `{{productName}} ({{sku}})` would leave "Dough Kneader ()" on every listing
   * without a SKU — the composition happens where the facts are, in the
   * subscriber, not in the sentence.
   */
  B2B_PRODUCT_ENQUIRY: both(
    'New wholesale enquiry',
    'A customer has requested wholesale details for {{productLabel}}. Open your messages to reply.',
    'New wholesale enquiry: {{productName}}',
  ),
  B2B_RFQ_CLARIFICATION: both(
    'The supplier has a question',
    'The supplier asked a question about {{productName}} ({{rfqNumber}}). Answer it so they can quote.',
    'A question about {{rfqNumber}}',
  ),
  B2B_CLARIFICATION_ANSWERED: both(
    'The buyer answered your question',
    'The buyer answered your question on {{productName}} ({{rfqNumber}}). You can now send a quotation.',
    'Your question on {{rfqNumber}} was answered',
  ),
  B2B_RFQ_DECLINED: both(
    'Request declined',
    'The supplier will not be quoting on {{productName}} ({{rfqNumber}}). {{reason}}',
    'Your request {{rfqNumber}} was declined',
  ),
  B2B_RFQ_EXPIRED: inApp(
    'RFQ expired',
    'Your quotation request for {{productName}} ({{rfqNumber}}) has expired.',
  ),
  B2B_RFQ_EXPIRED_SELLER: inApp(
    'RFQ expired',
    'The quotation request for {{productName}} ({{rfqNumber}}) has expired.',
  ),
  B2B_QUOTATION_SUBMITTED: both(
    'Quotation received',
    'The supplier sent a quotation for {{productName}}: {{priceSummary}}, {{amount}} in total ({{rfqNumber}}).',
    'Quotation received for {{productName}}',
  ),
  B2B_QUOTATION_REVISED: both(
    'Counter-offer received',
    'The supplier responded with new terms for {{productName}}: {{priceSummary}}, {{amount}} in total.',
    'New terms for {{productName}}',
  ),
  B2B_COUNTER_ACCEPTED: both(
    'Supplier accepted your offer',
    'The supplier agreed to {{priceSummary}} for {{productName}} ({{rfqNumber}}). Accept it to create your order.',
    'Your offer for {{productName}} was accepted',
  ),
  B2B_COUNTER_RECEIVED: both(
    'Buyer sent a counter-offer',
    'The buyer proposed {{priceSummary}} for {{productName}} ({{rfqNumber}}), {{amount}} in total.',
    'Counter-offer on {{rfqNumber}}',
  ),
  B2B_QUOTATION_ACCEPTED: both(
    'Quotation accepted',
    'The buyer accepted your quotation for {{productName}}. It is now order {{orderNumber}}.',
    'Quotation {{quotationNumber}} accepted',
  ),
  B2B_QUOTE_ORDER_CREATED: both(
    'Order created',
    'Your accepted quotation for {{productName}} is now order {{orderNumber}} ({{amount}}).',
    'Order {{orderNumber}} created',
  ),
  B2B_QUOTATION_REJECTED: inApp(
    'Quotation rejected',
    'The buyer rejected your quotation for {{productName}} ({{rfqNumber}}). {{reason}}',
  ),
  B2B_QUOTATION_EXPIRED: inApp(
    'Quotation expired',
    'The quotation for {{productName}} ({{rfqNumber}}) has passed its validity date.',
  ),
  B2B_QUOTATION_EXPIRED_SELLER: inApp(
    'Quotation expired',
    'Your quotation for {{productName}} ({{rfqNumber}}) has passed its validity date. Send updated terms if you still want the business.',
  ),

  /* --- Disputes ---------------------------------------------------------
   *
   * A case number, a reason code, and a link. NEVER the description, the
   * evidence, or the correspondence — those live behind authentication on the
   * case itself, and an email is forwarded far more often than a login is
   * shared (L39).
   */
  B2B_DISPUTE_OPENED: both(
    'A dispute was opened',
    'Dispute {{disputeNumber}} has been raised on order {{orderNumber}}, citing {{reason}}. Please respond on the case.',
    'Dispute {{disputeNumber}} needs your response',
  ),
  B2B_DISPUTE_RESPONSE: both(
    'New response on your dispute',
    'There is a new response on dispute {{disputeNumber}}.',
    'New response on dispute {{disputeNumber}}',
  ),
  B2B_DISPUTE_RESOLVED: both(
    'Your dispute has been decided',
    'Dispute {{disputeNumber}} has been resolved: {{outcome}}. The full decision is on the case.',
    'Dispute {{disputeNumber}} resolved',
  ),

  /* --- Business buyer verification (Phase 3) ---------------------------- */
  BUYER_APPLICATION_RECEIVED: both(
    'Business buyer application received',
    'We have received the business buyer application for {{businessName}}. You will hear from us once it has been reviewed.',
    'Your business buyer application has been received',
  ),
  BUYER_APPROVED: both(
    'You can now buy wholesale',
    '{{businessName}} is approved as a business buyer. You can request quotations and place wholesale orders.',
    'Your business buyer application is approved',
  ),
  BUYER_CHANGES_REQUESTED: both(
    'Your business buyer application needs changes',
    'Please update the application for {{businessName}} and submit it again. {{reason}}',
    'Changes needed on your business buyer application',
  ),
  BUYER_REJECTED: both(
    'Business buyer application not approved',
    'We could not approve {{businessName}} as a business buyer. {{reason}}',
    'About your business buyer application',
  ),
  BUYER_REVOKED: both(
    'Your business buyer access has been withdrawn',
    'Wholesale buying for {{businessName}} has been stopped. {{reason}} Your existing orders and history are still available in your account.',
    'Your business buyer access has changed',
  ),
  /**
   * DRAFT WORDING — for the owner's review before anything is sent (decision 6).
   * Sent only by scripts/send-b2b-verification-notice.js with --send --confirm.
   */
  B2B_VERIFICATION_REQUIRED: both(
    'Business buyer verification is now required',
    'Hello {{name}}, to keep buying wholesale, business buyer accounts now need to be verified. Please open your account page and submit your PAN card and GST registration certificate. Your past orders, quotations and messages are unchanged, and you can still pay for wholesale orders you had already placed.',
    'Action needed: verify your business buyer account',
  ),

  /* --- Affiliate -------------------------------------------------------- */
  AFFILIATE_APPLICATION_RECEIVED: both(
    'Affiliate application received',
    'We have received the affiliate application for {{displayName}}. You will hear from us once it has been reviewed. Your referral link is issued only after approval.',
    'Your affiliate application has been received',
  ),
  AFFILIATE_APPROVED: both(
    'You are in the affiliate programme',
    'Welcome {{displayName}}. Your referral link is ready on your affiliate dashboard.',
    'Your affiliate application is approved',
  ),
  AFFILIATE_REJECTED: both(
    'Affiliate application not approved',
    'We could not approve {{displayName}} for the programme. {{reason}}',
    'About your affiliate application',
  ),
  AFFILIATE_SUSPENDED: both(
    'Your affiliate account is suspended',
    '{{displayName}} is paused. {{reason}} Commission you have already earned is unaffected.',
    'Your affiliate account has been suspended',
  ),
  AFFILIATE_REACTIVATED: both(
    'Your affiliate account is active again',
    '{{displayName}} can earn again. Your referral link is unchanged.',
    'Your affiliate account is active again',
  ),
  AFFILIATE_COMMISSION_APPROVED: inApp(
    'Commission approved',
    'You earned {{amount}} on order {{orderNumber}}. It becomes payable once the return window closes.',
  ),
  AFFILIATE_COMMISSION_PAYABLE: both(
    'Commission ready to pay out',
    '{{amount}} from order {{orderNumber}} is now available to withdraw.',
    'Your commission is ready to withdraw',
  ),
  AFFILIATE_COMMISSION_REVERSED: inApp(
    'Commission reversed',
    '{{amount}} from order {{orderNumber}} has been taken back. {{reason}}',
  ),

  /* --- Settlement ------------------------------------------------------- */
  SETTLEMENT_PAYABLE: inApp(
    'Earnings available',
    '{{amount}} is now available to pay out to your bank.',
  ),
  SETTLEMENT_REVERSED: inApp(
    'Earnings adjusted',
    '{{amount}} was deducted for order {{orderNumber}}. {{reason}}',
  ),

  /* --- Payout ----------------------------------------------------------- */
  PAYOUT_REQUESTED: inApp(
    'Payout requested',
    'Payout {{payoutNumber}} for {{amount}} has been requested.',
  ),
  PAYOUT_PAID: both(
    'Your payout has been sent',
    'Payout {{payoutNumber}} of {{amount}} has been sent to {{maskedAccount}}. Bank transfers usually arrive within a working day.',
    'Payout {{payoutNumber}} sent',
  ),
  PAYOUT_FAILED: both(
    'Your payout did not go through',
    'Payout {{payoutNumber}} of {{amount}} failed. {{reason}} The money is back in your available balance and you can request it again.',
    'Payout {{payoutNumber}} failed',
  ),

  /* --- Ads -------------------------------------------------------------- */
  AD_CAMPAIGN_APPROVED: both(
    'Campaign approved',
    '{{campaignName}} has been approved and will start running on schedule.',
    'Your campaign {{campaignName}} is approved',
  ),
  AD_CAMPAIGN_REJECTED: both(
    'Campaign not approved',
    'We could not approve {{campaignName}}. {{reason}}',
    'About your campaign {{campaignName}}',
  ),
  AD_CAMPAIGN_PAUSED: inApp('Campaign paused', '{{campaignName}} has been paused. {{reason}}'),
  AD_CAMPAIGN_ENDED: inApp('Campaign ended', '{{campaignName}} has finished. {{reason}}'),
  AD_BUDGET_EXHAUSTED: both(
    'Campaign budget spent',
    '{{campaignName}} has used its entire budget and has stopped running. Top it up to continue.',
    'Campaign {{campaignName}} is out of budget',
  ),

  /* --- Sponsored placements ---------------------------------------------- *
   *
   * Every body names the space and the month, because a seller may hold several
   * placements at once and "your creative was approved" answers nothing.
   *
   * No template mentions another bidder, a bid count, or what the second
   * highest offer was. The winner is told what THEY owe and by when.
   */
  SPACE_AUCTION_WON: both(
    'You won {{spaceName}} for {{period}}',
    'Your bid of {{winning}} won {{spaceName}} for {{period}}. Pay within {{hours}} hours, by {{deadline}}, to keep the placement.',
    'You won {{spaceName}} for {{period}} — payment due by {{deadline}}',
  ),
  SPACE_PAYMENT_DUE: both(
    'Payment due for {{spaceName}}',
    '{{winning}} is still outstanding for {{spaceName}} in {{period}}. Pay by {{deadline}} or the placement is released to the next bidder.',
    'Reminder: {{spaceName}} for {{period}} is unpaid',
  ),
  SPACE_PAYMENT_FAILED: both(
    'Payment failed for {{spaceName}}',
    'Your payment of {{winning}} for {{spaceName}} in {{period}} did not go through. {{reason}} You can try again until {{deadline}}.',
    'Payment failed for {{spaceName}} — you can try again',
  ),
  SPACE_AWARD_EXPIRED: both(
    'You lost {{spaceName}} for {{period}}',
    '{{winning}} was not paid in time, so {{spaceName}} for {{period}} has been released. You can bid again on a future month.',
    '{{spaceName}} for {{period}} was released',
  ),
  SPACE_CONTENT_APPROVED: both(
    'Creative approved for {{spaceName}}',
    'Your creative for {{spaceName}} in {{period}} has been approved and will run for the whole month.',
    'Your creative for {{spaceName}} is approved',
  ),
  SPACE_CONTENT_REJECTED: both(
    'Creative needs changes for {{spaceName}}',
    'Your creative for {{spaceName}} in {{period}} was not approved. {{reason}} Submit a revised version — the placement is paid for and still yours.',
    'Action needed: your creative for {{spaceName}}',
  ),
  SPACE_PLACEMENT_LIVE: inApp(
    '{{spaceName}} is live',
    'Your placement on {{spaceName}} is now showing and runs for the rest of {{period}}.',
  ),
  SPACE_PLACEMENT_ENDED: inApp(
    '{{spaceName}} has finished',
    'Your placement on {{spaceName}} for {{period}} has reached the end of its month and is no longer showing.',
  ),
  SPACE_BID_OUTBID: inApp(
    'You have been outbid on {{spaceName}}',
    'Your bid of {{yourBid}} for {{spaceName}} in {{period}} is no longer the highest. The leading bid is now {{leading}}. You can bid again while the auction is open.',
  ),
  SPACE_AUCTION_CLOSING_SOON: both(
    'Bidding on {{spaceName}} closes soon',
    'Bidding on {{spaceName}} for {{period}} closes at {{closes}}. Your highest bid is {{yourBid}}.',
    'Bidding on {{spaceName}} for {{period}} closes at {{closes}}',
  ),
  SPACE_AUCTION_LOST: both(
    'You did not win {{spaceName}} for {{period}}',
    'The auction for {{spaceName}} in {{period}} has been decided, and your bid of {{yourBid}} did not win the placement. You can bid again on a future month.',
    'The auction for {{spaceName}} in {{period}} has been decided',
  ),
  SPACE_PAYMENT_RECEIVED: both(
    'Payment received for {{spaceName}}',
    'We received your payment of {{amount}} for {{spaceName}} in {{period}}. The placement is yours — you can now choose the product and copy for it.',
    'Payment received for {{spaceName}} in {{period}}',
  ),

  /* --- Annual vendor platform fee ------------------------------------- */

  PLATFORM_FEE_REMINDER: both(
    'Annual platform fee due in {{days}} days',
    'Your annual platform fee of {{amount}} is due on {{dueDate}}. Pay it from your seller dashboard to keep selling without a break.',
    'Your annual platform fee is due on {{dueDate}}',
  ),
  PLATFORM_FEE_GRACE: both(
    'Annual platform fee overdue',
    'Your annual platform fee of {{amount}} is overdue. You can keep selling until {{graceEndDate}}; pay before then to avoid a pause in selling.',
    'Your annual platform fee is overdue',
  ),
  PLATFORM_FEE_LAPSED: both(
    'Selling paused: annual platform fee unpaid',
    'Your annual platform fee of {{amount}} is unpaid, so new selling is paused. Your existing orders, refunds and payouts carry on as normal. Pay the fee to restore selling straight away.',
    'Selling paused: your annual platform fee is unpaid',
  ),
  PLATFORM_FEE_PAID: both(
    'Annual platform fee paid',
    'We received your annual platform fee of {{amount}}. Your selling access is paid through {{paidThroughDate}}.',
    'Annual platform fee received',
  ),

  /* --- Administrative --------------------------------------------------- */
  ADMIN_PAYOUT_FAILED: inApp(
    'A payout failed',
    'Payout {{payoutNumber}} for {{amount}} failed. {{reason}}',
  ),
  ADMIN_PAYOUT_UNKNOWN: inApp(
    'A payout needs checking',
    'Payout {{payoutNumber}} for {{amount}} has an unknown outcome and is holding the payee’s money.',
  ),
  ADMIN_DISPUTE_OPENED: inApp(
    'A dispute was opened',
    'Dispute {{disputeNumber}} was raised, citing {{reason}}.',
  ),
  ADMIN_REPLACEMENT_REQUESTED: inApp(
    'A replacement was requested',
    'Replacement request {{requestNumber}} was raised on order {{orderNumber}}, citing {{reason}}.',
  ),
  ADMIN_PRODUCT_AWAITING_REVIEW: inApp(
    'A product is awaiting approval',
    '{{productName}} from {{businessName}} is waiting for approval.',
  ),
  ADMIN_CATEGORY_AWAITING_REVIEW: inApp(
    'A category is awaiting approval',
    '{{businessName}} asked for a new category: {{categoryName}}.',
  ),
  ADMIN_BUYER_AWAITING_REVIEW: inApp(
    'A business buyer application is awaiting review',
    '{{businessName}} has applied for business buyer access.',
  ),
  ADMIN_AFFILIATE_AWAITING_REVIEW: inApp(
    'An affiliate application is awaiting review',
    '{{displayName}} has applied to the affiliate programme.',
  ),
  ADMIN_SELLER_AWAITING_REVIEW: inApp(
    'A seller is awaiting review',
    '{{businessName}} has submitted verification documents.',
  ),
  ADMIN_CAMPAIGN_AWAITING_REVIEW: inApp(
    'A campaign is awaiting moderation',
    '{{campaignName}} has been submitted for review.',
  ),
});

export default DEFAULT_TEMPLATES;
