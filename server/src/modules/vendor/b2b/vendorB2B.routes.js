import { Router } from 'express';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { requireSellerContext } from '../../../middleware/sellerContext.js';
// Annual platform fee: lapsed sellers may not start new RFQ / quotation work.
// Rejecting, declining, withdrawing, conversations and every /orders route
// stay open so existing business can be finished.
import { requireFeeSellingAccess } from '../../../middleware/platformFeeAccess.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import * as controller from './vendorB2B.controller.js';
import * as orders from './vendorOrders.controller.js';
import * as deliveryPartner from './deliveryPartner.controller.js';
import { saveDeliveryPartnerSchema, bookShipmentSchema } from './deliveryPartner.validation.js';
import * as invoices from '../../invoices/invoices.controller.js';
import { pdfQuerySchema } from '../../invoices/invoices.validation.js';
import {
  rfqIdSchema,
  listRfqSchema,
  requestClarificationSchema,
  rejectRfqSchema,
  quotationIdSchema,
  listQuotationSchema,
  createQuotationSchema,
  reviseQuotationSchema,
  withdrawQuotationSchema,
  acceptCounterSchema,
  declineQuotationSchema,
  conversationIdSchema,
  listConversationsSchema,
  listMessagesSchema,
  sendMessageSchema,
  attachmentSchema,
} from '../../b2b/b2b.validation.js';
import {
  orderIdSchema,
  shipmentIdSchema,
  disputeIdSchema,
  evidenceSchema,
  listSellerOrdersSchema,
  fulfillmentNoteSchema,
  cancelSchema,
  confirmDeliverySchema,
  createShipmentSchema,
  markShippedSchema,
  trackingEventSchema,
  respondToDisputeSchema,
  listDisputesSchema,
} from '../../b2b/fulfillment.validation.js';

/**
 * /api/v1/vendor/b2b — the supplier's procurement desk. Person 2.
 *
 * `requireSellerContext` guards the whole router, which is the right gate here
 * rather than the softer `attachSellerContext` used for onboarding: quoting is
 * acting as a live business, and a supplier who has not been approved must not
 * be able to commit to terms. It also populates `req.sellerId`, which every
 * handler below passes to the core services — no route reads a seller id from
 * the request.
 *
 * Conversation routes are the exception to that pattern, and deliberately: a
 * thread is scoped by MEMBERSHIP (`req.auth.userId`), not by seller ownership,
 * because it has two legitimate parties. The seller still has to be approved to
 * reach them, which is why they sit inside this router rather than beside it.
 */

const router = Router();

router.use(requireSellerContext);

/* --- RFQ inbox ------------------------------------------------------------ */

router.get(
  '/rfqs',
  authorize(PERMISSIONS.B2B_RFQ_READ),
  validate({ query: listRfqSchema }),
  controller.listRfqs,
);

// Static segment before `/:rfqId`.
router.get('/rfqs/summary', authorize(PERMISSIONS.B2B_RFQ_READ), controller.rfqSummary);

router.get(
  '/rfqs/:rfqId',
  authorize(PERMISSIONS.B2B_RFQ_READ),
  validate({ params: rfqIdSchema }),
  controller.getRfq,
);

router.post(
  '/rfqs/:rfqId/clarifications',
  authorize(PERMISSIONS.B2B_RFQ_RESPOND),
  requireFeeSellingAccess,
  validate({ params: rfqIdSchema, body: requestClarificationSchema }),
  controller.requestClarification,
);

router.post(
  '/rfqs/:rfqId/responding',
  authorize(PERMISSIONS.B2B_RFQ_RESPOND),
  requireFeeSellingAccess,
  validate({ params: rfqIdSchema }),
  controller.markResponding,
);

router.post(
  '/rfqs/:rfqId/reject',
  authorize(PERMISSIONS.B2B_RFQ_RESPOND),
  validate({ params: rfqIdSchema, body: rejectRfqSchema }),
  controller.rejectRfq,
);

/**
 * Quoting an RFQ needs BOTH capabilities: responding to the request, and
 * managing quotations. They are separate permissions because a junior sales
 * account can legitimately answer questions without being allowed to commit the
 * business to a price.
 */
router.post(
  '/rfqs/:rfqId/quotations',
  authorize(PERMISSIONS.B2B_RFQ_RESPOND, PERMISSIONS.B2B_QUOTE_MANAGE),
  requireFeeSellingAccess,
  validate({ params: rfqIdSchema, body: createQuotationSchema }),
  controller.createQuotation,
);

/* --- Quotations ----------------------------------------------------------- */

router.get(
  '/quotations',
  authorize(PERMISSIONS.B2B_QUOTE_MANAGE),
  validate({ query: listQuotationSchema }),
  controller.listQuotations,
);

router.get(
  '/quotations/:quotationId',
  authorize(PERMISSIONS.B2B_QUOTE_MANAGE),
  validate({ params: quotationIdSchema }),
  controller.getQuotation,
);

router.post(
  '/quotations/:quotationId/submit',
  authorize(PERMISSIONS.B2B_QUOTE_MANAGE),
  requireFeeSellingAccess,
  validate({ params: quotationIdSchema }),
  controller.submitQuotation,
);

/** Revision and counter-offer are the same operation. See the version chain. */
router.post(
  '/quotations/:quotationId/revise',
  authorize(PERMISSIONS.B2B_QUOTE_MANAGE, PERMISSIONS.B2B_NEGOTIATION_MANAGE),
  requireFeeSellingAccess,
  validate({ params: quotationIdSchema, body: reviseQuotationSchema }),
  controller.reviseQuotation,
);

router.post(
  '/quotations/:quotationId/accept-counter',
  authorize(PERMISSIONS.B2B_QUOTE_MANAGE, PERMISSIONS.B2B_NEGOTIATION_MANAGE),
  requireFeeSellingAccess,
  validate({ params: quotationIdSchema, body: acceptCounterSchema }),
  controller.acceptCounter,
);

router.post(
  '/quotations/:quotationId/decline',
  authorize(PERMISSIONS.B2B_QUOTE_MANAGE),
  validate({ params: quotationIdSchema, body: declineQuotationSchema }),
  controller.declineQuotation,
);

router.post(
  '/quotations/:quotationId/withdraw',
  authorize(PERMISSIONS.B2B_QUOTE_MANAGE),
  validate({ params: quotationIdSchema, body: withdrawQuotationSchema }),
  controller.withdrawQuotation,
);

/* --- Conversations -------------------------------------------------------- */

router.get(
  '/conversations',
  authorize(PERMISSIONS.CHAT_READ),
  validate({ query: listConversationsSchema }),
  controller.listConversations,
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

router.get(
  '/conversations/:conversationId/messages/:messageId/attachments/:attachmentId',
  authorize(PERMISSIONS.CHAT_READ),
  validate({ params: attachmentSchema }),
  controller.signAttachment,
);

/* --- Orders and fulfilment (Phase G) -------------------------------------- */

/**
 * `B2B_ORDER_MANAGE` reads and drives the order; `SHIPMENT_MANAGE` is needed
 * for anything that creates or dispatches a consignment. They are separate
 * because a warehouse account that packs and ships is not necessarily one that
 * may cancel an order and trigger a refund.
 */
router.get(
  '/orders',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE),
  validate({ query: listSellerOrdersSchema }),
  orders.listOrders,
);

router.get(
  '/orders/:orderId',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE),
  validate({ params: orderIdSchema }),
  orders.getOrder,
);

/**
 * The calling seller's own invoice on an order: only this seller's lines, under
 * this seller's name. The seller is the session's (req.sellerId), never the
 * request's, and the order must include them (fulfillment getForSeller).
 */
router.get(
  '/orders/:orderId/invoice',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE),
  validate({ params: orderIdSchema }),
  invoices.sellerInvoice,
);
router.get(
  '/orders/:orderId/invoice/pdf',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE),
  validate({ params: orderIdSchema, query: pdfQuerySchema }),
  invoices.sellerInvoicePdf,
);
router.get(
  '/orders/:orderId/invoice/link',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE),
  validate({ params: orderIdSchema }),
  invoices.sellerInvoiceLink,
);

router.post(
  '/orders/:orderId/process',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE),
  validate({ params: orderIdSchema, body: fulfillmentNoteSchema }),
  orders.startProcessing,
);

router.post(
  '/orders/:orderId/ready-to-ship',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE),
  validate({ params: orderIdSchema, body: fulfillmentNoteSchema }),
  orders.markReadyToShip,
);

router.post(
  '/orders/:orderId/cancel',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE),
  validate({ params: orderIdSchema, body: cancelSchema }),
  orders.cancelOrder,
);

// Cash on delivery: its own permission, not B2B_ORDER_MANAGE — recording money
// received is a different act from packing a parcel.
router.post(
  '/orders/:orderId/cod/collect',
  authorize(PERMISSIONS.PAYMENT_COD_COLLECT),
  validate({ params: orderIdSchema }),
  orders.collectCash,
);

// Returning the cash is the same act in reverse, so it carries the same
// permission: whoever may record money taken may record it given back.
router.post(
  '/orders/:orderId/cod/refund/confirm',
  authorize(PERMISSIONS.PAYMENT_COD_COLLECT),
  validate({ params: orderIdSchema }),
  orders.confirmCashRefund,
);

router.post(
  '/orders/:orderId/confirm-delivery',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE),
  validate({ params: orderIdSchema, body: confirmDeliverySchema }),
  orders.confirmDelivery,
);

/* --- Shipments ------------------------------------------------------------ */

router.post(
  '/orders/:orderId/shipments',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE, PERMISSIONS.SHIPMENT_MANAGE),
  validate({ params: orderIdSchema, body: createShipmentSchema }),
  orders.createShipment,
);

router.post(
  '/orders/:orderId/shipments/:shipmentId/ship',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE, PERMISSIONS.SHIPMENT_MANAGE),
  validate({ params: shipmentIdSchema, body: markShippedSchema }),
  orders.markShipped,
);

router.post(
  '/orders/:orderId/shipments/:shipmentId/events',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE, PERMISSIONS.SHIPMENT_MANAGE),
  validate({ params: shipmentIdSchema, body: trackingEventSchema }),
  orders.addTrackingEvent,
);

/* --- Delivery partner (one per seller, all orders) ------------------------ */

router.get(
  '/delivery-partner',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE, PERMISSIONS.SHIPMENT_MANAGE),
  deliveryPartner.getDeliveryPartner,
);

router.put(
  '/delivery-partner',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE, PERMISSIONS.SHIPMENT_MANAGE),
  validate({ body: saveDeliveryPartnerSchema }),
  deliveryPartner.saveDeliveryPartner,
);

router.post(
  '/delivery-partner/test',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE, PERMISSIONS.SHIPMENT_MANAGE),
  deliveryPartner.testDeliveryPartner,
);

router.post(
  '/orders/:orderId/shipments/book',
  authorize(PERMISSIONS.B2B_ORDER_MANAGE, PERMISSIONS.SHIPMENT_MANAGE),
  validate({ params: orderIdSchema, body: bookShipmentSchema }),
  deliveryPartner.bookShipment,
);

/* --- Disputes ------------------------------------------------------------- */

router.get(
  '/disputes',
  authorize(PERMISSIONS.B2B_DISPUTE_RESPOND),
  validate({ query: listDisputesSchema }),
  orders.listDisputes,
);

router.get(
  '/disputes/:disputeId',
  authorize(PERMISSIONS.B2B_DISPUTE_RESPOND),
  validate({ params: disputeIdSchema }),
  orders.getDispute,
);

router.post(
  '/disputes/:disputeId/responses',
  authorize(PERMISSIONS.B2B_DISPUTE_RESPOND),
  validate({ params: disputeIdSchema, body: respondToDisputeSchema }),
  orders.respondToDispute,
);

router.get(
  '/disputes/:disputeId/evidence/:evidenceId',
  authorize(PERMISSIONS.B2B_DISPUTE_RESPOND),
  validate({ params: evidenceSchema }),
  orders.signEvidence,
);

export default router;
