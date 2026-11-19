import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated, sendPaginated } from '../../../utils/ApiResponse.js';
import fulfillmentService from '../../../services/fulfillment.service.js';
import disputeService from '../../../services/dispute.service.js';
import cashOnDeliveryService from '../../../services/cashOnDelivery.service.js';
import { CHANNELS, ORDER_STATUS, PAYMENT_STATUS } from '../../../constants/status.js';
import { PERMISSIONS, hasPermission } from '../../../constants/permissions.js';

/**
 * Supplier-side B2B fulfilment. Person 2.
 *
 * OWNERSHIP COMES FROM `req.sellerId`
 * -----------------------------------
 * `requireSellerContext` resolves the seller profile from the authenticated
 * account before any handler runs. Every service call passes `req.sellerId`, and
 * the service scopes its query with it — a competitor's order is not found
 * rather than found-and-refused. No route accepts a seller id.
 *
 * `req.auth.userId` travels separately as `actorId`: the SELLER is a business,
 * the ACTOR is the person at that business who dispatched the pallet. Audit
 * entries need both, and a team member acting for a supplier must be recorded
 * as themselves.
 *
 * NO HANDLER ASSIGNS A STATUS. Every move goes through the fulfilment service
 * and is asserted against the shared order state machine.
 */

/* -------------------------------------------------------------------------- *
 * Orders
 * -------------------------------------------------------------------------- */

/**
 * The seller's order book.
 *
 * PHASE O — why this takes a channel.
 *
 * It used to hard-code `channel: CHANNELS.B2B`, and the query schema had no
 * `channel` field, so no request a vendor could make would return a retail
 * order. Nothing else in the system lists a seller's orders. The effect was
 * that a paid B2C order was invisible to the only person who could ship it:
 * never processed, never delivered — and settlement is triggered by DELIVERED,
 * so the customer was charged and the seller was never paid.
 *
 * The default stays B2B. This route is mounted under `/vendor/b2b` and a
 * wholesale console must not start showing retail orders because a shared
 * handler changed its mind; existing clients are unaffected. What changes is
 * that `?channel=B2C` is now answerable.
 */
export const listOrders = asyncHandler(async (req, res) => {
  const { channel, ...query } = req.validated.query;

  const { items, total, page, limit } = await fulfillmentService.listForSeller(req.sellerId, {
    ...query,
    channel: channel ?? CHANNELS.B2B,
  });

  return sendPaginated(res, {
    // The SELLER's view: the order, and this seller's own lines within it.
    // A shared basket must not itemise a competitor's goods to whoever else
    // happens to be on it (Order.toSellerJSON).
    items: items.map((order) => order.toSellerJSON(req.sellerId)),
    page,
    limit,
    total,
    message: 'Orders fetched',
  });
});

/**
 * One order, with its consignments and what the supplier may do next.
 *
 * The `can*` flags come from the SERVER's own guards, so the dashboard never
 * offers a button the API would refuse. They are a convenience, not the check —
 * every action re-validates.
 */
export const getOrder = asyncHandler(async (req, res) => {
  const order = await fulfillmentService.getForSeller(req.validated.params.orderId, req.sellerId);
  const shipments = await fulfillmentService.listShipments(order._id, { sellerId: req.sellerId });

  return sendSuccess(res, {
    message: 'Order fetched',
    data: {
      order: order.toSellerJSON(req.sellerId),
      shipments: shipments.map((shipment) => shipment.toSellerJSON()),
      sellerNote: order.fulfillment?.sellerNote ?? null,
      canProcess: order.status === ORDER_STATUS.CONFIRMED,
      canReadyToShip: [ORDER_STATUS.PROCESSING, ORDER_STATUS.PACKED].includes(order.status),
      canShip: [
        ORDER_STATUS.PROCESSING,
        ORDER_STATUS.PACKED,
        ORDER_STATUS.READY_TO_SHIP,
        ORDER_STATUS.SHIPPED,
      ].includes(order.status),
      canCancel: fulfillmentService.SELLER_CANCELLABLE.includes(order.status),
      /**
       * Whether "Cash collected" would succeed — the same checks the collect
       * route makes, so the button is offered only where it can work. A hint
       * for the page, never a permission: the route re-checks all of it.
       */
      canCollectCash:
        cashOnDeliveryService.isCod(order) &&
        order.paymentStatus !== PAYMENT_STATUS.VERIFIED &&
        cashOnDeliveryService.COD_COLLECTIBLE.includes(order.status) &&
        (order.sellers?.length ?? 0) <= 1 &&
        hasPermission(req.auth.roles ?? [], PERMISSIONS.PAYMENT_COD_COLLECT),
    },
  });
});

export const startProcessing = asyncHandler(async (req, res) => {
  const { order, changed } = await fulfillmentService.startProcessing(
    req.validated.params.orderId,
    req.sellerId,
    { actorId: req.auth.userId, note: req.validated.body.note, req },
  );

  return sendSuccess(res, {
    message: changed ? 'Order moved into processing' : 'This order is already being processed',
    data: { order: order.toSellerJSON(req.sellerId) },
  });
});

export const markReadyToShip = asyncHandler(async (req, res) => {
  const { order, changed } = await fulfillmentService.markReadyToShip(
    req.validated.params.orderId,
    req.sellerId,
    { actorId: req.auth.userId, note: req.validated.body.note, req },
  );

  return sendSuccess(res, {
    message: changed ? 'Order is ready to ship' : 'This order is already ready to ship',
    data: { order: order.toSellerJSON(req.sellerId) },
  });
});

export const cancelOrder = asyncHandler(async (req, res) => {
  const { order, changed, refund } = await fulfillmentService.cancelB2BOrder(
    req.validated.params.orderId,
    {
      sellerId: req.sellerId,
      actorId: req.auth.userId,
      reason: req.validated.body.reason,
      req,
    },
  );

  return sendSuccess(res, {
    message: changed ? 'Order cancelled' : 'This order was already cancelled',
    data: { order: order.toSellerJSON(req.sellerId), refunded: Boolean(refund?.refunded) },
  });
});

/**
 * POST /vendor/b2b/orders/:orderId/cod/collect
 *
 * The seller records that the courier collected the cash. Scoped to the
 * seller: another seller's order resolves to 404 inside the service.
 */
export const collectCash = asyncHandler(async (req, res) => {
  const { order } = await cashOnDeliveryService.collect(req.validated.params.orderId, {
    actorId: req.auth.userId,
    sellerId: req.sellerId,
    req,
  });
  return sendSuccess(res, {
    message: 'Cash collected recorded',
    data: { order: order.toSellerJSON(req.sellerId) },
  });
});

/** The seller states they have handed the buyer's cash back. */
export const confirmCashRefund = asyncHandler(async (req, res) => {
  const { order, refund } = await cashOnDeliveryService.confirmRefund(
    req.validated.params.orderId,
    { actorId: req.auth.userId, sellerId: req.sellerId, req },
  );
  return sendSuccess(res, {
    message: 'Cash refund confirmed returned',
    // The seller's view, like every other seller response (Security Fix 4).
    data: { order: order.toSellerJSON(req.sellerId), refundedAmount: refund.refundedAmount },
  });
});

export const confirmDelivery = asyncHandler(async (req, res) => {
  const { order, changed } = await fulfillmentService.confirmDelivery(
    req.validated.params.orderId,
    { sellerId: req.sellerId, actorId: req.auth.userId, note: req.validated.body.note, req },
  );

  return sendSuccess(res, {
    message: changed ? 'Delivery recorded' : 'Delivery was already recorded',
    data: { order: order.toSellerJSON(req.sellerId) },
  });
});

/* -------------------------------------------------------------------------- *
 * Shipments
 * -------------------------------------------------------------------------- */

/**
 * Create a consignment. Does NOT dispatch it — `markShipped` does that.
 *
 * Repeating the same `idempotencyKey` returns the consignment already created,
 * and the response says which happened.
 */
export const createShipment = asyncHandler(async (req, res) => {
  const { shipment, order, created } = await fulfillmentService.createShipment(
    req.validated.params.orderId,
    req.sellerId,
    req.validated.body,
    { actorId: req.auth.userId, req },
  );

  const body = {
    message: created ? 'Shipment created' : 'This shipment already exists',
    data: { shipment: shipment.toSellerJSON(), order: order.toSellerJSON(req.sellerId) },
  };

  return created ? sendCreated(res, body) : sendSuccess(res, body);
});

export const markShipped = asyncHandler(async (req, res) => {
  const { shipment, order, changed } = await fulfillmentService.markShipped(
    req.validated.params.shipmentId,
    req.sellerId,
    req.validated.body,
    { actorId: req.auth.userId, req },
  );

  return sendSuccess(res, {
    message: changed ? 'Shipment dispatched' : 'This shipment was already dispatched',
    data: {
      shipment: shipment.toSellerJSON(),
      ...(order && { order: order.toSellerJSON(req.sellerId) }),
    },
  });
});

/** Appends a tracking event. Never rewrites one — that is the audit trail. */
export const addTrackingEvent = asyncHandler(async (req, res) => {
  const shipment = await fulfillmentService.recordTrackingEvent(
    req.validated.params.shipmentId,
    req.sellerId,
    req.validated.body,
    { actorId: req.auth.userId },
  );

  return sendSuccess(res, {
    message: 'Tracking updated',
    data: { shipment: shipment.toSellerJSON() },
  });
});

/* -------------------------------------------------------------------------- *
 * Disputes
 * -------------------------------------------------------------------------- */

export const listDisputes = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await disputeService.listForSeller(
    req.sellerId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((dispute) => dispute.toSellerJSON()),
    page,
    limit,
    total,
    message: 'Disputes fetched',
  });
});

export const getDispute = asyncHandler(async (req, res) => {
  const dispute = await disputeService.getForSeller(req.validated.params.disputeId, req.sellerId);

  return sendSuccess(res, { message: 'Dispute fetched', data: { dispute: dispute.toSellerJSON() } });
});

export const respondToDispute = asyncHandler(async (req, res) => {
  const dispute = await disputeService.respondAsSeller(
    req.validated.params.disputeId,
    req.sellerId,
    req.validated.body,
    { actorId: req.auth.userId, req },
  );

  return sendCreated(res, { message: 'Response sent', data: { dispute: dispute.toSellerJSON() } });
});

export const signEvidence = asyncHandler(async (req, res) => {
  const asset = await disputeService.signEvidence(req.validated.params.disputeId, {
    sellerId: req.sellerId,
    evidenceId: req.validated.params.evidenceId,
  });

  return sendSuccess(res, { message: 'Evidence link created', data: { asset } });
});
