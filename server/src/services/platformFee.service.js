import mongoose from 'mongoose';
import PlatformFeePayment from '../models/PlatformFeePayment.js';
import VendorPlatformFee, { FEE_HISTORY_KIND } from '../models/VendorPlatformFee.js';
import SellerProfile from '../models/SellerProfile.js';
import User from '../models/User.js';
import PlatformSetting from '../models/PlatformSetting.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';
import withTransaction from '../utils/withTransaction.js';
import { assertMinor } from '../utils/money.js';
import {
  PAYMENT_METHOD,
  PAYMENT_TXN_STATUS,
  SELLER_STATUS,
} from '../constants/status.js';
import { FAILURE } from '../constants/observability.js';
import { FEATURES } from '../constants/featureSwitches.js';
import { SELLER_TERMS_VERSION } from '../constants/sellerTerms.js';
import { PROVIDER_OUTCOME } from './payment/provider.contract.js';
import { getProvider } from './payment/providers/index.js';
import { PLATFORM_FEE_ORDER_PREFIX } from './payment/providers/cashfree.provider.js';
import { isFeatureEnabled } from './featureSwitches.service.js';
import platformSettingsService from './platformSettings.service.js';
import sellerVisibilityService from './sellerVisibility.service.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import {
  FEE_STATE,
  addDays,
  computeFeeState,
  feeSettingsOf,
  reminderDue,
} from './platformFee/feeState.js';

/**
 * ==========================================================================
 *  ANNUAL VENDOR PLATFORM FEE
 * ==========================================================================
 *
 *   Vendor → payment gateway (Cashfree) → VTECH's own merchant account.
 *
 * WHAT THIS IS NOT
 * ----------------
 * Not a product payment, not Easy Split, not a commission. The gateway is
 * called with NO splits. Nothing here writes a vendor earning, a
 * GatewaySettlement, a payout or a commission row. Product payments, the 0%
 * product commission and affiliate commission are untouched by this file.
 *
 * WHAT A PAYMENT BUYS
 * -------------------
 * `periodMonths` (12) calendar months starting from `max(paidThrough, now)`,
 * so paying early loses no paid day. The period is decided at CAPTURE time,
 * inside the transaction that records it, not when the attempt was opened.
 *
 * ACCESS
 * ------
 * Computed from dates (`platformFee/feeState.js`), never stored as a status
 * and never written to `SellerProfile.status`. Paying restores selling
 * immediately: the visibility cache is dropped as soon as the payment commits.
 *
 * IDEMPOTENCY
 * -----------
 *   - one open attempt per seller (partial unique index), reused on a repeat
 *   - the capture is a conditional update on the attempt's status
 *   - one PAID payment per (seller, periodFrom) (partial unique index)
 *   - a capture that arrives when the seller is already paid beyond the
 *     renewal window (a second tab, a late capture of an expired attempt) is
 *     recorded as a DUPLICATE and refunded in full, never applied twice
 */

const WEBHOOK_PATH = (provider) => `/api/v1/vendor-fees/payments/webhook/${provider}`;
const RETURN_PATH = '/vendor/platform-fee';

/** How long a refund claim blocks another before it is treated as abandoned. */
export const REFUND_CLAIM_STALE_MS = 10 * 60 * 1000;

function appendStatus(status, { source = 'SYSTEM', note = null } = {}) {
  return { status, at: new Date(), source, note };
}

/** What a provider is handed. `order` is the seller: only the mock reads it. */
function providerSubject(payment) {
  return {
    _id: payment._id,
    order: payment.seller,
    customer: payment.requestedBy,
    providerPaymentId: payment.providerPaymentId,
    providerOrderId: payment.providerOrderId,
    providerSessionId: payment.providerSessionId,
    amount: payment.amount,
    currency: payment.currency,
  };
}

const idOf = (value) => String(value?._id ?? value);

/** Is this provider id one of ours? Cashfree names fee orders `vt_pf_<id>`. */
export function isPlatformFeeProviderId(providerPaymentId) {
  return typeof providerPaymentId === 'string' && providerPaymentId.startsWith(PLATFORM_FEE_ORDER_PREFIX);
}

/* ========================================================================== *
 * State
 * ========================================================================== */

async function loadSeller(sellerOrId, { session = null } = {}) {
  if (sellerOrId && typeof sellerOrId === 'object' && 'status' in sellerOrId && 'approvedAt' in sellerOrId) {
    return sellerOrId;
  }
  const query = SellerProfile.findById(idOf(sellerOrId));
  if (session) query.session(session);
  return query;
}

/** The seller's fee account, created empty the first time it is needed. */
export async function ensureAccount(sellerId, { session = null } = {}) {
  return VendorPlatformFee.findOneAndUpdate(
    { seller: sellerId },
    { $setOnInsert: { seller: sellerId } },
    { upsert: true, returnDocument: 'after', session, setDefaultsOnInsert: true },
  );
}

/** The fee state for one seller, now. */
export async function stateFor(sellerOrId, { now = new Date(), fresh = false } = {}) {
  const seller = await loadSeller(sellerOrId);
  if (!seller) throw ApiError.notFound('Seller not found');
  const enabled = await isFeatureEnabled(FEATURES.VENDOR_PLATFORM_FEE, { fresh });
  const [settings, account] = await Promise.all([
    platformSettingsService.current({ fresh }),
    VendorPlatformFee.findOne({ seller: seller._id }).lean(),
  ]);
  return { seller, account, state: computeFeeState({ enabled, seller, account, settings, now }) };
}

/** The JSON a vendor (and the selling-access banner) reads. Dates as ISO. */
export function stateView(state) {
  const iso = (date) => (date ? new Date(date).toISOString() : null);
  return {
    enabled: state.enabled,
    state: state.state,
    sellable: state.sellable,
    canPay: state.canPay,
    amount: state.amount,
    currency: state.currency,
    periodMonths: state.periodMonths,
    renewalWindowDays: state.renewalWindowDays,
    graceDays: state.graceDays,
    paidThrough: iso(state.paidThrough),
    dueAt: iso(state.dueAt),
    graceEndsAt: iso(state.graceEndsAt),
    renewalOpensAt: iso(state.renewalOpensAt),
    waivedUntil: iso(state.waivedUntil),
    lastPaidAt: iso(state.lastPaidAt),
    daysUntilDue: state.daysUntilDue,
    nextPeriod: state.nextPeriod
      ? { from: iso(state.nextPeriod.from), to: iso(state.nextPeriod.to) }
      : null,
    termsVersion: SELLER_TERMS_VERSION,
  };
}

/** The vendor's page: their state, their open attempt and their history. */
export async function overviewForSeller(seller) {
  const { state } = await stateFor(seller);
  const payments = await PlatformFeePayment.find({ seller: seller._id }).sort({ createdAt: -1 }).limit(50);
  const open = payments.find((payment) => payment.isLive()) ?? null;
  return {
    fee: stateView(state),
    openPayment: open ? open.toOwnerJSON() : null,
    payments: payments.map((payment) => payment.toOwnerJSON()),
  };
}

/* ========================================================================== *
 * Initiation
 * ========================================================================== */

/**
 * The checkout the browser opens, for a live attempt. Cashfree's session id is
 * not a secret: it is what its checkout script needs. Nothing about splits, of
 * which there are none.
 */
export function checkoutFor(payment) {
  if (!payment?.isLive?.()) return null;
  let provider;
  try {
    provider = getProvider(payment.provider);
  } catch {
    return null;
  }
  if (typeof provider.checkoutParams !== 'function') {
    return payment.redirectUrl ? { gateway: payment.provider, redirectUrl: payment.redirectUrl } : null;
  }
  const hosted = payment.redirectUrl ? { gateway: payment.provider, redirectUrl: payment.redirectUrl } : null;
  try {
    const params = provider.checkoutParams({ payment: providerSubject(payment) });
    if (!params) return hosted;
    return { ...params, description: 'Annual platform fee', redirectUrl: payment.redirectUrl ?? null };
  } catch {
    return hosted;
  }
}

/**
 * Open (or reuse) the seller's attempt to pay the fee.
 *
 * Guards, server-side: the switch is on; the seller is APPROVED; paying is
 * open for them now (not paid ahead beyond the renewal window); they accept
 * the CURRENT Seller Terms version. The amount is the server's setting.
 */
export async function initiate(seller, { actorId, acceptTerms, termsVersion, method = PAYMENT_METHOD.UPI, req } = {}) {
  if (!(await isFeatureEnabled(FEATURES.VENDOR_PLATFORM_FEE, { fresh: true }))) {
    throw ApiError.conflict('The annual platform fee is not being collected.');
  }
  if (seller?.status !== SELLER_STATUS.APPROVED) {
    throw ApiError.forbidden('Only an approved seller pays the annual platform fee.');
  }
  if (acceptTerms !== true || termsVersion !== SELLER_TERMS_VERSION) {
    throw ApiError.badRequest('Accept the current Seller Terms to pay the annual platform fee.', {
      code: 'SELLER_TERMS_NOT_ACCEPTED',
      errors: [{ field: 'termsVersion', message: `The current Seller Terms version is ${SELLER_TERMS_VERSION}.` }],
    });
  }

  // A live attempt is reused, not duplicated: two tabs must not open two sessions.
  const existing = await PlatformFeePayment.findOne({
    seller: seller._id,
    status: { $in: PlatformFeePayment.LIVE_STATUSES },
  });
  if (existing) return { payment: existing, reused: true };

  const { state } = await stateFor(seller, { fresh: true });
  if (!state.canPay) {
    throw ApiError.conflict('Your annual platform fee is paid. Renewal opens closer to the due date.');
  }

  const provider = getProvider();
  if (!provider.supportsMethod(method)) {
    throw ApiError.badRequest(`${method} is not supported by the configured payment provider.`);
  }

  // THE AMOUNT. From the server's settings, and from nowhere else.
  const amount = state.amount;
  assertMinor(amount, 'platform fee');
  if (amount <= 0) throw ApiError.badRequest('There is no platform fee to pay.');

  const user = actorId ? await User.findById(actorId).select('firstName lastName email phone') : null;
  if (!user) throw ApiError.unauthorized('Sign in again to pay.');

  await ensureAccount(seller._id);

  let payment;
  try {
    payment = await PlatformFeePayment.create({
      seller: seller._id,
      requestedBy: user._id,
      amount,
      currency: 'INR',
      periodMonths: state.periodMonths,
      provider: provider.name,
      method,
      status: PAYMENT_TXN_STATUS.INITIATED,
      termsVersion: SELLER_TERMS_VERSION,
      termsAcceptedAt: new Date(),
      idempotencyKey: `pf:${seller._id}:${new mongoose.Types.ObjectId()}`,
      statusHistory: [appendStatus(PAYMENT_TXN_STATUS.INITIATED, { source: 'VENDOR' })],
    });
  } catch (error) {
    // Lost the race on `one_open_fee_attempt_per_seller`: the winner's is ours.
    if (error?.code === 11000) {
      const winner = await PlatformFeePayment.findOne({
        seller: seller._id,
        status: { $in: PlatformFeePayment.LIVE_STATUSES },
      });
      if (winner) return { payment: winner, reused: true };
    }
    throw error;
  }

  // The gateway call sits OUTSIDE any transaction: a slow provider must not
  // hold a database transaction open.
  let opened;
  try {
    opened = await provider.createPayment({
      payment: providerSubject(payment),
      order: {
        purpose: 'PLATFORM_FEE',
        returnPath: RETURN_PATH,
        notifyPath: WEBHOOK_PATH(provider.name),
      },
      customer: {
        _id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email ?? seller.businessEmail ?? null,
        phone: user.phone || seller.businessPhone || null,
      },
      // NO `splits`. The fee is VTECH's own revenue.
    });
  } catch (error) {
    const clientError = error instanceof ApiError && error.statusCode >= 400 && error.statusCode < 500;
    payment.status = PAYMENT_TXN_STATUS.FAILED;
    payment.failure = {
      code: clientError ? 'NOT_OPENED' : 'PROVIDER_ERROR',
      message: clientError ? error.message : 'The payment provider could not be reached.',
    };
    payment.statusHistory.push(appendStatus(PAYMENT_TXN_STATUS.FAILED, { note: 'Not opened' }));
    await payment.save();
    logger.error('Platform fee payment could not be opened', {
      failure: FAILURE.PAYMENT,
      paymentId: payment._id.toString(),
      message: error?.message ?? String(error),
    });
    if (clientError) throw error;
    throw ApiError.serviceUnavailable('The payment provider could not be reached. Please try again.');
  }

  payment.providerPaymentId = opened.providerPaymentId ?? null;
  payment.providerOrderId = opened.providerOrderId ?? null;
  payment.providerSessionId = opened.providerSessionId ?? null;
  payment.redirectUrl = opened.redirectUrl ?? null;
  payment.expiresAt = opened.expiresAt ?? null;
  payment.status = PAYMENT_TXN_STATUS.PENDING;
  payment.statusHistory.push(appendStatus(PAYMENT_TXN_STATUS.PENDING, { source: 'VENDOR' }));
  await payment.save();

  await recordAudit({
    req,
    actor: user._id,
    seller: seller._id,
    action: AUDIT_ACTIONS.PLATFORM_FEE_PAYMENT_INITIATED,
    resourceType: 'PlatformFeePayment',
    resourceId: payment._id,
    message: `Annual platform fee payment opened for ${amount} paise`,
  }).catch(() => {});

  return { payment, reused: false };
}

/* ========================================================================== *
 * Settlement
 * ========================================================================== */

/** Statuses a CAPTURE may be applied from: live, or closed by us but paid late. */
const CAPTURABLE = Object.freeze([
  PAYMENT_TXN_STATUS.INITIATED,
  PAYMENT_TXN_STATUS.PENDING,
  PAYMENT_TXN_STATUS.FAILED,
  PAYMENT_TXN_STATUS.CANCELLED,
]);

/**
 * Apply a decided outcome to an attempt. Idempotent by condition.
 *
 * PAID, in ONE transaction:
 *   1. claim the attempt (conditional on its status)
 *   2. read the account and decide what the money buys, from the CURRENT
 *      state — not the state when the attempt was opened
 *   3a. if paying was open: extend `paidThrough`, record the period on the
 *       payment and in the account's history, record the Seller Terms
 *       acceptance on the seller
 *   3b. if not (already paid ahead): mark it a duplicate capture
 * After commit: drop the visibility cache, audit, notify; refund a duplicate.
 */
export async function applyOutcome({ paymentId, outcome, reference = null, failure = null, source = 'WEBHOOK', req } = {}) {
  const payment = await PlatformFeePayment.findById(paymentId);
  if (!payment) return { processed: false, reason: 'PAYMENT_NOT_FOUND' };

  if (outcome === PROVIDER_OUTCOME.PAID) {
    if (!CAPTURABLE.includes(payment.status)) {
      return { processed: false, reason: 'DUPLICATE', status: payment.status };
    }

    let result = null;
    await withTransaction(
      async (session) => {
        result = null;
        const now = new Date();

        // Decide FIRST what the money buys, then claim the attempt in ONE write
        // that already carries the answer: a PAID fee payment is never, even
        // inside this transaction, PAID without its period or its duplicate flag.
        const seller = await SellerProfile.findById(payment.seller).session(session);
        if (!seller) throw ApiError.internal('The seller behind this fee payment has gone');
        const account = await ensureAccount(seller._id, { session });
        const settings = await PlatformSetting.current();
        // Enabled is forced true here: money has been taken, so the question is
        // only whether it buys a period, never whether the switch was flipped.
        const state = computeFeeState({ enabled: true, seller: { ...seller.toObject(), status: SELLER_STATUS.APPROVED }, account, settings, now });
        const duplicate = !state.canPay;
        const period = duplicate ? null : state.nextPeriod;

        /**
         * A duplicate is PAID with `periodFrom: null` and `duplicateCapture`:
         * it bought nothing and is refunded after commit. If that refund fails
         * it STAYS PAID — the captured money, visible on the admin fee page
         * (duplicate filter), refundable by the admin. It is outside the
         * period index (`one_applied_fee_per_period` covers dated periods
         * only), so it never blocks a later capture for this seller.
         */
        const claim = await PlatformFeePayment.updateOne(
          { _id: payment._id, status: { $in: CAPTURABLE } },
          {
            $set: {
              status: PAYMENT_TXN_STATUS.PAID,
              paidAt: now,
              reference,
              duplicateCapture: duplicate,
              periodFrom: period?.from ?? null,
              periodTo: period?.to ?? null,
              failure: duplicate
                ? {
                    code: 'DUPLICATE_CAPTURE',
                    message: 'The fee was already paid for this period. This payment is refunded in full.',
                    at: now,
                  }
                : null,
            },
            $push: {
              statusHistory: appendStatus(PAYMENT_TXN_STATUS.PAID, {
                source,
                note: duplicate ? 'Captured but NOT applied: the period was already paid' : null,
              }),
            },
          },
          { session },
        );
        if (claim.modifiedCount === 0) return;

        if (duplicate) {
          result = { duplicate: true };
          return;
        }

        const { from, to } = period;
        const previousPaidThrough = account.paidThrough ?? null;
        await VendorPlatformFee.updateOne(
          { _id: account._id },
          {
            $set: { paidThrough: to, lastPaidAt: now },
            $push: {
              history: {
                kind: FEE_HISTORY_KIND.PAID,
                at: now,
                payment: payment._id,
                amount: payment.amount,
                from,
                to,
                previousPaidThrough,
              },
            },
          },
          { session },
        );
        // The terms the vendor accepted when pressing Pay become their recorded acceptance.
        await SellerProfile.updateOne(
          { _id: seller._id },
          { $set: { sellerTermsAcceptance: { version: payment.termsVersion, acceptedAt: payment.termsAcceptedAt } } },
          { session },
        );
        result = { duplicate: false, from, to, previousPaidThrough };
      },
      { label: 'platformFee.settle' },
    );

    if (!result) {
      const fresh = await PlatformFeePayment.findById(payment._id).select('status');
      return { processed: false, reason: 'DUPLICATE', status: fresh?.status ?? null };
    }

    if (result.duplicate) {
      logger.error('Platform fee captured for a period already paid; refunding in full', {
        failure: FAILURE.PAYMENT,
        paymentId: payment._id.toString(),
        sellerId: payment.seller.toString(),
      });
      await recordAudit({
        req,
        actor: null,
        seller: payment.seller,
        action: AUDIT_ACTIONS.PLATFORM_FEE_DUPLICATE_CAPTURE,
        resourceType: 'PlatformFeePayment',
        resourceId: payment._id,
        message: `Duplicate fee capture of ${payment.amount} paise; refunding`,
      }).catch(() => {});
      const refunded = await refundDuplicateCapture(payment._id);
      return {
        processed: false,
        reason: 'DUPLICATE_CAPTURE',
        refunded: Boolean(refunded?.refunded),
        status: refunded?.refunded ? PAYMENT_TXN_STATUS.REFUNDED : PAYMENT_TXN_STATUS.PAID,
      };
    }

    // Selling access is restored now, not in fifteen seconds.
    sellerVisibilityService.invalidate();

    await recordAudit({
      req,
      actor: null,
      seller: payment.seller,
      action: AUDIT_ACTIONS.PLATFORM_FEE_PAID,
      resourceType: 'PlatformFeePayment',
      resourceId: payment._id,
      before: { paidThrough: result.previousPaidThrough },
      after: { paidThrough: result.to },
      message: `Annual platform fee of ${payment.amount} paise paid; paid through ${result.to.toISOString()}`,
    }).catch(() => {});

    await emit(DOMAIN_EVENTS.PLATFORM_FEE_PAID, { paymentId: payment._id });

    return { processed: true, status: PAYMENT_TXN_STATUS.PAID, paidThrough: result.to };
  }

  /* --- Not paid. ----------------------------------------------------------- */
  if (![PROVIDER_OUTCOME.FAILED, PROVIDER_OUTCOME.CANCELLED].includes(outcome)) {
    return { processed: false, reason: 'NOT_DECIDED' };
  }
  const next = outcome === PROVIDER_OUTCOME.CANCELLED ? PAYMENT_TXN_STATUS.CANCELLED : PAYMENT_TXN_STATUS.FAILED;
  const claim = await PlatformFeePayment.updateOne(
    { _id: payment._id, status: { $in: PlatformFeePayment.LIVE_STATUSES } },
    {
      $set: {
        status: next,
        failure: failure
          ? { code: failure.code ?? null, message: failure.message ?? null, at: new Date() }
          : { code: 'PAYMENT_NOT_COMPLETED', message: 'The payment was not completed.', at: new Date() },
      },
      $push: { statusHistory: appendStatus(next, { source }) },
    },
  );
  if (claim.modifiedCount === 0) return { processed: false, reason: 'DUPLICATE' };
  return { processed: true, status: next };
}

/**
 * An event whose signature has ALREADY been checked — by this file's webhook,
 * or by the order webhook forwarding a `vt_pf_` event it received. The amount
 * and currency are checked against the stored attempt before anything moves.
 */
export async function handleVerifiedEvent({ provider, event } = {}) {
  if (!event?.providerPaymentId) return { processed: false, reason: 'UNPARSEABLE_EVENT' };

  const payment = await PlatformFeePayment.findOne({
    provider: provider.name,
    providerPaymentId: event.providerPaymentId,
  });
  if (!payment) return { processed: false, reason: 'UNKNOWN_PAYMENT' };

  // Refunds are recorded when they are made (`refundDetailed`); the gateway's
  // notice of one changes nothing here.
  if (event.status === PROVIDER_OUTCOME.REFUNDED) return { processed: false, reason: 'REFUND_EVENT' };
  if (!event.status) return { processed: false, reason: 'UNKNOWN_STATUS' };

  /**
   * ONE FAILED TRY IS NOT A FAILED ATTEMPT — as for orders
   * (`payment.service.js`). Cashfree lets the vendor retry inside its own
   * checkout (a declined UPI request, then a card) on the same gateway order,
   * and reports every declined try. Closing the attempt on the first one would
   * leave the capture that follows to the webhook alone. So the attempt stays
   * open: the capture's webhook, the vendor's verify, or the sweep (which asks
   * the gateway about EVERY payment on the order) settles it.
   */
  if (event.status === PROVIDER_OUTCOME.FAILED && event.attemptOnly) {
    logger.info('A platform fee payment try failed inside the gateway checkout; the attempt stays open', {
      paymentId: payment._id.toString(),
      provider: provider.name,
      code: event.failure?.code ?? null,
    });
    return { processed: true, changed: false, reason: 'ATTEMPT_FAILED_RECORDED', status: payment.status };
  }

  const amountOk = event.amount === null || event.amount === undefined || event.amount === payment.amount;
  const currencyOk = !event.currency || String(event.currency).toUpperCase() === payment.currency;
  if (!amountOk || !currencyOk) {
    logger.error('Platform fee webhook amount or currency mismatch', {
      failure: FAILURE.PAYMENT,
      paymentId: payment._id.toString(),
      expected: payment.amount,
      reported: event.amount ?? null,
    });
    return applyOutcome({
      paymentId: payment._id,
      outcome: PROVIDER_OUTCOME.FAILED,
      failure: { code: 'AMOUNT_MISMATCH', message: 'The amount reported by the provider did not match the fee.' },
      source: 'WEBHOOK',
    });
  }

  return applyOutcome({
    paymentId: payment._id,
    outcome: event.status,
    reference: event.reference ?? null,
    failure: event.failure ?? null,
    source: 'WEBHOOK',
  });
}

/** The fee's own webhook. The signature is checked FIRST, over the raw bytes. */
export async function handleWebhook({ providerName, rawBody, headers, body } = {}) {
  const provider = getProvider(providerName);
  if (!provider.verifyWebhookSignature({ rawBody, headers: headers ?? {} })) {
    logger.warn('Platform fee webhook signature verification failed', {
      failure: FAILURE.WEBHOOK,
      provider: provider.name,
    });
    throw ApiError.unauthorized('Invalid webhook signature');
  }
  const event = provider.parseWebhookEvent({ body, headers });
  if (event?.ignored === true) return { processed: false, reason: 'IGNORED_EVENT' };
  return handleVerifiedEvent({ provider, event });
}

/**
 * The vendor came back from the gateway: ask the gateway what happened. Only
 * the gateway's answer moves anything, and only for the vendor's own attempt.
 */
export async function verify(paymentId, seller, { providerPayload = {}, req } = {}) {
  const payment = await getForSeller(paymentId, seller._id);
  if (payment.status === PAYMENT_TXN_STATUS.PAID || payment.status === PAYMENT_TXN_STATUS.REFUNDED) {
    return { payment, changed: false };
  }
  // A closed attempt is still asked about within the late-capture window: the
  // gateway may hold a capture whose webhook never arrived.
  if (!payment.isLive() && !mayHoldLateCapture(payment, new Date())) return { payment, changed: false };

  const provider = getProvider(payment.provider);
  let answer;
  try {
    answer = await provider.verifyPayment({ payment: providerSubject(payment), providerPayload });
  } catch (error) {
    logger.warn('Platform fee verification failed; left for the webhook and the sweep', {
      failure: FAILURE.PAYMENT,
      paymentId: payment._id.toString(),
      message: error?.message ?? String(error),
    });
    throw ApiError.serviceUnavailable('The payment could not be confirmed yet. It will update shortly.');
  }

  if (!answer?.verified) return { payment, changed: false };

  const amountOk = !Number.isInteger(answer.amount) || answer.amount === payment.amount;
  const currencyOk = !answer.currency || String(answer.currency).toUpperCase() === payment.currency;
  let applied;
  if (answer.status === PROVIDER_OUTCOME.PAID && (!amountOk || !currencyOk)) {
    applied = await applyOutcome({
      paymentId: payment._id,
      outcome: PROVIDER_OUTCOME.FAILED,
      failure: { code: 'AMOUNT_MISMATCH', message: 'The amount paid did not match the fee.' },
      source: 'VENDOR',
      req,
    });
  } else {
    applied = await applyOutcome({
      paymentId: payment._id,
      outcome: answer.status,
      reference: answer.reference ?? null,
      failure: answer.failure ?? null,
      source: 'VENDOR',
      req,
    });
  }
  return { payment: await PlatformFeePayment.findById(payment._id), changed: Boolean(applied?.processed) };
}

/* ========================================================================== *
 * Late captures on closed attempts
 * ========================================================================== */

/** How long after it was opened a FAILED/CANCELLED attempt is still asked about. */
export const LATE_CAPTURE_WINDOW_MS = 72 * 60 * 60 * 1000;
/** How long after it closed the sweep waits before asking, so money in flight can land. */
export const LATE_CAPTURE_RECHECK_AFTER_MS = 30 * 60 * 1000;

/**
 * Could the gateway hold a capture for this closed attempt? A FAILED or
 * CANCELLED attempt with a gateway order, opened within the window. An amount
 * mismatch is excluded: that money is not the fee and is not applied as one.
 */
function mayHoldLateCapture(payment, now) {
  if (![PAYMENT_TXN_STATUS.FAILED, PAYMENT_TXN_STATUS.CANCELLED].includes(payment.status)) return false;
  if (!payment.providerPaymentId) return false;
  if (payment.failure?.code === 'AMOUNT_MISMATCH') return false;
  return now.getTime() - new Date(payment.createdAt).getTime() <= LATE_CAPTURE_WINDOW_MS;
}

/**
 * Ask the gateway ONCE about each recently closed attempt — closed by a
 * failure report or by expiry — and apply a capture it reports (amount
 * checked). This is what recovers a payment whose PAID webhook was lost
 * after an earlier try on it had been reported failed. `lateCheckedAt` makes
 * it one question per attempt; a capture after that still arrives by webhook
 * or by the vendor's verify.
 */
export async function recheckClosedAttempts({ limit = 20, now = new Date() } = {}) {
  const candidates = await PlatformFeePayment.find({
    status: { $in: [PAYMENT_TXN_STATUS.FAILED, PAYMENT_TXN_STATUS.CANCELLED] },
    providerPaymentId: { $type: 'string', $gt: '' },
    lateCheckedAt: null,
    'failure.code': { $ne: 'AMOUNT_MISMATCH' },
    createdAt: { $gte: new Date(now.getTime() - LATE_CAPTURE_WINDOW_MS) },
    updatedAt: { $lt: new Date(now.getTime() - LATE_CAPTURE_RECHECK_AFTER_MS) },
  })
    .sort({ createdAt: 1, _id: 1 })
    .limit(limit);

  let captured = 0;
  for (const payment of candidates) {
    const provider = getProvider(payment.provider);
    if (typeof provider.getPaymentStatus !== 'function') continue;
    let answer;
    try {
      // eslint-disable-next-line no-await-in-loop
      answer = await provider.getPaymentStatus({ payment: providerSubject(payment) });
    } catch (error) {
      logger.warn('Platform fee late-capture check failed; asked again on the next sweep', {
        failure: FAILURE.PAYMENT,
        paymentId: payment._id.toString(),
        message: error?.message ?? String(error),
      });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    await PlatformFeePayment.updateOne({ _id: payment._id }, { $set: { lateCheckedAt: now } });
    if (answer?.status !== PROVIDER_OUTCOME.PAID) continue;
    if (Number.isInteger(answer.amount) && answer.amount !== payment.amount) {
      logger.error('Platform fee late capture for the wrong amount; not applied', {
        failure: FAILURE.PAYMENT,
        paymentId: payment._id.toString(),
        expected: payment.amount,
        reported: answer.amount,
      });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const applied = await applyOutcome({
      paymentId: payment._id,
      outcome: PROVIDER_OUTCOME.PAID,
      reference: answer.reference ?? null,
      source: 'SYSTEM',
    }).catch(() => ({ processed: false }));
    if (applied.processed || applied.reason === 'DUPLICATE_CAPTURE') captured += 1;
  }
  return { examined: candidates.length, captured };
}

/* ========================================================================== *
 * Duplicate captures
 * ========================================================================== */

/** Automatic refunds tried for one duplicate capture before it is left to the admin. */
export const DUPLICATE_REFUND_MAX_ATTEMPTS = 5;

/**
 * Refund a duplicate capture in full, automatically. Never throws.
 *
 * Each try is counted first (`autoRefundAttempts`). When the gateway refuses
 * or cannot be reached the payment stays PAID and flagged — it bought no
 * period and blocks nothing — with a failure code the admin fee page shows;
 * the sweep tries again up to DUPLICATE_REFUND_MAX_ATTEMPTS times, and the
 * admin can refund it at any time. The refund itself is idempotent at the
 * gateway (`pfrefund:<id>`), so a retry can never pay twice.
 */
async function refundDuplicateCapture(paymentId) {
  await PlatformFeePayment.updateOne(
    { _id: paymentId, status: PAYMENT_TXN_STATUS.PAID, duplicateCapture: true },
    { $inc: { autoRefundAttempts: 1 } },
  ).catch(() => {});
  try {
    return await refundDetailed(paymentId, {
      reason: 'Duplicate capture: the period was already paid',
      source: 'SYSTEM',
      keepPeriod: true,
    });
  } catch (error) {
    logger.error('Automatic refund of a duplicate fee capture failed; it is retried, or refund it from the admin fee page', {
      failure: FAILURE.PAYMENT,
      paymentId: String(paymentId),
      message: error?.message ?? String(error),
    });
    await PlatformFeePayment.updateOne(
      { _id: paymentId, status: PAYMENT_TXN_STATUS.PAID, duplicateCapture: true },
      {
        $set: {
          failure: {
            code: 'DUPLICATE_REFUND_PENDING',
            message: 'The fee was already paid for this period. This payment will be refunded in full.',
            at: new Date(),
          },
        },
      },
    ).catch(() => {});
    return null;
  }
}

/** Retry the automatic refund of duplicate captures it has not yet returned. */
export async function retryDuplicateRefunds({ limit = 20, now = new Date() } = {}) {
  const staleBefore = new Date(now.getTime() - REFUND_CLAIM_STALE_MS);
  const pending = await PlatformFeePayment.find({
    status: PAYMENT_TXN_STATUS.PAID,
    duplicateCapture: true,
    autoRefundAttempts: { $lt: DUPLICATE_REFUND_MAX_ATTEMPTS },
    $or: [{ refundRequestedAt: null }, { refundRequestedAt: { $lt: staleBefore } }],
  })
    .sort({ paidAt: 1, _id: 1 })
    .limit(limit)
    .select('_id');

  let refunded = 0;
  for (const { _id } of pending) {
    // eslint-disable-next-line no-await-in-loop
    const result = await refundDuplicateCapture(_id);
    if (result?.refunded) refunded += 1;
  }
  return { examined: pending.length, refunded };
}

/* ========================================================================== *
 * Stale attempts
 * ========================================================================== */

/** Minutes past expiry an undecided attempt is asked about again before it is closed. */
const UNCONFIRMED_GRACE_MINUTES = 60;

/**
 * Close attempts that outlived their window — but ask the gateway first. A
 * capture it reports is applied (amount checked); a pending or unanswered one
 * is left for the next run, within a grace; everything else is closed FAILED.
 * Without an `expiresAt` from the gateway, an attempt older than the order
 * attempt TTL plus the grace is treated the same way.
 */
export async function expireStaleAttempts({ limit = 50, now = new Date() } = {}) {
  const ttlMinutes = 15;
  const staleBefore = new Date(now.getTime() - (ttlMinutes + UNCONFIRMED_GRACE_MINUTES) * 60_000);
  const stale = await PlatformFeePayment.find({
    status: { $in: PlatformFeePayment.LIVE_STATUSES },
    $or: [{ expiresAt: { $lt: now } }, { expiresAt: null, createdAt: { $lt: staleBefore } }],
  }).limit(limit);

  let expired = 0;
  let captured = 0;
  let deferred = 0;

  for (const payment of stale) {
    let answer = { status: 'UNKNOWN' };
    try {
      const provider = getProvider(payment.provider);
      if (typeof provider.getPaymentStatus === 'function' && payment.providerPaymentId) {
        // eslint-disable-next-line no-await-in-loop
        answer = (await provider.getPaymentStatus({ payment: providerSubject(payment) })) ?? answer;
      } else {
        answer = { status: 'UNSUPPORTED' };
      }
    } catch (error) {
      logger.warn('Platform fee status lookup failed; left for the next sweep', {
        failure: FAILURE.PAYMENT,
        paymentId: payment._id.toString(),
        message: error?.message ?? String(error),
      });
    }

    if (answer.status === PROVIDER_OUTCOME.PAID) {
      const amountOk = !Number.isInteger(answer.amount) || answer.amount === payment.amount;
      // eslint-disable-next-line no-await-in-loop
      const applied = await applyOutcome({
        paymentId: payment._id,
        outcome: amountOk ? PROVIDER_OUTCOME.PAID : PROVIDER_OUTCOME.FAILED,
        reference: answer.reference ?? null,
        failure: amountOk ? null : { code: 'AMOUNT_MISMATCH', message: 'The amount paid did not match the fee.' },
        source: 'SYSTEM',
      }).catch(() => ({ processed: false }));
      if (applied.processed && amountOk) captured += 1;
      continue;
    }

    const undecided =
      answer.status === 'UNKNOWN' || (answer.status === PROVIDER_OUTCOME.PENDING && answer.unresolved === true);
    const reference = payment.expiresAt ?? payment.createdAt;
    const overdueMinutes = (now.getTime() - new Date(reference).getTime()) / 60_000;
    if (undecided && overdueMinutes < UNCONFIRMED_GRACE_MINUTES) {
      deferred += 1;
      continue;
    }

    // eslint-disable-next-line no-await-in-loop
    const applied = await applyOutcome({
      paymentId: payment._id,
      outcome: PROVIDER_OUTCOME.FAILED,
      failure: { code: 'EXPIRED', message: 'The payment attempt expired.' },
      source: 'SYSTEM',
    }).catch(() => ({ processed: false }));
    if (applied.processed) expired += 1;
  }

  return { expired, captured, deferred, examined: stale.length };
}

/* ========================================================================== *
 * Reads
 * ========================================================================== */

export async function getForSeller(paymentId, sellerId) {
  if (!mongoose.isValidObjectId(paymentId)) throw ApiError.notFound('Payment not found');
  const payment = await PlatformFeePayment.findOne({ _id: paymentId, seller: sellerId });
  if (!payment) throw ApiError.notFound('Payment not found');
  return payment;
}

/* ========================================================================== *
 * Refund — admin action, or the automatic refund of a duplicate capture
 * ========================================================================== */

/**
 * Full refund through the provider, with NO splits (nothing was split).
 *
 * Claim → gateway → record, as `adPayment.service.js` does: the claim is one
 * conditional write so the gateway is asked once; a refusal releases it and
 * the payment is exactly as it was.
 *
 * The period it bought is taken back when, and only when, it is still the
 * seller's latest period (their `paidThrough` is this payment's `periodTo`):
 * `paidThrough` returns to what it was before this payment. If a later period
 * was bought on top, the period is left and the admin is told so.
 */
export async function refundDetailed(paymentId, { reason, actorId = null, req, source = 'ADMIN', keepPeriod = false } = {}) {
  if (!mongoose.isValidObjectId(paymentId)) throw ApiError.notFound('Payment not found');
  const now = new Date();
  const staleBefore = new Date(now.getTime() - REFUND_CLAIM_STALE_MS);

  const payment = await PlatformFeePayment.findOneAndUpdate(
    {
      _id: paymentId,
      status: PAYMENT_TXN_STATUS.PAID,
      $or: [{ refundRequestedAt: null }, { refundRequestedAt: { $lt: staleBefore } }],
    },
    { $set: { refundRequestedAt: now } },
    { returnDocument: 'after' },
  );

  if (!payment) {
    const seen = await PlatformFeePayment.findById(paymentId);
    if (!seen) throw ApiError.notFound('Payment not found');
    if (seen.status === PAYMENT_TXN_STATUS.REFUNDED) return { payment: seen, refunded: false };
    if (seen.status !== PAYMENT_TXN_STATUS.PAID) {
      throw ApiError.conflict(`A payment that is ${seen.status} cannot be refunded.`);
    }
    throw ApiError.conflict('A refund for this payment is already in progress.');
  }

  const release = () =>
    PlatformFeePayment.updateOne(
      { _id: payment._id, status: PAYMENT_TXN_STATUS.PAID, refundRequestedAt: now },
      { $set: { refundRequestedAt: null } },
    ).catch(() => {});

  let result;
  try {
    const provider = getProvider(payment.provider);
    result = await provider.refund({
      payment: providerSubject(payment),
      amount: payment.amount,
      reason,
      idempotencyKey: `pfrefund:${payment._id}`,
      // NO refund splits: the fee was never split.
    });
    if (result?.status === 'FAILED') throw new Error('The payment provider refused the refund.');
  } catch (error) {
    await release();
    logger.error('Platform fee refund failed', {
      failure: FAILURE.PAYMENT,
      paymentId: payment._id.toString(),
      provider: payment.provider,
      message: error?.message ?? String(error),
    });
    await recordAudit({
      req,
      actor: actorId,
      seller: payment.seller,
      action: AUDIT_ACTIONS.PLATFORM_FEE_REFUND_FAILED,
      resourceType: 'PlatformFeePayment',
      resourceId: payment._id,
      message: `Refund of ${payment.amount} paise was NOT issued`,
    }).catch(() => {});
    throw ApiError.serviceUnavailable(
      'The refund was not issued: the payment provider refused it or could not be reached. The payment is unchanged.',
    );
  }

  let recorded = false;
  let periodTakenBack = false;
  await withTransaction(
    async (session) => {
      recorded = false;
      periodTakenBack = false;
      const claim = await PlatformFeePayment.updateOne(
        { _id: payment._id, status: PAYMENT_TXN_STATUS.PAID, refundRequestedAt: now },
        {
          $set: {
            status: PAYMENT_TXN_STATUS.REFUNDED,
            refundedAmount: payment.amount,
            providerRefundId: result?.providerRefundId ?? null,
            refundedAt: new Date(),
            refundReason: reason ?? null,
          },
          $push: { statusHistory: appendStatus(PAYMENT_TXN_STATUS.REFUNDED, { source }) },
        },
        { session },
      );
      if (claim.modifiedCount === 0) return;
      recorded = true;

      if (keepPeriod || payment.duplicateCapture || !payment.periodTo) return;
      const account = await VendorPlatformFee.findOne({ seller: payment.seller }).session(session);
      if (!account?.paidThrough || account.paidThrough.getTime() !== payment.periodTo.getTime()) return;
      const paidEntry = (account.history ?? []).find(
        (entry) => entry.kind === FEE_HISTORY_KIND.PAID && String(entry.payment) === String(payment._id),
      );
      const restored = paidEntry?.previousPaidThrough ?? null;
      await VendorPlatformFee.updateOne(
        { _id: account._id },
        {
          $set: { paidThrough: restored },
          $push: {
            history: {
              kind: FEE_HISTORY_KIND.REFUNDED,
              at: new Date(),
              actor: actorId,
              payment: payment._id,
              amount: payment.amount,
              from: payment.periodFrom,
              to: payment.periodTo,
              previousPaidThrough: account.paidThrough,
              note: reason ?? null,
            },
          },
        },
        { session },
      );
      periodTakenBack = true;
    },
    { label: 'platformFee.refund' },
  );

  if (recorded) {
    sellerVisibilityService.invalidate();
    await recordAudit({
      req,
      actor: actorId,
      seller: payment.seller,
      action: AUDIT_ACTIONS.PLATFORM_FEE_REFUNDED,
      resourceType: 'PlatformFeePayment',
      resourceId: payment._id,
      message: `Platform fee of ${payment.amount} paise refunded${periodTakenBack ? '; its period was taken back' : ''}`,
    }).catch(() => {});
  }

  return { payment: await PlatformFeePayment.findById(payment._id), refunded: recorded, periodTakenBack };
}

/* ========================================================================== *
 * Administration
 * ========================================================================== */

/** The fee settings as the admin page shows them. */
export async function getSettings() {
  const settings = await platformSettingsService.current({ fresh: true });
  const config = feeSettingsOf(settings);
  return {
    ...config,
    firstDueAt: config.firstDueAt ? config.firstDueAt.toISOString() : null,
    enabled: await isFeatureEnabled(FEATURES.VENDOR_PLATFORM_FEE, { fresh: true }),
  };
}

const SETTING_FIELDS = ['annualAmount', 'renewalWindowDays', 'graceDays', 'firstDueAt', 'newSellerWindowDays'];

/** Write the fee settings, audited. `periodMonths` is fixed at 12 by the business. */
export async function updateSettings(patch = {}, { actorId, req } = {}) {
  const settings = await PlatformSetting.current();
  const before = feeSettingsOf(settings);
  if (!settings.vendorPlatformFee) settings.vendorPlatformFee = {};
  for (const field of SETTING_FIELDS) {
    if (patch[field] === undefined) continue;
    if (field === 'annualAmount') assertMinor(patch[field], 'annual platform fee');
    settings.vendorPlatformFee[field] = field === 'firstDueAt' && patch[field] ? new Date(patch[field]) : patch[field];
  }
  settings.vendorPlatformFee.changedAt = new Date();
  settings.vendorPlatformFee.changedBy = actorId ?? null;
  settings.updatedBy = actorId ?? null;
  await settings.save();
  platformSettingsService.invalidate();
  sellerVisibilityService.invalidate();

  const after = feeSettingsOf(settings);
  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.PLATFORM_FEE_SETTINGS_UPDATED,
    resourceType: 'PlatformSetting',
    resourceId: settings._id,
    before,
    after,
    message: 'Annual platform fee settings changed',
  }).catch(() => {});
  return getSettings();
}

async function adminAccount(sellerId) {
  if (!mongoose.isValidObjectId(sellerId)) throw ApiError.notFound('Seller not found');
  const seller = await SellerProfile.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');
  const account = await ensureAccount(seller._id);
  return { seller, account };
}

/** One seller's fee, for the admin. */
export async function adminSellerDetail(sellerId) {
  const { seller } = await adminAccount(sellerId);
  const { account, state } = await stateFor(seller, { fresh: true });
  const payments = await PlatformFeePayment.find({ seller: seller._id }).sort({ createdAt: -1 }).limit(100);
  return {
    seller: { id: seller._id.toString(), businessName: seller.businessName, status: seller.status },
    fee: stateView(state),
    firstDueAt: account?.firstDueAt ?? null,
    waiverReason: account?.waiverReason ?? null,
    history: (account?.history ?? []).map((entry) => ({
      kind: entry.kind,
      at: entry.at,
      actor: entry.actor?.toString() ?? null,
      payment: entry.payment?.toString() ?? null,
      amount: entry.amount,
      from: entry.from,
      to: entry.to,
      previousPaidThrough: entry.previousPaidThrough,
      note: entry.note,
    })),
    payments: payments.map((payment) => payment.toAdminJSON()),
  };
}

/** Waive the fee until a date (or clear a waiver with `until: null`). */
export async function waive(sellerId, { until, reason, actorId, req } = {}) {
  const { seller, account } = await adminAccount(sellerId);
  const untilDate = until ? new Date(until) : null;
  if (untilDate && untilDate <= new Date()) throw ApiError.badRequest('A waiver must end in the future.');
  const before = { waivedUntil: account.waivedUntil };
  await VendorPlatformFee.updateOne(
    { _id: account._id },
    {
      $set: { waivedUntil: untilDate, waiverReason: untilDate ? reason ?? null : null },
      $push: {
        history: {
          kind: untilDate ? FEE_HISTORY_KIND.WAIVED : FEE_HISTORY_KIND.WAIVER_CLEARED,
          actor: actorId ?? null,
          to: untilDate,
          note: reason ?? null,
        },
      },
    },
  );
  sellerVisibilityService.invalidate();
  await recordAudit({
    req,
    actor: actorId,
    seller: seller._id,
    action: AUDIT_ACTIONS.PLATFORM_FEE_WAIVED,
    resourceType: 'VendorPlatformFee',
    resourceId: account._id,
    before,
    after: { waivedUntil: untilDate },
    message: untilDate ? `Platform fee waived until ${untilDate.toISOString()}` : 'Platform fee waiver cleared',
  }).catch(() => {});
  return adminSellerDetail(seller._id);
}

/**
 * Give a seller more time. Paid before: `paidThrough` moves forward by `days`.
 * Never paid: their own first due date becomes their current due date (or
 * today) plus `days`. Either way recorded, never money.
 */
export async function extend(sellerId, { days, reason, actorId, req } = {}) {
  if (!Number.isInteger(days) || days < 1 || days > 400) throw ApiError.badRequest('Extend by 1 to 400 days.');
  const { seller, account } = await adminAccount(sellerId);
  const { state } = await stateFor(seller, { fresh: true });
  const now = new Date();
  const update = {};
  let to;
  if (account.paidThrough) {
    to = addDays(account.paidThrough, days);
    update.paidThrough = to;
  } else {
    const base = state.dueAt && state.dueAt > now ? state.dueAt : now;
    to = addDays(base, days);
    update.firstDueAt = to;
  }
  await VendorPlatformFee.updateOne(
    { _id: account._id },
    {
      $set: update,
      $push: {
        history: {
          kind: FEE_HISTORY_KIND.EXTENDED,
          actor: actorId ?? null,
          to,
          previousPaidThrough: account.paidThrough ?? null,
          note: reason ?? `Extended by ${days} days`,
        },
      },
    },
  );
  sellerVisibilityService.invalidate();
  await recordAudit({
    req,
    actor: actorId,
    seller: seller._id,
    action: AUDIT_ACTIONS.PLATFORM_FEE_EXTENDED,
    resourceType: 'VendorPlatformFee',
    resourceId: account._id,
    before: { paidThrough: account.paidThrough, firstDueAt: account.firstDueAt },
    after: update,
    message: `Platform fee extended by ${days} days`,
  }).catch(() => {});
  return adminSellerDetail(seller._id);
}

/** Set (or clear) one seller's own first due date. */
export async function setFirstDue(sellerId, { firstDueAt, reason, actorId, req } = {}) {
  const { seller, account } = await adminAccount(sellerId);
  const date = firstDueAt ? new Date(firstDueAt) : null;
  await VendorPlatformFee.updateOne(
    { _id: account._id },
    {
      $set: { firstDueAt: date },
      $push: { history: { kind: FEE_HISTORY_KIND.FIRST_DUE_SET, actor: actorId ?? null, to: date, note: reason ?? null } },
    },
  );
  sellerVisibilityService.invalidate();
  await recordAudit({
    req,
    actor: actorId,
    seller: seller._id,
    action: AUDIT_ACTIONS.PLATFORM_FEE_FIRST_DUE_SET,
    resourceType: 'VendorPlatformFee',
    resourceId: account._id,
    before: { firstDueAt: account.firstDueAt },
    after: { firstDueAt: date },
    message: date ? `First fee due date set to ${date.toISOString()}` : 'Seller first fee due date cleared',
  }).catch(() => {});
  return adminSellerDetail(seller._id);
}

/** Approved sellers and their fee state, for the admin list. */
export async function listSellers({ page = 1, limit = 20, state: wanted, search } = {}) {
  const enabled = await isFeatureEnabled(FEATURES.VENDOR_PLATFORM_FEE, { fresh: true });
  const settings = await platformSettingsService.current({ fresh: true });
  const filter = { status: SELLER_STATUS.APPROVED };
  if (search) filter.businessName = { $regex: String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  const sellers = await SellerProfile.find(filter).select('_id businessName status approvedAt').sort({ businessName: 1 }).lean();
  const accounts = await VendorPlatformFee.find({ seller: { $in: sellers.map((seller) => seller._id) } }).lean();
  const bySeller = new Map(accounts.map((account) => [String(account.seller), account]));
  const now = new Date();
  let rows = sellers.map((seller) => {
    const state = computeFeeState({ enabled, seller, account: bySeller.get(String(seller._id)) ?? null, settings, now });
    return { sellerId: seller._id.toString(), businessName: seller.businessName, fee: stateView(state) };
  });
  if (wanted) rows = rows.filter((row) => row.fee.state === wanted);
  const total = rows.length;
  return { items: rows.slice((page - 1) * limit, page * limit), total, page, limit };
}

/** Every fee payment, newest first, for the admin history. */
export async function listPayments({ page = 1, limit = 20, status, sellerId, duplicate } = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (sellerId && mongoose.isValidObjectId(sellerId)) filter.seller = sellerId;
  if (duplicate) filter.duplicateCapture = true;
  const [items, total] = await Promise.all([
    PlatformFeePayment.find(filter)
      .populate('seller', 'businessName')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    PlatformFeePayment.countDocuments(filter),
  ]);
  return { items: items.map((payment) => payment.toAdminJSON()), total, page, limit };
}

/**
 * Fee revenue: what was collected, what was refunded, and what VTECH keeps.
 * Gross of the gateway's charge, which the gateway reports, not this server.
 */
export async function revenue({ from, to } = {}) {
  const paidRange = {};
  if (from) paidRange.$gte = new Date(from);
  if (to) paidRange.$lt = new Date(to);
  const match = { status: { $in: [PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.REFUNDED] } };
  if (from || to) match.paidAt = paidRange;
  const [row] = await PlatformFeePayment.aggregate([
    { $match: match },
    {
      $group: {
        _id: null,
        collected: { $sum: '$amount' },
        refunded: { $sum: '$refundedAmount' },
        payments: { $sum: 1 },
        refunds: { $sum: { $cond: [{ $eq: ['$status', PAYMENT_TXN_STATUS.REFUNDED] }, 1, 0] } },
      },
    },
  ]);
  const collected = row?.collected ?? 0;
  const refunded = row?.refunded ?? 0;
  return {
    currency: 'INR',
    collected,
    refunded,
    net: collected - refunded,
    payments: row?.payments ?? 0,
    refunds: row?.refunds ?? 0,
  };
}

/* ========================================================================== *
 * Housekeeping: reminders and lapse notices
 * ========================================================================== */

/**
 * Walk every approved seller and announce what applies to them now: a 30, 7
 * or 1-day reminder, entering the grace period, or lapsing. Each announcement
 * is keyed by the due date in the notification layer, so running this every
 * hour sends each one once. Nothing here changes access: access is computed.
 *
 * EVERY approved seller, in bounded batches: keyset pages on `_id` (ascending,
 * `_id > last`), `batchSize` at a time, each page with its own account read.
 * Deterministic, so a run never skips or repeats a seller even as sellers are
 * approved mid-run, and memory stays at one page whatever the seller count.
 */
export const HOUSEKEEPING_BATCH_SIZE = 500;

export async function runHousekeeping({ now = new Date(), batchSize = HOUSEKEEPING_BATCH_SIZE } = {}) {
  if (!(await isFeatureEnabled(FEATURES.VENDOR_PLATFORM_FEE, { fresh: true }))) {
    return { enabled: false, reminders: 0, grace: 0, lapsed: 0, examined: 0, batches: 0 };
  }
  const size = Number.isInteger(batchSize) && batchSize > 0 ? batchSize : HOUSEKEEPING_BATCH_SIZE;
  const settings = await platformSettingsService.current({ fresh: true });

  let reminders = 0;
  let grace = 0;
  let lapsed = 0;
  let examined = 0;
  let batches = 0;
  let lastId = null;

  for (;;) {
    const filter = { status: SELLER_STATUS.APPROVED };
    if (lastId) filter._id = { $gt: lastId };
    // eslint-disable-next-line no-await-in-loop
    const sellers = await SellerProfile.find(filter).select('_id status approvedAt').sort({ _id: 1 }).limit(size).lean();
    if (sellers.length === 0) break;
    batches += 1;
    examined += sellers.length;
    lastId = sellers[sellers.length - 1]._id;

    // eslint-disable-next-line no-await-in-loop
    const accounts = await VendorPlatformFee.find({ seller: { $in: sellers.map((seller) => seller._id) } }).lean();
    const bySeller = new Map(accounts.map((account) => [String(account.seller), account]));

    for (const seller of sellers) {
      const state = computeFeeState({ enabled: true, seller, account: bySeller.get(String(seller._id)) ?? null, settings, now });
      if (!state.dueAt) continue;
      const payload = {
        sellerId: seller._id,
        dueAt: state.dueAt,
        graceEndsAt: state.graceEndsAt,
        amount: state.amount,
      };
      const days = reminderDue(state);
      if (days) {
        reminders += 1;
        // eslint-disable-next-line no-await-in-loop
        await emit(DOMAIN_EVENTS.PLATFORM_FEE_REMINDER, { ...payload, days });
      } else if (state.state === FEE_STATE.GRACE) {
        grace += 1;
        // eslint-disable-next-line no-await-in-loop
        await emit(DOMAIN_EVENTS.PLATFORM_FEE_GRACE, payload);
      } else if (state.state === FEE_STATE.LAPSED) {
        lapsed += 1;
        // eslint-disable-next-line no-await-in-loop
        await emit(DOMAIN_EVENTS.PLATFORM_FEE_LAPSED, payload);
      }
    }

    if (sellers.length < size) break;
  }
  if (lapsed) sellerVisibilityService.invalidate();
  return { enabled: true, reminders, grace, lapsed, examined, batches };
}

export const platformFeeService = Object.freeze({
  ensureAccount,
  stateFor,
  stateView,
  overviewForSeller,
  checkoutFor,
  initiate,
  applyOutcome,
  handleVerifiedEvent,
  handleWebhook,
  verify,
  expireStaleAttempts,
  recheckClosedAttempts,
  retryDuplicateRefunds,
  getForSeller,
  refundDetailed,
  getSettings,
  updateSettings,
  adminSellerDetail,
  waive,
  extend,
  setFirstDue,
  listSellers,
  listPayments,
  revenue,
  runHousekeeping,
  isPlatformFeeProviderId,
});

export default platformFeeService;
