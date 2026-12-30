/**
 * Status vocabularies from spec §67.
 *
 * Declared here as frozen constants so no module invents its own spelling of
 * 'READY_TO_SHIP'. The transition TABLES live with the service that owns each
 * entity — this file is the vocabulary, not the rules — except where an entity
 * has no module yet, in which case the table sits beside its vocabulary until
 * the module lands.
 *
 * Mirrored for display in `client/src/constants/status.js` when the seller UI
 * is built. Keep the two in sync.
 */

export const SELLER_STATUS = Object.freeze({
  PENDING: 'PENDING',
  UNDER_REVIEW: 'UNDER_REVIEW',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  CHANGES_REQUIRED: 'CHANGES_REQUIRED',
  SUSPENDED: 'SUSPENDED',
});

export const PRODUCT_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  PENDING_REVIEW: 'PENDING_REVIEW',
  APPROVED: 'APPROVED',
  PUBLISHED: 'PUBLISHED',
  REJECTED: 'REJECTED',
  SUSPENDED: 'SUSPENDED',
  ARCHIVED: 'ARCHIVED',
});

/**
 * RFQ lifecycle.
 *
 * Phase F added DRAFT and WITHDRAWN; the other eight names were already here
 * from §67 and were reused rather than renamed. The mapping from the generic
 * procurement vocabulary to this project's names, for anyone reading a spec
 * alongside the code:
 *
 *   DRAFT                 DRAFT                    (added in F)
 *   SUBMITTED             NEW                      sent, seller has not opened it
 *   VIEWED                VIEWED
 *   CLARIFICATION_REQUIRED CLARIFICATION_REQUESTED
 *   (working)             RESPONDING               seller is preparing a quote
 *   RESPONDED             QUOTED                   a quotation exists
 *   (bargaining)          NEGOTIATING
 *   WITHDRAWN             WITHDRAWN                (added in F) buyer pulled it
 *   EXPIRED               EXPIRED
 *   CLOSED                WON | LOST | REJECTED    three terminal outcomes, because
 *                                                  "closed" alone loses why
 */
export const RFQ_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  NEW: 'NEW',
  VIEWED: 'VIEWED',
  CLARIFICATION_REQUESTED: 'CLARIFICATION_REQUESTED',
  RESPONDING: 'RESPONDING',
  QUOTED: 'QUOTED',
  NEGOTIATING: 'NEGOTIATING',
  WITHDRAWN: 'WITHDRAWN',
  WON: 'WON',
  LOST: 'LOST',
  EXPIRED: 'EXPIRED',
  REJECTED: 'REJECTED',
});

export const QUOTE_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  SUBMITTED: 'SUBMITTED',
  VIEWED: 'VIEWED',
  NEGOTIATING: 'NEGOTIATING',
  REVISED: 'REVISED',
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED',
  EXPIRED: 'EXPIRED',
  WITHDRAWN: 'WITHDRAWN',
});

/**
 * Who authored a quotation version, and what kind of move it was.
 *
 * A seller's revision and a buyer's counter-offer are the SAME object: a set of
 * commercial terms proposed at a point in time. Modelling them as one chain is
 * what makes "what are the current terms?" have exactly one answer — two
 * parallel histories would be free to disagree about the agreed price, and the
 * order is built from that price.
 */
export const QUOTE_AUTHOR = Object.freeze({
  SELLER: 'SELLER',
  BUYER: 'BUYER',
});

export const QUOTE_VERSION_KIND = Object.freeze({
  /** The seller's opening response to an RFQ. */
  QUOTE: 'QUOTE',
  /** Either side proposing different terms. */
  COUNTER: 'COUNTER',
  /** The seller's last word. No further counter is accepted after it. */
  FINAL: 'FINAL',
});

/**
 * The procurement desk's list filters. Not stored statuses: each is a question
 * about where a request stands for the person looking at it, answered by
 * `services/rfqThread.service.js` from the RFQ, its quotation and the version
 * chain.
 */
export const RFQ_VIEW_VALUES = Object.freeze([
  'all',
  'action',
  'waiting',
  'negotiating',
  'accepted',
  'rejected',
  'completed',
]);

export const PURCHASE_ORDER_STATUS = Object.freeze({
  CREATED: 'CREATED',
  PENDING_SELLER_REVIEW: 'PENDING_SELLER_REVIEW',
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
  CONVERTED_TO_ORDER: 'CONVERTED_TO_ORDER',
});

export const ORDER_STATUS = Object.freeze({
  PENDING: 'PENDING',
  PAYMENT_PENDING: 'PAYMENT_PENDING',
  PAYMENT_VERIFIED: 'PAYMENT_VERIFIED',
  CONFIRMED: 'CONFIRMED',
  PROCESSING: 'PROCESSING',
  PACKED: 'PACKED',
  READY_TO_SHIP: 'READY_TO_SHIP',
  SHIPPED: 'SHIPPED',
  IN_TRANSIT: 'IN_TRANSIT',
  DELIVERED: 'DELIVERED',
  BUYER_CONFIRMED: 'BUYER_CONFIRMED',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  /**
   * Added in Phase G. The buyer has asked for money back on an order that has
   * gone too far to simply cancel. Cancellation and refund are different acts:
   * cancelling stops an order that has not happened yet, refunding unwinds one
   * that has. Collapsing them would mean a delivered order could be "cancelled"
   * and its stock silently put back on the shelf.
   */
  REFUND_REQUESTED: 'REFUND_REQUESTED',
  RETURNED: 'RETURNED',
  REFUNDED: 'REFUNDED',
  DISPUTED: 'DISPUTED',
});

/**
 * Phase G — B2B dispute lifecycle.
 *
 * OPEN and SELLER_RESPONDED are the two states Phase G can reach on its own.
 * UNDER_REVIEW, RESOLVED and REJECTED need an administrator to decide, and the
 * admin console is Phase J — the states are declared here so the transition
 * table is complete and the service seam for resolution already exists, not
 * because Phase G drives them.
 */
export const DISPUTE_STATUS = Object.freeze({
  OPEN: 'OPEN',
  SELLER_RESPONDED: 'SELLER_RESPONDED',
  UNDER_REVIEW: 'UNDER_REVIEW',
  RESOLVED: 'RESOLVED',
  REJECTED: 'REJECTED',
  CLOSED: 'CLOSED',
});

/** Why a buyer raised it. A closed set, because free text cannot be reported on. */
export const DISPUTE_REASON = Object.freeze({
  NOT_DELIVERED: 'NOT_DELIVERED',
  DAMAGED: 'DAMAGED',
  WRONG_ITEM: 'WRONG_ITEM',
  QUANTITY_SHORT: 'QUANTITY_SHORT',
  QUALITY: 'QUALITY',
  LATE: 'LATE',
  OTHER: 'OTHER',
});

/**
 * How a dispute ended. Set only by an administrator (Phase J); Phase G stores
 * the field and leaves it null, so the resolution seam needs no schema change
 * later.
 */
export const DISPUTE_OUTCOME = Object.freeze({
  BUYER_FAVOURED: 'BUYER_FAVOURED',
  SELLER_FAVOURED: 'SELLER_FAVOURED',
  PARTIAL: 'PARTIAL',
  WITHDRAWN: 'WITHDRAWN',
});

/**
 * Retail (B2C) product replacement requests — the 7-day replacement window.
 *
 * A request asks the SELLER for a replacement of one delivered order line. It
 * moves no money and never changes the order's own status; see
 * services/replacement.service.js and docs/REPLACEMENTS_API.md.
 *
 * REJECTED and COMPLETED are the two ends. Everything else is "active", and
 * while a request is active the order's seller earnings are not released.
 */
export const REPLACEMENT_STATUS = Object.freeze({
  REQUESTED: 'REQUESTED',
  UNDER_REVIEW: 'UNDER_REVIEW',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  PICKUP_SCHEDULED: 'PICKUP_SCHEDULED',
  REPLACEMENT_DISPATCHED: 'REPLACEMENT_DISPATCHED',
  COMPLETED: 'COMPLETED',
});

/** The states a replacement request is still open in. */
export const REPLACEMENT_ACTIVE_STATUSES = Object.freeze([
  REPLACEMENT_STATUS.REQUESTED,
  REPLACEMENT_STATUS.UNDER_REVIEW,
  REPLACEMENT_STATUS.APPROVED,
  REPLACEMENT_STATUS.PICKUP_SCHEDULED,
  REPLACEMENT_STATUS.REPLACEMENT_DISPATCHED,
]);

/** Why the customer wants a replacement. A closed set, like dispute reasons. */
export const REPLACEMENT_REASON = Object.freeze({
  DAMAGED: 'DAMAGED',
  /** Defective or not working. */
  DEFECTIVE: 'DEFECTIVE',
  WRONG_ITEM: 'WRONG_ITEM',
  /** Missing parts or accessories. */
  MISSING_PARTS: 'MISSING_PARTS',
  OTHER: 'OTHER',
});

export const PAYMENT_STATUS = Object.freeze({
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  VERIFIED: 'VERIFIED',
  FAILED: 'FAILED',
  REFUNDED: 'REFUNDED',
  SETTLED: 'SETTLED',
});

/**
 * Phase E — the lifecycle of ONE payment attempt.
 *
 * Deliberately NOT the same vocabulary as PAYMENT_STATUS above. That one is the
 * order's own summary view ("has this order been paid for?"), lives on Order,
 * and is read by the order state machine. This one belongs to a single Payment
 * document, and an order may legitimately own several of them: a card that was
 * declined, then a UPI attempt that succeeded. Collapsing the two into one enum
 * would mean either an order with two payment states or a payment that has to
 * describe an order.
 *
 * Mapping applied by paymentService when an attempt settles:
 *   PAID     -> order.paymentStatus VERIFIED
 *   FAILED   -> order.paymentStatus FAILED   (order stays retryable)
 *   REFUNDED -> order.paymentStatus REFUNDED
 */
export const PAYMENT_TXN_STATUS = Object.freeze({
  INITIATED: 'INITIATED',
  PENDING: 'PENDING',
  PAID: 'PAID',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  REFUNDED: 'REFUNDED',
});

/** How the buyer chose to pay. The provider decides which it actually supports. */
export const PAYMENT_METHOD = Object.freeze({
  CARD: 'CARD',
  UPI: 'UPI',
  NETBANKING: 'NETBANKING',
  WALLET: 'WALLET',
  COD: 'COD',
});

export const REFUND_STATUS = Object.freeze({
  PENDING: 'PENDING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
});

export const SHIPMENT_STATUS = Object.freeze({
  PENDING: 'PENDING',
  READY: 'READY',
  PICKED_UP: 'PICKED_UP',
  IN_TRANSIT: 'IN_TRANSIT',
  OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY',
  DELIVERED: 'DELIVERED',
  FAILED: 'FAILED',
  RETURNED: 'RETURNED',
});

/**
 * Phase H — affiliate account lifecycle.
 *
 * Deliberately the same shape as SELLER_STATUS above: a person applies, an
 * administrator decides, and a live account can be suspended. Reusing the shape
 * rather than the constant keeps the two independent — an affiliate is not a
 * seller and must never inherit a seller's transitions.
 */
export const AFFILIATE_STATUS = Object.freeze({
  PENDING: 'PENDING',
  ACTIVE: 'ACTIVE',
  SUSPENDED: 'SUSPENDED',
  REJECTED: 'REJECTED',
  CLOSED: 'CLOSED',
});

/**
 * Phase H — the life of one commission.
 *
 * PENDING    the order was paid; the money is earned but not yet safe.
 * APPROVED   the goods were delivered, so the sale is real.
 * PAYABLE    the return window has closed; it can be paid out.
 * PAID       Phase K settled it. Phase H never sets this.
 * REVERSED   the order was cancelled or refunded, in whole or in part.
 * CANCELLED  the commission was voided before it was ever earned.
 *
 * The gap between APPROVED and PAYABLE is the return window, and it exists
 * because paying a commission on goods that come back is how an affiliate
 * programme loses money to returns fraud.
 */
export const COMMISSION_STATUS = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  PAYABLE: 'PAYABLE',
  PAID: 'PAID',
  REVERSED: 'REVERSED',
  CANCELLED: 'CANCELLED',
});

/** How an attribution ended up on a customer. */
export const REFERRAL_STATUS = Object.freeze({
  /** Inside its window and eligible to attribute an order. */
  ACTIVE: 'ACTIVE',
  /** Attributed an order. Kept, because it is the evidence for a commission. */
  CONVERTED: 'CONVERTED',
  /** The window passed without an order. */
  EXPIRED: 'EXPIRED',
  /** Replaced by a later referral. LAST VALID REFERRAL WINS. */
  SUPERSEDED: 'SUPERSEDED',
});

/**
 * Phase I — sponsored campaign lifecycle.
 *
 * APPROVED and ACTIVE are deliberately different states. APPROVED means an
 * administrator said yes; ACTIVE means the campaign is actually serving. A
 * campaign approved on Monday for a Friday start is APPROVED all week, and
 * collapsing the two would mean either serving it early or having no way to
 * say "yes, but not yet".
 *
 * There is no separate BUDGET_EXHAUSTED state. A campaign that runs out of
 * money is ENDED with `endReason: 'BUDGET_EXHAUSTED'` — the outcome is the
 * same (it stops serving, it stays readable for reporting) and a second
 * terminal state would double every "is this finished?" check in the codebase.
 */
export const CAMPAIGN_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  SUBMITTED: 'SUBMITTED',
  APPROVED: 'APPROVED',
  ACTIVE: 'ACTIVE',
  PAUSED: 'PAUSED',
  ENDED: 'ENDED',
  REJECTED: 'REJECTED',
});

/** What a campaign points at. Deliberately two options, not a targeting engine. */
export const CAMPAIGN_TARGET = Object.freeze({
  PRODUCT: 'PRODUCT',
  CATEGORY: 'CATEGORY',
});

/**
 * How a campaign is charged.
 *
 * CPC only in this phase. CPM is declared so the field is not a boolean that
 * has to be widened later, and so the pricing branch exists in one place; the
 * service refuses anything it cannot actually charge.
 */
export const AD_PRICING_MODEL = Object.freeze({
  CPC: 'CPC',
  CPM: 'CPM',
});

/**
 * The models the service can actually take money for.
 *
 * The refusal promised just above was never written down anywhere, so a CPM
 * campaign was accepted, approved, served and clicked — and charged nothing,
 * because `chargeFor` has no CPM branch to charge with. Its budget never fell,
 * so it never exhausted, so it never ended: advertising delivered free, for
 * ever, with the spend counter reading zero the whole time.
 *
 * Declared here, beside the vocabulary it constrains, so the serving side and
 * the campaign side cannot disagree about what is billable. Adding a real CPM
 * accumulator later means adding CPM here, in one place, next to the branch
 * that charges it.
 */
export const CHARGEABLE_AD_PRICING_MODELS = Object.freeze([AD_PRICING_MODEL.CPC]);

/** Can this campaign be charged for what it delivers? */
export const isChargeablePricingModel = (pricingModel) =>
  CHARGEABLE_AD_PRICING_MODELS.includes(pricingModel);

/** What was recorded against a placement. */
export const AD_EVENT_TYPE = Object.freeze({
  IMPRESSION: 'IMPRESSION',
  CLICK: 'CLICK',
});

/** Why a campaign stopped. Kept separately from the status, which is just ENDED. */
export const CAMPAIGN_END_REASON = Object.freeze({
  BUDGET_EXHAUSTED: 'BUDGET_EXHAUSTED',
  SCHEDULE_ELAPSED: 'SCHEDULE_ELAPSED',
  SELLER_ENDED: 'SELLER_ENDED',
  ADMIN_ENDED: 'ADMIN_ENDED',
});

/* -------------------------------------------------------------------------- *
 * FIXED-PLACEMENT SPONSORED SPACES — the monthly auction system.
 *
 * Deliberately separate from the CPC vocabulary above. A SPACE is a location
 * the platform sells for a month at a fixed price decided by auction; a
 * CAMPAIGN is the older pay-per-click product. They share the word "sponsored"
 * and nothing else, and folding them into one set of statuses would mean every
 * reader having to work out which system a value belongs to.
 * -------------------------------------------------------------------------- */

/**
 * Which page a sponsored space sits on.
 *
 * Two values, not a page-builder. HOME is the storefront landing page; CATEGORY
 * is one category's listing page, and such a space names the category it
 * belongs to. A space is one or the other, never both — `SponsoredSpace`
 * refuses an incoherent pairing on the document itself.
 */
export const SPACE_PLACEMENT = Object.freeze({
  HOME: 'HOME',
  CATEGORY: 'CATEGORY',
});

/**
 * The monthly auction for one sponsored space.
 *
 *   SCHEDULED -> OPEN -> CLOSED -> AWARDED | UNSOLD
 *
 * AWARDED can fall back to CLOSED when a winner does not settle in time, so the
 * next highest bidder can be awarded instead; CANCELLED is reachable from any
 * live state and is terminal. UNSOLD means no bid reached the reserve, and the
 * slot simply stays empty.
 */
export const AUCTION_STATUS = Object.freeze({
  SCHEDULED: 'SCHEDULED',
  OPEN: 'OPEN',
  CLOSED: 'CLOSED',
  AWARDED: 'AWARDED',
  UNSOLD: 'UNSOLD',
  CANCELLED: 'CANCELLED',
});

/**
 * What the auction decided about one bid.
 *
 * EXPIRED_UNPAID is not the same as LOST: it marks a bid that WON and then
 * lapsed because the vendor did not settle inside the payment window. Keeping
 * them apart is what lets the award sweep skip a lapsed bidder without
 * re-offering them the slot they already let go.
 */
export const SPACE_BID_STATUS = Object.freeze({
  PLACED: 'PLACED',
  OUTBID: 'OUTBID',
  WON: 'WON',
  LOST: 'LOST',
  EXPIRED_UNPAID: 'EXPIRED_UNPAID',
});

/**
 * A won space-month, and the three independent things that can be true of it.
 *
 * THREE AXES RATHER THAN ONE FUSED STATUS, because payment, approval and
 * display genuinely move independently: a booking can be PAID, SUBMITTED and
 * SCHEDULED at the same time. Folding them into one enum would produce a
 * combinatorial list nobody can reason about, and every reader would have to
 * remember which combinations are legal.
 */
export const BOOKING_PAYMENT_STATUS = Object.freeze({
  PENDING: 'PENDING',
  PAID: 'PAID',
  FAILED: 'FAILED',
  REFUNDED: 'REFUNDED',
});

export const BOOKING_APPROVAL_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  SUBMITTED: 'SUBMITTED',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
});

export const BOOKING_DISPLAY_STATUS = Object.freeze({
  SCHEDULED: 'SCHEDULED',
  LIVE: 'LIVE',
  ENDED: 'ENDED',
  CANCELLED: 'CANCELLED',
});

export const CONVERSATION_STATUS = Object.freeze({
  ACTIVE: 'ACTIVE',
  ARCHIVED: 'ARCHIVED',
  RESTRICTED: 'RESTRICTED',
  CLOSED: 'CLOSED',
});

export const MESSAGE_STATUS = Object.freeze({
  SENDING: 'SENDING',
  SENT: 'SENT',
  DELIVERED: 'DELIVERED',
  READ: 'READ',
  FAILED: 'FAILED',
  MODERATED: 'MODERATED',
});

/* ========================================================================== *
 * Phase K — settlement and payout
 * ========================================================================== */

/**
 * Who a financial movement belongs to.
 *
 * SELLER and AFFILIATE balances are kept strictly SEPARATE — one seller's
 * payable can never be paid out against an affiliate's commission, and the
 * ledger carries this on every entry so a query can never accidentally mix
 * them.
 *
 * There is deliberately no PLATFORM payee. The marketplace's own revenue is not
 * a balance somebody collects; it is the `PLATFORM_FEE` entries, which sit on
 * the SELLER's ledger as deductions because that is what they are. "What did we
 * earn" is a query by entry TYPE, and keeping it that way means a seller's
 * balance is simply the signed sum of their own rows — one rule, no exceptions
 * to remember.
 */
export const PAYEE_TYPE = Object.freeze({
  SELLER: 'SELLER',
  AFFILIATE: 'AFFILIATE',
});

/**
 * What a ledger entry represents.
 *
 * Every type is a real financial event with a source. There are deliberately no
 * zero-value counter entries: this is an auditable marketplace settlement
 * ledger, not a general ledger, and inventing balancing rows nobody reads would
 * make it harder to audit rather than easier.
 */
export const LEDGER_ENTRY_TYPE = Object.freeze({
  /** Merchandise a seller sold, net of any allocated order discount. */
  SELLER_EARNING: 'SELLER_EARNING',
  /** The marketplace's commission on that sale. */
  PLATFORM_FEE: 'PLATFORM_FEE',
  /** Goods came back. Reduces what the seller is owed. */
  SELLER_REVERSAL: 'SELLER_REVERSAL',
  /** The fee on reversed goods, returned. The platform keeps no fee on a refund. */
  PLATFORM_FEE_REVERSAL: 'PLATFORM_FEE_REVERSAL',
  /**
   * Advertising the seller ran and owes for.
   *
   * Postpaid: a campaign declares a budget but pays nothing up front, so every
   * billable click is credit extended. Booked as a DEBIT for the same reason
   * PLATFORM_FEE is — money the seller owes the platform, netted against their
   * next payout, and a negative balance is this ledger's existing way of
   * saying "recoverable debt".
   */
  AD_SPEND: 'AD_SPEND',
  /**
   * The affiliate commission on a sale, funded by its seller. A DEBIT, like
   * PLATFORM_FEE: the platform pays the affiliate and recovers it from the
   * seller's proceeds (or, for seller-held cash on delivery, from the seller's
   * balance). Not platform revenue — the platform takes no product commission.
   */
  AFFILIATE_DEDUCTION: 'AFFILIATE_DEDUCTION',
  /** The affiliate deduction on goods that came back, returned to the seller. */
  AFFILIATE_DEDUCTION_REVERSAL: 'AFFILIATE_DEDUCTION_REVERSAL',
});

export const LEDGER_DIRECTION = Object.freeze({
  /** Increases what the payee is owed. */
  CREDIT: 'CREDIT',
  /** Decreases it. */
  DEBIT: 'DEBIT',
});

/**
 * Where an entry sits in the settlement lifecycle.
 *
 * The entry's FINANCIAL CONTENT never changes — amount, direction, type and
 * references are immutable and a pre-hook refuses to update them. This is the
 * one mutable axis, and it is a state machine:
 *
 *   HELD -> PAYABLE -> PROCESSING -> PAID
 *                          |
 *                          +-------> PAYABLE   (payout failed; recoverable)
 *
 * Notice there is no REVERSED state. A refund does not retract an entry — it
 * writes a compensating DEBIT that nets against the balance, and the original
 * keeps its own lifecycle untouched. That is what makes the arithmetic hold in
 * every case without a special path: whether the seller has been paid or not,
 * the answer is the signed sum of their rows. See docs/SETTLEMENT.md.
 */
export const LEDGER_STATE = Object.freeze({
  /** Earned, inside the settlement hold window. Not yet claimable. */
  HELD: 'HELD',
  /** Hold elapsed. Counts toward the payable balance. */
  PAYABLE: 'PAYABLE',
  /** Claimed by a payout that has not yet completed. */
  PROCESSING: 'PROCESSING',
  /** Paid out. Terminal. */
  PAID: 'PAID',
});

/**
 * Payout lifecycle.
 *
 *   REQUESTED -> PROCESSING -> PAID
 *                    |
 *                    +-------> FAILED    (funds return to PAYABLE)
 *                    |
 *                    +-------> UNKNOWN   (provider did not say; NOT recoverable
 *                                         automatically — see K23)
 *   REQUESTED -> CANCELLED
 *
 * UNKNOWN is the state that exists because the dangerous thing a payout system
 * can do is guess. A provider that times out may or may not have sent the
 * money; assuming failure risks paying twice, assuming success risks never
 * paying at all. So it parks in UNKNOWN, keeps its claim on the funds, and
 * waits for a human or a successful verify.
 */
export const PAYOUT_STATUS = Object.freeze({
  REQUESTED: 'REQUESTED',
  PROCESSING: 'PROCESSING',
  PAID: 'PAID',
  FAILED: 'FAILED',
  UNKNOWN: 'UNKNOWN',
  CANCELLED: 'CANCELLED',
});

/**
 * Whether a payout destination may actually be paid to.
 *
 * A destination is not payable the moment somebody types an account number. It
 * is registered with the provider, which returns a beneficiary token; only then
 * is it VERIFIED.
 */
export const PAYOUT_DESTINATION_STATUS = Object.freeze({
  UNVERIFIED: 'UNVERIFIED',
  PENDING: 'PENDING',
  VERIFIED: 'VERIFIED',
  REJECTED: 'REJECTED',
});

/** Selling channels (§5). A channel is a property of an account and a listing. */
export const CHANNELS = Object.freeze({
  B2C: 'B2C',
  B2B: 'B2B',
});

export const CHANNEL_VALUES = Object.freeze(Object.values(CHANNELS));

/** Inventory mode (§43, decision C5). Stored explicitly, never inferred. */
export const INVENTORY_MODE = Object.freeze({
  SHARED: 'SHARED',
  SPLIT: 'SPLIT',
});

const values = (object) => Object.freeze(Object.values(object));

export const SELLER_STATUS_VALUES = values(SELLER_STATUS);
export const PRODUCT_STATUS_VALUES = values(PRODUCT_STATUS);
export const RFQ_STATUS_VALUES = values(RFQ_STATUS);
export const QUOTE_STATUS_VALUES = values(QUOTE_STATUS);
export const QUOTE_AUTHOR_VALUES = values(QUOTE_AUTHOR);
export const QUOTE_VERSION_KIND_VALUES = values(QUOTE_VERSION_KIND);
export const PURCHASE_ORDER_STATUS_VALUES = values(PURCHASE_ORDER_STATUS);
export const ORDER_STATUS_VALUES = values(ORDER_STATUS);
export const PAYMENT_STATUS_VALUES = values(PAYMENT_STATUS);
export const PAYMENT_TXN_STATUS_VALUES = values(PAYMENT_TXN_STATUS);
export const PAYMENT_METHOD_VALUES = values(PAYMENT_METHOD);
export const REFUND_STATUS_VALUES = values(REFUND_STATUS);
export const DISPUTE_STATUS_VALUES = values(DISPUTE_STATUS);
export const DISPUTE_REASON_VALUES = values(DISPUTE_REASON);
export const DISPUTE_OUTCOME_VALUES = values(DISPUTE_OUTCOME);
export const REPLACEMENT_STATUS_VALUES = values(REPLACEMENT_STATUS);
export const REPLACEMENT_REASON_VALUES = values(REPLACEMENT_REASON);
export const SHIPMENT_STATUS_VALUES = values(SHIPMENT_STATUS);
export const CAMPAIGN_STATUS_VALUES = values(CAMPAIGN_STATUS);
export const CAMPAIGN_TARGET_VALUES = values(CAMPAIGN_TARGET);
export const AD_PRICING_MODEL_VALUES = values(AD_PRICING_MODEL);
export const AD_EVENT_TYPE_VALUES = values(AD_EVENT_TYPE);
export const CAMPAIGN_END_REASON_VALUES = values(CAMPAIGN_END_REASON);
export const SPACE_PLACEMENT_VALUES = values(SPACE_PLACEMENT);
export const AUCTION_STATUS_VALUES = values(AUCTION_STATUS);
export const SPACE_BID_STATUS_VALUES = values(SPACE_BID_STATUS);
export const BOOKING_PAYMENT_STATUS_VALUES = values(BOOKING_PAYMENT_STATUS);
export const BOOKING_APPROVAL_STATUS_VALUES = values(BOOKING_APPROVAL_STATUS);
export const BOOKING_DISPLAY_STATUS_VALUES = values(BOOKING_DISPLAY_STATUS);
export const AFFILIATE_STATUS_VALUES = values(AFFILIATE_STATUS);
export const COMMISSION_STATUS_VALUES = values(COMMISSION_STATUS);
export const REFERRAL_STATUS_VALUES = values(REFERRAL_STATUS);
export const CONVERSATION_STATUS_VALUES = values(CONVERSATION_STATUS);
export const MESSAGE_STATUS_VALUES = values(MESSAGE_STATUS);
export const INVENTORY_MODE_VALUES = values(INVENTORY_MODE);

/**
 * Who stands behind a product's warranty: the brand that made it, or the
 * seller who sold it. Recorded by the seller; the marketplace only displays it.
 */
export const WARRANTY_PROVIDER = Object.freeze({
  MANUFACTURER: 'MANUFACTURER',
  SELLER: 'SELLER',
});
export const WARRANTY_PROVIDER_VALUES = values(WARRANTY_PROVIDER);
export const PAYEE_TYPE_VALUES = values(PAYEE_TYPE);
export const LEDGER_ENTRY_TYPE_VALUES = values(LEDGER_ENTRY_TYPE);
export const LEDGER_DIRECTION_VALUES = values(LEDGER_DIRECTION);
export const LEDGER_STATE_VALUES = values(LEDGER_STATE);
export const PAYOUT_STATUS_VALUES = values(PAYOUT_STATUS);
export const PAYOUT_DESTINATION_STATUS_VALUES = values(PAYOUT_DESTINATION_STATUS);
