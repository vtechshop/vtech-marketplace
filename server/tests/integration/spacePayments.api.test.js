import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import {
  AUCTION_STATUS,
  BOOKING_PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
  SPACE_PLACEMENT,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import SponsoredSpace from '../../src/models/SponsoredSpace.js';
import SpaceAuction from '../../src/models/SpaceAuction.js';
import SpaceBooking from '../../src/models/SpaceBooking.js';
import SpacePayment from '../../src/models/SpacePayment.js';
import spaceAuctionService from '../../src/services/spaceAuction.service.js';
import adPaymentService from '../../src/services/adPayment.service.js';
import { signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';

/**
 * STEP 4 — paying for a won placement.
 *
 * The questions, ordered by what they cost when the answer is wrong:
 *
 *   1. Can a vendor choose what they pay?              (no — it is the bid)
 *   2. Can anything but a signed webhook mark it paid? (no)
 *   3. Can a replayed callback pay twice?              (no)
 *   4. Can a paid winner still be expired by the sweep? (no)
 *   5. Can a vendor pay for somebody else's placement? (no — 404)
 *
 * Assertions read the DATABASE after the fact. A handler that answers 200 while
 * writing something else is exactly the failure being tested for.
 */

const VENDOR = '/api/v1/vendor/ad-bookings';
const WEBHOOK = '/api/v1/ad-space/payments/webhook/mock';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const PRICE = toMinor('2500.00');

async function adminToken() {
  const admin = await registerAndLogin();
  await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: admin.email, password: admin.password });
  return login.body.data.accessToken;
}

async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

const uniqueKey = (prefix) =>
  `${prefix}_${Date.now()}_${Math.floor(Math.random() * 100_000)}`.toUpperCase();

async function ensureIndexes() {
  await Promise.all([
    SponsoredSpace.init(),
    SpaceAuction.init(),
    SpaceBooking.init(),
    SpacePayment.init(),
  ]);
}

/** A won, unpaid booking — the state Step 4 begins from. */
async function paidableBooking({ amount = PRICE } = {}) {
  await ensureIndexes();

  const space = await SponsoredSpace.create({
    key: uniqueKey('HOME_HERO'),
    name: 'Home hero banner',
    placement: SPACE_PLACEMENT.HOME,
    slotCount: 1,
    reservePrice: 0,
    isActive: true,
    createdBy: new mongoose.Types.ObjectId(),
  });

  const now = new Date();
  const auction = await SpaceAuction.create({
    space: space._id,
    period: '2099-07',
    periodStart: new Date(now.getTime() + 30 * DAY),
    periodEnd: new Date(now.getTime() + 60 * DAY),
    bidsOpenAt: new Date(now.getTime() - HOUR),
    bidsCloseAt: new Date(now.getTime() + HOUR),
    status: AUCTION_STATUS.OPEN,
    reservePrice: 0,
  });

  const winner = await approvedSellerAccount();
  await authed(winner.token)
    .post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`)
    .send({ amount });

  await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
  await spaceAuctionService.awardClosed({});

  const booking = await SpaceBooking.findOne({ auction: auction._id });

  return { space, auction, winner, booking };
}

/** A signed callback, exactly as the mock gateway would send one. */
function webhookCall({ providerPaymentId, status, amount, reference = 'mock-ref' }) {
  const body = {
    id: `evt_${Math.random().toString(16).slice(2)}`,
    type: 'payment.update',
    paymentId: providerPaymentId,
    status,
    amount,
    currency: 'INR',
    reference,
  };
  const raw = JSON.stringify(body);

  return api().post(WEBHOOK).set('x-mock-signature', signWebhookBody(raw)).type('json').send(raw);
}

/** Start an attempt and return the created SpacePayment document. */
async function startPayment(winner, booking) {
  const res = await authed(winner.token).post(`${VENDOR}/${booking._id}/payments`).send({});
  if (res.status !== 201) {
    throw new Error(`payment fixture failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { res, payment: await SpacePayment.findById(res.body.data.payment.id) };
}

/* ========================================================================== *
 * Starting a payment
 * ========================================================================== */

describe('the amount is the winning bid, and the vendor cannot choose it', () => {
  it('opens an attempt for exactly the booking’s winning amount', async () => {
    const { winner, booking } = await paidableBooking();

    const { res, payment } = await startPayment(winner, booking);

    expect(res.status).toBe(201);
    expect(res.body.data.payment.amount).toBe(PRICE);
    expect(payment.amount).toBe(PRICE);
    expect(payment.amount).toBe(booking.winningAmount);
    expect(payment.seller.toString()).toBe(winner.seller._id.toString());
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PENDING);
    expect(payment.providerPaymentId).toBeTruthy();

    // Nothing is settled merely by asking to pay.
    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(
      BOOKING_PAYMENT_STATUS.PENDING,
    );
  });

  it('IGNORES an amount the client tries to send', async () => {
    const { winner, booking } = await paidableBooking();

    const res = await authed(winner.token)
      .post(`${VENDOR}/${booking._id}/payments`)
      .send({ amount: 1, winningAmount: 1, status: 'PAID' });

    expect(res.status).toBe(201);
    // The schema declares only `method`; everything else is stripped.
    expect(res.body.data.payment.amount).toBe(PRICE);

    const payment = await SpacePayment.findById(res.body.data.payment.id);
    expect(payment.amount).toBe(PRICE);
    expect(payment.status).not.toBe(PAYMENT_TXN_STATUS.PAID);
  });

  it('a DOUBLE click reuses the open attempt rather than opening a second', async () => {
    const { winner, booking } = await paidableBooking();

    const first = await authed(winner.token).post(`${VENDOR}/${booking._id}/payments`).send({});
    const second = await authed(winner.token).post(`${VENDOR}/${booking._id}/payments`).send({});

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.data.reused).toBe(true);
    expect(second.body.data.payment.id).toBe(first.body.data.payment.id);

    expect(await SpacePayment.countDocuments({ booking: booking._id })).toBe(1);
  });

  it('refuses to pay for a booking that is not yours — 404, not 403', async () => {
    const { booking } = await paidableBooking();
    const stranger = await approvedSellerAccount();

    const res = await authed(stranger.token).post(`${VENDOR}/${booking._id}/payments`).send({});

    expect(res.status).toBe(404);
    expect(await SpacePayment.countDocuments({ booking: booking._id })).toBe(0);
  });

  it('refuses a customer, and the public', async () => {
    const { booking } = await paidableBooking();
    const customer = await registerAndLogin();

    expect(
      (await authed(customer.token).post(`${VENDOR}/${booking._id}/payments`).send({})).status,
    ).toBe(403);
    expect((await api().post(`${VENDOR}/${booking._id}/payments`).send({})).status).toBe(401);
  });

  it('refuses once the slot has been released', async () => {
    const { auction, winner, booking } = await paidableBooking();
    const token = await adminToken();

    await authed(token)
      .post(`/api/v1/admin/ad-auctions/${auction._id}/cancel`)
      .send({ reason: 'Withdrawn' });

    const res = await authed(winner.token).post(`${VENDOR}/${booking._id}/payments`).send({});
    expect(res.status).toBe(409);
  });
});

/* ========================================================================== *
 * Settlement
 * ========================================================================== */

describe('only a verified webhook settles a payment', () => {
  it('REFUSES an unsigned callback, and settles nothing', async () => {
    const { winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    const res = await api()
      .post(WEBHOOK)
      .send({ paymentId: payment.providerPaymentId, status: 'PAID', amount: PRICE });

    expect(res.status).toBe(401);
    expect((await SpacePayment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(
      BOOKING_PAYMENT_STATUS.PENDING,
    );
  });

  it('REFUSES a forged signature', async () => {
    const { winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    const body = JSON.stringify({ paymentId: payment.providerPaymentId, status: 'PAID' });
    const res = await api()
      .post(WEBHOOK)
      .set('x-mock-signature', 'f'.repeat(64))
      .type('json')
      .send(body);

    expect(res.status).toBe(401);
    expect((await SpacePayment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('settles the payment, the booking and the auction together', async () => {
    const { auction, winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    const res = await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.processed).toBe(true);

    const settled = await SpacePayment.findById(payment._id);
    expect(settled.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(settled.paidAt).not.toBeNull();
    expect(settled.reference).toBe('mock-ref');

    const paidBooking = await SpaceBooking.findById(booking._id);
    expect(paidBooking.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PAID);
    expect(paidBooking.payment.toString()).toBe(payment._id.toString());
    expect(paidBooking.paidAt).not.toBeNull();

    // The seam the unpaid-winner sweep reads.
    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.winnerSettledAt, 'the auction must know it was paid').not.toBeNull();
  });

  it('a DUPLICATE webhook settles once', async () => {
    const { winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    const first = await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
    });
    const second = await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
    });

    expect(first.body.data.processed).toBe(true);
    // 200, not an error — a gateway that gets a 500 retries for days.
    expect(second.status).toBe(200);
    expect(second.body.data.processed).toBe(false);
    expect(second.body.data.reason).toBe('DUPLICATE');

    const settled = await SpacePayment.findById(payment._id);
    expect(settled.statusHistory.filter((e) => e.status === PAYMENT_TXN_STATUS.PAID)).toHaveLength(1);
  });

  it('REJECTS an amount that does not match, and fails the attempt', async () => {
    const { winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    // A gateway (or a tampered callback) reporting ₹1 for a ₹2,500 placement.
    const res = await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: 100,
    });

    expect(res.status).toBe(200);

    const attempted = await SpacePayment.findById(payment._id);
    expect(attempted.status, 'a mismatch must never settle').toBe(PAYMENT_TXN_STATUS.FAILED);
    expect(attempted.failure.code).toBe('AMOUNT_MISMATCH');

    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(
      BOOKING_PAYMENT_STATUS.PENDING,
    );
  });

  it('acknowledges a callback for a payment it does not know', async () => {
    const res = await webhookCall({
      providerPaymentId: 'mock_pay_does_not_exist',
      status: 'PAID',
      amount: PRICE,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.processed).toBe(false);
    expect(res.body.data.reason).toBe('UNKNOWN_PAYMENT');
  });
});

/* ========================================================================== *
 * Failure and retry
 * ========================================================================== */

describe('a failed payment can be retried', () => {
  it('fails the attempt but leaves the booking payable', async () => {
    const { winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'FAILED',
      amount: PRICE,
    });

    expect((await SpacePayment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.FAILED);

    // The attempt failed; the obligation did not. A booking marked FAILED would
    // make the retry look like a second chance at something already lost.
    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(
      BOOKING_PAYMENT_STATUS.PENDING,
    );
  });

  it('opens a NEW attempt after a failure, and that one can settle', async () => {
    const { auction, winner, booking } = await paidableBooking();
    const first = await startPayment(winner, booking);

    await webhookCall({
      providerPaymentId: first.payment.providerPaymentId,
      status: 'FAILED',
      amount: PRICE,
    });

    const retry = await startPayment(winner, booking);
    expect(retry.res.body.data.reused).toBe(false);
    expect(retry.payment._id.toString()).not.toBe(first.payment._id.toString());
    expect(retry.payment.amount, 'the price does not drift on a retry').toBe(PRICE);

    await webhookCall({
      providerPaymentId: retry.payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
    });

    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(
      BOOKING_PAYMENT_STATUS.PAID,
    );
    expect((await SpaceAuction.findById(auction._id)).winnerSettledAt).not.toBeNull();
    expect(await SpacePayment.countDocuments({ booking: booking._id })).toBe(2);
  });

  it('refuses a second payment once one has settled', async () => {
    const { winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
    });

    const again = await authed(winner.token).post(`${VENDOR}/${booking._id}/payments`).send({});
    expect(again.status).toBe(409);
    expect(await SpacePayment.countDocuments({ booking: booking._id })).toBe(1);
  });
});

/* ========================================================================== *
 * The unpaid-winner sweep
 * ========================================================================== */

describe('housekeeping must not take a slot that was paid for', () => {
  it('leaves a PAID booking alone after the 48-hour window', async () => {
    const { auction, winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
    });

    const result = await spaceAuctionService.expireUnpaidAwards({
      now: new Date(Date.now() + 49 * HOUR),
    });

    expect(result.expired, 'a paid winner is not an unpaid winner').toBe(0);

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.status).toBe(AUCTION_STATUS.AWARDED);
    expect(fresh.winner.toString()).toBe(winner.seller._id.toString());
    expect((await SpaceBooking.findById(booking._id)).displayStatus).toBe('SCHEDULED');
  });

  it('still takes it when the winner never paid', async () => {
    const { auction, booking } = await paidableBooking();

    const result = await spaceAuctionService.expireUnpaidAwards({
      now: new Date(Date.now() + 49 * HOUR),
    });

    expect(result.expired).toBe(1);
    expect((await SpaceAuction.findById(auction._id)).status).toBe(AUCTION_STATUS.UNSOLD);
    expect((await SpaceBooking.findById(booking._id)).displayStatus).toBe('CANCELLED');
  });

  it('an attempt left open does not count as payment', async () => {
    const { auction, winner, booking } = await paidableBooking();
    await startPayment(winner, booking);

    const result = await spaceAuctionService.expireUnpaidAwards({
      now: new Date(Date.now() + 49 * HOUR),
    });

    // Opening a gateway session is not paying for anything.
    expect(result.expired).toBe(1);
    expect((await SpaceAuction.findById(auction._id)).winnerSettledAt).toBeNull();
    expect((await SpaceBooking.findById(booking._id)).displayStatus).toBe('CANCELLED');
  });
});

/* ========================================================================== *
 * Reading, and the refund foundation
 * ========================================================================== */

describe('a vendor reads their own attempts', () => {
  it('lists the attempts on their booking and polls one', async () => {
    const { winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    const list = await authed(winner.token).get(`${VENDOR}/${booking._id}/payments`);
    expect(list.status).toBe(200);
    expect(list.body.data.payments).toHaveLength(1);

    const one = await authed(winner.token).get(`${VENDOR}/payments/${payment._id}`);
    expect(one.status).toBe(200);
    expect(one.body.data.payment.amount).toBe(PRICE);
    // Nothing about the gateway's internals leaks to the payer.
    expect(one.body.data.payment).not.toHaveProperty('providerPaymentId');
    expect(one.body.data.payment).not.toHaveProperty('idempotencyKey');
  });

  it('cannot read another vendor’s attempt', async () => {
    const { winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);
    const stranger = await approvedSellerAccount();

    expect((await authed(stranger.token).get(`${VENDOR}/payments/${payment._id}`)).status).toBe(404);
    expect(
      (await authed(stranger.token).get(`${VENDOR}/${booking._id}/payments`)).status,
    ).toBe(404);
  });

  it('refunds a settled payment and clears the settled seam', async () => {
    const { auction, winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
    });

    const refunded = await adPaymentService.refund(payment._id, { reason: 'Placement withdrawn' });

    expect(refunded.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(refunded.refundedAmount).toBe(PRICE);
    expect(refunded.providerRefundId).toBeTruthy();

    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(
      BOOKING_PAYMENT_STATUS.REFUNDED,
    );
    // No longer settled, so housekeeping must not believe it is.
    expect((await SpaceAuction.findById(auction._id)).winnerSettledAt).toBeNull();
  });

  it('refuses to refund an attempt that never settled', async () => {
    const { winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    await expect(adPaymentService.refund(payment._id, {})).rejects.toThrow(/cannot be refunded/i);
  });
});

/* ========================================================================== *
 * What STEP 4 still does NOT allow
 * ========================================================================== */

describe('STEP 4 STOPS BEFORE CONTENT', () => {
  it('a PAID booking still has no content route', async () => {
    const { winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
    });

    expect(
      (await authed(winner.token).post(`${VENDOR}/${booking._id}/content`).send({})).status,
    ).toBe(404);

    const paid = await SpaceBooking.findById(booking._id);
    expect(paid.content).toBeNull();
    expect(paid.approvedContent).toBeNull();
    expect(paid.approvalStatus).toBe('DRAFT');
  });

  it('but the gate has opened — the booking now says content may be added', async () => {
    const { winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    const before = await authed(winner.token).get(`${VENDOR}/${booking._id}`);
    expect(before.body.data.booking.canAssignContent).toBe(false);

    await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
    });

    const after = await authed(winner.token).get(`${VENDOR}/${booking._id}`);
    expect(after.body.data.booking.canAssignContent).toBe(true);
    expect(after.body.data.booking.contentBlockedReason).toBeNull();
  });
});

/* ========================================================================== *
 * A payment that arrives after the award it was for no longer stands
 *
 * A gateway answers minutes or hours after the vendor started paying. In that
 * time the payment window can lapse, the slot can pass to the runner-up, or an
 * administrator can cancel the auction. The callback is still genuine — signed,
 * for the right amount — and it must settle NOTHING: not the cancelled booking,
 * and not the auction, where `winnerSettledAt` would exempt whoever holds the
 * slot now from the unpaid-winner sweep.
 * ========================================================================== */

const RUNNER_UP_PRICE = toMinor('2000.00');

/** Two bidders on one auction: the higher bid wins, the lower is the runner-up. */
async function contestedBooking() {
  await ensureIndexes();

  const space = await SponsoredSpace.create({
    key: uniqueKey('HOME_HERO'),
    name: 'Home hero banner',
    placement: SPACE_PLACEMENT.HOME,
    slotCount: 1,
    reservePrice: 0,
    isActive: true,
    createdBy: new mongoose.Types.ObjectId(),
  });

  const now = new Date();
  const auction = await SpaceAuction.create({
    space: space._id,
    period: '2099-08',
    periodStart: new Date(now.getTime() + 30 * DAY),
    periodEnd: new Date(now.getTime() + 60 * DAY),
    bidsOpenAt: new Date(now.getTime() - HOUR),
    bidsCloseAt: new Date(now.getTime() + HOUR),
    status: AUCTION_STATUS.OPEN,
    reservePrice: 0,
  });

  const runnerUp = await approvedSellerAccount();
  const winner = await approvedSellerAccount();

  const low = await authed(runnerUp.token)
    .post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`)
    .send({ amount: RUNNER_UP_PRICE });
  const high = await authed(winner.token)
    .post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`)
    .send({ amount: PRICE });
  if (low.status !== 201 || high.status !== 201) {
    throw new Error(`bid fixture failed: ${low.status} ${high.status} ${JSON.stringify(high.body)}`);
  }

  await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
  await spaceAuctionService.awardClosed({});

  const booking = await SpaceBooking.findOne({ auction: auction._id });
  if (booking.seller.toString() !== winner.seller._id.toString()) {
    throw new Error('fixture: the higher bidder did not win');
  }

  return { space, auction, winner, runnerUp, booking };
}

/** The winner's window lapses; the sweep releases the slot and re-awards if it can. */
const lapseTheWindow = () =>
  spaceAuctionService.expireUnpaidAwards({ now: new Date(Date.now() + 49 * HOUR) });

/** Everything a stale payment must leave exactly as it found it. */
async function snapshot({ auction, bookingIds }) {
  const fresh = await SpaceAuction.findById(auction._id).lean();
  const bookings = await SpaceBooking.find({ _id: { $in: bookingIds } }).sort({ createdAt: 1 }).lean();
  return {
    auction: {
      status: fresh.status,
      winner: fresh.winner?.toString() ?? null,
      winningBid: fresh.winningBid?.toString() ?? null,
      winningAmount: fresh.winningAmount ?? null,
      winnerSettledAt: fresh.winnerSettledAt,
      paymentDeadlineAt: fresh.paymentDeadlineAt,
    },
    bookings: bookings.map((booking) => ({
      id: booking._id.toString(),
      seller: booking.seller.toString(),
      paymentStatus: booking.paymentStatus,
      displayStatus: booking.displayStatus,
      payment: booking.payment?.toString() ?? null,
      paidAt: booking.paidAt,
      history: booking.statusHistory.length,
    })),
  };
}

describe('a payment for an award that no longer stands settles nothing', () => {
  it('A — the current winner still pays, and all three records settle together', async () => {
    const { auction, winner, booking } = await contestedBooking();
    const { payment } = await startPayment(winner, booking);

    const res = await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.processed).toBe(true);

    const settled = await SpacePayment.findById(payment._id);
    expect(settled.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(settled.failure).toBeNull();

    const paid = await SpaceBooking.findById(booking._id);
    expect(paid.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PAID);
    expect(paid.payment.toString()).toBe(payment._id.toString());

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.status).toBe(AUCTION_STATUS.AWARDED);
    expect(fresh.winner.toString()).toBe(winner.seller._id.toString());
    expect(fresh.winnerSettledAt).not.toBeNull();
  });

  it('B — a payment arriving after the window lapsed is rejected; the booking stays cancelled and the auction unsettled', async () => {
    const { auction, winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);

    const swept = await lapseTheWindow();
    expect(swept.expired).toBe(1);
    const before = await snapshot({ auction, bookingIds: [booking._id] });
    expect(before.auction.status).toBe(AUCTION_STATUS.UNSOLD);
    expect(before.bookings[0].displayStatus).toBe('CANCELLED');

    const res = await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
    });

    // Acknowledged — a non-2xx would make the gateway retry for days — and refused.
    expect(res.status).toBe(200);
    expect(res.body.data.processed).toBe(false);
    expect(res.body.data.reason).toBe('PLACEMENT_NOT_PAYABLE');
    expect(res.body.data.detail).toBe('BOOKING_RELEASED');

    // Booking and auction are exactly as the sweep left them.
    expect(await snapshot({ auction, bookingIds: [booking._id] })).toEqual(before);
    const after = await SpaceBooking.findById(booking._id);
    expect(after.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
    expect(after.displayStatus).toBe('CANCELLED');
    expect(after.paidAt).toBeNull();
    expect((await SpaceAuction.findById(auction._id)).winnerSettledAt).toBeNull();

    // The attempt records that the gateway took the money and it bought nothing,
    // which is what keeps it refundable.
    const attempt = await SpacePayment.findById(payment._id);
    expect(attempt.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(attempt.failure.code).toBe('PLACEMENT_NOT_PAYABLE');
    expect(attempt.statusHistory.at(-1).note).toMatch(/NOT applied: BOOKING_RELEASED/);
  });

  it('C — the original winner paying after the slot was re-awarded is rejected, and the runner-up is not marked as paid', async () => {
    const { auction, winner, runnerUp, booking } = await contestedBooking();
    const { payment } = await startPayment(winner, booking);

    const swept = await lapseTheWindow();
    expect(swept).toMatchObject({ expired: 1, reAwarded: 1 });

    const reAwarded = await SpaceAuction.findById(auction._id);
    expect(reAwarded.status).toBe(AUCTION_STATUS.AWARDED);
    expect(reAwarded.winner.toString()).toBe(runnerUp.seller._id.toString());
    const newBooking = await SpaceBooking.findOne({ auction: auction._id, seller: runnerUp.seller._id });
    expect(newBooking).not.toBeNull();

    const before = await snapshot({ auction, bookingIds: [booking._id, newBooking._id] });

    const res = await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.processed).toBe(false);
    expect(res.body.data.reason).toBe('PLACEMENT_NOT_PAYABLE');

    expect(await snapshot({ auction, bookingIds: [booking._id, newBooking._id] })).toEqual(before);

    const fresh = await SpaceAuction.findById(auction._id);
    // THE harm this guards against: the runner-up owes, and must still owe.
    expect(fresh.winnerSettledAt, 'a stale payment must not settle the new winner’s auction').toBeNull();
    expect(fresh.winner.toString()).toBe(runnerUp.seller._id.toString());
    expect(fresh.winningAmount).toBe(RUNNER_UP_PRICE);

    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
    expect((await SpaceBooking.findById(booking._id)).displayStatus).toBe('CANCELLED');
    expect((await SpaceBooking.findById(newBooking._id)).paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
  });

  it('D — the runner-up, now the winner, can still pay — even after the stale payment was refused', async () => {
    const { auction, winner, runnerUp, booking } = await contestedBooking();
    const { payment: stalePayment } = await startPayment(winner, booking);
    await lapseTheWindow();

    await webhookCall({ providerPaymentId: stalePayment.providerPaymentId, status: 'PAID', amount: PRICE });

    const newBooking = await SpaceBooking.findOne({ auction: auction._id, seller: runnerUp.seller._id });
    const { payment } = await startPayment(runnerUp, newBooking);
    expect(payment.amount).toBe(RUNNER_UP_PRICE);

    const res = await webhookCall({
      providerPaymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: RUNNER_UP_PRICE,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.processed).toBe(true);

    const paid = await SpaceBooking.findById(newBooking._id);
    expect(paid.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PAID);
    expect(paid.payment.toString()).toBe(payment._id.toString());

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.winner.toString()).toBe(runnerUp.seller._id.toString());
    expect(fresh.winnerSettledAt).not.toBeNull();

    // And the lapsed winner's booking is still the cancelled, unpaid one.
    const old = await SpaceBooking.findById(booking._id);
    expect(old.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
    expect(old.displayStatus).toBe('CANCELLED');
  });

  it('E — after a stale payment the new winner is still expired by the sweep if THEY do not pay', async () => {
    const { auction, winner, runnerUp, booking } = await contestedBooking();
    const { payment } = await startPayment(winner, booking);
    await lapseTheWindow();

    await webhookCall({ providerPaymentId: payment.providerPaymentId, status: 'PAID', amount: PRICE });

    // The runner-up's own window lapses. Had the stale payment stamped
    // `winnerSettledAt`, this sweep would skip them and the slot would be
    // theirs for nothing.
    const later = await spaceAuctionService.expireUnpaidAwards({
      now: new Date(Date.now() + 2 * 49 * HOUR),
    });
    expect(later.expired).toBe(1);

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.status).toBe(AUCTION_STATUS.UNSOLD);
    expect(fresh.winner).toBeNull();
    expect(fresh.winnerSettledAt).toBeNull();

    const newBooking = await SpaceBooking.findOne({ auction: auction._id, seller: runnerUp.seller._id });
    expect(newBooking.displayStatus).toBe('CANCELLED');
    expect(newBooking.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
    expect(
      await SpaceBooking.countDocuments({ auction: auction._id, paymentStatus: BOOKING_PAYMENT_STATUS.PAID }),
    ).toBe(0);
  });

  it('E — the auction refuses on its own: a booking left standing cannot settle an award that moved on', async () => {
    const { auction, winner, booking } = await contestedBooking();
    const { payment } = await startPayment(winner, booking);

    // The booking is deliberately left untouched; only the award changes hands.
    const other = new mongoose.Types.ObjectId();
    await SpaceAuction.updateOne({ _id: auction._id }, { $set: { winner: other } });

    const result = await adPaymentService.applyOutcome({ paymentId: payment._id, outcome: 'PAID' });

    expect(result).toMatchObject({
      processed: false,
      reason: 'PLACEMENT_NOT_PAYABLE',
      detail: 'AWARD_NOT_STANDING',
    });
    expect((await SpaceAuction.findById(auction._id)).winnerSettledAt).toBeNull();
    const untouched = await SpaceBooking.findById(booking._id);
    expect(untouched.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
    expect(untouched.payment).toBeNull();
    expect(untouched.paidAt).toBeNull();
  });

  it('F — repeated and replayed stale callbacks stay rejected, and a new attempt on the released booking is refused', async () => {
    const { auction, winner, runnerUp, booking } = await contestedBooking();
    const { payment } = await startPayment(winner, booking);
    await lapseTheWindow();
    const newBooking = await SpaceBooking.findOne({ auction: auction._id, seller: runnerUp.seller._id });

    const first = await webhookCall({ providerPaymentId: payment.providerPaymentId, status: 'PAID', amount: PRICE });
    expect(first.body.data.reason).toBe('PLACEMENT_NOT_PAYABLE');
    const before = await snapshot({ auction, bookingIds: [booking._id, newBooking._id] });
    const attemptBefore = (await SpacePayment.findById(payment._id)).statusHistory.length;

    for (let index = 0; index < 3; index += 1) {
      // eslint-disable-next-line no-await-in-loop
      const again = await webhookCall({
        providerPaymentId: payment.providerPaymentId,
        status: 'PAID',
        amount: PRICE,
      });
      expect(again.status).toBe(200);
      expect(again.body.data.processed).toBe(false);
      expect(again.body.data.reason).toBe('DUPLICATE');
    }

    expect(await snapshot({ auction, bookingIds: [booking._id, newBooking._id] })).toEqual(before);
    expect((await SpacePayment.findById(payment._id)).statusHistory.length).toBe(attemptBefore);

    // The lapsed winner cannot start again on the booking they lost...
    const retry = await authed(winner.token).post(`${VENDOR}/${booking._id}/payments`).send({});
    expect(retry.status).toBe(409);
    // ...nor reach the booking that replaced it.
    const foreign = await authed(winner.token).post(`${VENDOR}/${newBooking._id}/payments`).send({});
    expect(foreign.status).toBe(404);
    expect(await SpacePayment.countDocuments({ booking: { $in: [booking._id, newBooking._id] } })).toBe(1);
  });

  it('a payment arriving after an administrator cancelled the auction is rejected the same way', async () => {
    const { auction, winner, booking } = await paidableBooking();
    const { payment } = await startPayment(winner, booking);
    const token = await adminToken();

    await authed(token).post(`/api/v1/admin/ad-auctions/${auction._id}/cancel`).send({ reason: 'Withdrawn' });

    const res = await webhookCall({ providerPaymentId: payment.providerPaymentId, status: 'PAID', amount: PRICE });

    expect(res.status).toBe(200);
    expect(res.body.data.processed).toBe(false);
    expect(res.body.data.reason).toBe('PLACEMENT_NOT_PAYABLE');

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.status).toBe(AUCTION_STATUS.CANCELLED);
    expect(fresh.winnerSettledAt).toBeNull();
    const cancelled = await SpaceBooking.findById(booking._id);
    expect(cancelled.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
    expect(cancelled.displayStatus).toBe('CANCELLED');
  });

  it('a stale captured payment can still be refunded, and the refund touches neither booking nor auction', async () => {
    const { auction, winner, runnerUp, booking } = await contestedBooking();
    const { payment } = await startPayment(winner, booking);
    await lapseTheWindow();
    await webhookCall({ providerPaymentId: payment.providerPaymentId, status: 'PAID', amount: PRICE });

    const newBooking = await SpaceBooking.findOne({ auction: auction._id, seller: runnerUp.seller._id });
    const before = await snapshot({ auction, bookingIds: [booking._id, newBooking._id] });

    const refunded = await adPaymentService.refund(payment._id, { reason: 'Arrived after the slot was released' });

    expect(refunded.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(refunded.refundedAmount).toBe(PRICE);
    expect(await snapshot({ auction, bookingIds: [booking._id, newBooking._id] })).toEqual(before);
  });
});
