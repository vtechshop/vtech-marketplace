import Order from '../models/Order.js';
import Payment from '../models/Payment.js';
import PaymentGroup from '../models/PaymentGroup.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';
import { FAILURE } from '../constants/observability.js';
import { availableProviders, getProvider } from './payment/providers/index.js';
import { PROVIDER_OUTCOME } from './payment/provider.contract.js';
import { isSharedRetailOrder } from '../domain/singleSellerOrder.js';
import {
  ORDER_STATUS,
  PAYMENT_METHOD,
  PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  PAYMENT RECOVERY — may this order be paid again, or cancelled?
 * ==========================================================================
 *
 * A second payment while the first is unresolved is how a buyer is charged
 * twice; a cancellation while it is unresolved releases stock behind money that
 * may already have moved. This file is the ONE place that answers both, and the
 * clients render its answer rather than working out their own.
 *
 * WHAT THE ANSWER IS BUILT FROM
 * -----------------------------
 *   1. The COMPLETE attempt history of the order, read here with no limit.
 *   2. For a provider that declares `requiresGatewayConfirmedRecovery`, the
 *      GATEWAY'S OWN ANSWER about every closed attempt that reached it. FAILED
 *      and CANCELLED are this system's view of an attempt: the sweep can give up
 *      waiting, and a buyer's cancel asks nobody. So neither is taken as proof.
 *
 * Nothing a client sends reaches this file, and no human-readable message is
 * read. Only statuses, stable failure codes and the provider's own answer.
 *
 * EVERY UNCERTAINTY IS A "NO". A timeout, an outage, an unreadable answer, a
 * history that does not add up: the order stays held. An uncertain payment is
 * never unlocked to spare a customer an inconvenience.
 *
 * A LIVE ATTEMPT IS ALWAYS UNRESOLVED, even when the gateway reports nothing on
 * it yet: the buyer may be inside Checkout at this moment.
 *
 * TRANSACTIONS. Gateway calls are made OUTSIDE any transaction, as everywhere in
 * the payment code. So a decision carries a `fingerprint` of the attempts it was
 * about; the transaction that acts on it takes the order's write lock
 * (`lockOrder`) and refuses if the attempts are no longer the same ones.
 *
 * OTHER PROVIDERS. The mock declares nothing, so none of the gateway rules apply
 * to it, and cash on delivery is not a gateway attempt at all.
 */

/** Why a retry is refused. Stable, machine-readable, part of the API contract. */
export const RETRY_BLOCK_REASON = Object.freeze({
  /** The order is cancelled, already moved on, or may not be paid online. */
  ORDER_NOT_PAYABLE: 'ORDER_NOT_PAYABLE',
  /** A non-gateway-confirmed attempt is open; initiating reuses it. */
  ATTEMPT_IN_PROGRESS: 'ATTEMPT_IN_PROGRESS',
  /** The gateway or the record says money was captured. */
  PAYMENT_CAPTURED: 'PAYMENT_CAPTURED',
  /** A payment on this order was refunded. */
  PAYMENT_REFUNDED: 'PAYMENT_REFUNDED',
  /** An attempt is live, or the gateway reports money still in flight. */
  PAYMENT_UNRESOLVED: 'PAYMENT_UNRESOLVED',
  /** The gateway could not be asked, or its answer could not be read. */
  GATEWAY_UNAVAILABLE: 'GATEWAY_UNAVAILABLE',
  /** An amount or currency mismatch, or records that contradict each other. */
  RECONCILIATION_REQUIRED: 'RECONCILIATION_REQUIRED',
  /** The attempt history could not be read, or is incomplete. */
  HISTORY_UNAVAILABLE: 'HISTORY_UNAVAILABLE',
});

const REASON = RETRY_BLOCK_REASON;

/** The most serious reason is the one reported. */
const REASON_PRIORITY = Object.freeze([
  REASON.PAYMENT_CAPTURED,
  REASON.PAYMENT_REFUNDED,
  REASON.RECONCILIATION_REQUIRED,
  REASON.HISTORY_UNAVAILABLE,
  REASON.PAYMENT_UNRESOLVED,
  REASON.GATEWAY_UNAVAILABLE,
]);

/** The HTTP 409 codes clients branch on. */
export const RECOVERY_ERROR_CODE = Object.freeze({
  RETRY_BLOCKED: 'PAYMENT_RETRY_BLOCKED',
  UNRESOLVED: 'PAYMENT_UNRESOLVED',
});

export const PAYMENT_VERIFYING_MESSAGE =
  'Payment status is still being confirmed. Please check the status before trying another payment. '
  + 'If money has been debited, do not pay again while we verify the transaction.';

export const CANCEL_BLOCKED_MESSAGE =
  'This order cannot be cancelled while its payment is being confirmed. Please check the payment status. '
  + 'If money has been debited, do not pay again while we verify the transaction.';

const LIVE = Object.freeze([PAYMENT_TXN_STATUS.INITIATED, PAYMENT_TXN_STATUS.PENDING]);
const CLOSED = Object.freeze([PAYMENT_TXN_STATUS.FAILED, PAYMENT_TXN_STATUS.CANCELLED]);
const PAYABLE_ORDER_STATUSES = Object.freeze([ORDER_STATUS.PENDING, ORDER_STATUS.PAYMENT_PENDING]);

/** Failure codes that record money in the wrong amount. Never cleared by asking. */
const RECONCILIATION_CODES = Object.freeze(['AMOUNT_MISMATCH', 'CURRENCY_MISMATCH']);

/** How long the gateway may hold up a request that is about to act. */
const ENFORCE_BUDGET_MS = 20_000;
/** How long it may hold up merely drawing an order. Slower than this reads as "no". */
const READ_BUDGET_MS = 4_000;
const GATEWAY_CONCURRENCY = 4;

/**
 * A short memory for READS ONLY, so drawing an order does not call the gateway
 * every time. Keyed by the attempts themselves, so any change to them misses.
 * Starting a payment and cancelling never read it.
 */
const READ_CACHE_TTL_MS = 10_000;
const READ_CACHE_MAX = 500;
const readCache = new Map();

export function clearRecoveryCache() {
  readCache.clear();
}

const ATTEMPT_FIELDS =
  'order paymentGroup provider providerPaymentId providerOrderId method status amount currency failure verification refunds refundedAmount paidAt';

/* ========================================================================== *
 * Reading the record
 * ========================================================================== */

/**
 * Every attempt on the order. Deliberately unpaginated.
 *
 * AN ORDER'S PART OF A GROUP PAYMENT IS READ AS THE GATEWAY KNOWS IT.
 *
 * One payment of a multi-seller checkout is one gateway order, recorded on the
 * PaymentGroup; this order's own Payment holds no gateway payment id. Read as
 * it is, a closed part would look like an attempt that "never opened there" —
 * and so safe to pay again, while the gateway may in fact have captured it. So
 * a part carries the group's gateway ids, amount and currency here: asked
 * about, and compared, exactly as the one payment it is. A part whose group
 * cannot be read is marked, and holds the order (HISTORY_UNAVAILABLE).
 */
async function readAttempts(orderId, session = null) {
  const attempts = await Payment.find({ order: orderId }).select(ATTEMPT_FIELDS).session(session).lean();
  const groupIds = [...new Set(attempts.filter((attempt) => attempt.paymentGroup).map((attempt) => String(attempt.paymentGroup)))];
  if (groupIds.length === 0) return attempts;

  const groups = await PaymentGroup.find({ _id: { $in: groupIds } })
    .select('provider providerPaymentId providerOrderId amount currency')
    .session(session)
    .lean();
  const byId = new Map(groups.map((group) => [String(group._id), group]));
  return attempts.map((attempt) => {
    if (!attempt.paymentGroup) return attempt;
    const group = byId.get(String(attempt.paymentGroup));
    if (!group) return { ...attempt, groupUnreadable: true };
    // The attempt keeps its own id: the order points at it, and the fingerprint
    // is of the order's own attempts.
    return {
      ...attempt,
      providerPaymentId: group.providerPaymentId,
      providerOrderId: group.providerOrderId,
      amount: group.amount,
      currency: group.currency,
    };
  });
}

/**
 * Does this provider's attempt need the gateway's word?
 * `null`: a provider this build does not know, so nobody can vouch for it.
 */
function requiresGateway(providerName) {
  if (!availableProviders().includes(providerName)) return null;
  try {
    return getProvider(providerName).requiresGatewayConfirmedRecovery === true;
  } catch {
    // Registered but refused here: the mock in production, which holds no money.
    return false;
  }
}

/** Which gateway-confirmed attempts a decision was about. */
function fingerprintOf(attempts) {
  return attempts
    .filter((attempt) => attempt.method !== PAYMENT_METHOD.COD && requiresGateway(attempt.provider) !== false)
    .map((attempt) => `${String(attempt._id)}:${attempt.status}`)
    .sort()
    .join('|');
}

/** Money recorded against an attempt that says none moved: the records disagree. */
function contradictsItself(attempt) {
  return Boolean(
    attempt.paidAt
      || attempt.verification?.verifiedAt
      || attempt.verification?.reference
      || (attempt.refunds?.length ?? 0) > 0
      || (attempt.refundedAmount ?? 0) > 0,
  );
}

/** What the record alone can say, before anybody is asked. */
function reviewHistory(order, attempts) {
  const reasons = new Set();
  const toAsk = [];
  let guarded = false;
  let liveElsewhere = false;

  for (const attempt of attempts) {
    if (attempt.method === PAYMENT_METHOD.COD) continue;
    if (attempt.groupUnreadable) {
      guarded = true;
      reasons.add(REASON.HISTORY_UNAVAILABLE);
      continue;
    }

    const needsGateway = requiresGateway(attempt.provider);
    if (needsGateway === null) {
      guarded = true;
      reasons.add(REASON.HISTORY_UNAVAILABLE);
      continue;
    }
    if (!needsGateway) {
      if (LIVE.includes(attempt.status)) liveElsewhere = true;
      continue;
    }

    guarded = true;
    if (attempt.status === PAYMENT_TXN_STATUS.PAID) reasons.add(REASON.PAYMENT_CAPTURED);
    else if (attempt.status === PAYMENT_TXN_STATUS.REFUNDED) reasons.add(REASON.PAYMENT_REFUNDED);
    else if (LIVE.includes(attempt.status)) reasons.add(REASON.PAYMENT_UNRESOLVED);
    else if (!CLOSED.includes(attempt.status)) reasons.add(REASON.HISTORY_UNAVAILABLE);
    else if (RECONCILIATION_CODES.includes(attempt.failure?.code) || contradictsItself(attempt)) {
      reasons.add(REASON.RECONCILIATION_REQUIRED);
    } else if (attempt.providerPaymentId) {
      toAsk.push(attempt);
    }
    // Closed with no gateway id: it never opened there, so nothing could be paid.
  }

  // The order points at an attempt that is not in its history.
  const pointer = order.payment?.paymentId;
  if (pointer && !attempts.some((attempt) => String(attempt._id) === String(pointer))) {
    if (requiresGateway(order.payment?.provider) !== false) {
      guarded = true;
      reasons.add(REASON.HISTORY_UNAVAILABLE);
    }
  }

  return { reasons, toAsk, guarded, liveElsewhere };
}

/* ========================================================================== *
 * Asking the gateway
 * ========================================================================== */

/** One gateway answer, as a block reason. `null` is the only "safe". */
function readGatewayAnswer(attempt, answer) {
  switch (answer?.status) {
    case PROVIDER_OUTCOME.PAID: {
      const amountOk = !Number.isInteger(answer.amount) || answer.amount === attempt.amount;
      const currencyOk = !answer.currency || String(answer.currency).toUpperCase() === attempt.currency;
      const extra = Array.isArray(answer.extraCaptures) && answer.extraCaptures.length > 0;
      return amountOk && currencyOk && !extra
        ? REASON.PAYMENT_CAPTURED
        : REASON.RECONCILIATION_REQUIRED;
    }
    case PROVIDER_OUTCOME.PENDING:
      // Plain PENDING is the contract's "nothing was paid"; `unresolved` is money in flight.
      return answer.unresolved === true ? REASON.PAYMENT_UNRESOLVED : null;
    case PROVIDER_OUTCOME.FAILED:
    case PROVIDER_OUTCOME.CANCELLED:
      return null;
    default:
      return REASON.GATEWAY_UNAVAILABLE;
  }
}

async function askOne(attempt, deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return REASON.GATEWAY_UNAVAILABLE;

  let timer;
  try {
    const provider = getProvider(attempt.provider);
    if (typeof provider.getPaymentStatus !== 'function') return REASON.GATEWAY_UNAVAILABLE;

    const answer = await Promise.race([
      provider.getPaymentStatus({ payment: attempt }),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('The gateway did not answer in time.')), remaining);
      }),
    ]);
    return readGatewayAnswer(attempt, answer);
  } catch (error) {
    logger.warn('The gateway could not confirm a closed payment attempt; the order stays held', {
      failure: FAILURE.PAYMENT,
      paymentId: String(attempt._id),
      provider: attempt.provider,
      message: error?.message ?? String(error),
    });
    return REASON.GATEWAY_UNAVAILABLE;
  } finally {
    clearTimeout(timer);
  }
}

async function askGateway(attempts, budgetMs) {
  const deadline = Date.now() + budgetMs;
  const reasons = new Set();
  let next = 0;

  const worker = async () => {
    while (next < attempts.length) {
      const attempt = attempts[next];
      next += 1;
      // eslint-disable-next-line no-await-in-loop
      const reason = await askOne(attempt, deadline);
      if (reason) reasons.add(reason);
    }
  };
  await Promise.all(Array.from({ length: Math.min(GATEWAY_CONCURRENCY, attempts.length) }, worker));
  return reasons;
}

function cachedGatewayReasons(key) {
  const hit = readCache.get(key);
  if (!hit) return null;
  if (hit.expires <= Date.now()) {
    readCache.delete(key);
    return null;
  }
  return hit.reasons;
}

function rememberGatewayReasons(key, reasons) {
  if (readCache.size >= READ_CACHE_MAX) readCache.delete(readCache.keys().next().value);
  readCache.set(key, { reasons, expires: Date.now() + READ_CACHE_TTL_MS });
}

/* ========================================================================== *
 * The decision
 * ========================================================================== */

/**
 * What the order's payment attempts allow.
 *
 * @returns {Promise<{ blockReason: string|null, requiresGatewayConfirmation: boolean,
 *                     liveElsewhere: boolean, fingerprint: string }>}
 */
export async function assessAttempts(order, { cached = false, budgetMs = ENFORCE_BUDGET_MS } = {}) {
  let attempts;
  try {
    attempts = await readAttempts(order._id);
  } catch (error) {
    logger.error('The payment attempts of an order could not be read; it stays held', {
      failure: FAILURE.PAYMENT,
      orderId: String(order._id),
      message: error?.message ?? String(error),
    });
    return {
      blockReason: REASON.HISTORY_UNAVAILABLE,
      requiresGatewayConfirmation: true,
      liveElsewhere: false,
      fingerprint: '',
    };
  }

  const { reasons, toAsk, guarded, liveElsewhere } = reviewHistory(order, attempts);
  const fingerprint = fingerprintOf(attempts);

  // The record already says no: the gateway is not called for nothing.
  if (reasons.size === 0 && toAsk.length > 0) {
    const key = `${String(order._id)}|${fingerprint}`;
    let answers = cached ? cachedGatewayReasons(key) : null;
    if (!answers) {
      answers = await askGateway(toAsk, budgetMs);
      if (cached) rememberGatewayReasons(key, answers);
    }
    answers.forEach((reason) => reasons.add(reason));
  }

  return {
    blockReason: REASON_PRIORITY.find((reason) => reasons.has(reason)) ?? null,
    requiresGatewayConfirmation: guarded,
    liveElsewhere,
    fingerprint,
  };
}

/** Is the ORDER in a state another payment could be opened for at all? */
function orderBlock(order) {
  if (order.paymentStatus === PAYMENT_STATUS.VERIFIED) return REASON.PAYMENT_CAPTURED;
  if (order.paymentStatus === PAYMENT_STATUS.REFUNDED) return REASON.PAYMENT_REFUNDED;
  if (order.payment?.method === PAYMENT_METHOD.COD) return REASON.ORDER_NOT_PAYABLE;
  if (!PAYABLE_ORDER_STATUSES.includes(order.status)) return REASON.ORDER_NOT_PAYABLE;
  if (isSharedRetailOrder(order)) return REASON.ORDER_NOT_PAYABLE;
  return null;
}

function decisionFrom(order, assessed) {
  const blocked = orderBlock(order);
  const reason =
    blocked ?? assessed?.blockReason ?? (assessed?.liveElsewhere ? REASON.ATTEMPT_IN_PROGRESS : null);
  return {
    retryEligible: reason === null,
    retryBlockReason: reason,
    requiresGatewayConfirmation: Boolean(assessed?.requiresGatewayConfirmation),
    fingerprint: assessed?.fingerprint ?? '',
  };
}

/** The authoritative answer, for a request about to start a payment. Never cached. */
export async function decideRetry(order) {
  if (orderBlock(order)) return decisionFrom(order, null);
  return decisionFrom(order, await assessAttempts(order));
}

/** The API contract. Everything a client is told about recovery. */
function toPublic({ retryEligible, retryBlockReason, requiresGatewayConfirmation }) {
  return { retryEligible, retryBlockReason, requiresGatewayConfirmation };
}

/**
 * For drawing an order: its recovery decision, and whether a customer may cancel
 * it as far as its payment goes. The gateway gets a short budget here.
 *
 * @returns {Promise<{ paymentRecovery: object, cancelBlocked: boolean }>}
 */
export async function viewFor(order) {
  const awaitingPayment =
    PAYABLE_ORDER_STATUSES.includes(order.status)
    && order.payment?.method !== PAYMENT_METHOD.COD
    && ![PAYMENT_STATUS.VERIFIED, PAYMENT_STATUS.REFUNDED].includes(order.paymentStatus);

  if (!awaitingPayment) {
    return { paymentRecovery: toPublic(decisionFrom(order, null)), cancelBlocked: false };
  }

  const assessed = await assessAttempts(order, { cached: true, budgetMs: READ_BUDGET_MS });
  return {
    paymentRecovery: toPublic(decisionFrom(order, assessed)),
    cancelBlocked: Boolean(assessed.blockReason),
  };
}

/* ========================================================================== *
 * Enforcement
 * ========================================================================== */

export function retryBlockedError(reason) {
  return ApiError.conflict(PAYMENT_VERIFYING_MESSAGE, {
    code: RECOVERY_ERROR_CODE.RETRY_BLOCKED,
    errors: [{ field: 'retryBlockReason', code: reason, message: PAYMENT_VERIFYING_MESSAGE }],
  });
}

export function cancelBlockedError(reason) {
  return ApiError.conflict(CANCEL_BLOCKED_MESSAGE, {
    code: RECOVERY_ERROR_CODE.UNRESOLVED,
    errors: [{ field: 'retryBlockReason', code: reason, message: CANCEL_BLOCKED_MESSAGE }],
  });
}

/**
 * Take the order's write lock inside a transaction.
 *
 * A REAL write, because a no-op takes no lock. Two transactions touching one
 * order now conflict, and the driver re-runs the later one against what the
 * earlier one committed: a second initiation, a capture or a cancellation can
 * no longer act on a picture of the order that has since changed.
 */
export async function lockOrder(orderId, session) {
  await Order.updateOne({ _id: orderId }, { $inc: { __v: 1 } }, { session, timestamps: false });
}

/** Under the lock: are these still the attempts the decision was about? */
export async function attemptsUnchanged(orderId, fingerprint, session) {
  return fingerprintOf(await readAttempts(orderId, session)) === fingerprint;
}

/** Before a customer cancels: refuse if any payment on the order can still settle. */
export async function assertCancellable(order) {
  const assessed = await assessAttempts(order);
  if (assessed.blockReason) throw cancelBlockedError(assessed.blockReason);
  return assessed;
}

/** Does this attempt's provider hold a payment open until its gateway answers? */
export function isGatewayConfirmed(attempt) {
  return attempt?.method !== PAYMENT_METHOD.COD && requiresGateway(attempt?.provider) !== false;
}

export const paymentRecoveryService = Object.freeze({
  RETRY_BLOCK_REASON,
  RECOVERY_ERROR_CODE,
  PAYMENT_VERIFYING_MESSAGE,
  CANCEL_BLOCKED_MESSAGE,
  assessAttempts,
  decideRetry,
  viewFor,
  retryBlockedError,
  cancelBlockedError,
  lockOrder,
  attemptsUnchanged,
  assertCancellable,
  isGatewayConfirmed,
  clearRecoveryCache,
});

export default paymentRecoveryService;
