import { Router } from 'express';
import { authenticate } from '../../../middleware/authenticate.js';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import { searchLimiter } from '../../../middleware/rateLimiter.js';
import { rejectContactDetails, BUYER_NEGOTIATION_FIELDS } from '../../b2b/contactDetailsGuard.js';
import * as controller from './buyerB2B.controller.js';
import * as orders from './buyerOrders.controller.js';
import * as catalog from './buyerCatalog.controller.js';
import * as banners from '../../banners/banners.controller.js';
import {
  listWholesaleProductsSchema,
  wholesaleProductIdSchema,
} from './buyerCatalog.validation.js';
import {
  createRfqSchema,
  listRfqSchema,
  rfqIdSchema,
  withdrawRfqSchema,
  answerClarificationSchema,
  quotationIdSchema,
  counterQuotationSchema,
  rejectQuotationSchema,
  acceptQuotationSchema,
  conversationIdSchema,
  listConversationsSchema,
  listMessagesSchema,
  openConversationSchema,
  sendMessageSchema,
  attachmentSchema,
} from '../../b2b/b2b.validation.js';
import { listBuyerQuotationSchema } from './buyerQuotations.validation.js';
import {
  orderIdSchema,
  shipmentIdSchema,
  disputeIdSchema,
  evidenceSchema,
  listOrdersSchema,
  cancelSchema,
  confirmDeliverySchema,
  requestRefundSchema,
  openDisputeSchema,
  respondToDisputeSchema,
  withdrawDisputeSchema,
  listDisputesSchema,
} from '../../b2b/fulfillment.validation.js';

/**
 * /api/v1/customer/b2b — the buyer's procurement surface. Person 1.
 *
 * PERMISSIONS, NOT ROLE NAMES
 * ---------------------------
 * `B2B_QUOTE_REQUEST` guards the RFQ and quotation routes; `CHAT_READ` and
 * `CHAT_SEND` guard the conversation routes. Both belong to the B2B_BUYER
 * bundle. Nothing checks `roles.includes('B2B_BUYER')` — an account can hold
 * several roles, and the audience of a request is decided by the URL it chose,
 * not by what its owner also happens to be.
 *
 * Ordering note: the static `/quotations/compare/:rfqId` sits before
 * `/quotations/:quotationId`, or "compare" would be read as a quotation id.
 */

const router = Router();

router.use(authenticate);

/* --- Becoming a business buyer --------------------------------------------- */

/**
 * Authenticated, and nothing more — on purpose. Every other route below asks
 * for a permission the caller must already hold; this is the one that GIVES
 * the business buyer permissions, so it cannot require them. It acts on the
 * caller's own account only (the controller passes `req.auth.userId` and reads
 * no id from the request), and grants exactly what choosing "Business buyer" at
 * signup grants. See services/businessBuyer.service.js.
 */
router.post('/register', controller.registerBuyer);

/* --- Wholesale catalogue --------------------------------------------------- */

/**
 * What a buyer can find and ask a quote for — the "RFQ product picker" of
 * PRODUCT_SERVICE_CONTRACT.md §9.
 *
 * B2B_CATALOG_READ, NOT B2B_QUOTE_REQUEST.
 * ----------------------------------------
 * These two routes used to carry the same permission as the RFQ routes they
 * feed, on the reasoning that a retail-only account has no quote to request.
 * The reasoning held for the ACTIONS and not for the LOOKING: it made the
 * wholesale marketplace unreachable for everybody who was not already a B2B
 * buyer, including the one audience most likely to want to become one. A
 * customer, a seller and an affiliate all have honest reasons to see what is
 * offered wholesale.
 *
 * So browsing is its own right, held by every authenticated account, and every
 * route below this block still requires B2B_QUOTE_REQUEST. Looking costs
 * nothing; asking for a quote, negotiating and ordering are unchanged.
 *
 * Still authenticated, deliberately. Wholesale tier pricing and payment terms
 * are commercial information — open to the signed-in, not to the world.
 *
 * `searchLimiter` on the listing, as on the storefront's: it turns a free-text
 * term into a regex query.
 */
router.get(
  '/products',
  authorize(PERMISSIONS.B2B_CATALOG_READ),
  searchLimiter,
  validate({ query: listWholesaleProductsSchema }),
  catalog.listProducts,
);

router.get(
  '/products/:productId',
  authorize(PERMISSIONS.B2B_CATALOG_READ),
  validate({ params: wholesaleProductIdSchema }),
  catalog.getProduct,
);

/**
 * The Wholesale Home's banners — under the same sign-in and right as the
 * catalogue they advertise. The retail Home's list stays public at
 * /catalog/banners.
 */
router.get('/banners', authorize(PERMISSIONS.B2B_CATALOG_READ), banners.listLiveWholesaleBanners);

/* --- RFQ ------------------------------------------------------------------ */

router
  .route('/rfqs')
  .get(
    authorize(PERMISSIONS.B2B_QUOTE_REQUEST),
    validate({ query: listRfqSchema }),
    controller.listRfqs,
  )
  .post(
    authorize(PERMISSIONS.B2B_QUOTE_REQUEST),
    validate({ body: createRfqSchema }),
    rejectContactDetails(BUYER_NEGOTIATION_FIELDS.createRfq),
    controller.createRfq,
  );

// Static segment before `/:rfqId`.
router.get('/rfqs/summary', authorize(PERMISSIONS.B2B_QUOTE_REQUEST), controller.rfqSummary);

router.get(
  '/rfqs/:rfqId',
  authorize(PERMISSIONS.B2B_QUOTE_REQUEST),
  validate({ params: rfqIdSchema }),
  controller.getRfq,
);

router.post(
  '/rfqs/:rfqId/submit',
  authorize(PERMISSIONS.B2B_QUOTE_REQUEST),
  validate({ params: rfqIdSchema }),
  controller.submitRfq,
);

router.post(
  '/rfqs/:rfqId/withdraw',
  authorize(PERMISSIONS.B2B_QUOTE_REQUEST),
  validate({ params: rfqIdSchema, body: withdrawRfqSchema }),
  controller.withdrawRfq,
);

router.post(
  '/rfqs/:rfqId/clarifications/answer',
  authorize(PERMISSIONS.B2B_QUOTE_REQUEST),
  validate({ params: rfqIdSchema, body: answerClarificationSchema }),
  rejectContactDetails(BUYER_NEGOTIATION_FIELDS.answerClarification),
  controller.answerClarification,
);

/* --- Quotations ----------------------------------------------------------- */

/**
 * The buyer's own quotations.
 *
 * Validated with the BUYER's schema, not the shared one: the supplier's list
 * may filter by DRAFT and this one may not, because an unsent quotation is not
 * the buyer's to read (buyerQuotations.validation.js).
 */
router.get(
  '/quotations',
  authorize(PERMISSIONS.B2B_QUOTE_REQUEST),
  validate({ query: listBuyerQuotationSchema }),
  controller.listQuotations,
);

// Static segment first — see the ordering note above.
router.get(
  '/quotations/compare/:rfqId',
  authorize(PERMISSIONS.B2B_QUOTE_REQUEST),
  validate({ params: rfqIdSchema }),
  controller.compareQuotations,
);

router.get(
  '/quotations/:quotationId',
  authorize(PERMISSIONS.B2B_QUOTE_REQUEST),
  validate({ params: quotationIdSchema }),
  controller.getQuotation,
);

router.post(
  '/quotations/:quotationId/counter',
  authorize(PERMISSIONS.B2B_QUOTE_REQUEST),
  validate({ params: quotationIdSchema, body: counterQuotationSchema }),
  rejectContactDetails(BUYER_NEGOTIATION_FIELDS.counterQuotation),
  controller.counterQuotation,
);

router.post(
  '/quotations/:quotationId/reject',
  authorize(PERMISSIONS.B2B_QUOTE_REQUEST),
  validate({ params: quotationIdSchema, body: rejectQuotationSchema }),
  rejectContactDetails(BUYER_NEGOTIATION_FIELDS.rejectQuotation),
  controller.rejectQuotation,
);

/**
 * Acceptance also PLACES AN ORDER, so it needs the order-placing capability as
 * well as the quotation one. Two permissions on one route is deliberate: a
 * buyer who may negotiate but not commit spend is a real arrangement in
 * procurement, and this is where that distinction lands.
 */
router.post(
  '/quotations/:quotationId/accept',
  authorize(PERMISSIONS.B2B_QUOTE_REQUEST, PERMISSIONS.B2B_ORDER_PLACE),
  validate({ params: quotationIdSchema, body: acceptQuotationSchema }),
  controller.acceptQuotation,
);

/* --- Conversations -------------------------------------------------------- */

router
  .route('/conversations')
  .get(
    authorize(PERMISSIONS.CHAT_READ),
    validate({ query: listConversationsSchema }),
    controller.listConversations,
  )
  .post(
    authorize(PERMISSIONS.CHAT_SEND),
    validate({ body: openConversationSchema }),
    controller.openConversation,
  );

router.get(
  '/conversations/:conversationId',
  authorize(PERMISSIONS.CHAT_READ),
  validate({ params: conversationIdSchema }),
  controller.getConversation,
);

router
  .route('/conversations/:conversationId/messages')
  .get(
    authorize(PERMISSIONS.CHAT_READ),
    validate({ params: conversationIdSchema, query: listMessagesSchema }),
    controller.listMessages,
  )
  .post(
    authorize(PERMISSIONS.CHAT_SEND),
    validate({ params: conversationIdSchema, body: sendMessageSchema }),
    controller.sendMessage,
  );

router.post(
  '/conversations/:conversationId/read',
  authorize(PERMISSIONS.CHAT_READ),
  validate({ params: conversationIdSchema }),
  controller.markConversationRead,
);

/**
 * A signed link to a private attachment.
 *
 * Membership is established inside the service before any URL is minted — a
 * signed URL is a bearer token, so the order matters.
 */
router.get(
  '/conversations/:conversationId/messages/:messageId/attachments/:attachmentId',
  authorize(PERMISSIONS.CHAT_READ),
  validate({ params: attachmentSchema }),
  controller.signAttachment,
);

/* --- Orders and fulfilment tracking (Phase G) ----------------------------- */

/**
 * These sit under /customer/b2b rather than beside the B2C order routes on
 * purpose: the audience of a request is decided by the URL it chose, and an
 * account may hold both roles. A wholesale buyer tracking a pallet and a
 * shopper tracking a parcel are different jobs with different affordances.
 *
 * ORDER_READ_OWN guards reading; acting on an order additionally needs
 * B2B_ORDER_PLACE, because a buyer who may look at spend is not necessarily one
 * who may cancel it.
 */
router.get(
  '/orders',
  authorize(PERMISSIONS.ORDER_READ_OWN),
  validate({ query: listOrdersSchema }),
  orders.listOrders,
);

router.get(
  '/orders/:orderId',
  authorize(PERMISSIONS.ORDER_READ_OWN),
  validate({ params: orderIdSchema }),
  orders.getOrder,
);

router.get(
  '/orders/:orderId/shipments/:shipmentId',
  authorize(PERMISSIONS.ORDER_READ_OWN),
  validate({ params: shipmentIdSchema }),
  orders.getShipment,
);

router.post(
  '/orders/:orderId/cancel',
  authorize(PERMISSIONS.ORDER_READ_OWN, PERMISSIONS.B2B_ORDER_PLACE),
  validate({ params: orderIdSchema, body: cancelSchema }),
  orders.cancelOrder,
);

router.post(
  '/orders/:orderId/confirm-delivery',
  authorize(PERMISSIONS.ORDER_READ_OWN, PERMISSIONS.B2B_ORDER_PLACE),
  validate({ params: orderIdSchema, body: confirmDeliverySchema }),
  orders.confirmDelivery,
);

router.post(
  '/orders/:orderId/refund-request',
  authorize(PERMISSIONS.ORDER_READ_OWN, PERMISSIONS.B2B_ORDER_PLACE),
  validate({ params: orderIdSchema, body: requestRefundSchema }),
  orders.requestRefund,
);

/* --- Disputes ------------------------------------------------------------- */

router
  .route('/disputes')
  .get(
    authorize(PERMISSIONS.ORDER_READ_OWN),
    validate({ query: listDisputesSchema }),
    orders.listDisputes,
  )
  .post(
    authorize(PERMISSIONS.ORDER_READ_OWN, PERMISSIONS.B2B_ORDER_PLACE),
    validate({ body: openDisputeSchema }),
    orders.openDispute,
  );

router.get(
  '/disputes/:disputeId',
  authorize(PERMISSIONS.ORDER_READ_OWN),
  validate({ params: disputeIdSchema }),
  orders.getDispute,
);

router.post(
  '/disputes/:disputeId/responses',
  authorize(PERMISSIONS.ORDER_READ_OWN, PERMISSIONS.B2B_ORDER_PLACE),
  validate({ params: disputeIdSchema, body: respondToDisputeSchema }),
  orders.respondToDispute,
);

router.post(
  '/disputes/:disputeId/withdraw',
  authorize(PERMISSIONS.ORDER_READ_OWN, PERMISSIONS.B2B_ORDER_PLACE),
  validate({ params: disputeIdSchema, body: withdrawDisputeSchema }),
  orders.withdrawDispute,
);

/**
 * A signed link to private evidence.
 *
 * Participation is established inside the service before any URL is minted —
 * a signed URL is a bearer token, so the order matters.
 */
router.get(
  '/disputes/:disputeId/evidence/:evidenceId',
  authorize(PERMISSIONS.ORDER_READ_OWN),
  validate({ params: evidenceSchema }),
  orders.signEvidence,
);

export default router;
