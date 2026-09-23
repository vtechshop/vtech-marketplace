import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import orderService from '../../../services/order.service.js';
import inventoryService from '../../../services/inventory.service.js';
import rfqService from '../../../services/rfq.service.js';
import quotationService from '../../../services/quotation.service.js';
import disputeService from '../../../services/dispute.service.js';
import { auditLogService } from '../../../services/auditLog.service.js';
import cashOnDeliveryService from '../../../services/cashOnDelivery.service.js';

/**
 * ==========================================================================
 *  ADMIN OPERATIONS — orders, inventory, B2B, disputes, audit.
 * ==========================================================================
 *
 * NOT ONE LINE OF BUSINESS LOGIC LIVES IN THIS FILE
 * -------------------------------------------------
 * Every handler below reads a validated request, calls the service that OWNS
 * the domain, and shapes the response. Stock arithmetic is in
 * `inventory.service.js`; refunds are in `payment.service.js` reached through
 * `fulfillment.service.js`; the dispute decision is in `dispute.service.js`.
 * The admin layer supplies the permission and the audience, and nothing else.
 *
 * That is what keeps a second implementation from appearing: an administrator
 * adjusting stock runs the same `adjustStock` a seller does, with the same
 * "cannot go below what is reserved" refusal, because it is literally the same
 * function.
 *
 * MOSTLY READ
 * -----------
 * Of the ten handlers here, six are reads. The console is an oversight surface;
 * where it does write — a stock correction, a dispute decision — it writes
 * through the owning service and leaves an audit row.
 */

/* -------------------------------------------------------------------------- *
 * Orders
 * -------------------------------------------------------------------------- */

/** GET /admin/orders */
export const listOrders = asyncHandler(async (req, res) => {
  const result = await orderService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    items: result.items.map((order) => order.toAdminJSON()),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Orders fetched',
  });
});

/** GET /admin/orders/:orderId */
export const getOrder = asyncHandler(async (req, res) => {
  const order = await orderService.getForAdmin(req.validated.params.orderId);
  return sendSuccess(res, { message: 'Order fetched', data: { order: order.toAdminJSON() } });
});

/**
 * POST /admin/orders/:orderId/cod/collect
 *
 * An administrator records a COD order's cash as collected — any order, not
 * just one seller's, which is what separates this from the seller's route.
 * Still an EVENT, not a status write: it goes through the same exactly-once
 * collection the seller uses (see the no-PATCH note in admin.routes.js).
 */
export const collectCash = asyncHandler(async (req, res) => {
  const { order } = await cashOnDeliveryService.collect(req.validated.params.orderId, {
    actorId: req.auth.userId,
    req,
  });
  return sendSuccess(res, { message: 'Cash collected recorded', data: { order: order.toAdminJSON() } });
});

/** The platform states it has returned the buyer's cash. */
export const confirmCashRefund = asyncHandler(async (req, res) => {
  const { order, refund } = await cashOnDeliveryService.confirmRefund(
    req.validated.params.orderId,
    { actorId: req.auth.userId, req },
  );
  return sendSuccess(res, {
    message: 'Cash refund confirmed returned',
    data: { order: order.toAdminJSON(), refundedAmount: refund.refundedAmount },
  });
});

/* -------------------------------------------------------------------------- *
 * Inventory
 * -------------------------------------------------------------------------- */

/** GET /admin/inventory */
export const listInventory = asyncHandler(async (req, res) => {
  const result = await inventoryService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    items: result.items.map((entry) => entry.toSellerJSON()),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Inventory fetched',
  });
});

/** GET /admin/inventory/:productId */
export const getInventory = asyncHandler(async (req, res) => {
  const inventory = await inventoryService.getForAdmin(req.validated.params.productId);
  return sendSuccess(res, {
    message: 'Inventory fetched',
    data: { inventory: inventory.toSellerJSON() },
  });
});

/**
 * POST /admin/inventory/:productId/adjust
 *
 * THE OWNING SELLER IS READ FROM THE RECORD, NOT FROM THE REQUEST.
 *
 * `getForAdmin` returns the inventory row, and `inventory.seller` is what gets
 * passed to `adjustStock`. A `sellerId` in the body would be a way to aim an
 * administrator's correction at somebody else's books, so the schema does not
 * accept one and this handler would ignore it if it did.
 *
 * Everything else — the reserved-stock floor, the no-negative rule, the audit
 * row — is `adjustStock`'s, unchanged. An administrator gets no ability here
 * that a seller lacks on their own product; they get reach across sellers.
 */
export const adjustInventory = asyncHandler(async (req, res) => {
  const { productId } = req.validated.params;
  const { channel, delta, setTo, reason } = req.validated.body;

  const inventory = await inventoryService.getForAdmin(productId);

  const result = await inventoryService.adjustStock(productId, inventory.seller, {
    channel,
    delta,
    setTo,
    reason: `Platform correction: ${reason}`,
    req,
  });

  return sendSuccess(res, {
    message: 'Stock adjusted',
    data: { inventory: result.inventory.toSellerJSON() },
  });
});

/* -------------------------------------------------------------------------- *
 * B2B oversight — read only. See rfq.service.js for why.
 * -------------------------------------------------------------------------- */

/** GET /admin/b2b/rfqs */
export const listRfqs = asyncHandler(async (req, res) => {
  const result = await rfqService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    // The seller's shape names the buyer, which is what oversight needs.
    items: result.items.map((rfq) => rfq.toSellerJSON()),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'RFQs fetched',
  });
});

/** GET /admin/b2b/quotations */
export const listQuotations = asyncHandler(async (req, res) => {
  const result = await quotationService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    items: result.items.map((quotation) => quotation.toSellerJSON()),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Quotations fetched',
  });
});

/* -------------------------------------------------------------------------- *
 * Disputes — the one place the console decides something
 * -------------------------------------------------------------------------- */

/** GET /admin/disputes */
export const listDisputes = asyncHandler(async (req, res) => {
  const result = await disputeService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    items: result.items.map((dispute) => dispute.toAdminJSON()),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Disputes fetched',
  });
});

/** GET /admin/disputes/:disputeId */
export const getDispute = asyncHandler(async (req, res) => {
  const dispute = await disputeService.loadForAdmin(req.validated.params.disputeId);
  return sendSuccess(res, {
    message: 'Dispute fetched',
    data: { dispute: dispute.toAdminJSON() },
  });
});

/** POST /admin/disputes/:disputeId/review */
export const reviewDispute = asyncHandler(async (req, res) => {
  const dispute = await disputeService.markUnderReview(req.validated.params.disputeId, {
    actorId: req.auth.userId,
    note: req.validated.body.note,
    req,
  });

  return sendSuccess(res, {
    message: 'Dispute taken for review',
    data: { dispute: dispute.toAdminJSON() },
  });
});

/**
 * POST /admin/disputes/:disputeId/resolve
 *
 * THE most consequential endpoint in the console: resolving in the buyer's
 * favour moves real money. Everything that makes it safe is in
 * `dispute.service.js` — the idempotent refund keyed on the dispute, the atomic
 * claim, the opt-in restock, the order restored through the state machine.
 *
 * `alreadyResolved` distinguishes "your decision was applied" from "somebody
 * else got there first, here is what stands", which the console renders
 * differently. Neither is an error: a double-submitted decision must not
 * refund twice, and it must not look like a failure either.
 */
export const resolveDispute = asyncHandler(async (req, res) => {
  const { outcome, note, refundAmount, restock } = req.validated.body;

  const result = await disputeService.resolve(req.validated.params.disputeId, {
    outcome,
    note,
    refundAmount,
    restock,
    decidedBy: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: result.alreadyResolved ? 'This dispute was already decided' : 'Dispute resolved',
    data: {
      dispute: result.dispute.toAdminJSON(),
      refunded: result.refunded ?? 0,
      alreadyResolved: Boolean(result.alreadyResolved),
    },
  });
});

/* -------------------------------------------------------------------------- *
 * Audit
 * -------------------------------------------------------------------------- */

/**
 * GET /admin/audit
 *
 * Read only. There is no endpoint anywhere that edits or deletes an audit row —
 * see the header of the search function in `auditLog.service.js`.
 */
export const listAuditEntries = asyncHandler(async (req, res) => {
  const result = await auditLogService.search(req.validated.query);

  return sendPaginated(res, {
    items: result.items.map((entry) => auditLogService.toAdminAuditJSON(entry)),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Audit entries fetched',
  });
});
