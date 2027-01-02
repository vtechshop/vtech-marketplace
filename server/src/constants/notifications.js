/**
 * ==========================================================================
 *  NOTIFICATION VOCABULARY
 * ==========================================================================
 *
 * The single place that decides what can be sent, down which channel, to whom,
 * and whether the recipient may switch it off. Everything else in the
 * notification domain reads from here.
 *
 * WHY THE CATALOGUE IS A TABLE RATHER THAN SCATTERED LOGIC
 * --------------------------------------------------------
 * Every notification type declares its category, its default channels, its
 * audience and its template variables in ONE row. A subscriber that wanted to
 * send an email a user had switched off would have to change this table to do
 * it, in a diff somebody reviews — rather than by passing a flag at a call site
 * nobody looks at again.
 *
 * It is also what makes the preference screen possible: the categories a user
 * sees are derived from this table, so a new notification type cannot appear
 * with no way to control it.
 */

/* ========================================================================== *
 * Channels
 * ========================================================================== */

/**
 * Only two, deliberately.
 *
 * SMS, WhatsApp and push are not implemented in this phase. The provider
 * interface is shaped so adding one is a new module rather than a change to
 * every notification service — but a half-written SMS integration that looks
 * finished is how a platform silently fails to reach anybody.
 */
export const NOTIFICATION_CHANNEL = Object.freeze({
  /** Persisted and read in the app. Never fails, never retries. */
  IN_APP: 'IN_APP',
  /** Handed to an external provider. Fails, retries, and can end up UNKNOWN. */
  EMAIL: 'EMAIL',
  /**
   * Phase P. Delivered to a registered handset through a push service.
   *
   * Shares EMAIL's entire lifecycle — lease, retry, UNKNOWN, permanent
   * failure — because it has the same shape: an external transport that can
   * fail, be slow, or not answer. The only push-specific behaviour is that a
   * permanently rejected token deactivates the DEVICE, which email has no
   * equivalent of.
   *
   * A push body is deliberately thin. See notification.push.service.js.
   */
  PUSH: 'PUSH',
});

/**
 * The notification's own aggregate state — "has dispatch finished".
 *
 * NOTE this does NOT gate in-app visibility. A notification whose email failed
 * is still in the recipient's list, because the in-app copy was never in doubt.
 * See the header of `models/Notification.js`.
 */
export const NOTIFICATION_STATUS = Object.freeze({
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  SENT: 'SENT',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
});

/**
 * One channel's delivery attempt.
 *
 * `UNKNOWN` earns its place for the same reason it does in Phase K's payouts: a
 * provider that times out may or may not have sent the message. Recording it as
 * FAILED invites a retry that double-sends; recording it as SENT hides a
 * message that never arrived. So it says what it knows.
 */
export const DELIVERY_STATUS = Object.freeze({
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  SENT: 'SENT',
  /** Failed, but eligible for another attempt. */
  RETRYING: 'RETRYING',
  /** Out of attempts, or a failure no retry could fix. */
  PERMANENTLY_FAILED: 'PERMANENTLY_FAILED',
  /** The provider did not say. Not retried automatically. */
  UNKNOWN: 'UNKNOWN',
  /** Suppressed by preference. Not a failure. */
  SKIPPED: 'SKIPPED',
});

/**
 * How a provider failure should be treated.
 *
 * The distinction is the whole of the retry policy: retrying a permanent
 * failure burns attempts and, for something like an invalid address, damages
 * sender reputation with the provider. Retrying a transient one is the only way
 * the message ever arrives.
 */
export const FAILURE_KIND = Object.freeze({
  /** Timeout, rate limit, 5xx. Worth another attempt. */
  TRANSIENT: 'TRANSIENT',
  /** Invalid address, blocked recipient, rejected content. Never retry. */
  PERMANENT: 'PERMANENT',
  /** No usable answer. Recoverable, but never retried automatically. */
  UNKNOWN: 'UNKNOWN',
});

/* ========================================================================== *
 * Categories
 * ========================================================================== */

/**
 * What a user can switch off, and what they cannot.
 *
 * `critical: true` means the category is required for account safety or names a
 * movement of the user's own money. Those are exempt from preference
 * suppression on EMAIL — not because they are more important to us, but because
 * a person who has silenced email and then loses access to their account, or is
 * paid the wrong amount, has no other way to find out.
 *
 * Everything else is genuinely optional and defaults to on.
 *
 * There is no MARKETING category. None is implemented and none should be added
 * here without a consent mechanism to go with it.
 */
export const NOTIFICATION_CATEGORY = Object.freeze({
  ACCOUNT: 'ACCOUNT',
  ORDER: 'ORDER',
  PAYMENT: 'PAYMENT',
  CATALOG: 'CATALOG',
  SELLER: 'SELLER',
  B2B: 'B2B',
  DISPUTE: 'DISPUTE',
  AFFILIATE: 'AFFILIATE',
  SETTLEMENT: 'SETTLEMENT',
  PAYOUT: 'PAYOUT',
  ADS: 'ADS',
  /** Operational alerts for administrators. Never sent to a customer. */
  ADMIN_OPS: 'ADMIN_OPS',
});

/**
 * The categories a person may not silence by email.
 *
 * ACCOUNT because it carries security state. PAYMENT and PAYOUT because they
 * are money moving to or from the person reading it, and "I turned off emails"
 * is not informed consent to miss a failed payout.
 */
export const CRITICAL_CATEGORIES = Object.freeze([
  NOTIFICATION_CATEGORY.ACCOUNT,
  NOTIFICATION_CATEGORY.PAYMENT,
  NOTIFICATION_CATEGORY.PAYOUT,
]);

/** Who a notification is addressed to. Used to scope route listings. */
export const RECIPIENT_TYPE = Object.freeze({
  CUSTOMER: 'CUSTOMER',
  VENDOR: 'VENDOR',
  AFFILIATE: 'AFFILIATE',
  ADMIN: 'ADMIN',
});

/* ========================================================================== *
 * The type catalogue
 * ========================================================================== */

const { IN_APP, EMAIL } = NOTIFICATION_CHANNEL;
const C = NOTIFICATION_CATEGORY;
const R = RECIPIENT_TYPE;

/**
 * Every notification this platform can send.
 *
 * `variables` is an ALLOWLIST, and it is enforced. A template may reference
 * nothing outside its own list, and a subscriber may supply nothing outside it
 * either — see `services/notificationTemplate.service.js`. That is what stops a
 * notification payload from quietly growing to hold an order document, a bank
 * detail or an internal id.
 *
 * `channels` is the DEFAULT set. A user's preference can narrow it; nothing can
 * widen it, so a type declared IN_APP-only can never start sending email.
 */
export const NOTIFICATION_TYPES = Object.freeze({
  /* --- Account ---------------------------------------------------------- */
  ACCOUNT_CREATED: {
    category: C.ACCOUNT,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['name', 'platformName'],
  },
  ACCOUNT_STATUS_CHANGED: {
    category: C.ACCOUNT,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['name', 'status', 'reason'],
  },

  /* --- Business buyer verification (Phase 3) ---------------------------- *
   * To the applicant's CUSTOMER inbox: they hold no business role until
   * approved. The business name only — never the PAN, GSTIN or documents.
   */
  BUYER_APPLICATION_RECEIVED: {
    category: C.ACCOUNT,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['businessName'],
    link: () => '/account/business-buyer',
  },
  BUYER_APPROVED: {
    category: C.ACCOUNT,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['businessName'],
    link: () => '/b2b',
  },
  BUYER_CHANGES_REQUESTED: {
    category: C.ACCOUNT,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['businessName', 'reason'],
    link: () => '/account/business-buyer',
  },
  BUYER_REJECTED: {
    category: C.ACCOUNT,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['businessName', 'reason'],
    link: () => '/account/business-buyer',
  },
  BUYER_REVOKED: {
    category: C.ACCOUNT,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['businessName', 'reason'],
    link: () => '/account/business-buyer',
  },
  /**
   * The one-time notice to an existing business buyer moved to verification
   * by migration 031. Sent ONLY by scripts/send-b2b-verification-notice.js,
   * run by a person with --send --confirm, after the wording is approved.
   */
  B2B_VERIFICATION_REQUIRED: {
    category: C.ACCOUNT,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['name'],
    link: () => '/account/business-buyer',
  },

  /* --- Seller onboarding ------------------------------------------------ */
  SELLER_SUBMITTED: {
    category: C.SELLER,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['businessName'],
  },
  SELLER_APPROVED: {
    category: C.SELLER,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['businessName'],
    link: () => '/vendor/dashboard',
  },
  SELLER_REJECTED: {
    category: C.SELLER,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['businessName', 'reason'],
    link: () => '/vendor',
  },
  SELLER_CHANGES_REQUESTED: {
    category: C.SELLER,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['businessName', 'reason'],
    link: () => '/vendor',
  },
  SELLER_SUSPENDED: {
    category: C.SELLER,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['businessName', 'reason'],
  },
  SELLER_REACTIVATED: {
    category: C.SELLER,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['businessName'],
    link: () => '/vendor/dashboard',
  },
  /**
   * SaaS S6d. An administrator took a store's published design down. In-app
   * only (owner's decision, 2026-12-29); the seller may publish again.
   */
  STORE_DESIGN_REMOVED: {
    category: C.SELLER,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['storeName', 'reason'],
    link: () => '/vendor/store/design',
  },

  /* --- Catalogue -------------------------------------------------------- */
  PRODUCT_APPROVED: {
    category: C.CATALOG,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['productName'],
    link: (data) => `/vendor/products/${data.productId}`,
  },
  /**
   * The AI review did not let the product go live by itself; it waits for an
   * administrator. Carries the plain reasons (owner's decision, 2027-01-02).
   */
  PRODUCT_HELD_FOR_REVIEW: {
    category: C.CATALOG,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['productName', 'reasons'],
    link: (data) => `/vendor/products/${data.productId}`,
  },
  PRODUCT_REJECTED: {
    category: C.CATALOG,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['productName', 'reason'],
    link: (data) => `/vendor/products/${data.productId}`,
  },
  PRODUCT_SUSPENDED: {
    category: C.CATALOG,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['productName', 'reason'],
    link: (data) => `/vendor/products/${data.productId}`,
  },
  PRODUCT_REINSTATED: {
    category: C.CATALOG,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['productName'],
    link: (data) => `/vendor/products/${data.productId}`,
  },
  /** The category a seller asked for is now in the tree and can be chosen. */
  CATEGORY_APPROVED: {
    category: C.CATALOG,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['categoryName'],
    link: () => '/vendor/products',
  },
  CATEGORY_REJECTED: {
    category: C.CATALOG,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['categoryName', 'reason'],
    link: () => '/vendor/products',
  },

  /* --- Orders, buyer side ----------------------------------------------- */
  ORDER_PAYMENT_SUCCESS: {
    category: C.PAYMENT,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['orderNumber', 'amount'],
    link: (data) => `/orders/${data.orderId}`,
  },
  /** Cash on delivery accepted: confirmed, with the amount still to pay. */
  ORDER_COD_CONFIRMED: {
    category: C.ORDER,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['orderNumber', 'amount'],
    link: (data) => `/orders/${data.orderId}`,
  },
  ORDER_SHIPPED: {
    category: C.ORDER,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['orderNumber', 'carrier', 'trackingReference'],
    link: (data) => `/orders/${data.orderId}`,
  },
  ORDER_DELIVERED: {
    category: C.ORDER,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['orderNumber'],
    link: (data) => `/orders/${data.orderId}`,
  },
  ORDER_CANCELLED: {
    category: C.ORDER,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['orderNumber', 'reason'],
    link: (data) => `/orders/${data.orderId}`,
  },
  ORDER_REFUNDED: {
    category: C.PAYMENT,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['orderNumber', 'amount'],
    link: (data) => `/orders/${data.orderId}`,
  },

  /* --- Orders, seller side ---------------------------------------------- */
  SELLER_ORDER_RECEIVED: {
    category: C.ORDER,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['orderNumber', 'itemCount'],
    link: (data) => `/vendor/b2b/orders/${data.orderId}`,
  },
  SELLER_ORDER_CANCELLED: {
    category: C.ORDER,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['orderNumber', 'reason'],
    link: (data) => `/vendor/b2b/orders/${data.orderId}`,
  },

  /* --- Retail replacement requests -------------------------------------- *
   *
   * A request number, the product, a reason CODE or a status, and a link.
   * Never the customer's description, the photos, or a party's note — those
   * stay behind sign-in on the request itself, the same rule disputes follow.
   */
  /** To the seller who owes the line: a customer asked for a replacement. */
  SELLER_REPLACEMENT_REQUESTED: {
    category: C.ORDER,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['requestNumber', 'orderNumber', 'productName', 'reason'],
    link: (data) => `/vendor/replacements/${data.replacementId}`,
  },
  /** To the seller, when an ADMINISTRATOR changed the status of their request. */
  SELLER_REPLACEMENT_UPDATED: {
    category: C.ORDER,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['requestNumber', 'orderNumber', 'productName', 'status'],
    link: (data) => `/vendor/replacements/${data.replacementId}`,
  },
  /** To the customer, on every status change made by the seller or an administrator. */
  REPLACEMENT_STATUS_CHANGED: {
    category: C.ORDER,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['requestNumber', 'orderNumber', 'productName', 'status'],
    link: (data) => `/orders/${data.orderId}`,
  },

  /* --- B2B procurement -------------------------------------------------- *
   *
   * Every one of these links to the REQUEST — `/b2b/rfqs/:id` for the buyer,
   * `/vendor/b2b/rfqs/:id` for the supplier — because that page is the whole
   * negotiation: the request, each offer and counter-offer, and the action
   * that is waiting. A link to one quotation would open the middle of it.
   *
   * `productName` names what the request is about, so a notification can be
   * understood without opening it. `priceSummary` is prepared by the
   * subscriber ("₹1,150.00 per unit for 100 units") — the notification domain
   * formats no money of its own. Neither side is ever named: the buyer is not
   * identified to the supplier anywhere in procurement, and a notification is
   * not where that starts.
   */
  B2B_RFQ_SUBMITTED: {
    category: C.B2B,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['rfqNumber', 'lineCount', 'productName'],
    link: (data) => `/vendor/b2b/rfqs/${data.rfqId}`,
  },
  /**
   * A buyer opened a thread about one of this supplier's listings.
   *
   * IN_APP and EMAIL, the two channels this platform has. There is no WhatsApp
   * channel and this type does not pretend otherwise — see
   * `docs/NOTIFICATIONS.md` §15 on why none was built.
   *
   * THE ALLOWLIST CARRIES NO BUYER IDENTITY. A supplier learns that somebody
   * wants wholesale details and which listing they were reading. Who they are
   * is in the thread, behind the link, where the supplier is a participant —
   * not in a notification row and not in an email that may be forwarded.
   *
   * `conversationId` is absent from `variables` on purpose: it is needed to
   * BUILD the link and is not substituted into any text, so it travels in
   * `data` and is dropped before storage. Same arrangement as `rfqId` above.
   */
  B2B_PRODUCT_ENQUIRY: {
    category: C.B2B,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['productName', 'sku', 'productLabel'],
    link: (data) => `/vendor/messages/${data.conversationId}`,
  },
  B2B_RFQ_CLARIFICATION: {
    category: C.B2B,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['rfqNumber', 'productName'],
    link: (data) => `/b2b/rfqs/${data.rfqId}`,
  },
  B2B_CLARIFICATION_ANSWERED: {
    category: C.B2B,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['rfqNumber', 'productName'],
    link: (data) => `/vendor/b2b/rfqs/${data.rfqId}`,
  },
  B2B_RFQ_DECLINED: {
    category: C.B2B,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['rfqNumber', 'reason', 'productName'],
    link: (data) => `/b2b/rfqs/${data.rfqId}`,
  },
  B2B_RFQ_EXPIRED: {
    category: C.B2B,
    audience: R.CUSTOMER,
    channels: [IN_APP],
    variables: ['rfqNumber', 'productName'],
    link: (data) => `/b2b/rfqs/${data.rfqId}`,
  },
  B2B_RFQ_EXPIRED_SELLER: {
    category: C.B2B,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['rfqNumber', 'productName'],
    link: (data) => `/vendor/b2b/rfqs/${data.rfqId}`,
  },
  B2B_QUOTATION_SUBMITTED: {
    category: C.B2B,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['quotationNumber', 'rfqNumber', 'amount', 'productName', 'priceSummary'],
    link: (data) => `/b2b/rfqs/${data.rfqId}`,
  },
  B2B_QUOTATION_REVISED: {
    category: C.B2B,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['quotationNumber', 'amount', 'rfqNumber', 'productName', 'priceSummary'],
    link: (data) => `/b2b/rfqs/${data.rfqId}`,
  },
  /** The supplier agreed to the buyer's counter-offer; the buyer confirms the order. */
  B2B_COUNTER_ACCEPTED: {
    category: C.B2B,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['rfqNumber', 'productName', 'priceSummary', 'amount'],
    link: (data) => `/b2b/rfqs/${data.rfqId}`,
  },
  /** The buyer proposed different terms; the supplier is the one to move. */
  B2B_COUNTER_RECEIVED: {
    category: C.B2B,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['rfqNumber', 'productName', 'priceSummary', 'amount'],
    link: (data) => `/vendor/b2b/rfqs/${data.rfqId}`,
  },
  B2B_QUOTATION_ACCEPTED: {
    category: C.B2B,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['quotationNumber', 'orderNumber', 'productName'],
    link: (data) => `/vendor/b2b/orders/${data.orderId}`,
  },
  /** The buyer's own copy of an acceptance: the order it became. */
  B2B_QUOTE_ORDER_CREATED: {
    category: C.B2B,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['orderNumber', 'productName', 'amount'],
    link: (data) => `/b2b/orders/${data.orderId}`,
  },
  B2B_QUOTATION_REJECTED: {
    category: C.B2B,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['quotationNumber', 'reason', 'rfqNumber', 'productName'],
    link: (data) => `/vendor/b2b/rfqs/${data.rfqId}`,
  },
  B2B_QUOTATION_EXPIRED: {
    category: C.B2B,
    audience: R.CUSTOMER,
    channels: [IN_APP],
    variables: ['quotationNumber', 'rfqNumber', 'productName'],
    link: (data) => `/b2b/rfqs/${data.rfqId}`,
  },
  B2B_QUOTATION_EXPIRED_SELLER: {
    category: C.B2B,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['quotationNumber', 'rfqNumber', 'productName'],
    link: (data) => `/vendor/b2b/rfqs/${data.rfqId}`,
  },

  /* --- Disputes --------------------------------------------------------- */
  B2B_DISPUTE_OPENED: {
    category: C.DISPUTE,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    // NOTE: no evidence, no correspondence, no claim detail. A reason code and
    // a case number, and a link to the case itself. See L39.
    variables: ['disputeNumber', 'orderNumber', 'reason'],
    link: (data) => `/vendor/b2b/disputes/${data.disputeId}`,
  },
  B2B_DISPUTE_RESPONSE: {
    category: C.DISPUTE,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['disputeNumber'],
    link: (data) => `/b2b/disputes/${data.disputeId}`,
  },
  B2B_DISPUTE_RESOLVED: {
    category: C.DISPUTE,
    audience: R.CUSTOMER,
    channels: [IN_APP, EMAIL],
    variables: ['disputeNumber', 'outcome'],
    link: (data) => `/b2b/disputes/${data.disputeId}`,
  },

  /* --- Affiliate -------------------------------------------------------- */
  /**
   * To the APPLICANT. They hold no affiliate role yet (it comes with
   * approval), but the affiliate inbox is open to them for exactly this
   * (affiliate.routes.js, the notifications router).
   */
  AFFILIATE_APPLICATION_RECEIVED: {
    category: C.AFFILIATE,
    audience: R.AFFILIATE,
    channels: [IN_APP, EMAIL],
    variables: ['displayName'],
    link: () => '/affiliate',
  },
  AFFILIATE_APPROVED: {
    category: C.AFFILIATE,
    audience: R.AFFILIATE,
    channels: [IN_APP, EMAIL],
    variables: ['displayName'],
    link: () => '/affiliate',
  },
  AFFILIATE_REJECTED: {
    category: C.AFFILIATE,
    audience: R.AFFILIATE,
    channels: [IN_APP, EMAIL],
    variables: ['displayName', 'reason'],
  },
  AFFILIATE_SUSPENDED: {
    category: C.AFFILIATE,
    audience: R.AFFILIATE,
    channels: [IN_APP, EMAIL],
    variables: ['displayName', 'reason'],
  },
  AFFILIATE_REACTIVATED: {
    category: C.AFFILIATE,
    audience: R.AFFILIATE,
    channels: [IN_APP, EMAIL],
    variables: ['displayName'],
    link: () => '/affiliate',
  },
  /**
   * Commission notifications carry the ORDER NUMBER and the amount, never the
   * customer, never the seller, never the order id. Phase H made that choice
   * for the commission DTO; it holds here too.
   */
  AFFILIATE_COMMISSION_APPROVED: {
    category: C.AFFILIATE,
    audience: R.AFFILIATE,
    channels: [IN_APP],
    variables: ['orderNumber', 'amount'],
    link: () => '/affiliate/commissions',
  },
  AFFILIATE_COMMISSION_PAYABLE: {
    category: C.AFFILIATE,
    audience: R.AFFILIATE,
    channels: [IN_APP, EMAIL],
    variables: ['orderNumber', 'amount'],
    link: () => '/affiliate/payouts',
  },
  AFFILIATE_COMMISSION_REVERSED: {
    category: C.AFFILIATE,
    audience: R.AFFILIATE,
    channels: [IN_APP],
    variables: ['orderNumber', 'amount', 'reason'],
    link: () => '/affiliate/commissions',
  },

  /* --- Settlement ------------------------------------------------------- */
  SETTLEMENT_PAYABLE: {
    category: C.SETTLEMENT,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['amount'],
    link: () => '/vendor/settlements',
  },
  SETTLEMENT_REVERSED: {
    category: C.SETTLEMENT,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['orderNumber', 'amount', 'reason'],
    link: () => '/vendor/settlements',
  },

  /* --- Payout ----------------------------------------------------------- */
  PAYOUT_REQUESTED: {
    category: C.PAYOUT,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['payoutNumber', 'amount'],
    link: () => '/vendor/settlements',
  },
  PAYOUT_PAID: {
    category: C.PAYOUT,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    // The masked account only. Never the full number — it is not stored anyway.
    variables: ['payoutNumber', 'amount', 'maskedAccount'],
    link: () => '/vendor/settlements',
  },
  PAYOUT_FAILED: {
    category: C.PAYOUT,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['payoutNumber', 'amount', 'reason'],
    link: () => '/vendor/settlements',
  },

  /* --- Sponsored ads ---------------------------------------------------- */
  AD_CAMPAIGN_APPROVED: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['campaignName'],
    link: (data) => `/vendor/ads/${data.campaignId}`,
  },
  AD_CAMPAIGN_REJECTED: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['campaignName', 'reason'],
    link: (data) => `/vendor/ads/${data.campaignId}`,
  },
  AD_CAMPAIGN_PAUSED: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['campaignName', 'reason'],
    link: (data) => `/vendor/ads/${data.campaignId}`,
  },
  AD_CAMPAIGN_ENDED: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['campaignName', 'reason'],
    link: (data) => `/vendor/ads/${data.campaignId}`,
  },
  AD_BUDGET_EXHAUSTED: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['campaignName'],
    link: (data) => `/vendor/ads/${data.campaignId}`,
  },

  /* --- Sponsored placements (fixed-placement monthly auction) ------------ *
   *
   * VENDOR-ONLY, every one of them, and each concerns a single seller's own
   * auction, booking or payment. The variables carry the space, the month, the
   * seller's OWN winning amount and a deadline — never a rival's name, never a
   * rival's bid, never how many others bid. An advertiser learning what the
   * competition paid is a commercial leak, and a notification is the easiest
   * place to spill one.
   *
   * Links point at the surviving vendor routes. The pay-per-click screens these
   * replaced are gone, so a link to `/vendor/ads` would be a dead end.
   *
   * `winning`, `deadline` and `reason` are plain strings prepared by the
   * subscriber — the notification domain formats no money and does no
   * timezone arithmetic of its own.
   */
  SPACE_AUCTION_WON: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['spaceName', 'period', 'winning', 'deadline', 'hours'],
    link: () => '/vendor/ad-bookings',
  },
  SPACE_PAYMENT_DUE: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['spaceName', 'period', 'winning', 'deadline'],
    link: () => '/vendor/ad-bookings',
  },
  SPACE_PAYMENT_FAILED: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['spaceName', 'period', 'winning', 'deadline', 'reason'],
    link: () => '/vendor/ad-bookings',
  },
  SPACE_AWARD_EXPIRED: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['spaceName', 'period', 'winning'],
    link: () => '/vendor/ad-auctions',
  },
  SPACE_CONTENT_APPROVED: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['spaceName', 'period'],
    link: () => '/vendor/ad-bookings',
  },
  SPACE_CONTENT_REJECTED: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['spaceName', 'period', 'reason'],
    link: () => '/vendor/ad-bookings',
  },
  SPACE_PLACEMENT_LIVE: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['spaceName', 'period'],
    link: () => '/vendor/ad-bookings',
  },
  SPACE_PLACEMENT_ENDED: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['spaceName', 'period'],
    link: () => '/vendor/ad-bookings',
  },

  /* The bidding. `yourBid` is the recipient's OWN bid. `leading` is the amount
   * now in front — the same figure every vendor already sees on the auction
   * screen, and never whose it is.
   *
   * IN_APP ONLY for outbid: it can happen to one bidder many times in one
   * auction, and an email for each would be the flood the ADMIN_OPS types
   * avoid for the same reason. The other three happen once per auction. */
  SPACE_BID_OUTBID: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP],
    variables: ['spaceName', 'period', 'yourBid', 'leading'],
    link: (data) => (data.auctionId ? `/vendor/ad-auctions/${data.auctionId}` : '/vendor/ad-auctions'),
  },
  SPACE_AUCTION_CLOSING_SOON: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['spaceName', 'period', 'closes', 'yourBid'],
    link: (data) => (data.auctionId ? `/vendor/ad-auctions/${data.auctionId}` : '/vendor/ad-auctions'),
  },
  SPACE_AUCTION_LOST: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['spaceName', 'period', 'yourBid'],
    link: () => '/vendor/ad-auctions',
  },
  SPACE_PAYMENT_RECEIVED: {
    category: C.ADS,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['spaceName', 'period', 'amount'],
    link: () => '/vendor/ad-bookings',
  },

  /* --- Annual vendor platform fee ---------------------------------------
   *
   * PAYMENT category: money the seller owes or paid, never muted by email.
   * Each reminder is keyed by its due date and threshold, so an hourly sweep
   * sends each one once.
   */
  PLATFORM_FEE_REMINDER: {
    category: C.PAYMENT,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['amount', 'dueDate', 'days'],
    link: () => '/vendor/platform-fee',
  },
  PLATFORM_FEE_GRACE: {
    category: C.PAYMENT,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['amount', 'graceEndDate'],
    link: () => '/vendor/platform-fee',
  },
  PLATFORM_FEE_LAPSED: {
    category: C.PAYMENT,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['amount'],
    link: () => '/vendor/platform-fee',
  },
  PLATFORM_FEE_PAID: {
    category: C.PAYMENT,
    audience: R.VENDOR,
    channels: [IN_APP, EMAIL],
    variables: ['amount', 'paidThroughDate'],
    link: () => '/vendor/platform-fee',
  },

  /* --- Administrative operations ---------------------------------------- *
   *
   * IN_APP ONLY, all of them, and that is a deliberate choice rather than an
   * oversight. These fire on operational exceptions, which arrive in bursts —
   * a provider outage produces one per failed payout. Emailing every
   * administrator on every one turns the alert into noise within a week, and a
   * noisy alert is one nobody reads when it matters.
   */
  ADMIN_PAYOUT_FAILED: {
    category: C.ADMIN_OPS,
    audience: R.ADMIN,
    channels: [IN_APP],
    variables: ['payoutNumber', 'amount', 'reason'],
    link: () => '/admin/payouts',
  },
  ADMIN_PAYOUT_UNKNOWN: {
    category: C.ADMIN_OPS,
    audience: R.ADMIN,
    channels: [IN_APP],
    variables: ['payoutNumber', 'amount'],
    link: () => '/admin/reconciliation',
  },
  ADMIN_DISPUTE_OPENED: {
    category: C.ADMIN_OPS,
    audience: R.ADMIN,
    channels: [IN_APP],
    variables: ['disputeNumber', 'reason'],
    link: () => '/admin/disputes',
  },
  ADMIN_REPLACEMENT_REQUESTED: {
    category: C.ADMIN_OPS,
    audience: R.ADMIN,
    channels: [IN_APP],
    variables: ['requestNumber', 'orderNumber', 'reason'],
    link: (data) => `/admin/replacements/${data.replacementId}`,
  },
  ADMIN_BUYER_AWAITING_REVIEW: {
    category: C.ADMIN_OPS,
    audience: R.ADMIN,
    channels: [IN_APP],
    variables: ['businessName'],
    link: () => '/admin/business-buyers',
  },
  ADMIN_AFFILIATE_AWAITING_REVIEW: {
    category: C.ADMIN_OPS,
    audience: R.ADMIN,
    channels: [IN_APP],
    variables: ['displayName'],
    link: () => '/admin/affiliates',
  },
  ADMIN_SELLER_AWAITING_REVIEW: {
    category: C.ADMIN_OPS,
    audience: R.ADMIN,
    channels: [IN_APP],
    variables: ['businessName'],
    link: () => '/admin/sellers',
  },
  /** A submitted product waits for approval: the AI review held it, or none ran. */
  ADMIN_PRODUCT_AWAITING_REVIEW: {
    category: C.ADMIN_OPS,
    audience: R.ADMIN,
    channels: [IN_APP],
    variables: ['productName', 'businessName'],
    link: () => '/admin/products',
  },
  ADMIN_CATEGORY_AWAITING_REVIEW: {
    category: C.ADMIN_OPS,
    audience: R.ADMIN,
    channels: [IN_APP],
    variables: ['categoryName', 'businessName'],
    link: () => '/admin/categories',
  },
  ADMIN_CAMPAIGN_AWAITING_REVIEW: {
    category: C.ADMIN_OPS,
    audience: R.ADMIN,
    channels: [IN_APP],
    variables: ['campaignName'],
    link: () => '/admin/ads',
  },
});

/* ========================================================================== *
 * PUSH — added by RULE, not by hand  (Phase P C7)
 * ========================================================================== */

/**
 * Which categories are worth interrupting somebody for.
 *
 * A push is not another copy of an email. It buzzes a phone that may be in a
 * pocket, on a bedside table, or on a wrist — so the bar is "would a reasonable
 * person want to be interrupted by this?", not "is this true?".
 *
 * The categories below are all TIME-SENSITIVE and ACTIONABLE: money moved, an
 * order changed state, somebody is waiting on a reply, a dispute needs an
 * answer. The ones deliberately absent are just as considered:
 *
 *   CATALOG    a product was approved. It can wait for the app to be opened.
 *   SELLER     onboarding and verification. Not urgent to the minute.
 *   ADS        campaign lifecycle. A dashboard concern.
 *   ADMIN_OPS  operational alerts. Administrators use a console, and paging
 *              somebody's personal phone for a sweep failure is how push
 *              permission gets revoked.
 *
 * Applied as a RULE rather than by editing forty entries by hand, so a type
 * added later gets the right channels automatically and nobody has to remember.
 * The rule can only ADD push to a type — it never removes a declared channel.
 */
const PUSH_CATEGORIES = new Set([
  NOTIFICATION_CATEGORY.ACCOUNT,
  NOTIFICATION_CATEGORY.ORDER,
  NOTIFICATION_CATEGORY.PAYMENT,
  NOTIFICATION_CATEGORY.B2B,
  NOTIFICATION_CATEGORY.DISPUTE,
  NOTIFICATION_CATEGORY.PAYOUT,
  NOTIFICATION_CATEGORY.AFFILIATE,
]);

/**
 * Every type in a push-worthy category gains PUSH, keeping whatever it already
 * declared. A type that only ever wanted IN_APP keeps that, because the rule
 * reads the category and never overrides an explicit choice to stay quiet:
 * an IN_APP-only type is one somebody deliberately kept off external channels.
 */
for (const definition of Object.values(NOTIFICATION_TYPES)) {
  const wantsPush =
    PUSH_CATEGORIES.has(definition.category) &&
    definition.channels.includes(NOTIFICATION_CHANNEL.EMAIL);

  if (wantsPush && !definition.channels.includes(NOTIFICATION_CHANNEL.PUSH)) {
    definition.channels = Object.freeze([
      ...definition.channels,
      NOTIFICATION_CHANNEL.PUSH,
    ]);
  }
}

export const NOTIFICATION_TYPE_VALUES = Object.freeze(Object.keys(NOTIFICATION_TYPES));
export const NOTIFICATION_CHANNEL_VALUES = Object.freeze(Object.values(NOTIFICATION_CHANNEL));
export const NOTIFICATION_STATUS_VALUES = Object.freeze(Object.values(NOTIFICATION_STATUS));
export const DELIVERY_STATUS_VALUES = Object.freeze(Object.values(DELIVERY_STATUS));
export const NOTIFICATION_CATEGORY_VALUES = Object.freeze(Object.values(NOTIFICATION_CATEGORY));
export const RECIPIENT_TYPE_VALUES = Object.freeze(Object.values(RECIPIENT_TYPE));
export const FAILURE_KIND_VALUES = Object.freeze(Object.values(FAILURE_KIND));

/**
 * ==========================================================================
 *  WHAT A PUSH SAYS ON A LOCK SCREEN
 * ==========================================================================
 *
 * A push is read by whoever is holding the phone, on a lock screen, in a
 * notification shade, on a paired watch — before anybody has signed in. So it
 * never carries the in-app title or body, which contain order numbers,
 * amounts, names, and an administrator's reasons. It says only that there is
 * something to look at, in words chosen per category and fixed here, with no
 * variables at all. The full notification is in the app, behind sign-in and
 * the recipient check.
 */
export const PUSH_LOCK_SCREEN_TITLE = 'Marketplace';

const PUSH_LOCK_SCREEN_BODY = Object.freeze({
  [NOTIFICATION_CATEGORY.ACCOUNT]: 'There is an update to your account.',
  [NOTIFICATION_CATEGORY.ORDER]: 'There is an update to one of your orders.',
  [NOTIFICATION_CATEGORY.PAYMENT]: 'There is a payment update for you.',
  [NOTIFICATION_CATEGORY.B2B]: 'There is an update to one of your business requests.',
  [NOTIFICATION_CATEGORY.DISPUTE]: 'There is an update to one of your cases.',
  [NOTIFICATION_CATEGORY.PAYOUT]: 'There is an update about your payouts.',
  [NOTIFICATION_CATEGORY.AFFILIATE]: 'There is an update to your affiliate account.',
});

const PUSH_LOCK_SCREEN_DEFAULT = 'You have a new notification.';

/** The fixed, variable-free lock-screen text for a notification's category. */
export function pushLockScreenText(category) {
  const line = PUSH_LOCK_SCREEN_BODY[category] ?? PUSH_LOCK_SCREEN_DEFAULT;
  return { title: PUSH_LOCK_SCREEN_TITLE, body: `${line} Open the app to see it.` };
}

/** The catalogue row for a type, or undefined. Never throws — callers decide. */
export function typeDefinition(type) {
  return NOTIFICATION_TYPES[type];
}

/** Whether a category may be silenced by a recipient. */
export function isCriticalCategory(category) {
  return CRITICAL_CATEGORIES.includes(category);
}

export default NOTIFICATION_TYPES;
