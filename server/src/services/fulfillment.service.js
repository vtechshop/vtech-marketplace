import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Order from '../models/Order.js';
import Shipment from '../models/Shipment.js';
import Payment from '../models/Payment.js';
import ApiError from '../utils/ApiError.js';
import inventoryService from './inventory.service.js';
import paymentService from './payment.service.js';
import paymentRecovery from './paymentRecovery.service.js';
import { orderStateMachine } from '../domain/order.stateMachine.js';
import { createStateMachine } from '../utils/stateMachine.js';
import { withTransaction } from '../utils/withTransaction.js';
import {
  CHANNELS,
  ORDER_STATUS,
  PAYMENT_METHOD,
  PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
  SHIPMENT_STATUS,
} from '../constants/status.js';
import { ORDER_EVENTS, emit } from '../domain/orderEvents.js';
import { DOMAIN_EVENTS } from '../domain/events.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';

/**
 * ==========================================================================
 *  FULFILMENT CORE SERVICE — Person 2 (docs/MODULE_OWNERSHIP.md)
 * ==========================================================================
 *
 * Everything that happens to a B2B order after the money arrives: processing,
 * packing, shipping, delivery, and the cancellation and refund paths that
 * branch off them. The SELLER drives most of it, so the model (`Shipment`) and
 * this service are Person 2's; Person 1's buyer endpoints — track, cancel,
 * confirm delivery, request a refund — call these same functions.
 *
 * -------------------------------------------------------------------------
 * NO CONTROLLER EVER ASSIGNS A STATUS
 * -------------------------------------------------------------------------
 * Every move below goes through `move()`, which asserts the transition against
 * `domain/order.stateMachine.js` — the SAME table the B2C flow and the payment
 * service use. There is no second table for B2B, because a second table is a
 * table that can disagree.
 *
 * Where the spec's lifecycle skips a state this project already has, the walk
 * is explicit rather than the edge being widened: "mark ready to ship" walks
 * PROCESSING -> PACKED -> READY_TO_SHIP, and delivery walks
 * SHIPPED -> IN_TRANSIT -> DELIVERED. Both edges already existed; travelling
 * them keeps `statusHistory` an honest record instead of a set of jumps.
 *
 * -------------------------------------------------------------------------
 * IDEMPOTENCY
 * -------------------------------------------------------------------------
 * Every operation here is safe to repeat, and each uses the cheapest mechanism
 * that actually works:
 *
 *   transitions   already-there returns `{ changed: false }` rather than
 *                 throwing. A double-clicked "Mark shipped" is not an error.
 *   shipments     a UNIQUE index on { order, idempotencyKey }. Two concurrent
 *                 creates resolve to one consignment in the database, not in
 *                 application code that both copies would pass.
 *   cancellation  a conditional update claims it; the loser reads the winner's
 *                 result.
 *   refunds       delegated to Phase E, whose `refund` is keyed and idempotent
 *                 on its own.
 *
 * -------------------------------------------------------------------------
 * INVENTORY
 * -------------------------------------------------------------------------
 * Never touched directly. Three distinct operations, and using the wrong one
 * invents or destroys stock:
 *
 *   releaseReservation   reverses a HOLD    (unpaid order cancelled)
 *   commitReservation    consumes a hold    (payment verified — Phase E)
 *   restockForOrder      reverses a COMMIT  (paid order cancelled or returned)
 *
 * All three no-op unless the reservation is in the matching state, so double
 * release, double commit and double restock are impossible from either end.
 */

/* ========================================================================== *
 * Shipment state machine
 * ========================================================================== */

/**
 * A consignment's own lifecycle, separate from the order's.
 *
 * Note what is NOT here: DELIVERED and RETURNED lead nowhere, and there is no
 * edge back from IN_TRANSIT to READY. A correction to a dispatched shipment is
 * not a status flip — it is `recordTrackingEvent`, which appends rather than
 * rewrites, so the mistake and its correction both stay in the record.
 */
export const shipmentStateMachine = createStateMachine('Shipment', {
  [SHIPMENT_STATUS.PENDING]: [SHIPMENT_STATUS.READY, SHIPMENT_STATUS.FAILED],
  [SHIPMENT_STATUS.READY]: [SHIPMENT_STATUS.PICKED_UP, SHIPMENT_STATUS.FAILED],
  [SHIPMENT_STATUS.PICKED_UP]: [SHIPMENT_STATUS.IN_TRANSIT, SHIPMENT_STATUS.FAILED],
  [SHIPMENT_STATUS.IN_TRANSIT]: [
    SHIPMENT_STATUS.OUT_FOR_DELIVERY,
    SHIPMENT_STATUS.DELIVERED,
    SHIPMENT_STATUS.FAILED,
    SHIPMENT_STATUS.RETURNED,
  ],
  [SHIPMENT_STATUS.OUT_FOR_DELIVERY]: [
    SHIPMENT_STATUS.DELIVERED,
    SHIPMENT_STATUS.FAILED,
    SHIPMENT_STATUS.RETURNED,
  ],
  [SHIPMENT_STATUS.DELIVERED]: [],
  [SHIPMENT_STATUS.FAILED]: [SHIPMENT_STATUS.RETURNED],
  [SHIPMENT_STATUS.RETURNED]: [],
});

/* ========================================================================== *
 * Guards
 * ========================================================================== */

/** A buyer may still call the order off, with a refund if they have paid. */
export const SELLER_CANCELLABLE = Object.freeze([
  ORDER_STATUS.CONFIRMED,
  ORDER_STATUS.PROCESSING,
]);

/**
 * A buyer may cancel a PAID order only before the supplier has packed it.
 *
 * Once goods are packed the remedy becomes a refund request or a return, which
 * is a different act with different consequences for the stock — see
 * `requestRefund`. The B2C rule (`orderService.CUSTOMER_CANCELLABLE`) is
 * unchanged and stops at PAYMENT_PENDING; this is the wider B2B rule, and the
 * two are deliberately separate because a wholesale order carries a negotiated
 * commitment that a retail basket does not.
 */
export const BUYER_CANCELLABLE = Object.freeze([
  ORDER_STATUS.PENDING,
  ORDER_STATUS.PAYMENT_PENDING,
  ORDER_STATUS.CONFIRMED,
  ORDER_STATUS.PROCESSING,
]);

/** States from which the buyer may ask for money back rather than cancel. */
export const REFUNDABLE_STATES = Object.freeze([
  ORDER_STATUS.DELIVERED,
]);

/** States from which a dispute may be raised. Before goods move, cancel. */
export const DISPUTABLE_STATES = Object.freeze([
  ORDER_STATUS.SHIPPED,
  ORDER_STATUS.IN_TRANSIT,
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.REFUND_REQUESTED,
]);

/* ========================================================================== *
 * Helpers
 * ========================================================================== */

function generateShipmentNumber() {
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  return `SHP-${stamp}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

/**
 * Walk ONE declared edge, recording it.
 *
 * Throws for an undeclared edge — that is the point of the table. It does not
 * decide whether the caller is allowed to make the move; the caller's own guard
 * does that, and says why in words the user can act on.
 */
function move(order, next, { actorId, note } = {}) {
  orderStateMachine.assertTransition(order.status, next);
  order.status = next;
  order.statusHistory.push({ status: next, at: new Date(), by: actorId ?? null, note: note ?? null });
}

/** Walk a chain of edges. Used where the spec skips a state this project has. */
function walk(order, path, { actorId, note } = {}) {
  for (const step of path) move(order, step, { actorId, note });
}

/**
 * The declared route from a consignment's current status to DELIVERED.
 *
 * There is no PICKED_UP -> DELIVERED edge, and adding one would be the wrong
 * fix: a consignment that reached the buyer did pass through transit, and the
 * tracking history is the only place that fact is ever recorded. So the walk is
 * explicit, exactly as the ORDER walks SHIPPED -> IN_TRANSIT -> DELIVERED.
 *
 * Returns an empty path for a consignment that was never dispatched (PENDING,
 * READY) or has already finished — neither can be "delivered", and skipping
 * them is why a partially dispatched order does not corrupt on confirmation.
 */
function shipmentPathToDelivered(status) {
  switch (status) {
    case SHIPMENT_STATUS.PICKED_UP:
      return [SHIPMENT_STATUS.IN_TRANSIT, SHIPMENT_STATUS.DELIVERED];
    case SHIPMENT_STATUS.IN_TRANSIT:
    case SHIPMENT_STATUS.OUT_FOR_DELIVERY:
      return [SHIPMENT_STATUS.DELIVERED];
    default:
      return [];
  }
}

/* ========================================================================== *
 * Scoped reads — no function here takes an order id alone
 * ========================================================================== */

/**
 * The supplier's view of one of THEIR orders.
 *
 * Scoped on `sellers`, so a competitor's order is not found rather than
 * found-and-refused. 404, never 403 — a 403 confirms the id exists, and order
 * volume is exactly what a competitor would like to establish.
 */
/**
 * CONTAINMENT: a seller may only fulfil an order that is theirs ALONE.
 *
 * `sellers` is an ARRAY. A retail basket spanning two vendors produces ONE
 * order carrying both of them - `order.service.js` builds the field from every
 * cart line. The scoping query above matches on MEMBERSHIP, so on such an order
 * it matches the whole document for either seller, and every consequence
 * follows from that one fact:
 *
 *   - `toCustomerJSON()` serialises EVERY line, so a vendor reads a
 *     competitor's unit prices, MRP and line totals on the shared order
 *   - `createShipment` defaults to every `order.items` entry, so a vendor can
 *     dispatch another vendor's goods on paper
 *   - `cancelB2BOrder` refunds the WHOLE payment and restocks the whole
 *     order-level reservation
 *   - `confirmDelivery` moves the whole order to DELIVERED, which starts the
 *     other seller's settlement clock without them shipping anything
 *
 * The real fix is a per-seller VIEW of an order: lines filtered to the caller,
 * a note and timestamps per seller, a cancellation scoped to that seller's own
 * subtotal. That is a much larger change. Until it exists, the safe answer is
 * to refuse rather than to serve a view that cannot be made correct.
 *
 * 409 rather than 404, deliberately. The 404-not-403 convention elsewhere in
 * this file exists to stop a COMPETITOR confirming an order id. That reasoning
 * does not apply here: the membership filter has already run, so only a seller
 * who genuinely has lines on this order reaches this check. Telling them it
 * does not exist would be a lie to a legitimate seller about their own sale,
 * and it discloses nothing they could not already see.
 */
function assertSingleSellerOrder(order) {
  if ((order.sellers?.length ?? 0) > 1) {
    throw ApiError.conflict(
      'This order contains items from more than one seller, and cannot be managed '
        + 'from the seller console yet. Please contact support to have it fulfilled.',
      { errors: [{ field: 'sellers', message: 'MULTI_SELLER_ORDER' }] },
    );
  }
  return order;
}

/**
 * The order, for a seller who has lines on it.
 *
 * `requireSoleSeller` IS THE SEAM BETWEEN TWO CORRECT ANSWERS.
 *
 * A shared order used to be refused here for every seller operation, on the
 * stated grounds that a per-seller view "cannot be made correct". For reading
 * and for shipping it since has been: `createShipment` filters to the caller's
 * own lines, refuses a line naming another seller, and the read paths project
 * only the caller's items (`sharedOrderSellerOwnership.api.test.js`). Blocking
 * those would now throw away a working feature.
 *
 * What is still NOT per-seller is the ORDER-LEVEL status transitions —
 * start processing, ready to ship, confirm delivery, cancel. Each moves the
 * whole order, so on a shared order one seller would be moving another
 * seller's sale. Those pass `requireSoleSeller` and keep refusing, which is
 * exactly the containment the blanket check was added for.
 *
 * `markShipped` is deliberately absent from that list: it acts on a SHIPMENT,
 * which already belongs to one seller.
 *
 * The BUYER paths load the order through `getForBuyerOrThrow` instead and are
 * untouched: a customer's own multi-seller order is theirs to see and to
 * cancel exactly as before.
 */
export async function getForSeller(orderId, sellerId, { requireSoleSeller = false } = {}) {
  if (!mongoose.isValidObjectId(orderId)) throw ApiError.notFound('Order not found');

  const order = await Order.findOne({ _id: orderId, sellers: sellerId });
  if (!order) throw ApiError.notFound('Order not found');

  return requireSoleSeller ? assertSingleSellerOrder(order) : order;
}

export async function listForSeller(
  sellerId,
  { page = 1, limit = 20, status, channel = CHANNELS.B2B, search } = {},
) {
  const filter = {
    sellers: sellerId,
    /*
     * NO multi-seller exclusion here any more.
     *
     * This filter used to drop shared orders from the listing, because it
     * serialised each order with `toCustomerJSON()` — every line's unit price
     * and total, a competitor's included. The controller now renders the list
     * with `Order.toSellerJSON(sellerId)`, which projects only the caller's own
     * lines, so the leak the exclusion existed to stop cannot happen and
     * hiding the order merely lost the seller a sale they have to fulfil.
     */
  };
  if (channel) filter.channel = channel;
  if (status) filter.status = status;

  if (search && String(search).trim()) {
    const term = String(search).trim();
    // Anchored, and escaped: an unescaped term lets a caller inject a regex
    // that scans the whole collection.
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { orderNumber: new RegExp(`^${escaped}`, 'i') },
      { 'b2b.quotationNumber': new RegExp(`^${escaped}`, 'i') },
    ];
  }

  const [items, total] = await Promise.all([
    Order.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Order.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/** The buyer's own orders, channel-scoped. */
export async function listForBuyer(userId, { page = 1, limit = 20, status, channel } = {}) {
  const filter = { user: userId };
  if (channel) filter.channel = channel;
  if (status) filter.status = status;

  const [items, total] = await Promise.all([
    Order.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Order.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/**
 * The shipments on an order, as ONE party sees them. Exactly one of `sellerId`
 * or `buyerId` is required (Security Fix 4): with neither, this used to return
 * every seller's shipments on the order.
 */
export async function listShipments(orderId, { sellerId, buyerId } = {}) {
  if (Boolean(sellerId) === Boolean(buyerId)) {
    throw ApiError.forbidden('Shipments are listed for one buyer or one seller.');
  }
  const filter = { order: orderId };
  if (sellerId) filter.seller = sellerId;
  if (buyerId) filter.buyer = buyerId;
  return Shipment.find(filter).sort({ createdAt: 1 });
}

/* ========================================================================== *
 * G4 — seller fulfilment
 * ========================================================================== */

/**
 * Start work on a confirmed order.
 *
 * CONFIRMED means the money is verified and the stock is committed — Phase E
 * did both, in one transaction. A supplier cannot begin on an unpaid order, and
 * the message says which state it is actually in rather than a bare refusal.
 */
export async function startProcessing(orderId, sellerId, { actorId, note, req } = {}) {
  const order = await getForSeller(orderId, sellerId, { requireSoleSeller: true });

  if (order.status === ORDER_STATUS.PROCESSING) {
    return { order, changed: false };
  }

  if (order.status !== ORDER_STATUS.CONFIRMED) {
    throw ApiError.conflict(
      `An order that is ${order.status} cannot be moved into processing. It must be CONFIRMED first.`,
    );
  }

  // CLAIM the transition. Three concurrent "Start processing" clicks would
  // otherwise all read CONFIRMED and all append a history entry — the state
  // would be right and the record would be wrong three times over. The filter
  // on `status` is what makes exactly one of them win, in the database.
  const claim = await Order.updateOne(
    { _id: order._id, status: ORDER_STATUS.CONFIRMED },
    {
      $set: {
        status: ORDER_STATUS.PROCESSING,
        'fulfillment.processingAt': new Date(),
        ...(note && { 'fulfillment.sellerNote': note }),
      },
      $push: {
        statusHistory: {
          status: ORDER_STATUS.PROCESSING,
          at: new Date(),
          by: actorId ?? null,
          note: note ?? 'Processing started',
        },
      },
    },
  );

  const fresh = await Order.findById(order._id);

  if (claim.matchedCount === 0) {
    // Lost the race. The winner's state is the answer, not an error.
    return { order: fresh, changed: false };
  }

  await auditTransition(fresh, ORDER_STATUS.CONFIRMED, ORDER_STATUS.PROCESSING, { actorId, sellerId, req });

  return { order: fresh, changed: true };
}

/**
 * Goods are packed and waiting for the carrier.
 *
 * Walks PROCESSING -> PACKED -> READY_TO_SHIP. Both edges already existed;
 * travelling them rather than adding a shortcut keeps the history honest and
 * leaves the table unchanged for the B2C flow that also reads it.
 */
export async function markReadyToShip(orderId, sellerId, { actorId, note, req } = {}) {
  const order = await getForSeller(orderId, sellerId, { requireSoleSeller: true });

  if (order.status === ORDER_STATUS.READY_TO_SHIP) {
    return { order, changed: false };
  }

  const from = order.status;

  if (![ORDER_STATUS.PROCESSING, ORDER_STATUS.PACKED].includes(from)) {
    throw ApiError.conflict(
      `An order that is ${from} cannot be marked ready to ship. It must be in processing first.`,
    );
  }

  // Validate the walk against the table BEFORE claiming it, so an undeclared
  // edge still fails loudly rather than being written by a raw update.
  const path =
    from === ORDER_STATUS.PROCESSING
      ? [ORDER_STATUS.PACKED, ORDER_STATUS.READY_TO_SHIP]
      : [ORDER_STATUS.READY_TO_SHIP];

  let cursor = from;
  for (const step of path) {
    orderStateMachine.assertTransition(cursor, step);
    cursor = step;
  }

  // Conditional on the state the caller actually found — one winner.
  const claim = await Order.updateOne(
    { _id: order._id, status: from },
    {
      $set: { status: ORDER_STATUS.READY_TO_SHIP, 'fulfillment.readyAt': new Date() },
      $push: {
        statusHistory: {
          $each: path.map((step) => ({
            status: step,
            at: new Date(),
            by: actorId ?? null,
            note: note ?? 'Packed and ready for dispatch',
          })),
        },
      },
    },
  );

  const fresh = await Order.findById(order._id);
  if (claim.matchedCount === 0) return { order: fresh, changed: false };

  await auditTransition(fresh, from, ORDER_STATUS.READY_TO_SHIP, { actorId, sellerId, req });

  return { order: fresh, changed: true };
}

/**
 * Create a consignment.
 *
 * DOES NOT dispatch it. Creating a shipment records what is going and with
 * whom; `markShipped` is the separate act of saying it has left. Splitting them
 * matters because a supplier books a carrier before the pallet moves, and
 * collapsing the two would make the buyer's "dispatched" date a lie.
 *
 * Quantities are validated against the ORDER LINES and against what previous
 * shipments already carried, so a supplier cannot ship 600 units of a 500-unit
 * order across two consignments.
 *
 * @param {object} input
 * @param {Array}  [input.lines]  [{ orderItemId, quantity }] — defaults to everything unshipped
 * @param {string} input.idempotencyKey
 */
export async function createShipment(orderId, sellerId, input, { actorId, req } = {}) {
  const order = await getForSeller(orderId, sellerId);

  if (![ORDER_STATUS.PROCESSING, ORDER_STATUS.PACKED, ORDER_STATUS.READY_TO_SHIP, ORDER_STATUS.SHIPPED].includes(order.status)) {
    throw ApiError.conflict(
      `An order that is ${order.status} cannot be shipped. Move it into processing first.`,
    );
  }

  const key = String(input.idempotencyKey ?? '').trim();
  if (key.length < 8) {
    throw ApiError.badRequest('Creating a shipment requires an idempotencyKey of at least 8 characters.');
  }

  // The idempotent read, before anything is written.
  const existing = await Shipment.findOne({ order: order._id, idempotencyKey: key });
  if (existing) return { shipment: existing, order, created: false };

  // How much of each line is already on a consignment.
  const priorShipments = await Shipment.find({ order: order._id });
  const alreadyShipped = new Map();
  for (const shipment of priorShipments) {
    for (const line of shipment.lines) {
      const id = line.orderItem.toString();
      alreadyShipped.set(id, (alreadyShipped.get(id) ?? 0) + line.quantity);
    }
  }

  /**
   * A CONSIGNMENT CARRIES ONLY THE CALLER'S OWN LINES.
   *
   * An order can hold lines from several sellers, and `getForSeller` admits
   * any seller ON the order — membership, which is the right test for "may I
   * see this order at all" and the wrong one for "whose goods are these".
   * Every line names the seller that owes it (`Order.items[].seller`), and
   * shipments are already read back per seller (`listShipments`), so the
   * boundary exists; creation is where it was missing. Left unscoped, a
   * default shipment swept up every unshipped line on the order — a
   * competitor's goods included — and stamped the consignment with THIS
   * seller's id, and an explicit line naming another seller's item was
   * accepted just as readily.
   */
  const ownLines = order.items.filter((item) => String(item.seller) === String(sellerId));
  const ownItemIds = new Set(ownLines.map((item) => item._id.toString()));

  const requested =
    Array.isArray(input.lines) && input.lines.length > 0
      ? input.lines
      : ownLines
          .map((item) => ({
            orderItemId: item._id.toString(),
            quantity: item.quantity - (alreadyShipped.get(item._id.toString()) ?? 0),
          }))
          .filter((line) => line.quantity > 0);

  if (requested.length === 0) {
    throw ApiError.conflict('Every line you fulfil on this order has already been shipped.');
  }

  const lines = [];
  for (const line of requested) {
    const item = order.items.id(line.orderItemId);
    /**
     * Another seller's line is refused with the SAME message as a line that is
     * not on the order at all: a supplier learns nothing about what else the
     * basket holds from the way their mistake is rejected.
     */
    if (!item || !ownItemIds.has(item._id.toString())) {
      throw ApiError.badRequest('A shipment line names an item that is not on this order');
    }

    const remaining = item.quantity - (alreadyShipped.get(item._id.toString()) ?? 0);
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      throw ApiError.badRequest('A shipment quantity must be a positive whole number');
    }
    if (line.quantity > remaining) {
      throw ApiError.badRequest(
        `${item.name}: only ${remaining} of ${item.quantity} remain unshipped, but ${line.quantity} were requested.`,
      );
    }

    lines.push({
      orderItem: item._id,
      product: item.product,
      name: item.name,
      sku: item.sku,
      quantity: line.quantity,
    });
  }

  let shipment;
  try {
    [shipment] = await Shipment.create([
      {
        shipmentNumber: generateShipmentNumber(),
        order: order._id,
        seller: sellerId,
        buyer: order.user,
        lines,
        status: SHIPMENT_STATUS.PENDING,
        carrier: input.carrier ?? null,
        trackingReference: input.trackingReference ?? null,
        trackingUrl: input.trackingUrl ?? null,
        packageCount: input.packageCount ?? null,
        weightGrams: input.weightGrams ?? null,
        expectedDeliveryAt: input.expectedDeliveryAt ?? null,
        sellerNote: input.sellerNote ?? null,
        idempotencyKey: key,
        events: [
          {
            status: SHIPMENT_STATUS.PENDING,
            at: new Date(),
            by: actorId ?? null,
            note: 'Consignment created',
            source: 'MANUAL',
          },
        ],
      },
    ]);
  } catch (error) {
    // Lost a concurrent race on the unique index. The winner's consignment is
    // the right answer — this is exactly what the key exists for.
    if (error?.code === 11000) {
      const winner = await Shipment.findOne({ order: order._id, idempotencyKey: key });
      if (winner) return { shipment: winner, order, created: false };
    }
    throw error;
  }

  await Order.updateOne({ _id: order._id }, { $inc: { 'fulfillment.shipmentCount': 1 } });

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.SHIPMENT_CREATED,
    resourceType: 'Shipment',
    resourceId: shipment._id,
    message: `Shipment ${shipment.shipmentNumber} created for order ${order.orderNumber}`,
    after: { orderId: order._id.toString(), lineCount: lines.length },
  }).catch(() => {});

  return { shipment, order: await Order.findById(order._id), created: true };
}

/**
 * Dispatch: the consignment has physically left.
 *
 * Requires a carrier and a tracking reference — a "shipped" order the buyer
 * cannot trace is worse than one still marked ready, because it stops them
 * asking. The order follows to SHIPPED the first time any consignment leaves.
 */
export async function markShipped(shipmentId, sellerId, input = {}, { actorId, req } = {}) {
  const shipment = await loadShipmentForSeller(shipmentId, sellerId);

  if (shipment.dispatchedAt) {
    return { shipment, changed: false };
  }

  const carrier = input.carrier ?? shipment.carrier;
  const trackingReference = input.trackingReference ?? shipment.trackingReference;

  if (!carrier || !String(carrier).trim()) {
    throw ApiError.badRequest('A carrier is required before a shipment can be dispatched.');
  }
  if (!trackingReference || !String(trackingReference).trim()) {
    throw ApiError.badRequest('A tracking reference is required before a shipment can be dispatched.');
  }

  const order = await getForSeller(shipment.order, sellerId);

  if (![ORDER_STATUS.READY_TO_SHIP, ORDER_STATUS.SHIPPED].includes(order.status)) {
    throw ApiError.conflict(
      `An order that is ${order.status} cannot be dispatched. Mark it ready to ship first.`,
    );
  }

  const dispatched = await withTransaction(async (session) => {
    /**
     * The document this callback mutates is the one it LOADED, not the one from
     * outside — see the note on `seller.service.js submitVerification`.
     *
     * This re-read was already here, but its result was merged back onto the
     * outer document with `Object.assign(shipment, live)`. That copies a
     * Mongoose document's own enumerable properties — `_doc`, `$__`, `$isNew` —
     * so the outer object ended up sharing the loaded document's data and
     * change-tracking by reference. It happened to behave, and it depended
     * entirely on Mongoose's internal shape: the day `_doc` stops being an own
     * property, every retry silently saves the wrong state.
     *
     * Using the loaded document directly says the same thing without the
     * dependency, and the state machine below now provably reads database
     * state on every attempt rather than the previous attempt's mutations.
     */
    const live = await Shipment.findById(shipment._id).session(session);
    if (!live || live.dispatchedAt) return null;

    live.carrier = carrier;
    live.trackingReference = trackingReference;
    if (input.trackingUrl) live.trackingUrl = input.trackingUrl;
    if (input.expectedDeliveryAt) live.expectedDeliveryAt = input.expectedDeliveryAt;

    // PENDING -> READY -> PICKED_UP, each edge declared.
    for (const next of [SHIPMENT_STATUS.READY, SHIPMENT_STATUS.PICKED_UP]) {
      if (live.status === next) continue;
      shipmentStateMachine.assertTransition(live.status, next);
      live.status = next;
      live.events.push({
        status: next,
        at: new Date(),
        by: actorId ?? null,
        note: next === SHIPMENT_STATUS.PICKED_UP ? `Dispatched via ${carrier}` : 'Ready for the carrier',
        source: 'MANUAL',
      });
    }

    live.dispatchedAt = new Date();
    await live.save({ session });

    // The order follows on the FIRST dispatch only, and the update is
    // conditional so two consignments leaving at once move it once.
    await Order.updateOne(
      { _id: order._id, status: ORDER_STATUS.READY_TO_SHIP },
      {
        $set: { status: ORDER_STATUS.SHIPPED, 'fulfillment.shippedAt': new Date() },
        $push: {
          statusHistory: {
            status: ORDER_STATUS.SHIPPED,
            at: new Date(),
            by: actorId ?? null,
            note: `Dispatched via ${carrier}`,
          },
        },
      },
      { session },
    );

    return live;
  }, { label: 'fulfillment.markShipped' });

  /**
   * Another consignment on the same order won the race and dispatched this one
   * already. Nothing changed here; the caller is told so, exactly as the
   * `dispatchedAt` guard above the transaction does.
   */
  if (!dispatched) {
    return { shipment, changed: false };
  }

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.SHIPMENT_DISPATCHED,
    resourceType: 'Shipment',
    resourceId: dispatched._id,
    message: `Shipment ${dispatched.shipmentNumber} dispatched via ${carrier}`,
    after: { trackingReference },
  }).catch(() => {});

  /**
   * After the commit. The carrier and tracking reference come from the SHIPMENT
   * that was just recorded, never from a frontend action — a notification must
   * follow the actual domain transition, not a button (L38).
   */
  await emit(DOMAIN_EVENTS.ORDER_SHIPPED, {
    orderId: order._id,
    carrier: dispatched.carrier,
    trackingReference: dispatched.trackingReference,
  });

  return { shipment: dispatched, order: await Order.findById(order._id), changed: true };
}

/**
 * Append a tracking event.
 *
 * The correction workflow G7 asks for. It APPENDS rather than rewriting, so a
 * mistake and its correction both remain in the record — which is what makes a
 * shipment auditable at all. There is no way to delete an event.
 */
export async function recordTrackingEvent(shipmentId, sellerId, input, { actorId } = {}) {
  const shipment = await loadShipmentForSeller(shipmentId, sellerId);

  if (Shipment.TERMINAL.includes(shipment.status)) {
    throw ApiError.conflict(`This shipment is ${shipment.status} and no longer moving.`);
  }

  shipmentStateMachine.assertTransition(shipment.status, input.status);

  shipment.status = input.status;
  shipment.events.push({
    status: input.status,
    at: input.at ?? new Date(),
    location: input.location ?? null,
    note: input.note ?? null,
    by: actorId ?? null,
    source: 'MANUAL',
  });

  if (input.status === SHIPMENT_STATUS.DELIVERED) shipment.deliveredAt = new Date();

  await shipment.save();
  return shipment;
}

async function loadShipmentForSeller(shipmentId, sellerId) {
  if (!mongoose.isValidObjectId(shipmentId)) throw ApiError.notFound('Shipment not found');
  const shipment = await Shipment.findOne({ _id: shipmentId, seller: sellerId });
  if (!shipment) throw ApiError.notFound('Shipment not found');
  return shipment;
}

export async function loadShipmentForBuyer(shipmentId, buyerId) {
  if (!mongoose.isValidObjectId(shipmentId)) throw ApiError.notFound('Shipment not found');
  const shipment = await Shipment.findOne({ _id: shipmentId, buyer: buyerId });
  if (!shipment) throw ApiError.notFound('Shipment not found');
  return shipment;
}

/* ========================================================================== *
 * G11 — delivery
 * ========================================================================== */

/**
 * Confirm delivery.
 *
 * Either party may confirm: the buyer because they received the goods, the
 * supplier because the carrier told them. Both are recorded with who said so,
 * because "delivered" is the fact that starts the return window and eventually
 * the payout clock.
 *
 * Walks SHIPPED -> IN_TRANSIT -> DELIVERED where the order has not been through
 * IN_TRANSIT yet. Idempotent: a second confirmation returns the first result.
 */
export async function confirmDelivery(orderId, { buyerId, sellerId, actorId, note, req } = {}) {
  const order = buyerId
    ? await getForBuyerOrThrow(orderId, buyerId)
    : await getForSeller(orderId, sellerId, { requireSoleSeller: true });

  if (order.status === ORDER_STATUS.DELIVERED || order.fulfillment?.deliveredAt) {
    return { order, changed: false };
  }

  if (![ORDER_STATUS.SHIPPED, ORDER_STATUS.IN_TRANSIT].includes(order.status)) {
    throw ApiError.conflict(
      `An order that is ${order.status} cannot be confirmed as delivered. It must have been dispatched first.`,
    );
  }

  const from = order.status;
  const path =
    from === ORDER_STATUS.SHIPPED
      ? [ORDER_STATUS.IN_TRANSIT, ORDER_STATUS.DELIVERED]
      : [ORDER_STATUS.DELIVERED];

  await withTransaction(async (session) => {
    // Re-read inside the session, and re-check: a concurrent confirmation may
    // have landed between the guard above and this write.
    const live = await Order.findById(order._id).session(session);
    if (!live || live.status !== from) return;

    walk(live, path, { actorId, note: note ?? 'Delivery confirmed' });
    live.fulfillment.deliveredAt = new Date();
    live.fulfillment.deliveryConfirmedBy = actorId ?? null;
    await live.save({ session });

    // Every DISPATCHED consignment on this order follows it to DELIVERED.
    const shipments = await Shipment.find({ order: order._id }).session(session);
    for (const shipment of shipments) {
      const path = shipmentPathToDelivered(shipment.status);
      if (path.length === 0) continue;

      for (const next of path) {
        shipmentStateMachine.assertTransition(shipment.status, next);
        shipment.status = next;
        shipment.events.push({
          status: next,
          at: new Date(),
          by: actorId ?? null,
          note: next === SHIPMENT_STATUS.DELIVERED ? note ?? 'Delivery confirmed' : 'In transit',
          source: 'MANUAL',
        });
      }

      shipment.deliveredAt = new Date();
      // eslint-disable-next-line no-await-in-loop
      await shipment.save({ session });
    }
  }, { label: 'fulfillment.confirmDelivery' });

  const settled = await Order.findById(order._id);

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId ?? null,
    action: AUDIT_ACTIONS.DELIVERY_CONFIRMED,
    resourceType: 'Order',
    resourceId: order._id,
    message: `Order ${order.orderNumber} confirmed delivered`,
    before: { status: from },
    after: { status: settled.status, by: buyerId ? 'BUYER' : 'SELLER' },
  }).catch(() => {});

  const changed = settled.status === ORDER_STATUS.DELIVERED;

  // After the commit (domain/orderEvents.js). Delivery is what makes an
  // affiliate commission real; the emitter guards each handler, so a
  // downstream failure cannot undo a delivery that actually happened.
  if (changed) {
    await emit(ORDER_EVENTS.DELIVERED, { orderId: order._id });
  }

  return { order: settled, changed };
}

/* ========================================================================== *
 * G8 and G9 — cancellation and refund
 * ========================================================================== */

/**
 * Cancel a B2B order, refunding if it was paid.
 *
 * ONE TRANSACTION, and the order of operations is the whole design:
 *
 *   1. A CONDITIONAL update claims the cancellation. `matchedCount === 0` means
 *      somebody else won, and the loser reads their result instead of erroring.
 *   2. The stock goes back through the RIGHT inventory operation — `release`
 *      for a held reservation, `restock` for a committed one. Using release on
 *      a committed reservation would invent stock.
 *   3. The refund is requested from Phase E, OUTSIDE the transaction, because
 *      it is a call to a payment provider.
 *
 * The refund key is derived from the order id, so a retried cancellation asks
 * Phase E for the same refund and Phase E returns the one it already made.
 */
export async function cancelB2BOrder(orderId, { buyerId, sellerId, reason, actorId, req } = {}) {
  /**
   * A BUYER CANCELLING HERE MUST BE CANCELLING A WHOLESALE ORDER.
   *
   * The two channels cancel by deliberately different rules
   * (docs/B2B_FULFILLMENT.md): retail stops at PAYMENT_PENDING, wholesale runs
   * to PROCESSING, because a negotiated order carries a commitment a basket
   * does not. This lookup filtered on the id and the owner alone, so a buyer
   * holding B2B permissions could take a CONFIRMED retail order that
   * `/customer/orders/:id/cancel` had just refused, send it to
   * `/customer/b2b/orders/:id/cancel`, and have it cancelled AND REFUNDED under
   * the wider rule. One order, two routes, two answers, and real money moved on
   * the wrong one.
   *
   * Only the BUYER side is scoped. A seller reaches this through
   * `/vendor/b2b/orders`, which Phase O deliberately opened to retail orders so
   * one desk fulfils both channels — and the seller's window
   * (`SELLER_CANCELLABLE`) is the same either way, so there is no rule to
   * escape. Scoping that side would take away working behaviour to fix nothing.
   */
  const order = buyerId
    ? await getForBuyerOrThrow(orderId, buyerId, { channel: CHANNELS.B2B })
    : await getForSeller(orderId, sellerId, { requireSoleSeller: true });

  if (order.status === ORDER_STATUS.CANCELLED) {
    return { order, changed: false, refund: null };
  }

  const allowed = buyerId ? BUYER_CANCELLABLE : SELLER_CANCELLABLE;
  if (!allowed.includes(order.status)) {
    throw ApiError.conflict(
      `An order that is ${order.status} can no longer be cancelled. ` +
        (REFUNDABLE_STATES.includes(order.status)
          ? 'Request a refund or open a dispute instead.'
          : 'Contact the other party.'),
    );
  }

  const from = order.status;
  const wasPaid = order.paymentStatus === PAYMENT_STATUS.VERIFIED;
  /**
   * Whether the units were already taken off the shelf.
   *
   * A paid order committed its stock when it was paid. A cash-on-delivery order
   * committed it when it was CONFIRMED, before any money — so "paid" is not the
   * test for "committed" any more. Asking the paid question of an unpaid COD
   * order sent it down the release branch, which does nothing to committed
   * stock: the units would have been lost for good.
   */
  const cashOnDelivery = order.payment?.method === PAYMENT_METHOD.COD;
  const committed = wasPaid || cashOnDelivery;

  /**
   * AN UNPAID ORDER IS CANCELLED ONLY WHEN NO PAYMENT ON IT CAN STILL SETTLE.
   * Asked outside the transaction, because it may call the gateway; re-checked
   * under the order's lock inside it, so a capture landing in between wins.
   */
  const recovery = committed ? null : await paymentRecovery.assertCancellable(order);

  const claimed = await withTransaction(async (session) => {
    if (recovery) {
      await paymentRecovery.lockOrder(order._id, session);
      if (!(await paymentRecovery.attemptsUnchanged(order._id, recovery.fingerprint, session))) {
        throw paymentRecovery.cancelBlockedError(paymentRecovery.RETRY_BLOCK_REASON.PAYMENT_UNRESOLVED);
      }
    }

    // 1. Claim it. Two concurrent cancellations cannot both proceed.
    const claim = await Order.updateOne(
      { _id: order._id, status: from },
      {
        $set: {
          status: ORDER_STATUS.CANCELLED,
          cancelledAt: new Date(),
          cancellationReason: reason ?? null,
        },
        $push: {
          statusHistory: {
            status: ORDER_STATUS.CANCELLED,
            at: new Date(),
            by: actorId ?? null,
            note: reason ?? (buyerId ? 'Cancelled by buyer' : 'Cancelled by supplier'),
          },
        },
      },
      { session },
    );

    if (claim.matchedCount === 0) return false;

    // 2. Give the stock back through the correct operation.
    if (order.reservationId) {
      if (committed) {
        // The commit already took the units off the shelf; put them back.
        await inventoryService.restockForOrder({
          reservationId: order.reservationId,
          session,
          reason: `Order ${order.orderNumber} cancelled`,
        });
      } else {
        await inventoryService.releaseReservation({
          reservationId: order.reservationId,
          session,
          reason: `Order ${order.orderNumber} cancelled`,
        });
      }
      await Order.updateOne({ _id: order._id }, { $set: { stockReserved: false } }, { session });
    }

    /**
     * 3. Cash on delivery that was never collected: close the payment.
     *
     * No money moved, so there is nothing to refund — the payment is CANCELLED,
     * never PAID, and stops showing as due. A COD order whose cash WAS
     * collected is VERIFIED and takes the refund path below like any paid order.
     */
    if (cashOnDelivery && !wasPaid) {
      await Payment.updateOne(
        { order: order._id, method: PAYMENT_METHOD.COD, status: PAYMENT_TXN_STATUS.PENDING },
        {
          $set: {
            status: PAYMENT_TXN_STATUS.CANCELLED,
            cancelledAt: new Date(),
            failure: { code: 'ORDER_CANCELLED', message: 'The order was cancelled before delivery.', at: new Date() },
          },
          $push: {
            statusHistory: {
              status: PAYMENT_TXN_STATUS.CANCELLED,
              at: new Date(),
              source: 'SYSTEM',
              note: 'Order cancelled before the cash was collected',
            },
          },
        },
        { session },
      );
    }

    return true;
  }, { label: 'fulfillment.cancelB2BOrder' });

  const fresh = await Order.findById(orderId);

  if (!claimed) {
    // Lost the race. Report the winner's outcome.
    return { order: fresh, changed: false, refund: null };
  }

  // 3. Refund, outside the transaction. Phase E owns the money.
  let refund = null;
  if (wasPaid) {
    refund = await refundOrder(fresh, {
      reason: reason ?? 'Order cancelled',
      actorId,
      req,
      keySuffix: 'cancel',
    }).catch((error) => ({ error: error.message }));
  }

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId ?? null,
    action: AUDIT_ACTIONS.ORDER_STATUS_CHANGED,
    resourceType: 'Order',
    resourceId: order._id,
    before: { status: from },
    after: { status: ORDER_STATUS.CANCELLED, refunded: Boolean(refund?.refunded) },
    message: reason ?? undefined,
  }).catch(() => {});

  // After the commit. A cancellation reverses the commission in full — the
  // goods never moved, so nothing was earned whatever the refund arithmetic
  // says. The refund itself emits `order.refunded` separately; reversal is
  // cumulative, so the two together still take back exactly the commission.
  await emit(ORDER_EVENTS.CANCELLED, { orderId: order._id, reason });

  return { order: await Order.findById(orderId), changed: true, refund };
}

/**
 * Buyer asks for money back on a DELIVERED order.
 *
 * Deliberately NOT a cancellation. The goods are with the buyer, so nothing is
 * restocked and no money moves here — this records a request and moves the
 * order to REFUND_REQUESTED. The supplier or an administrator settles it, which
 * is where `refundOrder` is actually called from.
 *
 * A refund that fired automatically on request would make "request a refund"
 * the cheapest way to steal a pallet.
 */
export async function requestRefund(orderId, buyerId, { reason, amount, req } = {}) {
  /**
   * Wholesale only, for the same reason `cancelB2BOrder` is: this is reached
   * solely through `/customer/b2b/orders/:id/refund-request`, the retail side
   * has no equivalent, and it marks the order REFUND_REQUESTED — a mutation a
   * retail order should not acquire through a wholesale route.
   */
  const order = await getForBuyerOrThrow(orderId, buyerId, { channel: CHANNELS.B2B });

  if (order.status === ORDER_STATUS.REFUND_REQUESTED) {
    return { order, changed: false };
  }

  if (!REFUNDABLE_STATES.includes(order.status)) {
    throw ApiError.conflict(
      `A refund can only be requested on a delivered order. This one is ${order.status}.`,
    );
  }

  if (order.paymentStatus !== PAYMENT_STATUS.VERIFIED) {
    throw ApiError.conflict('This order has not been paid for, so there is nothing to refund.');
  }

  move(order, ORDER_STATUS.REFUND_REQUESTED, { actorId: buyerId, note: reason ?? 'Refund requested' });
  order.refundRequestedAt = new Date();
  order.refundReason = reason ?? null;
  await order.save();

  await recordAudit({
    req,
    actor: buyerId,
    action: AUDIT_ACTIONS.REFUND_REQUESTED,
    resourceType: 'Order',
    resourceId: order._id,
    message: `Refund requested on ${order.orderNumber}`,
    after: { reason: reason ?? null, claimed: amount ?? null },
  }).catch(() => {});

  return { order, changed: true };
}

/**
 * Put money back through Phase E.
 *
 * THE AMOUNT IS NEVER SUPPLIED BY A CLIENT. It is read from the Payment record,
 * which was itself written from the order total. `amount` here is an optional
 * cap for a partial refund and is checked by `paymentService.refund` against
 * what actually remains refundable — it can only ever refund less, never more.
 *
 * The idempotency key is DERIVED from the order and the purpose, so a retried
 * cancellation resolves to the refund Phase E already made rather than a second
 * one.
 */
export async function refundOrder(order, { amount, reason, actorId, req, keySuffix = 'refund' } = {}) {
  const payment = await Payment.findOne({
    order: order._id,
    status: { $in: [PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.REFUNDED] },
  }).sort({ createdAt: -1 });

  if (!payment) {
    return { refunded: false, reason: 'NO_SETTLED_PAYMENT' };
  }

  /**
   * CASH TAKES THE CASH PATH.
   *
   * A collected cash-on-delivery order has a PAID payment like any other, so it
   * used to fall straight through to `paymentService.refund` — which refuses a
   * COD payment outright, because there is no gateway transfer to reverse. The
   * 409 that came back was swallowed by `cancelB2BOrder` and aborted
   * `dispute.resolve` outright, so the buyer's cash was never returned and
   * nothing recorded that it was owed.
   *
   * Recording it as OWED is the honest answer here: no money has moved yet, and
   * it moves when somebody hands the notes over and says so
   * (`paymentService.confirmCashRefund`). The seller's entitlement is unwound
   * separately by the cancellation's own settlement reversal.
   */
  if (payment.method === PAYMENT_METHOD.COD) {
    return paymentService.recordCashRefundDue({
      paymentId: payment._id,
      amount,
      reason,
      idempotencyKey: `order:${order._id.toString()}:${keySuffix}`,
      actorId,
      req,
    });
  }

  const result = await paymentService.refund({
    paymentId: payment._id,
    amount,
    reason,
    idempotencyKey: `order:${order._id.toString()}:${keySuffix}`,
    actorId,
    req,
  });

  // Keep the order's cached figure in step with the authoritative Payment.
  const refreshed = await Payment.findById(payment._id);
  await Order.updateOne(
    { _id: order._id },
    {
      $set: {
        refundedAmount: refreshed.refundedAmount,
        ...(refreshed.refundedAmount >= refreshed.amount && {
          paymentStatus: PAYMENT_STATUS.REFUNDED,
        }),
      },
    },
  );

  return result;
}

/* ========================================================================== *
 * Shared read for the buyer side
 * ========================================================================== */

/**
 * Load one of the buyer's orders.
 *
 * DELIBERATELY NOT CHANNEL-SCOPED BY DEFAULT. Phase O mounted the retail
 * confirm-delivery route onto this same lookup (see
 * `modules/customer/orders/orders.routes.js`), because DELIVERED is what
 * triggers settlement and a B2C order had no way to reach it. Defaulting this
 * to B2B would silently take retail settlement away again.
 *
 * Callers that ARE channel-specific pass `channel` themselves — see
 * `cancelB2BOrder`.
 */
export async function getForBuyerOrThrow(orderId, buyerId, { channel = null } = {}) {
  if (!mongoose.isValidObjectId(orderId)) throw ApiError.notFound('Order not found');
  const order = await Order.findOne({
    _id: orderId,
    user: buyerId,
    ...(channel ? { channel } : {}),
  });
  if (!order) throw ApiError.notFound('Order not found');
  return order;
}

/* ========================================================================== *
 * Audit helper
 * ========================================================================== */

async function auditTransition(order, from, to, { actorId, sellerId, req }) {
  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId ?? null,
    action: AUDIT_ACTIONS.ORDER_STATUS_CHANGED,
    resourceType: 'Order',
    resourceId: order._id,
    before: { status: from },
    after: { status: to },
    message: `Order ${order.orderNumber}: ${from} -> ${to}`,
  }).catch(() => {});
}

export const fulfillmentService = Object.freeze({
  shipmentStateMachine,
  SELLER_CANCELLABLE,
  BUYER_CANCELLABLE,
  REFUNDABLE_STATES,
  DISPUTABLE_STATES,
  getForSeller,
  getForBuyerOrThrow,
  listForSeller,
  listForBuyer,
  listShipments,
  loadShipmentForBuyer,
  startProcessing,
  markReadyToShip,
  createShipment,
  markShipped,
  recordTrackingEvent,
  confirmDelivery,
  cancelB2BOrder,
  requestRefund,
  refundOrder,
});

export default fulfillmentService;
