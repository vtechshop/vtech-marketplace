import crypto from 'node:crypto';
import mongoose from 'mongoose';
import SpacePayment from '../models/SpacePayment.js';
import SpaceBooking from '../models/SpaceBooking.js';
import SpaceAuction from '../models/SpaceAuction.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';
import withTransaction from '../utils/withTransaction.js';
import { assertMinor } from '../utils/money.js';
import {
  AUCTION_STATUS,
  BOOKING_DISPLAY_STATUS,
  BOOKING_PAYMENT_STATUS,
  PAYMENT_METHOD,
  PAYMENT_TXN_STATUS,
} from '../constants/status.js';
import { PROVIDER_OUTCOME } from './payment/provider.contract.js';
import { getProvider } from './payment/providers/index.js';
import spaceBookingService from './spaceBooking.service.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';

/**
 * ==========================================================================
 *  AD PAYMENT SERVICE — a vendor pays for the placement they won. Person 2.
 * ==========================================================================
 *
 * Step 4 of the fixed-placement system, and the first step in it where money
 * moves. It does not accept content and does not serve anything; those come
 * next, and this file exists to make the gate they sit behind real.
 *
 * THE AMOUNT IS NEVER TAKEN FROM A REQUEST
 * ----------------------------------------
 * It is copied from `SpaceBooking.winningAmount`, which was itself copied from
 * the auction's winning bid. No schema in this module accepts an amount, and
 * the webhook re-checks what the gateway reports against the stored figure — so
 * a callback claiming ₹1 for a ₹2,500 placement fails verification rather than
 * settling it. The same defence `payment.service.js` applies to an order total.
 *
 * ONLY A VERIFIED WEBHOOK CAN MARK A PAYMENT PAID
 * -----------------------------------------------
 * There is no route, and no function reachable from one, that sets PAID from a
 * client's say-so. A browser returning from a gateway can poll; it cannot
 * assert. The signature is checked over the RAW bytes before a single field is
 * read for meaning.
 *
 * THREE DOCUMENTS MOVE TOGETHER OR NOT AT ALL
 * -------------------------------------------
 * A successful payment updates the SpacePayment, the SpaceBooking and the
 * SpaceAuction in ONE transaction. Those three answer different questions —
 * "was this attempt settled", "may content be added", "should the unpaid-winner
 * sweep take this slot away" — and a system where they can disagree is one
 * where a vendor pays and then loses the placement to housekeeping.
 *
 * THE PROVIDER IS REUSED, NOT REIMPLEMENTED
 * -----------------------------------------
 * The same six-function contract, registry, signature check and normalised
 * outcomes as the order path. This module adapts its own subject into the shape
 * the contract expects rather than editing any provider — see `providerSubject`.
 */

/* ========================================================================== *
 * Provider adaptation
 * ========================================================================== */

/**
 * What a provider is handed for an ad payment.
 *
 * The contract's `payment` carries the thing being paid for; for an order that
 * is `order`, and for a placement it is the booking. Shaping it here keeps
 * every provider implementation — including third-party ones written later —
 * unchanged and unaware that two different products use them.
 */
function providerSubject(payment) {
  return {
    _id: payment._id,
    order: payment.booking,
    providerPaymentId: payment.providerPaymentId,
    amount: payment.amount,
    currency: payment.currency,
  };
}

/** Deterministic, so a retried request resolves to the same attempt. */
function idempotencyKeyFor(bookingId, attempt) {
  return `adpay:booking:${bookingId}:attempt:${attempt}`;
}

function appendStatus(status, { source = 'SYSTEM', note = null } = {}) {
  return { status, at: new Date(), source, note };
}

/* ========================================================================== *
 * Initiation
 * ========================================================================== */

/**
 * Open a payment attempt for a booking this seller holds.
 *
 * GUARDS, IN THIS ORDER, AND ALL OF THEM SERVER-SIDE:
 *   - the booking is this seller's (404 otherwise — not 403)
 *   - it is not cancelled or ended
 *   - it is not already paid
 *   - its auction still stands behind it
 *
 * A LIVE ATTEMPT IS REUSED rather than duplicated. Two tabs, or an impatient
 * second click, must not open two gateway sessions against one booking — the
 * vendor would be shown two ways to pay the same bill.
 */
export async function initiate(bookingId, sellerId, { method = PAYMENT_METHOD.UPI, actorId, req } = {}) {
  const booking = await spaceBookingService.getForSeller(bookingId, sellerId);

  if (
    [BOOKING_DISPLAY_STATUS.CANCELLED, BOOKING_DISPLAY_STATUS.ENDED].includes(
      booking.displayStatus,
    )
  ) {
    throw ApiError.conflict('This placement is no longer available to pay for.');
  }

  if (booking.paymentStatus === BOOKING_PAYMENT_STATUS.PAID) {
    throw ApiError.conflict('This placement has already been paid for.');
  }
  if (booking.paymentStatus === BOOKING_PAYMENT_STATUS.REFUNDED) {
    throw ApiError.conflict('This placement was refunded and cannot be paid again.');
  }

  // The auction is what gives the booking its standing. If the slot was
  // released — the window lapsed, an administrator cancelled it — there is
  // nothing left to buy.
  const auction = await SpaceAuction.findById(booking.auction).select('status winner');
  if (!auction || auction.status !== AUCTION_STATUS.AWARDED) {
    throw ApiError.conflict('This placement is no longer awarded to you.');
  }
  if (String(auction.winner) !== String(sellerId)) {
    throw ApiError.conflict('This placement is no longer awarded to you.');
  }

  const provider = getProvider();
  if (!provider.supportsMethod(method)) {
    throw ApiError.badRequest(`${method} is not supported by the configured payment provider.`);
  }

  // --- Reuse a live attempt rather than opening a second -------------------
  const existing = await SpacePayment.findOne({
    booking: booking._id,
    status: { $in: SpacePayment.LIVE_STATUSES },
  }).sort({ createdAt: -1 });

  if (existing) {
    return { payment: existing, reused: true };
  }

  // THE AMOUNT. From the booking, and from nowhere else.
  const amount = booking.winningAmount;
  assertMinor(amount, 'placement amount');
  if (amount <= 0) throw ApiError.badRequest('This placement has nothing to pay.');

  const attempt = (await SpacePayment.countDocuments({ booking: booking._id })) + 1;

  const payment = await SpacePayment.create({
    booking: booking._id,
    seller: booking.seller,
    requestedBy: actorId,
    amount,
    currency: 'INR',
    provider: provider.name,
    method,
    status: PAYMENT_TXN_STATUS.INITIATED,
    idempotencyKey: idempotencyKeyFor(booking._id, attempt),
    statusHistory: [appendStatus(PAYMENT_TXN_STATUS.INITIATED, { source: 'VENDOR' })],
  });

  /**
   * The gateway call sits OUTSIDE any transaction, deliberately. It is a
   * network round trip to a third party and holding a database transaction
   * open across it is how a slow provider becomes a database problem.
   */
  let opened;
  try {
    opened = await provider.createPayment({ payment: providerSubject(payment) });
  } catch (error) {
    payment.status = PAYMENT_TXN_STATUS.FAILED;
    payment.failure = { code: 'PROVIDER_ERROR', message: 'The payment provider could not be reached.' };
    payment.statusHistory.push(
      appendStatus(PAYMENT_TXN_STATUS.FAILED, { source: 'SYSTEM', note: 'Provider unreachable' }),
    );
    await payment.save();

    logger.error('Ad payment could not be opened', {
      paymentId: payment._id.toString(),
      message: error.message,
    });

    throw ApiError.serviceUnavailable(
      'The payment provider could not be reached. Please try again.',
    );
  }

  payment.providerPaymentId = opened.providerPaymentId ?? null;
  payment.providerOrderId = opened.providerOrderId ?? null;
  payment.redirectUrl = opened.redirectUrl ?? null;
  payment.expiresAt = opened.expiresAt ?? null;
  payment.status = PAYMENT_TXN_STATUS.PENDING;
  payment.statusHistory.push(appendStatus(PAYMENT_TXN_STATUS.PENDING, { source: 'VENDOR' }));
  await payment.save();

  await recordAudit({
    req,
    actor: actorId,
    seller: booking.seller,
    action: AUDIT_ACTIONS.SPACE_PAYMENT_INITIATED,
    resourceType: 'SpacePayment',
    resourceId: payment._id,
    message: `Payment opened for ${booking.period} at ${amount} paise`,
  }).catch(() => {});

  return { payment, reused: false };
}

/* ========================================================================== *
 * Settlement
 * ========================================================================== */

/**
 * Why a booking cannot take this payment, or null when it can.
 *
 * Read off the booking's own authoritative fields — the ones `initiate` already
 * refuses on. A released booking is CANCELLED (the window lapsed, or the
 * auction was cancelled) and a finished one is ENDED; one that is not PENDING
 * has already been paid or refunded by another attempt.
 */
function bookingRefusal(booking, payment) {
  if (String(booking.seller) !== String(payment.seller)) return 'SELLER_MISMATCH';

  if (
    [BOOKING_DISPLAY_STATUS.CANCELLED, BOOKING_DISPLAY_STATUS.ENDED].includes(booking.displayStatus)
  ) {
    return 'BOOKING_RELEASED';
  }

  if (booking.paymentStatus !== BOOKING_PAYMENT_STATUS.PENDING) return 'BOOKING_NOT_PENDING';

  return null;
}

/**
 * Apply a decided outcome to an attempt.
 *
 * IDEMPOTENT BY CONDITION. The status change is claimed with a filter naming
 * the statuses it is allowed to move from, so a webhook delivered twice — which
 * every gateway does — settles once and reports the second as a duplicate
 * rather than paying the booking twice or throwing.
 *
 * On PAID, the booking and the auction move in the SAME transaction. See the
 * header: those three documents disagreeing is a vendor who paid and then lost
 * the slot to the unpaid-winner sweep.
 */
export async function applyOutcome({ paymentId, outcome, reference = null, failure = null, source = 'WEBHOOK', req } = {}) {
  const payment = await SpacePayment.findById(paymentId);
  if (!payment) return { processed: false, reason: 'PAYMENT_NOT_FOUND' };

  if (!payment.isLive()) {
    // Already settled. A repeated delivery is ordinary, not a fault.
    return { processed: false, reason: 'DUPLICATE', status: payment.status };
  }

  if (outcome === PROVIDER_OUTCOME.PAID) {
    let settled = false;
    let stale = null;

    await withTransaction(
      async (session) => {
        // `withTransaction` may run this more than once. Start from nothing.
        settled = false;
        stale = null;

        const claim = await SpacePayment.updateOne(
          { _id: payment._id, status: { $in: SpacePayment.LIVE_STATUSES } },
          {
            $set: {
              status: PAYMENT_TXN_STATUS.PAID,
              paidAt: new Date(),
              reference,
              failure: null,
            },
            $push: { statusHistory: appendStatus(PAYMENT_TXN_STATUS.PAID, { source }) },
          },
          { session },
        );

        // Somebody else settled it between the read and the write.
        if (claim.modifiedCount === 0) return;

        const booking = await SpaceBooking.findById(payment.booking).session(session);
        if (!booking) throw ApiError.internal('The booking behind this payment has gone');

        /**
         * DOES THIS PAYMENT STILL BUY ANYTHING?
         *
         * `initiate` checked that the placement was this seller's to pay for —
         * but a gateway answers minutes or hours later, and in that time the
         * payment window can lapse, the slot can be re-awarded to the runner-up,
         * or an administrator can cancel the auction. A callback about the OLD
         * award must not settle anything: not the cancelled booking, and above
         * all not the auction, where `winnerSettledAt` would exempt whoever
         * holds the slot NOW from ever having to pay for it.
         *
         * So the same things `initiate` required are required again here, at
         * the moment money is applied, from the records themselves:
         */
        stale = bookingRefusal(booking, payment);

        if (!stale) {
          /**
           * The auction is claimed CONDITIONALLY, and that condition is the
           * guard: still awarded, to this seller, on the very bid this booking
           * was created from, and not already settled. It is also what settles
           * a race with the unpaid-winner sweep, whose own claim is conditional
           * on `winnerSettledAt: null` and the same winning bid — whichever
           * commits first, the other matches nothing.
           *
           * This is also the seam that sweep reads. Setting it here, in this
           * transaction, is what stops a paid winner being expired 48 hours
           * later — the fields cannot disagree because they cannot be written
           * apart.
           */
          const award = await SpaceAuction.updateOne(
            {
              _id: booking.auction,
              status: AUCTION_STATUS.AWARDED,
              winner: payment.seller,
              winningBid: booking.winningBid,
              winnerSettledAt: null,
            },
            { $set: { winnerSettledAt: new Date() } },
            { session },
          );

          if (award.modifiedCount === 0) stale = 'AWARD_NOT_STANDING';
        }

        if (stale) {
          /**
           * The gateway DID take the money, so the attempt records that it was
           * captured — and that it was applied to nothing. Neither the booking
           * nor the auction is touched. Keeping the attempt PAID is what leaves
           * `refund()` able to send it back; that function already leaves a
           * booking alone when the booking was never paid.
           */
          await SpacePayment.updateOne(
            { _id: payment._id },
            {
              $set: {
                failure: {
                  code: 'PLACEMENT_NOT_PAYABLE',
                  message:
                    'This payment arrived after the placement was released. It was not applied to the booking.',
                  at: new Date(),
                },
              },
              $push: {
                statusHistory: appendStatus(PAYMENT_TXN_STATUS.PAID, {
                  source,
                  note: `Captured but NOT applied: ${stale}`,
                }),
              },
            },
            { session },
          );
          return;
        }

        // Through the state machine, so an illegal move is refused rather than
        // written, and the history records it.
        spaceBookingService.moveBooking(booking, 'PAYMENT', BOOKING_PAYMENT_STATUS.PAID, {
          byType: 'SYSTEM',
          note: 'Payment settled by the provider',
        });
        booking.payment = payment._id;
        booking.paidAt = new Date();
        await booking.save({ session });

        settled = true;
      },
      { label: 'adPayment.settle' },
    );

    if (stale) {
      // Loud, because money has been taken for a placement that was not given.
      logger.error('Ad payment captured for a placement that is no longer payable', {
        paymentId: payment._id.toString(),
        bookingId: payment.booking.toString(),
        reason: stale,
      });

      return {
        processed: false,
        reason: 'PLACEMENT_NOT_PAYABLE',
        detail: stale,
        status: PAYMENT_TXN_STATUS.PAID,
      };
    }

    if (!settled) {
      const fresh = await SpacePayment.findById(payment._id).select('status');
      return { processed: false, reason: 'DUPLICATE', status: fresh?.status ?? null };
    }

    await recordAudit({
      req,
      actor: null,
      seller: payment.seller,
      action: AUDIT_ACTIONS.SPACE_PAYMENT_SETTLED,
      resourceType: 'SpacePayment',
      resourceId: payment._id,
      message: `Payment of ${payment.amount} paise settled`,
    }).catch(() => {});

    /**
     * Only here: past the stale return and the duplicate return above, so this
     * line is reached exactly when THIS call marked the booking paid. A payment
     * captured for a released placement, a failed one and a replayed webhook
     * all leave before it. The bus swallows handler failures, so a notification
     * that cannot be built never turns a settled payment into a failed one.
     */
    await emit(DOMAIN_EVENTS.SPACE_PAYMENT_RECEIVED, { paymentId: payment._id });

    return { processed: true, status: PAYMENT_TXN_STATUS.PAID };
  }

  /* --- Not paid. Failed or cancelled. ------------------------------------ */

  const next =
    outcome === PROVIDER_OUTCOME.CANCELLED ? PAYMENT_TXN_STATUS.CANCELLED : PAYMENT_TXN_STATUS.FAILED;

  const claim = await SpacePayment.updateOne(
    { _id: payment._id, status: { $in: SpacePayment.LIVE_STATUSES } },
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

  if (claim.modifiedCount === 0) {
    return { processed: false, reason: 'DUPLICATE' };
  }

  /**
   * THE BOOKING STAYS PENDING, NOT FAILED.
   *
   * A failed attempt is not a failed booking: the vendor may try again until
   * the payment window closes, and marking the booking FAILED would make the
   * retry look like a second chance at something already lost. The attempt
   * carries the failure; the booking carries the obligation.
   */

  /**
   * FAILED is announced. CANCELLED is not.
   *
   * A vendor who abandoned their own checkout does not need to be told what
   * they just did, and saying so is the spam the notification catalogue warns
   * against. A failure they did not choose is different: the deadline is still
   * running and they have to act.
   */
  if (next === PAYMENT_TXN_STATUS.FAILED) {
    await emit(DOMAIN_EVENTS.SPACE_PAYMENT_FAILED, { paymentId: payment._id });
  }

  return { processed: true, status: next };
}

/* ========================================================================== *
 * Webhook
 * ========================================================================== */

/**
 * Handle a gateway callback.
 *
 * THE SIGNATURE IS CHECKED FIRST, over the RAW bytes, before a single field is
 * read for meaning. A forged or unsigned callback is a 401 with no detail about
 * which half was wrong.
 *
 * THE AMOUNT IS RE-CHECKED. A verified signature proves the gateway sent the
 * message; it does not prove the message is about the sum this booking owes. A
 * mismatch fails the attempt rather than settling it, and says so loudly — it
 * is either a configuration error or an attack, and neither should quietly
 * mark a placement paid.
 */
export async function handleWebhook({ providerName, rawBody, headers, body } = {}) {
  const provider = getProvider(providerName);

  if (!provider.verifyWebhookSignature({ rawBody, headers })) {
    throw ApiError.unauthorized('Invalid webhook signature');
  }

  const event = provider.parseWebhookEvent({ body, headers });

  if (!event?.providerPaymentId) {
    return { processed: false, reason: 'UNPARSEABLE_EVENT' };
  }

  const payment = await SpacePayment.findOne({ providerPaymentId: event.providerPaymentId });

  // Not ours. Very likely an ORDER payment arriving on the wrong path, and in
  // any case "we have dealt with this, stop retrying" rather than an error.
  if (!payment) return { processed: false, reason: 'UNKNOWN_PAYMENT' };

  if (event.amount !== null && event.amount !== undefined && event.amount !== payment.amount) {
    logger.error('Ad payment webhook amount mismatch', {
      paymentId: payment._id.toString(),
      expected: payment.amount,
      reported: event.amount,
    });

    return applyOutcome({
      paymentId: payment._id,
      outcome: PROVIDER_OUTCOME.FAILED,
      failure: {
        code: 'AMOUNT_MISMATCH',
        message: 'The amount reported by the provider did not match this placement.',
      },
      source: 'WEBHOOK',
    });
  }

  if (!event.status) return { processed: false, reason: 'UNKNOWN_STATUS' };

  return applyOutcome({
    paymentId: payment._id,
    outcome: event.status,
    reference: event.reference ?? null,
    failure: event.failure ?? null,
    source: 'WEBHOOK',
  });
}

/* ========================================================================== *
 * Reads
 * ========================================================================== */

export async function getForSeller(paymentId, sellerId) {
  if (!mongoose.isValidObjectId(paymentId)) throw ApiError.notFound('Payment not found');

  const payment = await SpacePayment.findOne({ _id: paymentId, seller: sellerId });
  if (!payment) throw ApiError.notFound('Payment not found');

  return payment;
}

export async function listForBooking(bookingId, sellerId) {
  // Scoped through the booking, so a foreign booking id yields 404 rather than
  // an empty list that implies it exists.
  await spaceBookingService.getForSeller(bookingId, sellerId);

  return SpacePayment.find({ booking: bookingId, seller: sellerId }).sort({ createdAt: -1 });
}

/* ========================================================================== *
 * Refund — the foundation, not the policy
 * ========================================================================== */

/**
 * Send money back for a settled placement.
 *
 * THE FOUNDATION ONLY. It reverses one payment through the provider and records
 * the result; it does not decide WHEN a refund is owed. Whether a rejected
 * creative earns its money back, and whether a cancelled month is refunded pro
 * rata, are commercial policies that belong to the step that can actually
 * observe those events.
 *
 * Full refunds only for now: a partial refund of a fixed monthly placement has
 * no obvious meaning until pro-rata cancellation exists, and guessing at one
 * would bake a policy into plumbing.
 */
/**
 * How long a refund claim blocks another before it is treated as abandoned.
 *
 * A claim is released when the gateway refuses. This covers the case where the
 * process died between claiming and hearing back: the gateway call carries a
 * fixed idempotency key, so asking again after this is the same refund, not a
 * second one.
 */
export const REFUND_CLAIM_STALE_MS = 10 * 60 * 1000;

/**
 * The refund, with what happened.
 *
 * ORDER OF OPERATIONS:
 *
 *   1. CLAIM the payment — one conditional write: still PAID, no refund in
 *      flight. Two requests cannot both pass it, so the gateway is asked once.
 *   2. ask the gateway, with a key derived from the payment
 *   3. record the result, in one transaction with the booking and the auction
 *
 * The gateway call cannot be part of a database transaction, and this does not
 * pretend it is. If step 2 fails or the gateway says no, the claim is released
 * and the payment is exactly as it was — still PAID, still refundable — and the
 * failure is raised, logged and audited. Nothing is reported as refunded that
 * the gateway did not accept.
 *
 * Nothing here is taken from the caller but the payment id and a reason. The
 * amount, the provider and the gateway's own id are the payment row's.
 *
 * @returns {{ payment, refunded: boolean }} `refunded: false` means it had
 *   already been refunded and nothing was asked of the gateway.
 */
async function refundDetailed(paymentId, { reason, actorId, req } = {}) {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - REFUND_CLAIM_STALE_MS);

  const payment = await SpacePayment.findOneAndUpdate(
    {
      _id: paymentId,
      status: PAYMENT_TXN_STATUS.PAID,
      $or: [{ refundRequestedAt: null }, { refundRequestedAt: { $lt: staleBefore } }],
    },
    { $set: { refundRequestedAt: now } },
    { returnDocument: 'after' },
  );

  if (!payment) {
    const seen = await SpacePayment.findById(paymentId);
    if (!seen) throw ApiError.notFound('Payment not found');

    // Already done: the same answer again, and the gateway is not asked twice.
    if (seen.status === PAYMENT_TXN_STATUS.REFUNDED) return { payment: seen, refunded: false };

    if (seen.status !== PAYMENT_TXN_STATUS.PAID) {
      throw ApiError.conflict(`A payment that is ${seen.status} cannot be refunded.`);
    }
    throw ApiError.conflict('A refund for this payment is already in progress.');
  }

  /** Give the claim back: the payment is PAID and refundable again. */
  const release = () =>
    SpacePayment.updateOne(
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
      idempotencyKey: `adrefund:${payment._id}`,
    });

    // A gateway that answers "failed" has not refunded anything.
    if (result?.status === 'FAILED') {
      throw new Error('The payment provider refused the refund.');
    }
  } catch (error) {
    await release();

    /**
     * Loud, and on the record. Money the platform is holding for a placement
     * the seller does not have is exactly what an operator needs to see — and
     * a refund that quietly did not happen is how it stays held.
     */
    logger.error('Sponsored placement refund failed', {
      paymentId: payment._id.toString(),
      bookingId: payment.booking.toString(),
      provider: payment.provider,
      message: error?.message ?? String(error),
    });

    await recordAudit({
      req,
      actor: actorId,
      seller: payment.seller,
      action: AUDIT_ACTIONS.SPACE_PAYMENT_REFUND_FAILED,
      resourceType: 'SpacePayment',
      resourceId: payment._id,
      message: `Refund of ${payment.amount} paise was NOT issued: the payment provider refused or could not be reached`,
    }).catch(() => {});

    throw ApiError.serviceUnavailable(
      'The refund was not issued: the payment provider refused it or could not be reached. The payment is unchanged.',
    );
  }

  let recorded = false;

  await withTransaction(
    async (session) => {
      recorded = false;

      const claim = await SpacePayment.updateOne(
        { _id: payment._id, status: PAYMENT_TXN_STATUS.PAID, refundRequestedAt: now },
        {
          $set: {
            status: PAYMENT_TXN_STATUS.REFUNDED,
            refundedAmount: payment.amount,
            providerRefundId: result.providerRefundId ?? null,
            refundedAt: new Date(),
            refundReason: reason ?? null,
          },
          $push: {
            statusHistory: appendStatus(PAYMENT_TXN_STATUS.REFUNDED, { source: 'ADMIN' }),
          },
        },
        { session },
      );

      if (claim.modifiedCount === 0) return;
      recorded = true;

      /**
       * The booking is un-paid only if THIS payment is the one that paid it.
       *
       * A payment that was captured but never applied — it arrived after the
       * slot was released — paid for nothing, and refunding it must not touch a
       * booking somebody else's money, or a later attempt, settled.
       */
      const booking = await SpaceBooking.findById(payment.booking).session(session);
      if (
        booking &&
        booking.paymentStatus === BOOKING_PAYMENT_STATUS.PAID &&
        String(booking.payment) === String(payment._id)
      ) {
        spaceBookingService.moveBooking(booking, 'PAYMENT', BOOKING_PAYMENT_STATUS.REFUNDED, {
          by: actorId,
          byType: 'ADMIN',
          note: reason ?? 'Refunded',
        });
        await booking.save({ session });

        /**
         * The slot is no longer settled, so the auction's seam is cleared too.
         * Leaving it set would mean a refunded placement that housekeeping
         * still believes is paid for.
         *
         * AND IT IS MARKED REFUNDED, in the same write. Clearing the seam alone
         * left the auction looking exactly like an award nobody had paid for,
         * and the unpaid-winner sweep then treated it as one: it retired the
         * bid as "expired unpaid", told the seller they had not paid, and
         * re-awarded the slot. What becomes of a refunded placement is a
         * decision for a person; until one is made, nothing automatic happens
         * to it. See `SpaceAuction.winnerRefundedAt`.
         */
        await SpaceAuction.updateOne(
          { _id: booking.auction },
          { $set: { winnerSettledAt: null, winnerRefundedAt: new Date() } },
          { session },
        );
      }
    },
    { label: 'adPayment.refund' },
  );

  if (recorded) {
    await recordAudit({
      req,
      actor: actorId,
      seller: payment.seller,
      action: AUDIT_ACTIONS.SPACE_PAYMENT_REFUNDED,
      resourceType: 'SpacePayment',
      resourceId: payment._id,
      message: `Payment of ${payment.amount} paise refunded`,
    }).catch(() => {});
  }

  return { payment: await SpacePayment.findById(payment._id), refunded: recorded };
}

export async function refund(paymentId, options = {}) {
  return (await refundDetailed(paymentId, options)).payment;
}

/* ========================================================================== *
 * Administration
 * ========================================================================== */

/**
 * Sponsored placement payments, for an operator.
 *
 * `notApplied` finds the ones that matter most: captured by the gateway for a
 * placement that had already been released, and so applied to nothing. They are
 * money the platform is holding and owes back.
 */
export async function listForAdmin({ page = 1, limit = 20, status, notApplied, bookingId, sellerId } = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (notApplied) filter['failure.code'] = 'PLACEMENT_NOT_PAYABLE';
  if (bookingId && mongoose.isValidObjectId(bookingId)) filter.booking = bookingId;
  if (sellerId && mongoose.isValidObjectId(sellerId)) filter.seller = sellerId;

  const [items, total] = await Promise.all([
    SpacePayment.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    SpacePayment.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

export const adPaymentService = Object.freeze({
  initiate,
  applyOutcome,
  handleWebhook,
  getForSeller,
  listForBooking,
  refund,
  refundDetailed,
  listForAdmin,
});

export default adPaymentService;
