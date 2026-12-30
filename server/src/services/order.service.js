import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Order from '../models/Order.js';
import CheckoutGroup from '../models/CheckoutGroup.js';
import Address from '../models/Address.js';
import Cart from '../models/Cart.js';
import Product from '../models/Product.js';
import ApiError from '../utils/ApiError.js';
import escapeRegex from '../utils/escapeRegex.js';
import productService from '../services/product.service.js';
import inventoryService from './inventory.service.js';
import paymentService from './payment.service.js';
import paymentRecovery from './paymentRecovery.service.js';
import { orderStateMachine } from '../domain/order.stateMachine.js';
import { multiSellerCartError } from '../domain/singleSellerOrder.js';
import { withTransaction } from '../utils/withTransaction.js';
import { addMoney, applyRate, assertMinor } from '../utils/money.js';
import { CHANNELS, ORDER_STATUS, PAYMENT_STATUS } from '../constants/status.js';
import { ORDER_EVENTS, emit } from '../domain/orderEvents.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { assertApprovedBuyer } from './businessBuyerAccess.service.js';
import { isFeatureEnabled } from './featureSwitches.service.js';
import { FEATURES } from '../constants/featureSwitches.js';

/**
 * ==========================================================================
 *  ORDER CORE SERVICE — shared contract
 *
 *  Person 1 owns this file (the buyer creates the order). Person 2 builds
 *  vendor fulfilment, shipping, refunds and admin management ON TOP of it,
 *  calling these functions rather than writing to `orders` directly.
 *  docs/MODULE_OWNERSHIP.md
 * ==========================================================================
 *
 * INTEGRATION SEAMS
 * -----------------
 *   1. inventoryService — CONNECTED in Phase D. Stock is held inside the same
 *      transaction that writes the order, so a short line rolls the order back
 *      with it. The signature declared in A4 did not change, which is why no
 *      checkout code moved to adopt it.
 *
 *   2. paymentService — STILL OPEN, and not faked. Until it exists an order
 *      stops at PAYMENT_PENDING. Marking an order paid without a verified
 *      gateway callback is precisely the "never trust frontend payment status"
 *      failure (rule 11).
 *
 * WHAT IS NEVER TRUSTED FROM THE CLIENT
 * -------------------------------------
 * The place-order request carries a shipping address id, an optional billing
 * address id and a note. That is all. Line items come from the server-side
 * cart, prices from productService, tax from the product's own rate, and
 * totals are summed here in integer paise. A client-supplied price, quantity
 * or total is not merely ignored — there is no field to send it in.
 */

/* ========================================================================== *
 * Status machine
 * ========================================================================== */

/**
 * Legal transitions for a retail order (§67).
 *
 * The table itself moved to `domain/order.stateMachine.js` in Phase E, because
 * paymentService also has to walk PAYMENT_PENDING -> PAYMENT_VERIFIED ->
 * CONFIRMED and a second copy of the table would be free to disagree with this
 * one. It is re-exported here so every existing import still resolves; the
 * edges are unchanged.
 *
 * Person 1 implements the buyer-side edges. The fulfilment edges (PROCESSING
 * onward) are declared so both engineers share one table, but the endpoints
 * that drive them are Person 2's and are not built here.
 */
export { orderStateMachine };

/** A customer may cancel only before anyone has acted on the order. */
export const CUSTOMER_CANCELLABLE = Object.freeze([
  ORDER_STATUS.PENDING,
  ORDER_STATUS.PAYMENT_PENDING,
]);

/* ========================================================================== *
 * Dependency seams
 * ========================================================================== */

export class DependencyUnavailableError extends ApiError {
  constructor(dependency, needed) {
    super(503, `${dependency} is not available yet. ${needed}`, {
      code: 'SERVICE_UNAVAILABLE',
    });
    this.name = 'DependencyUnavailableError';
    this.dependency = dependency;
  }
}

/**
 * Inventory — CONNECTED as of Phase D.
 *
 * The seam this file declared in A4 is now filled by
 * `services/inventory.service.js`. The signature is unchanged, which is the
 * point of having declared it: Person 1's checkout code did not move.
 *
 *   reserveForOrder({ orderId, lines, session }) -> { reservationId }
 *   releaseReservation({ reservationId, session })
 *
 * Both run inside the CALLER'S transaction, so a hold taken here rolls back
 * with the order it was taken for.
 */
export const reserveStock = inventoryService.reserveForOrder;
export const releaseStock = inventoryService.releaseReservation;

/**
 * Payment — CONNECTED as of Phase E.
 *
 * The seam declared in A4 is filled by `services/payment.service.js`, owned by
 * Person 2. The signatures are the ones that were declared, which is why no
 * checkout code moved to adopt them:
 *
 *   initiate({ order, method }) -> { paymentId, provider, redirectUrl }
 *   verify({ paymentId, providerPayload }) -> { verified, reference }
 *
 * Verification is ALWAYS against the provider. Nothing a browser sends can move
 * an order to PAYMENT_VERIFIED; see the header of payment.service.js.
 */
export const initiatePayment = paymentService.initiate;
export const verifyPayment = paymentService.verify;

/* ========================================================================== *
 * Pricing — server-side, integer paise only
 * ========================================================================== */

/**
 * Price a set of cart lines against LIVE products.
 *
 * Returns the priced lines plus totals. Called by the checkout summary AND by
 * order placement, so what a customer is shown and what they are charged are
 * produced by the same code rather than two implementations that drift.
 *
 * Delivery is charged PER SELLER: a basket spanning two vendors is two
 * shipments, and a single flat charge would under-recover on one of them. Each
 * seller's charge is waived when that seller's own subtotal clears their free
 * delivery threshold.
 *
 * Tax uses the rate stored on the product, in basis points. Real GST — HSN
 * codes, place of supply, intra vs inter-state splits — is a compliance domain
 * scheduled with the settlement work and sourced from finance, not invented
 * here (risk R10).
 */
export async function priceLines(cartLines) {
  const priced = [];

  for (const line of cartLines) {
    // Re-fetch through the contract: visibility, channel scoping and
    // sellability are all re-checked at pricing time.
    const product = await productService.getForBuyer(line.productId, { channel: CHANNELS.B2C });

    const quote = productService.resolveUnitPrice(product, {
      channel: CHANNELS.B2C,
      quantity: line.quantity,
    });

    const taxRate = product.b2c?.taxRateBasisPoints ?? 0;
    const lineSubtotal = quote.lineTotal;
    const taxAmount = applyRate(lineSubtotal, taxRate);

    priced.push({
      product: product.id,
      seller: product.seller,
      name: product.name,
      sku: product.sku,
      brand: product.brand,
      image: product.media?.find((asset) => asset.kind === 'IMAGE')?.url ?? null,
      unit: product.b2c?.unit ?? null,
      // The warranty in force when it was bought — kept with the order, so a
      // later edit to the product never rewrites what this buyer was promised.
      warranty: product.warranty ?? null,
      quantity: line.quantity,
      unitPrice: quote.unitPrice,
      mrp: product.b2c?.mrp ?? null,
      lineSubtotal,
      taxRateBasisPoints: taxRate,
      taxAmount,
      lineTotal: addMoney(lineSubtotal, taxAmount),
      // Retained for the delivery calculation below, not persisted on the line.
      _deliveryCharge: product.b2c?.deliveryChargeMinor ?? 0,
      _freeDeliveryThreshold: product.b2c?.freeDeliveryThresholdMinor ?? null,
    });
  }

  const subtotal = addMoney(...priced.map((line) => line.lineSubtotal), 0);
  const taxTotal = addMoney(...priced.map((line) => line.taxAmount), 0);

  // Per-seller delivery.
  const bySeller = new Map();
  for (const line of priced) {
    const key = line.seller.toString();
    const group = bySeller.get(key) ?? { seller: line.seller, lines: [], subtotal: 0, charge: 0, threshold: null };
    group.lines.push(line);
    group.subtotal = addMoney(group.subtotal, line.lineSubtotal);
    group.charge = Math.max(group.charge, line._deliveryCharge);
    if (line._freeDeliveryThreshold != null) {
      group.threshold =
        group.threshold == null
          ? line._freeDeliveryThreshold
          : Math.min(group.threshold, line._freeDeliveryThreshold);
    }
    bySeller.set(key, group);
  }

  const strip = ({ _deliveryCharge, _freeDeliveryThreshold, ...line }) => line;

  /**
   * THE SAME FIGURES, SELLER BY SELLER.
   *
   * What each seller's own order would charge: their lines, their tax, and
   * the delivery charge worked out above for them. A multi-seller checkout is
   * placed as exactly these orders (`placeFromCart`), so each one is charged
   * what this says and the customer's total is their sum — the delivery rule
   * is the one above, unchanged. Numbered 1, 2, … in the order the sellers
   * first appear in the cart, which is also how the summary numbers them.
   */
  const sellerGroups = [...bySeller.values()].map((group, index) => {
    const waived = group.threshold != null && group.subtotal >= group.threshold;
    const groupTax = addMoney(...group.lines.map((line) => line.taxAmount), 0);
    const groupDelivery = waived ? 0 : group.charge;
    return {
      sellerGroup: index + 1,
      seller: group.seller,
      lines: group.lines.map(strip),
      totals: {
        subtotal: group.subtotal,
        taxTotal: groupTax,
        deliveryTotal: groupDelivery,
        discountTotal: 0,
        grandTotal: addMoney(group.subtotal, groupTax, groupDelivery),
      },
    };
  });

  // Each seller's own delivery charge, kept with the order: under Cashfree Easy
  // Split a seller is paid their own delivery charge, so it has to stay known
  // per seller after checkout (services/easySplit/splitPlan.js).
  const deliveryBySeller = sellerGroups.map((group) => ({
    seller: group.seller,
    amount: group.totals.deliveryTotal,
  }));
  const deliveryTotal = addMoney(...sellerGroups.map((group) => group.totals.deliveryTotal), 0);
  const grandTotal = addMoney(subtotal, taxTotal, deliveryTotal);

  // Every total is an integer number of paise, by construction.
  [subtotal, taxTotal, deliveryTotal, grandTotal].forEach((value) => assertMinor(value));

  return {
    lines: priced.map(strip),
    totals: { subtotal, taxTotal, deliveryTotal, discountTotal: 0, grandTotal },
    deliveryBySeller,
    sellerCount: bySeller.size,
    sellerGroups,
  };
}

/* ========================================================================== *
 * Placement
 * ========================================================================== */

/** Human-readable and collision-resistant without a counter collection. */
function generateOrderNumber() {
  const stamp = Date.now().toString(36).toUpperCase();
  const random = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `ORD-${stamp}-${random}`;
}

/** Copy an address the caller owns into an immutable snapshot. */
async function snapshotAddress(addressId, userId) {
  if (!mongoose.isValidObjectId(addressId)) throw ApiError.badRequest('Invalid address');

  const address = await Address.findOne({ _id: addressId, user: userId, deletedAt: null });
  if (!address) {
    throw ApiError.badRequest('Select a delivery address from your address book', {
      errors: [{ field: 'shippingAddressId', message: 'Address not found' }],
    });
  }

  return {
    recipientName: address.recipientName,
    recipientPhone: address.recipientPhone,
    line1: address.line1,
    line2: address.line2,
    landmark: address.landmark,
    city: address.city,
    state: address.state,
    country: address.country,
    pincode: address.pincode,
    sourceAddressId: address._id,
  };
}

/** CHK-…, the same shape as an order number. */
function generateCheckoutNumber() {
  const stamp = Date.now().toString(36).toUpperCase();
  const random = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `CHK-${stamp}-${random}`;
}

/** The fields every retail order placed from a cart starts with. */
function newRetailOrder({
  userId,
  lines,
  totals,
  deliveryBySeller,
  shippingAddress,
  billingAddress,
  note,
  checkout = null,
}) {
  return {
    orderNumber: generateOrderNumber(),
    user: userId,
    channel: CHANNELS.B2C,
    items: lines,
    sellers: [...new Set(lines.map((line) => line.seller.toString()))],
    shippingAddress,
    billingAddress,
    totals,
    // Each seller's own delivery charge (Cashfree Easy Split pays it to them).
    deliveryBySeller,
    checkout,
    status: ORDER_STATUS.PAYMENT_PENDING,
    paymentStatus: PAYMENT_STATUS.PENDING,
    stockReserved: false,
    customerNote: note ?? null,
    placedAt: new Date(),
    statusHistory: [
      { status: ORDER_STATUS.PENDING, by: userId, note: 'Order placed' },
      { status: ORDER_STATUS.PAYMENT_PENDING, by: userId, note: 'Awaiting payment' },
    ],
  };
}

/**
 * Hold an order's stock inside the caller's transaction. A short line throws,
 * and everything the transaction wrote rolls back with it — a customer never
 * holds an order for goods that were not there.
 */
async function holdStock(order, session) {
  const { reservationId } = await inventoryService.reserveForOrder({
    orderId: order._id,
    lines: order.items.map((line) => ({
      product: line.product,
      seller: line.seller,
      quantity: line.quantity,
    })),
    session,
    channel: CHANNELS.B2C,
  });
  order.stockReserved = true;
  order.reservationId = reservationId;
  await order.save({ session });
}

/**
 * May this cart be checked out as several orders at once?
 *
 * Both have to say yes. The platform, through the `multiSellerCheckout`
 * switch, which is off until an administrator turns it on. And the CLIENT,
 * through `splitBySeller`: an app built before multi-seller checkout existed
 * knows only how to pay for one order, so it is still told "one seller per
 * order", exactly as before, rather than being handed several orders it would
 * pay for only one of.
 */
async function mayPlaceMultiSeller(splitBySeller) {
  if (splitBySeller !== true) return false;
  return isFeatureEnabled(FEATURES.MULTI_SELLER_CHECKOUT);
}

/**
 * Place the customer's cart.
 *
 * ONE SELLER: one order, exactly as it always was — `{ order }`.
 *
 * SEVERAL SELLERS, with multi-seller checkout allowed: ONE ORDER PER SELLER,
 * tied together by a CheckoutGroup — `{ checkout, orders }`. Each order is
 * the order that seller's items alone would have made: their lines, their tax,
 * their delivery charge (priceLines `sellerGroups`). So every seller ships,
 * cancels, refunds, invoices and is settled for their own order and nobody
 * else's, and the customer pays once for all of them (models/CheckoutGroup.js).
 *
 * SEVERAL SELLERS otherwise: refused with MULTI_SELLER_CART, before anything is
 * written, as before (domain/singleSellerOrder.js).
 *
 * Transactional either way: the orders, their stock holds, the group and the
 * emptied cart are one unit. One short line anywhere rolls back every order —
 * a customer never ends up with half a checkout.
 *
 * The orders land in PAYMENT_PENDING, holding their stock, as before.
 */
export async function placeFromCart(
  userId,
  { shippingAddressId, billingAddressId, note, splitBySeller } = {},
  { req } = {},
) {
  const cart = await Cart.findOne({ user: userId, channel: CHANNELS.B2C });
  if (!cart || cart.items.length === 0) {
    throw ApiError.badRequest('Your cart is empty');
  }

  const shippingAddress = await snapshotAddress(shippingAddressId, userId);
  const billingAddress = billingAddressId
    ? await snapshotAddress(billingAddressId, userId)
    : shippingAddress;

  // Price against live products. Anything unavailable throws here, before an
  // order exists, so a customer is never charged for a delisted product.
  const cartLines = cart.items.map((item) => ({
    productId: item.product.toString(),
    quantity: item.quantity,
  }));

  let priced;
  try {
    priced = await priceLines(cartLines);
  } catch (error) {
    if (error.statusCode === 404) {
      throw ApiError.badRequest(
        'One or more items in your cart are no longer available. Review your cart and try again.',
      );
    }
    throw error;
  }

  // ONE SELLER PER RETAIL ORDER (domain/singleSellerOrder.js). A mixed cart is
  // refused here — after pricing, so the count is the live one, and before
  // anything is written — unless it may be placed as one order per seller.
  const multiSeller = priced.sellerCount > 1;
  if (multiSeller && !(await mayPlaceMultiSeller(splitBySeller))) {
    throw multiSellerCartError(priced.sellerCount);
  }

  // Reclaim any holds that were abandoned, so a shopper is not blocked by
  // stock nobody is going to buy. Cheap, bounded, and best-effort.
  await inventoryService.releaseExpired({ limit: 20 }).catch(() => {});

  if (!multiSeller) {
    const order = await withTransaction(async (session) => {
      const [created] = await Order.create(
        [newRetailOrder({
          userId,
          lines: priced.lines,
          totals: priced.totals,
          deliveryBySeller: priced.deliveryBySeller,
          shippingAddress,
          billingAddress,
          note,
        })],
        { session },
      );
      await holdStock(created, session);
      // The cart is emptied in the SAME transaction as the order is written.
      await Cart.updateOne({ _id: cart._id }, { $set: { items: [] } }, { session });
      return created;
    }, { label: 'placeOrder' });

    await recordAudit({
      req,
      actor: userId,
      action: AUDIT_ACTIONS.ORDER_CREATED,
      resourceType: 'Order',
      resourceId: order._id,
      after: {
        orderNumber: order.orderNumber,
        grandTotal: order.totals.grandTotal,
        itemCount: order.items.length,
      },
    });

    return { order, checkout: null, orders: [order] };
  }

  // The sum of the sellers' own orders IS the cart's total — the same
  // arithmetic, split. Asserted rather than assumed: a checkout whose parts do
  // not add up to what the customer was shown must never be written.
  const parts = priced.sellerGroups;
  const sum = (key) => addMoney(...parts.map((part) => part.totals[key]), 0);
  if (sum('grandTotal') !== priced.totals.grandTotal) {
    throw ApiError.internal('A checkout split by seller did not add up to the cart total');
  }

  const placed = await withTransaction(async (session) => {
    const groupId = new mongoose.Types.ObjectId();
    const checkoutNumber = generateCheckoutNumber();

    const created = [];
    for (const part of parts) {
      // eslint-disable-next-line no-await-in-loop
      const [order] = await Order.create(
        [
          newRetailOrder({
            userId,
            lines: part.lines,
            totals: part.totals,
            deliveryBySeller: [{ seller: part.seller, amount: part.totals.deliveryTotal }],
            shippingAddress,
            billingAddress,
            note,
            checkout: {
              group: groupId,
              number: checkoutNumber,
              sellerIndex: part.sellerGroup,
              sellerCount: parts.length,
            },
          }),
        ],
        { session },
      );
      // eslint-disable-next-line no-await-in-loop
      await holdStock(order, session);
      created.push(order);
    }

    const [checkout] = await CheckoutGroup.create(
      [
        {
          _id: groupId,
          checkoutNumber,
          user: userId,
          orders: created.map((order) => order._id),
          sellers: parts.map((part) => part.seller),
          totals: {
            subtotal: sum('subtotal'),
            taxTotal: sum('taxTotal'),
            deliveryTotal: sum('deliveryTotal'),
            discountTotal: sum('discountTotal'),
            grandTotal: sum('grandTotal'),
          },
          placedAt: created[0].placedAt,
        },
      ],
      { session },
    );

    await Cart.updateOne({ _id: cart._id }, { $set: { items: [] } }, { session });
    return { checkout, orders: created };
  }, { label: 'placeCheckout' });

  for (const order of placed.orders) {
    // eslint-disable-next-line no-await-in-loop
    await recordAudit({
      req,
      actor: userId,
      action: AUDIT_ACTIONS.ORDER_CREATED,
      resourceType: 'Order',
      resourceId: order._id,
      message: `Part ${order.checkout.sellerIndex} of ${order.checkout.sellerCount} of checkout ${placed.checkout.checkoutNumber}`,
      after: {
        orderNumber: order.orderNumber,
        grandTotal: order.totals.grandTotal,
        itemCount: order.items.length,
        checkoutNumber: placed.checkout.checkoutNumber,
      },
    });
  }

  return { order: null, checkout: placed.checkout, orders: placed.orders };
}

/**
 * Place an order from the customer's cart — ONE order.
 *
 * The single-order door, kept for callers that need an Order back: a mixed
 * cart is refused here exactly as it always was (no `splitBySeller`), so this
 * never returns half a checkout. The HTTP route uses `placeFromCart`.
 */
export async function placeOrder(userId, { shippingAddressId, billingAddressId, note }, { req } = {}) {
  const { order } = await placeFromCart(userId, { shippingAddressId, billingAddressId, note }, { req });
  return order;
}

/* ========================================================================== *
 * Reads — ownership enforced
 * ========================================================================== */

/**
 * The customer's RETAIL order history.
 *
 * A wholesale order — one created by accepting a quotation — has its own list
 * (`fulfillmentService.listForBuyer`, behind `/customer/b2b/orders`), its own
 * detail page and its own rules. Listed here as well, it showed up twice, and
 * the retail screens this list feeds offered it actions the server refuses for
 * a wholesale order.
 *
 * "NOT B2B", NOT "IS B2C". `channel` defaults to B2C, but a default is applied
 * when a document is created: an order written before the field existed has no
 * `channel` at all, and `{ channel: 'B2C' }` would silently hide it from the
 * customer who placed it. Everything that is not wholesale is retail.
 *
 * ONLY THE LIST. `getForCustomer` below stays channel-agnostic on purpose — a
 * wholesale order is read and paid for through it.
 */
export async function listForCustomer(userId, { page = 1, limit = 10, status } = {}) {
  const filter = { user: userId, channel: { $ne: CHANNELS.B2B } };
  if (status) filter.status = status;

  const [orders, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
    Order.countDocuments(filter),
  ]);

  return { orders, total, page, limit };
}

/**
 * One order, for the customer who placed it.
 *
 * Scoped by user in the FILTER — another customer's order is not found rather
 * than found-and-refused, so order ids cannot be probed (§33).
 */
export async function getForCustomer(orderId, userId) {
  if (!mongoose.isValidObjectId(orderId)) throw ApiError.notFound('Order not found');

  const order = await Order.findOne({ _id: orderId, user: userId });
  if (!order) throw ApiError.notFound('Order not found');
  return order;
}

/* ========================================================================== *
 * B2B — conversion from an accepted quotation (Phase F)
 * ========================================================================== */

/**
 * Build a B2B order from an accepted quotation version.
 *
 * ONE ORDER MODEL, NOT TWO
 * ------------------------
 * This produces an ordinary `Order` with `channel: 'B2B'` and a `b2b` snapshot
 * block. There is no B2BOrder collection, because a wholesale order is a retail
 * order plus the terms that were negotiated to reach it — and a second
 * collection would need its own fulfilment, its own payment wiring and its own
 * cancellation rules, all of which already exist here.
 *
 * THE PRICE IS THE AGREED PRICE. NOTHING REPRICES.
 * ------------------------------------------------
 * Line prices are copied from the immutable QuotationVersion, NOT resolved from
 * the catalogue. `productService.resolveUnitPrice` says so in its own docblock:
 * a negotiated price beats the tier table, and once a quote is accepted the
 * agreed unit price is authoritative. Re-deriving here would silently charge the
 * published wholesale rate for an order the buyer agreed at a discount, and the
 * buyer would have no way to see it happened.
 *
 * MOQ IS ENFORCED HERE, NOT AT RFQ TIME
 * -------------------------------------
 * An RFQ is where a buyer asks for terms, including below the published
 * minimum. An ORDER is a commitment, so the agreed quantity is checked against
 * the listing's MOQ before the order exists. A seller who wants to sell below
 * their own MOQ lowers it; the negotiation cannot quietly bypass it.
 *
 * TRANSACTIONAL
 * -------------
 * Requires the CALLER'S session — it runs inside `quotationService.acceptAsBuyer`,
 * alongside the conditional update that claims the acceptance. A short line here
 * rolls the acceptance back with it, so there is never an accepted quotation
 * with no order, or an order with no stock behind it.
 *
 * IDEMPOTENT BY CONSTRUCTION
 * --------------------------
 * `Order.b2b.quotation` carries a partial UNIQUE index. A second conversion of
 * the same quotation is refused by the database, not by a check somebody has to
 * remember to write.
 *
 * @param {object} args
 * @param {object} args.quotation  Quotation document
 * @param {object} args.version    The accepted QuotationVersion
 * @param {string} args.buyerId
 * @param {string} args.shippingAddressId
 * @param {object} options
 * @param {import('mongoose').ClientSession} options.session  REQUIRED
 */
export async function createFromQuotation(
  { quotation, version, buyerId, shippingAddressId, billingAddressId },
  { session } = {},
) {
  if (!session) {
    throw ApiError.internal('createFromQuotation must run inside the caller transaction');
  }
  // Phase 3: checked again here, because this is the only door a wholesale
  // order comes through. A no-op while verification is not enforced.
  await assertApprovedBuyer(buyerId);
  if (!quotation || !version) {
    throw ApiError.internal('createFromQuotation requires a quotation and its accepted version');
  }

  const shippingAddress = await snapshotAddress(shippingAddressId, buyerId);
  const billingAddress = billingAddressId
    ? await snapshotAddress(billingAddressId, buyerId)
    : shippingAddress;

  // MOQ against the LIVE listing, on the agreed quantity.
  for (const line of version.lines) {
    // eslint-disable-next-line no-await-in-loop
    const product = await Product.findById(line.product).session(session);
    if (!product) {
      throw ApiError.badRequest(`${line.name} is no longer available and cannot be ordered.`);
    }
    if (product.b2b?.moq && line.quantity < product.b2b.moq) {
      throw ApiError.badRequest(
        `${line.name} has a minimum order quantity of ${product.b2b.moq}; the agreed quantity is ${line.quantity}.`,
      );
    }
  }

  // Totals are COPIED from the accepted version, never recomputed. Recomputing
  // could disagree with what both parties signed off, and the version IS the
  // record of what they signed off.
  const totals = {
    subtotal: version.totals.subtotal,
    taxTotal: version.totals.taxTotal,
    deliveryTotal: version.totals.deliveryTotal,
    discountTotal: version.totals.discountTotal,
    grandTotal: version.totals.grandTotal,
  };
  Object.values(totals).forEach((value) => assertMinor(value));

  const [order] = await Order.create(
    [
      {
        orderNumber: generateOrderNumber(),
        user: buyerId,
        channel: CHANNELS.B2B,
        items: version.lines.map((line) => ({
          product: line.product,
          seller: quotation.seller,
          name: line.name,
          sku: line.sku,
          brand: null,
          image: line.image,
          unit: line.unit,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          // `mrp` is OMITTED, not null. A wholesale line has no retail MRP, and
          // the shared `moneyField` validator rejects null outright (a known
          // limitation reported in Phase 0 and deliberately left alone), so an
          // absent money value has to be absent rather than explicitly empty.
          lineSubtotal: line.lineSubtotal,
          taxRateBasisPoints: line.taxRateBasisPoints,
          taxAmount: line.taxAmount,
          lineTotal: line.lineTotal,
        })),
        sellers: [quotation.seller],
        shippingAddress,
        billingAddress,
        totals,
        currency: version.currency,
        status: ORDER_STATUS.PAYMENT_PENDING,
        paymentStatus: PAYMENT_STATUS.PENDING,
        stockReserved: false,
        placedAt: new Date(),
        statusHistory: [
          {
            status: ORDER_STATUS.PENDING,
            by: buyerId,
            note: `Accepted quotation ${quotation.quotationNumber}`,
          },
          { status: ORDER_STATUS.PAYMENT_PENDING, by: buyerId, note: 'Awaiting payment' },
        ],
        b2b: {
          quotation: quotation._id,
          quotationVersion: version._id,
          quotationNumber: quotation.quotationNumber,
          rfq: quotation.rfq,
          rfqNumber: null,
          deliveryTerms: version.terms?.deliveryTerms ?? null,
          deliveryDays: version.terms?.deliveryDays ?? null,
          paymentTerms: version.terms?.paymentTerms ?? null,
          advancePercentBasisPoints: version.terms?.advancePercentBasisPoints ?? 0,
          packaging: version.terms?.packaging ?? null,
          warranty: version.terms?.warranty ?? null,
          acceptedAt: new Date(),
        },
      },
    ],
    { session },
  );

  // Hold the stock through the SAME boundary B2C uses, on the B2B channel so a
  // SPLIT listing draws from the wholesale bucket. A short line throws here and
  // rolls the acceptance back with the order.
  const { reservationId } = await inventoryService.reserveForOrder({
    orderId: order._id,
    lines: version.lines.map((line) => ({
      product: line.product,
      seller: quotation.seller,
      quantity: line.quantity,
    })),
    session,
    channel: CHANNELS.B2B,
  });

  order.stockReserved = true;
  order.reservationId = reservationId;
  await order.save({ session });

  return order;
}

/* ========================================================================== *
 * Transitions
 * ========================================================================== */

/**
 * Move an order, checking the transition table first.
 *
 * Every status change in the system goes through here — Person 2's fulfilment
 * endpoints included. A controller must never assign `order.status` directly
 * (master spec rule 10).
 */
export async function transition(order, nextStatus, { actorId = null, note = null, session } = {}) {
  orderStateMachine.assertTransition(order.status, nextStatus);

  order.status = nextStatus;
  order.statusHistory.push({ status: nextStatus, by: actorId, note });
  await order.save(session ? { session } : {});

  return order;
}

/**
 * Customer cancellation.
 *
 * Allowed only before anyone has acted on the order. Once payment is verified
 * or a vendor has begun processing, cancellation becomes a refund workflow —
 * which is Person 2's, and is not implemented here.
 */
export async function cancelByCustomer(orderId, userId, { reason, req } = {}) {
  const order = await getForCustomer(orderId, userId);

  /**
   * THIS CANCELS RETAIL ORDERS. A WHOLESALE ONE HAS ITS OWN ROUTE AND RULES.
   *
   * `/customer/orders/:id/cancel` sits behind `ORDER_READ_OWN` alone, while the
   * wholesale route additionally requires `B2B_ORDER_PLACE`. Without this check
   * a buyer WITHOUT that permission could cancel a wholesale order here — the
   * permission the B2B desk exists to enforce, bypassed by using the other
   * door. It also skipped `fulfillmentService.cancelB2BOrder`, which is what
   * knows how a wholesale cancellation unwinds: the refund, the restock, and
   * the cash-on-delivery branch.
   *
   * Scoped HERE and not in `getForCustomer`, which is deliberately
   * channel-agnostic: the same lookup authorises paying for an order
   * (`/customer/payments`), and a wholesale order is paid through it. Narrowing
   * it would stop wholesale orders being paid for at all.
   *
   * `notFound`, like every other resource-isolation answer on this router.
   */
  if (order.channel !== CHANNELS.B2C) throw ApiError.notFound('Order not found');

  if (!CUSTOMER_CANCELLABLE.includes(order.status)) {
    throw ApiError.badRequest(
      `This order can no longer be cancelled here (it is ${order.status}). Contact support to request a return or refund.`,
    );
  }

  /**
   * NOT WHILE A PAYMENT ON IT CAN STILL SETTLE.
   *
   * Cancelling releases the stock. If the gateway has taken, or may yet take,
   * the buyer's money, that stock is what the money was for. Asked here, outside
   * the transaction, because it may call the gateway.
   */
  const recovery = await paymentRecovery.assertCancellable(order);

  const previous = order.status;
  let cancelled;

  await withTransaction(async (session) => {
    /**
     * RE-READ UNDER THE ORDER'S LOCK. `order` above was read outside this
     * transaction; saving it could write CANCELLED over a capture that landed
     * since. The lock makes the two conflict, so whichever commits second runs
     * again against what the first one did.
     */
    await paymentRecovery.lockOrder(order._id, session);
    const fresh = await Order.findById(order._id).session(session);
    if (!fresh || !CUSTOMER_CANCELLABLE.includes(fresh.status)) {
      throw ApiError.badRequest(
        `This order can no longer be cancelled here (it is ${fresh?.status ?? 'gone'}). Contact support to request a return or refund.`,
      );
    }
    if (!(await paymentRecovery.attemptsUnchanged(fresh._id, recovery.fingerprint, session))) {
      throw paymentRecovery.cancelBlockedError(paymentRecovery.RETRY_BLOCK_REASON.PAYMENT_UNRESOLVED);
    }

    // The held stock goes back in the SAME transaction as the cancellation.
    // Splitting them would allow a cancelled order whose units are still held,
    // which is stock nobody can ever sell.
    if (fresh.stockReserved && fresh.reservationId) {
      await inventoryService.releaseReservation({
        reservationId: fresh.reservationId,
        session,
        reason: reason ?? 'Order cancelled by customer',
      });
      fresh.stockReserved = false;
    }

    fresh.status = ORDER_STATUS.CANCELLED;
    fresh.cancelledAt = new Date();
    fresh.cancellationReason = reason ?? null;
    fresh.statusHistory.push({
      status: ORDER_STATUS.CANCELLED,
      by: userId,
      note: reason ?? 'Cancelled by customer',
    });
    await fresh.save({ session });
    cancelled = fresh;
  }, { label: 'cancelOrder' });

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.ORDER_STATUS_CHANGED,
    resourceType: 'Order',
    resourceId: cancelled._id,
    before: { status: previous },
    after: { status: ORDER_STATUS.CANCELLED },
    message: reason ?? undefined,
  });

  // After the commit (domain/orderEvents.js). A retail cancellation reverses an
  // affiliate commission exactly as a wholesale one does — there is one event
  // and one handler, not a copy per channel.
  await emit(ORDER_EVENTS.CANCELLED, { orderId: cancelled._id, reason });

  return cancelled;
}

/* -------------------------------------------------------------------------- *
 * Administrative reads (Phase J)
 * -------------------------------------------------------------------------- */

/**
 * Every order, across every customer.
 *
 * WHY THIS LIVES HERE AND NOT IN AN ADMIN SERVICE
 * -----------------------------------------------
 * Person 1 owns `Order`, so the query that reaches it is Person 1's, even when
 * the caller is an administrator. The admin module supplies the permission and
 * the DTO; it does not open its own connection to somebody else's collection.
 *
 * The filter is assembled from NAMED, validated parameters. There is no path
 * by which a caller-supplied object reaches the query, so no operator can be
 * injected through it.
 */
export async function listForAdmin({
  page = 1,
  limit = 20,
  status,
  channel,
  sellerId,
  userId,
  search,
  checkoutId,
} = {}) {
  const filter = {};

  if (status) filter.status = status;
  if (checkoutId && mongoose.isValidObjectId(checkoutId)) filter['checkout.group'] = checkoutId;
  if (channel) filter.channel = channel;
  if (sellerId && mongoose.isValidObjectId(sellerId)) filter.sellers = sellerId;
  if (userId && mongoose.isValidObjectId(userId)) filter.user = userId;

  // Order number only. Searching customer names here would mean a lookup across
  // the user collection on every keystroke, and an order number is what support
  // is actually given on a phone call.
  if (search && String(search).trim()) {
    const escaped = escapeRegex(String(search).trim());
    filter.orderNumber = new RegExp(escaped, 'i');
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

/** One order, with no ownership constraint. Reachable only behind ORDER_READ_ANY. */
export async function getForAdmin(orderId) {
  if (!mongoose.isValidObjectId(orderId)) throw ApiError.notFound('Order not found');
  const order = await Order.findById(orderId);
  if (!order) throw ApiError.notFound('Order not found');
  return order;
}

export const orderService = Object.freeze({
  orderStateMachine,
  CUSTOMER_CANCELLABLE,
  priceLines,
  placeFromCart,
  placeOrder,
  listForCustomer,
  getForCustomer,
  transition,
  cancelByCustomer,
  // Inventory — connected in Phase D
  reserveStock,
  releaseStock,
  // Payment — connected in Phase E (Person 2)
  initiatePayment,
  verifyPayment,
  // B2B — conversion from an accepted quotation (Phase F)
  createFromQuotation,
  // Phase J — the platform console reads through this service, not around it.
  listForAdmin,
  getForAdmin,
});

export default orderService;
