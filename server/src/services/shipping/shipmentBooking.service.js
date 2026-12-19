import Shipment from '../../models/Shipment.js';
import SellerProfile from '../../models/SellerProfile.js';
import User from '../../models/User.js';
import ApiError from '../../utils/ApiError.js';
import logger from '../../config/logger.js';
import fulfillmentService from '../fulfillment.service.js';
import { ORDER_STATUS } from '../../constants/status.js';
import { resolveActivePartner } from './deliveryPartner.service.js';
import { isPartnerRefusal } from './providers.js';

/**
 * ==========================================================================
 *  SHIPMENT BOOKING — "Ship Order" through the seller's delivery partner.
 * ==========================================================================
 *
 * The same for retail and wholesale: the partner belongs to the SELLER, and
 * nothing here reads the order's channel to choose one.
 *
 * ORDER OF EVENTS, AND WHY
 * ------------------------
 *   1. Refuse early: the order must be READY_TO_SHIP, have unshipped lines of
 *      this seller's, and the seller must have a connected partner.
 *   2. Book with the partner. If the partner refuses or cannot be reached,
 *      NOTHING is written: no shipment, and the order stays READY_TO_SHIP.
 *   3. Record the consignment and dispatch it through the existing
 *      `fulfillmentService.createShipment` / `markShipped`, so stock, the
 *      SHIPPED transition, notifications, COD, commission and settlement all
 *      follow exactly the path a manual shipment takes. The carrier is the
 *      partner's name and the tracking reference is the AWB it returned.
 *
 * If step 3 fails after the partner accepted the booking, the partner's
 * shipment id and AWB are logged (they are not secrets) so the booking can be
 * reconciled, and the error is returned.
 *
 * THE PARTNER-SIDE REFERENCE
 * --------------------------
 * The order id sent to the partner is `<orderNumber>-<n>`, n being this
 * seller's consignment number on the order. It is the same on every retry of
 * the same consignment — a failed attempt records nothing here, so n does not
 * move — which lets an adapter find an order an earlier attempt already created
 * (Shiprocket refuses a repeated order id) instead of booking it twice.
 *
 * THE BUYER'S EMAIL IS NOT SENT
 * -----------------------------
 * A seller never sees the buyer's email in this marketplace, and the partner
 * account is the seller's own. Where a partner requires an email on the order
 * (Shiprocket's billing_email), the SELLER's business email is sent; the buyer
 * is told about the dispatch by the marketplace's own notifications.
 */

function ownUnshippedLines(order, sellerId, shipments) {
  const shipped = new Map();
  for (const shipment of shipments) {
    for (const line of shipment.lines) {
      const id = line.orderItem.toString();
      shipped.set(id, (shipped.get(id) ?? 0) + line.quantity);
    }
  }

  return order.items
    .filter((item) => String(item.seller) === String(sellerId))
    .map((item) => ({
      orderItemId: item._id.toString(),
      name: item.name,
      sku: item.sku,
      quantity: item.quantity - (shipped.get(item._id.toString()) ?? 0),
      // The whole line as ordered, so a per-unit price can be derived from it.
      orderedQuantity: item.quantity,
      lineTotal: item.lineTotal,
      taxRateBasisPoints: item.taxRateBasisPoints,
    }))
    .filter((line) => line.quantity > 0);
}

/** The seller's own contact email: business, then invoice, then their sign-in. */
async function sellerContactEmail(sellerId) {
  const seller = await SellerProfile.findById(sellerId).select('businessEmail invoiceEmail user').lean();
  if (seller?.businessEmail) return seller.businessEmail;
  if (seller?.invoiceEmail) return seller.invoiceEmail;
  const user = seller?.user ? await User.findById(seller.user).select('email').lean() : null;
  return user?.email ?? null;
}

/** This consignment's parcel: what the seller entered now, else their saved defaults. */
function parcelFor(requested, defaults) {
  const pick = (key) => {
    const value = Number(requested?.[key] ?? defaults?.[key]);
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  return {
    lengthCm: pick('lengthCm'),
    breadthCm: pick('breadthCm'),
    heightCm: pick('heightCm'),
    weightKg: pick('weightKg'),
  };
}

export async function bookWithPartner(
  orderId,
  sellerId,
  { idempotencyKey, package: requestedParcel },
  { actorId, req } = {},
) {
  const order = await fulfillmentService.getForSeller(orderId, sellerId);
  const key = String(idempotencyKey ?? '').trim();

  // A retry of a booking that already went through returns what it made.
  const existing = await Shipment.findOne({ order: order._id, idempotencyKey: key });
  if (existing) {
    if (!existing.dispatchedAt) {
      const dispatched = await fulfillmentService.markShipped(existing._id, sellerId, {}, { actorId, req });
      return { shipment: dispatched.shipment, order: dispatched.order ?? order, created: false };
    }
    return { shipment: existing, order, created: false };
  }

  if (order.status !== ORDER_STATUS.READY_TO_SHIP) {
    throw ApiError.conflict(
      `An order that is ${order.status} cannot be shipped. Mark it ready to ship first.`,
    );
  }

  const shipments = await Shipment.find({ order: order._id, seller: sellerId });
  const lines = ownUnshippedLines(order, sellerId, shipments);
  if (lines.length === 0) {
    throw ApiError.conflict('Every line you fulfil on this order has already been shipped.');
  }

  const { code, partner, credentials } = await resolveActivePartner(sellerId);

  const parcel = parcelFor(requestedParcel, credentials);
  if (code === 'SHIPROCKET' && Object.values(parcel).some((value) => value === null)) {
    throw ApiError.badRequest(
      'Enter the package length, breadth, height and weight (or save defaults in your delivery partner settings).',
    );
  }

  let booking;
  try {
    booking = await partner.createShipment({
      credentials,
      reference: `${order.orderNumber}-${shipments.length + 1}`,
      order: {
        orderNumber: order.orderNumber,
        channel: order.channel,
        placedAt: order.placedAt ?? order.createdAt,
        shippingAddress: order.shippingAddress,
        paymentMethod: order.payment?.method ?? null,
      },
      lines,
      contactEmail: await sellerContactEmail(sellerId),
      parcel,
    });
  } catch (error) {
    const message = isPartnerRefusal(error)
      ? `${error.message} The order has not been shipped; you can try again.`
      : `${partner.label} could not be reached. The order has not been shipped; try again shortly.`;
    throw new ApiError(502, message, { code: 'DELIVERY_PARTNER_FAILED' });
  }

  const awb = String(booking?.awb ?? '').trim();
  if (!awb) {
    throw new ApiError(502, `${partner.label} did not return a tracking number. The order has not been shipped.`, {
      code: 'DELIVERY_PARTNER_FAILED',
    });
  }

  try {
    const created = await fulfillmentService.createShipment(
      order._id,
      sellerId,
      {
        idempotencyKey: key,
        lines: lines.map(({ orderItemId, quantity }) => ({ orderItemId, quantity })),
        carrier: booking.courierName ? `${booking.courierName} (via ${partner.label})`.slice(0, 120) : partner.label,
        trackingReference: awb,
        ...(booking.trackingUrl && { trackingUrl: booking.trackingUrl }),
        ...(parcel.weightKg && { weightGrams: Math.round(parcel.weightKg * 1000) }),
        packageCount: 1,
      },
      { actorId, req },
    );

    await Shipment.updateOne(
      { _id: created.shipment._id },
      {
        $set: {
          deliveryPartner: {
            provider: code,
            providerShipmentId: booking.providerShipmentId ? String(booking.providerShipmentId) : null,
            providerOrderId: booking.providerOrderId ? String(booking.providerOrderId) : null,
            courierName: booking.courierName ? String(booking.courierName).slice(0, 120) : null,
          },
        },
      },
    );

    const dispatched = await fulfillmentService.markShipped(created.shipment._id, sellerId, {}, { actorId, req });
    return {
      shipment: await Shipment.findById(created.shipment._id),
      order: dispatched.order ?? created.order,
      created: true,
    };
  } catch (error) {
    logger.error('Delivery partner booked a shipment that could not be recorded', {
      orderId: String(order._id),
      provider: code,
      providerShipmentId: booking.providerShipmentId ?? null,
      providerOrderId: booking.providerOrderId ?? null,
      awb,
      reason: error?.message,
    });
    throw error;
  }
}

export const shipmentBookingService = Object.freeze({ bookWithPartner });

export default shipmentBookingService;
