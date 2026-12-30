import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated, sendPaginated } from '../../../utils/ApiResponse.js';
import ApiError from '../../../utils/ApiError.js';
import Cart from '../../../models/Cart.js';
import Address from '../../../models/Address.js';
import orderService from '../../../services/order.service.js';
import { CHANNELS, ORDER_STATUS } from '../../../constants/status.js';
import fulfillmentService from '../../../services/fulfillment.service.js';
import cashOnDeliveryService from '../../../services/cashOnDelivery.service.js';
import paymentRecoveryService from '../../../services/paymentRecovery.service.js';
import { MULTI_SELLER_CART } from '../../../domain/singleSellerOrder.js';
import { isFeatureEnabled } from '../../../services/featureSwitches.service.js';
import { FEATURES } from '../../../constants/featureSwitches.js';
import replacementService from '../../../services/replacement.service.js';

/**
 * Checkout and order HTTP layer.
 *
 * The summary and the placed order are priced by the SAME function
 * (`orderService.priceLines`), so what a customer is shown at checkout and what
 * is written into their order cannot disagree. Two implementations of "what
 * does this cost" is how a storefront ends up charging a different number from
 * the one it displayed.
 */

/**
 * Checkout summary — what this order would cost, right now.
 *
 * Recomputed on every call rather than cached: prices, availability and the
 * customer's saved addresses can all change between opening checkout and
 * confirming it.
 */
export const getCheckoutSummary = asyncHandler(async (req, res) => {
  const cart = await Cart.findOne({ user: req.auth.userId, channel: CHANNELS.B2C });

  if (!cart || cart.items.length === 0) {
    throw ApiError.badRequest('Your cart is empty');
  }

  const cartLines = cart.items.map((item) => ({
    productId: item.product.toString(),
    quantity: item.quantity,
  }));

  let priced;
  try {
    priced = await orderService.priceLines(cartLines);
  } catch (error) {
    if (error.statusCode === 404) {
      throw ApiError.badRequest(
        'One or more items in your cart are no longer available. Review your cart and try again.',
      );
    }
    throw error;
  }

  const addresses = await Address.find({ user: req.auth.userId, deletedAt: null }).sort({
    isDefault: -1,
    createdAt: -1,
  });

  /**
   * ONE SELLER PER RETAIL ORDER, said before the customer presses anything.
   * `placeOrder` refuses a mixed cart whatever this answers; this only lets
   * the page explain it up front. `sellerGroup` numbers the sellers in cart
   * order (1, 2, …) so the page can show which items go together — a number,
   * not the seller's identity, which the storefront does not show.
   *
   * MULTI-SELLER CHECKOUT. Where the platform allows it AND the client asks
   * for it (`?splitBySeller=true` — a client that can pay for a checkout), a
   * mixed cart is not blocked: it will be placed as one order per seller, and
   * `sellerGroups` says what each of those orders will charge — the same
   * figures placement writes (`priceLines`). A client that does not ask is
   * told MULTI_SELLER_CART, exactly as before.
   */
  const clientSplits = req.query?.splitBySeller === 'true';
  const multiSellerCheckout =
    clientSplits && (await isFeatureEnabled(FEATURES.MULTI_SELLER_CHECKOUT));
  const blockedReason = priced.sellerCount > 1 && !multiSellerCheckout ? MULTI_SELLER_CART : null;
  const groupOf = new Map();
  for (const line of priced.lines) {
    const key = String(line.seller);
    if (!groupOf.has(key)) groupOf.set(key, groupOf.size + 1);
  }

  return sendSuccess(res, {
    message: 'Checkout summary',
    data: {
      lines: priced.lines.map((line) => ({
        productId: line.product,
        name: line.name,
        sku: line.sku,
        image: line.image,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        lineSubtotal: line.lineSubtotal,
        taxRateBasisPoints: line.taxRateBasisPoints,
        taxAmount: line.taxAmount,
        lineTotal: line.lineTotal,
        sellerGroup: groupOf.get(String(line.seller)),
      })),
      totals: priced.totals,
      sellerCount: priced.sellerCount,
      // Each seller's own order, as it will be placed: its number and its totals.
      sellerGroups: priced.sellerGroups.map((group) => ({
        sellerGroup: group.sellerGroup,
        itemCount: group.lines.length,
        totals: group.totals,
      })),
      multiSellerCheckout,
      addresses: addresses.map((address) => address.toPublicJSON()),
      blockedReason,
      canPlaceOrder: addresses.length > 0 && blockedReason === null,
    },
  });
});

/**
 * Place the cart.
 *
 * One seller: `{ order }`, exactly as before. Several sellers, where the
 * client sent `splitBySeller: true` and the platform allows it:
 * `{ order: null, checkout, orders }` — one order per seller, paid together
 * through `/customer/checkouts/:checkoutId`.
 */
export const placeOrder = asyncHandler(async (req, res) => {
  const { order, checkout, orders } = await orderService.placeFromCart(req.auth.userId, req.validated.body, {
    req,
  });

  if (!checkout) {
    return sendCreated(res, {
      message: 'Order placed',
      data: { order: order.toCustomerJSON() },
    });
  }
  return sendCreated(res, {
    message: `Checkout placed as ${orders.length} orders, one for each seller`,
    data: {
      order: null,
      checkout: checkout.toCustomerJSON(),
      orders: orders.map((child) => child.toCustomerJSON()),
    },
  });
});

export const listOrders = asyncHandler(async (req, res) => {
  const { orders, total, page, limit } = await orderService.listForCustomer(
    req.auth.userId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: orders.map((order) => order.toCustomerJSON()),
    page,
    limit,
    total,
    message: 'Orders fetched',
  });
});

/**
 * GET /customer/orders/:orderId/payment-options
 *
 * How this order can be paid, as the SERVER sees it. The payment page renders
 * this list; it never decides for itself whether cash on delivery is allowed.
 */
export const getPaymentOptions = asyncHandler(async (req, res) => {
  const options = await cashOnDeliveryService.paymentOptions(
    req.validated.params.orderId,
    req.auth.userId,
  );
  return sendSuccess(res, { message: 'Payment options', data: options });
});

/**
 * POST /customer/orders/:orderId/cod
 *
 * Choose cash on delivery. No body: the method is the route, and the amount,
 * the stock and the eligibility are all read from the order on the server.
 * Nothing here can make the order paid — only a seller or administrator
 * recording the cash can.
 */
export const confirmCashOnDelivery = asyncHandler(async (req, res) => {
  const { order, changed } = await cashOnDeliveryService.confirm(
    req.validated.params.orderId,
    req.auth.userId,
    { req },
  );
  return sendSuccess(res, {
    message: changed ? 'Order confirmed for cash on delivery' : 'Order already confirmed for cash on delivery',
    data: { order: order.toCustomerJSON(), amountDue: order.totals.grandTotal },
  });
});

export const getOrder = asyncHandler(async (req, res) => {
  const order = await orderService.getForCustomer(req.validated.params.orderId, req.auth.userId);
  const { paymentRecovery, cancelBlocked } = await paymentRecoveryService.viewFor(order);

  return sendSuccess(res, {
    message: 'Order fetched',
    data: {
      order: order.toCustomerJSON(),
      canCancel: orderService.CUSTOMER_CANCELLABLE.includes(order.status) && !cancelBlocked,
      /**
       * `{ retryEligible, retryBlockReason, requiresGatewayConfirmation }`: the
       * server's one answer to "may this order be paid again?". The clients
       * render it. Starting a payment recalculates it and enforces it.
       */
      paymentRecovery,
      /**
       * Phase O. Additive — no existing field changes shape or meaning.
       *
       * The client cannot work this out for itself without duplicating the
       * state machine, and a "Confirm delivery" button that is wrong is worse
       * than none: DELIVERED is what triggers settlement.
       */
      canConfirmDelivery: [ORDER_STATUS.SHIPPED, ORDER_STATUS.IN_TRANSIT].includes(order.status),
      /**
       * Retail replacement requests (7-day window), computed on the server:
       * `{ windowEndsAt, expired, eligibleNow, notAllowedReason, photoUpload,
       * items: [{ itemId, canRequest, requestId, status, notAllowedReason }] }`.
       * `null` on a wholesale order. Additive. See docs/REPLACEMENTS_API.md.
       */
      replacement: await replacementService.viewForCustomerOrder(order),
    },
  });
});

export const cancelOrder = asyncHandler(async (req, res) => {
  const order = await orderService.cancelByCustomer(
    req.validated.params.orderId,
    req.auth.userId,
    { reason: req.validated.body.reason, req },
  );

  return sendSuccess(res, {
    message: 'Order cancelled',
    data: { order: order.toCustomerJSON() },
  });
});

/**
 * Payment initiation, order-scoped.
 *
 * The same operation as POST /customer/payments, reached through the order the
 * shopper is already looking at. Both call the one service, so there is no
 * second implementation of "how much is owed" to drift.
 *
 * Ownership is asserted first, as on every other order route: the order is
 * fetched scoped to the caller, so someone else's order is not found rather
 * than found-and-refused.
 *
 * What this endpoint CANNOT do, by construction: mark the order paid. It opens
 * an attempt. Only a provider-verified result moves an order to CONFIRMED
 * (services/payment.service.js).
 */
export const initiatePayment = asyncHandler(async (req, res) => {
  const order = await orderService.getForCustomer(req.validated.params.orderId, req.auth.userId);

  const payment = await orderService.initiatePayment({
    order,
    method: req.validated.body?.method,
    idempotencyKey: req.validated.body?.idempotencyKey,
    req,
  });

  return sendSuccess(res, {
    message: payment.reused ? 'Payment already in progress' : 'Payment initiated',
    data: { payment },
  });
});

/**
 * PHASE O — the retail buyer confirms they received the order.
 *
 * Delegates to the SAME `fulfillmentService.confirmDelivery` the B2B buyer
 * uses. Passing `buyerId` is what makes it safe: the service resolves the order
 * through `getForBuyerOrThrow`, so somebody else's order is not found rather
 * than found-and-refused, and the state machine still refuses an order that was
 * never dispatched.
 *
 * There is deliberately no second implementation. DELIVERED is the event
 * settlement listens for, and two code paths that both claim to deliver an
 * order are two chances to settle it twice.
 */
export const confirmDelivery = asyncHandler(async (req, res) => {
  const { order, changed } = await fulfillmentService.confirmDelivery(
    req.validated.params.orderId,
    {
      buyerId: req.auth.userId,
      actorId: req.auth.userId,
      note: req.validated.body?.note,
      req,
    },
  );

  return sendSuccess(res, {
    message: changed ? 'Delivery confirmed' : 'Delivery was already confirmed',
    data: { order: order.toCustomerJSON() },
  });
});
