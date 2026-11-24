import ApiError from '../../../utils/ApiError.js';
import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated, sendPaginated } from '../../../utils/ApiResponse.js';
import fulfillmentService from '../../../services/fulfillment.service.js';
import disputeService from '../../../services/dispute.service.js';
import paymentRecoveryService from '../../../services/paymentRecovery.service.js';
import { CHANNELS } from '../../../constants/status.js';

/**
 * Buyer-side B2B order tracking and disputes. Person 1.
 *
 * Thin, as every controller here is: it resolves the audience's identity from
 * `req.auth`, hands it to the service, and shapes the response. Not one line
 * below decides whether a transition is legal — the state machine does, in
 * `fulfillment.service.js`.
 *
 * OWNERSHIP IS STRUCTURAL
 * -----------------------
 * No handler reads a buyer id from the request. Every service call passes
 * `req.auth.userId` and the service scopes its QUERY with it, so another
 * buyer's order, shipment or dispute is not found rather than found-and-refused.
 *
 * WHAT THE BUYER IS TOLD THEY MAY DO
 * ----------------------------------
 * `canCancel`, `canConfirmDelivery`, `canRequestRefund` and `canDispute` are
 * computed here from the SERVER's guard lists and sent with the order. The UI
 * renders buttons from them — but the server re-checks every one of them on the
 * action itself. These flags exist so the interface does not offer an action
 * that will be refused; they are not the check.
 */

/* -------------------------------------------------------------------------- *
 * Orders
 * -------------------------------------------------------------------------- */

export const listOrders = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await fulfillmentService.listForBuyer(req.auth.userId, {
    ...req.validated.query,
    channel: CHANNELS.B2B,
  });

  return sendPaginated(res, {
    items: items.map((order) => order.toCustomerJSON()),
    page,
    limit,
    total,
    message: 'Orders fetched',
  });
});

export const getOrder = asyncHandler(async (req, res) => {
  const order = await fulfillmentService.getForBuyerOrThrow(
    req.validated.params.orderId,
    req.auth.userId,
  );

  /**
   * THIS DESK ANSWERS FOR WHOLESALE ORDERS.
   *
   * `listOrders` above already passes `channel: CHANNELS.B2B`, so the list has
   * always been scoped. The single-order lookup was not: it filters on the id
   * and the owner, so a buyer holding B2B permissions could read their own
   * RETAIL order here — order number, total, status and all — through an
   * endpoint that has no business showing it.
   *
   * Checked HERE rather than in the lookup because the lookup is
   * `fulfillmentService`'s, which is Person 2's, and is deliberately shared:
   * Phase O mounted the retail confirm-delivery route onto the same call so a
   * B2C order can reach DELIVERED and trigger settlement. Narrowing it there
   * would take that away. The surface that is wholesale-only is this one, so
   * this is where it says so.
   *
   * `notFound`, matching how every other isolation failure answers here: a
   * caller learns nothing, not even that the order exists.
   */
  if (order.channel !== CHANNELS.B2B) throw ApiError.notFound('Order not found');

  const shipments = await fulfillmentService.listShipments(order._id, { buyerId: req.auth.userId });

  /**
   * "Open a dispute" has only ever been offered on an order that never had one.
   *
   * That used to be read from `order.dispute` — which was set when a dispute
   * opened and never cleared, so it happened to mean "has ever been disputed".
   * The link now means what it says, a dispute IN PROGRESS, and is cleared when
   * the dispute closes. So the question this button actually asks is asked of
   * the disputes themselves, and the answer is the same one as before: a closed
   * dispute does not put the button back.
   */
  const disputedBefore = await disputeService.hasDisputeFor(order._id);
  // Security Fix 3: only a single-seller order from this buyer's accepted
  // quotation can be disputed — the rule `disputeService.open` enforces.
  const eligible = await disputeService.isEligibleForDispute(order, req.auth.userId);
  const { paymentRecovery, cancelBlocked } = await paymentRecoveryService.viewFor(order);

  return sendSuccess(res, {
    message: 'Order fetched',
    data: {
      order: order.toCustomerJSON(),
      shipments: shipments.map((shipment) => shipment.toBuyerJSON()),
      canCancel: fulfillmentService.BUYER_CANCELLABLE.includes(order.status) && !cancelBlocked,
      paymentRecovery,
      canConfirmDelivery: ['SHIPPED', 'IN_TRANSIT'].includes(order.status),
      canRequestRefund: fulfillmentService.REFUNDABLE_STATES.includes(order.status),
      canDispute:
        eligible && fulfillmentService.DISPUTABLE_STATES.includes(order.status) && !disputedBefore,
    },
  });
});

/**
 * Cancel.
 *
 * The server decides whether this is allowed, refunds if the order was paid,
 * and puts the stock back through the right inventory operation. A repeat
 * returns the same result rather than erroring.
 */
export const cancelOrder = asyncHandler(async (req, res) => {
  const { order, changed, refund } = await fulfillmentService.cancelB2BOrder(
    req.validated.params.orderId,
    {
      buyerId: req.auth.userId,
      actorId: req.auth.userId,
      reason: req.validated.body.reason,
      req,
    },
  );

  return sendSuccess(res, {
    message: changed ? 'Order cancelled' : 'This order was already cancelled',
    data: { order: order.toCustomerJSON(), refunded: Boolean(refund?.refunded) },
  });
});

export const confirmDelivery = asyncHandler(async (req, res) => {
  const { order, changed } = await fulfillmentService.confirmDelivery(
    req.validated.params.orderId,
    {
      buyerId: req.auth.userId,
      actorId: req.auth.userId,
      note: req.validated.body.note,
      req,
    },
  );

  return sendSuccess(res, {
    message: changed ? 'Delivery confirmed' : 'Delivery was already confirmed',
    data: { order: order.toCustomerJSON() },
  });
});

/** Records a request. Moves no money — see `requestRefund` in the service. */
export const requestRefund = asyncHandler(async (req, res) => {
  const { order, changed } = await fulfillmentService.requestRefund(
    req.validated.params.orderId,
    req.auth.userId,
    { ...req.validated.body, req },
  );

  return sendSuccess(res, {
    message: changed ? 'Refund requested' : 'A refund was already requested for this order',
    data: { order: order.toCustomerJSON() },
  });
});

export const getShipment = asyncHandler(async (req, res) => {
  const shipment = await fulfillmentService.loadShipmentForBuyer(
    req.validated.params.shipmentId,
    req.auth.userId,
  );

  return sendSuccess(res, { message: 'Shipment fetched', data: { shipment: shipment.toBuyerJSON() } });
});

/* -------------------------------------------------------------------------- *
 * Disputes
 * -------------------------------------------------------------------------- */

export const openDispute = asyncHandler(async (req, res) => {
  const { orderId, ...input } = req.validated.body;

  const { dispute, created } = await disputeService.open(orderId, req.auth.userId, input, { req });

  return created
    ? sendCreated(res, { message: 'Dispute opened', data: { dispute: dispute.toBuyerJSON() } })
    : sendSuccess(res, {
        message: 'A dispute is already open on this order',
        data: { dispute: dispute.toBuyerJSON() },
      });
});

export const listDisputes = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await disputeService.listForBuyer(
    req.auth.userId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((dispute) => dispute.toBuyerJSON()),
    page,
    limit,
    total,
    message: 'Disputes fetched',
  });
});

export const getDispute = asyncHandler(async (req, res) => {
  const dispute = await disputeService.getForBuyer(
    req.validated.params.disputeId,
    req.auth.userId,
  );

  return sendSuccess(res, { message: 'Dispute fetched', data: { dispute: dispute.toBuyerJSON() } });
});

export const respondToDispute = asyncHandler(async (req, res) => {
  const dispute = await disputeService.respondAsBuyer(
    req.validated.params.disputeId,
    req.auth.userId,
    req.validated.body,
    { req },
  );

  return sendCreated(res, { message: 'Response added', data: { dispute: dispute.toBuyerJSON() } });
});

export const withdrawDispute = asyncHandler(async (req, res) => {
  const dispute = await disputeService.withdraw(req.validated.params.disputeId, req.auth.userId, {
    reason: req.validated.body.reason,
    req,
  });

  return sendSuccess(res, { message: 'Dispute withdrawn', data: { dispute: dispute.toBuyerJSON() } });
});

/** Participation is established inside the service BEFORE a URL is signed. */
export const signEvidence = asyncHandler(async (req, res) => {
  const asset = await disputeService.signEvidence(req.validated.params.disputeId, {
    buyerId: req.auth.userId,
    evidenceId: req.validated.params.evidenceId,
  });

  return sendSuccess(res, { message: 'Evidence link created', data: { asset } });
});
