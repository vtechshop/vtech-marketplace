import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated } from '../../../utils/ApiResponse.js';
import deliveryPartnerService from '../../../services/shipping/deliveryPartner.service.js';
import shipmentBookingService from '../../../services/shipping/shipmentBooking.service.js';

/**
 * The seller's delivery partner, and "Ship Order" through it.
 *
 * The seller is ALWAYS `req.sellerId`, set by `requireSellerContext` from the
 * signed-in account. No body or URL field names a seller, so there is no id to
 * swap for another seller's.
 */

export const getDeliveryPartner = asyncHandler(async (req, res) => {
  const data = await deliveryPartnerService.getForSeller(req.sellerId);
  return sendSuccess(res, { message: 'Delivery partner fetched', data });
});

export const saveDeliveryPartner = asyncHandler(async (req, res) => {
  const config = await deliveryPartnerService.save(req.sellerId, req.validated.body, {
    actorId: req.auth.userId,
  });
  return sendSuccess(res, { message: 'Delivery partner saved', data: { config } });
});

export const testDeliveryPartner = asyncHandler(async (req, res) => {
  const { connected, config } = await deliveryPartnerService.testConnection(req.sellerId);
  return sendSuccess(res, {
    message: connected ? 'Connected' : 'Connection failed',
    data: { connected, config },
  });
});

export const bookShipment = asyncHandler(async (req, res) => {
  const { shipment, order, created } = await shipmentBookingService.bookWithPartner(
    req.validated.params.orderId,
    req.sellerId,
    req.validated.body,
    { actorId: req.auth.userId, req },
  );

  const body = {
    message: created ? 'Shipment booked' : 'This shipment was already booked',
    data: { shipment: shipment.toSellerJSON(), order: order.toSellerJSON(req.sellerId) },
  };
  return created ? sendCreated(res, body) : sendSuccess(res, body);
});
