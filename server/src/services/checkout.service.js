import mongoose from 'mongoose';
import CheckoutGroup from '../models/CheckoutGroup.js';
import Order from '../models/Order.js';
import ApiError from '../utils/ApiError.js';
import paymentService from './payment.service.js';
import paymentRecovery from './paymentRecovery.service.js';
import cashOnDeliveryService from './cashOnDelivery.service.js';
import { getProvider } from './payment/providers/index.js';
import { ORDER_STATUS, PAYMENT_METHOD, PAYMENT_STATUS } from '../constants/status.js';

/**
 * ==========================================================================
 *  A MULTI-SELLER CHECKOUT, AS ITS BUYER SEES IT
 * ==========================================================================
 *
 * A checkout (models/CheckoutGroup.js) is what the buyer did once: one basket,
 * one press of "Place order", one payment. The ORDERS under it — one per seller
 * — are what everything else works on, each exactly like an order placed on
 * its own: its seller ships it, invoices it and is paid for it; it is
 * cancelled, refunded and disputed by itself.
 *
 * This file only READS a checkout and routes the two buyer actions that span
 * it — pay online once, or choose cash on delivery once — to the services that
 * already do them for one order. It holds no money rule of its own.
 *
 * OWNERSHIP IS STRUCTURAL, as for orders: a checkout is looked up with the
 * caller's user id, so another buyer's is not found rather than refused.
 */

const PAYABLE = Object.freeze([ORDER_STATUS.PENDING, ORDER_STATUS.PAYMENT_PENDING]);

/** An order of the checkout still waiting to be paid online. */
function awaitsPayment(order) {
  return (
    PAYABLE.includes(order.status)
    && ![PAYMENT_STATUS.VERIFIED, PAYMENT_STATUS.REFUNDED].includes(order.paymentStatus)
    && order.payment?.method !== PAYMENT_METHOD.COD
  );
}

/** The checkout and its orders, as this buyer's — or 404. */
export async function loadForCustomer(checkoutId, userId) {
  if (!mongoose.isValidObjectId(checkoutId)) throw ApiError.notFound('Checkout not found');
  const checkout = await CheckoutGroup.findOne({ _id: checkoutId, user: userId });
  if (!checkout) throw ApiError.notFound('Checkout not found');

  const found = await Order.find({ _id: { $in: checkout.orders }, user: userId });
  const byId = new Map(found.map((order) => [String(order._id), order]));
  // In the checkout's own order (seller 1, 2, …), whatever the database returned.
  const orders = checkout.orders.map((id) => byId.get(String(id))).filter(Boolean);
  return { checkout, orders };
}

/**
 * One answer to "may this checkout be paid (again)?", from each waiting
 * order's own answer: any order held is the checkout held, and the reason is
 * that order's. The same shape as an order's `paymentRecovery`.
 */
async function recoveryFor(orders) {
  const awaiting = orders.filter(awaitsPayment);
  if (awaiting.length === 0) {
    return {
      paymentRecovery: { retryEligible: false, retryBlockReason: null, requiresGatewayConfirmation: false },
      blocks: new Map(),
    };
  }
  const blocks = new Map();
  let retryBlockReason = null;
  let requiresGatewayConfirmation = false;
  let retryEligible = true;
  for (const order of awaiting) {
    // eslint-disable-next-line no-await-in-loop
    const { paymentRecovery: view, cancelBlocked } = await paymentRecovery.viewFor(order);
    if (!view.retryEligible) {
      retryEligible = false;
      retryBlockReason = retryBlockReason ?? view.retryBlockReason;
    }
    if (cancelBlocked) blocks.set(String(order._id), view.retryBlockReason);
    requiresGatewayConfirmation = requiresGatewayConfirmation || view.requiresGatewayConfirmation;
  }
  return { paymentRecovery: { retryEligible, retryBlockReason, requiresGatewayConfirmation }, blocks };
}

/**
 * The checkout, for the buyer: what they bought in one go, and each seller's
 * order under it with its own status.
 *
 * `amountDue` is what one online payment would take now: the orders still
 * waiting to be paid. An order already paid, cancelled or on cash on delivery
 * is not in it.
 */
export async function viewForCustomer(checkoutId, userId) {
  const { checkout, orders } = await loadForCustomer(checkoutId, userId);
  const awaiting = orders.filter(awaitsPayment);
  const { paymentRecovery: recovery } = await recoveryFor(orders);
  const payments = await paymentService.listForCheckout(checkout, userId);

  return {
    checkout: {
      ...checkout.toCustomerJSON(),
      amountDue: awaiting.reduce((sum, order) => sum + order.totals.grandTotal, 0),
      awaitingOrderIds: awaiting.map((order) => order._id.toString()),
      paymentMethod: orders.length > 0 && orders.every((order) => order.payment?.method === PAYMENT_METHOD.COD)
        ? PAYMENT_METHOD.COD
        : null,
    },
    orders: orders.map((order) => order.toCustomerJSON()),
    paymentRecovery: recovery,
    payment: payments[0] ?? null,
  };
}

/**
 * How this checkout can be paid, as the server sees it — the same shape as an
 * order's payment options, for the checkout's whole amount due.
 */
export async function paymentOptions(checkoutId, userId) {
  const { checkout, orders } = await loadForCustomer(checkoutId, userId);
  const awaiting = orders.filter(awaitsPayment);

  let online = [];
  try {
    const provider = getProvider();
    online = [PAYMENT_METHOD.UPI, PAYMENT_METHOD.CARD].filter((method) => provider.supportsMethod(method));
  } catch {
    online = [];
  }

  const { blocks } = await recoveryFor(orders);
  const blocked = blocks.size > 0;
  const cod = await cashOnDeliveryService.checkoutEligibility(orders, { recoveryBlocks: blocks });

  return {
    checkoutId: checkout._id.toString(),
    orderIds: awaiting.map((order) => order._id.toString()),
    amount: awaiting.reduce((sum, order) => sum + order.totals.grandTotal, 0),
    currency: checkout.currency,
    methods: [
      ...online.map((method) => ({
        method,
        available: awaiting.length > 0 && !blocked,
        reason: blocked ? paymentRecovery.PAYMENT_VERIFYING_MESSAGE : null,
      })),
      { method: PAYMENT_METHOD.COD, available: cod.eligible, reason: cod.reason },
    ],
  };
}

/** Open (or reuse) the one online payment for every order still waiting. */
export async function initiatePayment(checkoutId, userId, { method, idempotencyKey, req } = {}) {
  const { checkout, orders } = await loadForCustomer(checkoutId, userId);
  return paymentService.initiateForCheckout({ checkout, orders, method, idempotencyKey, req });
}

/** Choose cash on delivery for every order still waiting, all or none. */
export async function confirmCashOnDelivery(checkoutId, userId, { req } = {}) {
  const { checkout, orders } = await loadForCustomer(checkoutId, userId);
  const result = await cashOnDeliveryService.confirmForCheckout(orders, userId, { req });
  return {
    checkout,
    orders: result.orders,
    changed: result.changed,
    amountDue: result.orders.reduce((sum, order) => sum + order.totals.grandTotal, 0),
  };
}

/** Every payment attempt of the checkout, newest first. */
export async function listPayments(checkoutId, userId) {
  const { checkout } = await loadForCustomer(checkoutId, userId);
  return paymentService.listForCheckout(checkout, userId);
}

export const checkoutService = Object.freeze({
  loadForCustomer,
  viewForCustomer,
  paymentOptions,
  initiatePayment,
  confirmCashOnDelivery,
  listPayments,
});

export default checkoutService;
