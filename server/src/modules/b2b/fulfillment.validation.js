import { z } from 'zod';
import { httpUrl } from '../shared/url.validation.js';
import { pageParam } from '../shared/pagination.validation.js';
import { ORDER_STATUS_VALUES, SHIPMENT_STATUS_VALUES, DISPUTE_REASON_VALUES, DISPUTE_STATUS_VALUES, CHANNEL_VALUES } from '../../constants/status.js';

/**
 * Phase G request schemas — fulfilment, shipment and dispute.
 *
 * WHAT IS ABSENT IS THE SECURITY PROPERTY
 * ---------------------------------------
 * No `buyerId`, no `sellerId`, no `customerId`, no order `status`, no refund
 * `amount` on any buyer-facing schema. Identity comes from `req.auth.userId`
 * and `req.sellerId`; order state comes from the state machine; refund amounts
 * come from the stored Payment. Unknown keys are stripped, so a request that
 * tried to name its own counterparty or set its own status has nowhere to put
 * it.
 *
 * `claimedAmount` on a dispute IS accepted — and it is a CLAIM, not an
 * instruction. Nothing pays from it; Phase J recomputes what is actually
 * refundable when an administrator decides.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const orderIdSchema = z.object({ orderId: objectId });
export const shipmentIdSchema = z.object({ orderId: objectId, shipmentId: objectId });
export const disputeIdSchema = z.object({ disputeId: objectId });
export const evidenceSchema = z.object({ disputeId: objectId, evidenceId: objectId });

/* -------------------------------------------------------------------------- *
 * Orders
 * -------------------------------------------------------------------------- */

export const listOrdersSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(ORDER_STATUS_VALUES).optional(),
});

export const listSellerOrdersSchema = listOrdersSchema.extend({
  /** Prefix match on the order or quotation number. Escaped in the service. */
  search: z.string().trim().max(60).optional(),
  /**
   * Phase O. Which side of the business this page is showing.
   *
   * OPTIONAL, and the controller keeps defaulting to B2B — so the wholesale
   * console behaves exactly as it always has and no deployed client changes.
   * What it adds is the request that was previously impossible: `?channel=B2C`.
   *
   * Without it there was NO request a vendor could make that returned a retail
   * order, so a paid B2C order was invisible to the only person who could ship
   * it. See the header of vendorOrders.controller.js.
   */
  channel: z.enum(CHANNEL_VALUES).optional(),
});

export const fulfillmentNoteSchema = z.object({
  note: z.string().trim().max(1000).optional(),
});

export const cancelSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const confirmDeliverySchema = z.object({
  note: z.string().trim().max(500).optional(),
});

/**
 * A refund REQUEST from the buyer.
 *
 * `amount` is what they say they are out of pocket — recorded, never paid from.
 * The refund itself reads the amount from the Payment record.
 */
export const requestRefundSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  amount: z.number().int().positive().optional(),
});

/* -------------------------------------------------------------------------- *
 * Shipments
 * -------------------------------------------------------------------------- */

/**
 * `idempotencyKey` is REQUIRED, not optional.
 *
 * Creating a shipment is the one fulfilment act where a duplicate is visible to
 * a customer — two dispatch notices for one pallet — so the caller has to name
 * the attempt. Sending the same key twice returns the consignment it already
 * created.
 */
export const createShipmentSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  lines: z
    .array(
      z.object({
        orderItemId: objectId,
        quantity: z.number().int().min(1).max(10_000_000),
      }),
    )
    .max(50)
    .optional(),
  carrier: z.string().trim().max(120).optional(),
  trackingReference: z.string().trim().max(120).optional(),
  trackingUrl: httpUrl(500).optional(),
  packageCount: z.number().int().min(1).max(10_000).optional(),
  weightGrams: z.number().int().min(0).optional(),
  expectedDeliveryAt: z.coerce.date().optional(),
  sellerNote: z.string().trim().max(1000).optional(),
});

/**
 * Dispatch.
 *
 * Carrier and tracking reference may be supplied here if they were not set at
 * creation; the service refuses to dispatch without both. A "shipped" order the
 * buyer cannot trace is worse than one still marked ready — it stops them
 * asking.
 */
export const markShippedSchema = z.object({
  carrier: z.string().trim().min(1).max(120).optional(),
  trackingReference: z.string().trim().min(1).max(120).optional(),
  trackingUrl: httpUrl(500).optional(),
  expectedDeliveryAt: z.coerce.date().optional(),
});

export const trackingEventSchema = z.object({
  status: z.enum(SHIPMENT_STATUS_VALUES),
  location: z.string().trim().max(200).optional(),
  note: z.string().trim().max(500).optional(),
  at: z.coerce.date().optional(),
});

/* -------------------------------------------------------------------------- *
 * Disputes
 * -------------------------------------------------------------------------- */

/**
 * NO EVIDENCE IS ACCEPTED BY REFERENCE.
 *
 * This used to take `{ publicId }` from the client and store it, and the link
 * endpoint then signed whatever was stored — so a party to a dispute could name
 * ANY private asset as their "evidence" and be handed a working link to it.
 * There is no evidence upload route yet, so no id a client sends can have come
 * from one. Until the server performs the upload and records the id itself, a
 * dispute and its responses carry words only. See docs/B2B_FULFILLMENT.md.
 */
const noEvidenceYet = z.array(z.unknown()).max(0, 'Evidence files cannot be attached yet').default([]);

export const openDisputeSchema = z.object({
  orderId: objectId,
  reason: z.enum(DISPUTE_REASON_VALUES),
  description: z.string().trim().min(10).max(4000),
  claimedAmount: z.number().int().positive().optional(),
  evidence: noEvidenceYet,
});

export const respondToDisputeSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  proposedResolution: z.string().trim().max(1000).optional(),
  evidence: noEvidenceYet,
});

export const withdrawDisputeSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const listDisputesSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(DISPUTE_STATUS_VALUES).optional(),
});
