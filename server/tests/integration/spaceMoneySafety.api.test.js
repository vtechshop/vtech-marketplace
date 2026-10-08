import { describe, it, expect, vi, afterEach } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import {
  AUCTION_STATUS,
  BOOKING_DISPLAY_STATUS,
  BOOKING_PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
  SPACE_BID_STATUS,
  SPACE_PLACEMENT,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import AuditLog, { AUDIT_ACTIONS } from '../../src/models/AuditLog.js';
import Notification from '../../src/models/Notification.js';
import SponsoredSpace from '../../src/models/SponsoredSpace.js';
import SpaceAuction from '../../src/models/SpaceAuction.js';
import SpaceBid from '../../src/models/SpaceBid.js';
import SpaceBooking from '../../src/models/SpaceBooking.js';
import SpacePayment from '../../src/models/SpacePayment.js';
import spaceAuctionService from '../../src/services/spaceAuction.service.js';
import adPaymentService, { REFUND_CLAIM_STALE_MS } from '../../src/services/adPayment.service.js';
import mockProvider, { signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';

/**
 * ==========================================================================
 *  SPONSORED PLACEMENTS — money that can be returned, and awards that cannot
 *  be gamed
 * ==========================================================================
 *
 * Three things that were wrong:
 *
 *   1. A captured placement payment could not be refunded through the
 *      application at all. The refund function existed with no route in front
 *      of it — and, called twice at once, asked the gateway twice, and recorded
 *      a refund even when the gateway said it had failed.
 *
 *   2. An administrator could cancel an auction whose winner had PAID. The
 *      booking was cancelled, the advertisement came down, and the payment
 *      stayed captured with nothing to say it was owed back.
 *
 *   3. A seller could bid the reserve, then an amount nobody could top, win
 *      with it, decline to pay — and be awarded the slot again on the reserve
 *      bid that had been sitting behind it.
 *
 * The gateway here is the mock provider, in this process. No real provider is
 * called, and nothing waits: the passage of time is a `now` or a timestamp.
 */

const ADMIN_PAYMENTS = '/api/v1/admin/ad-payments';
const ADMIN_AUCTIONS = '/api/v1/admin/ad-auctions';
const VENDOR_BOOKINGS = '/api/v1/vendor/ad-bookings';
const WEBHOOK = '/api/v1/ad-space/payments/webhook/mock';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const RESERVE = toMinor('1000.00');
const MID = toMinor('1800.00');
const HIGH = toMinor('2500.00');
const UNBEATABLE = toMinor('900000.00');

afterEach(() => {
  vi.restoreAllMocks();
});

const uniqueKey = (prefix) =>
  `${prefix}_${Date.now()}_${Math.floor(Math.random() * 100_000)}`.toUpperCase();

async function ensureIndexes() {
  await Promise.all([
    SponsoredSpace.init(),
    SpaceAuction.init(),
    SpaceBid.init(),
    SpaceBooking.init(),
    SpacePayment.init(),
    Notification.init(),
  ]);
}

async function administrator() {
  const account = await registerAndLogin();
  await User.updateOne({ email: account.email }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function seller(businessName) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller: profile } = await makeSeller({ user: { _id: account.user.id }, businessName });
  return { ...account, seller: profile };
}

/** An OPEN auction for a month well ahead, with a reserve. */
async function openAuction({ reservePrice = RESERVE } = {}) {
  await ensureIndexes();

  const space = await SponsoredSpace.create({
    key: uniqueKey('HOME_HERO'),
    name: 'Home hero banner',
    placement: SPACE_PLACEMENT.HOME,
    slotCount: 1,
    reservePrice,
    isActive: true,
    createdBy: new mongoose.Types.ObjectId(),
  });

  const now = Date.now();
  const periodStart = new Date(now + 30 * DAY);
  return SpaceAuction.create({
    space: space._id,
    period: '2099-10',
    periodStart,
    periodEnd: new Date(periodStart.getTime() + 30 * DAY),
    bidsOpenAt: new Date(now - HOUR),
    bidsCloseAt: new Date(now + HOUR),
    status: AUCTION_STATUS.OPEN,
    reservePrice,
  });
}

async function bid(account, auction, amount) {
  const response = await authed(account.token)
    .post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`)
    .send({ amount });
  if (response.status !== 201) {
    throw new Error(`bid fixture failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
  return response.body.data.bid;
}

const closeBidding = () => spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
const lapse = () => spaceAuctionService.expireUnpaidAwards({ now: new Date(Date.now() + 49 * HOUR) });

/** Two bidders; the higher wins and is awarded. Not yet paid. */
async function awardedAuction() {
  const auction = await openAuction();
  const runnerUp = await seller('Rival Trading Company');
  const winner = await seller('Winning Traders');
  await bid(runnerUp, auction, MID);
  await bid(winner, auction, HIGH);
  await closeBidding();
  await spaceAuctionService.awardClosed({});

  const booking = await SpaceBooking.findOne({ auction: auction._id });
  return { auction, winner, runnerUp, booking };
}

async function startPayment(account, booking) {
  const started = await authed(account.token).post(`${VENDOR_BOOKINGS}/${booking._id}/payments`).send({});
  if (started.status !== 201) throw new Error(`payment fixture failed: ${started.status}`);
  return SpacePayment.findById(started.body.data.payment.id);
}

function webhook(payment, { status = 'PAID', amount = payment.amount } = {}) {
  const raw = JSON.stringify({
    id: `evt_${Math.random().toString(16).slice(2)}`,
    type: 'payment.update',
    paymentId: payment.providerPaymentId,
    status,
    amount,
    currency: 'INR',
    reference: 'mock-ref',
  });
  return api().post(WEBHOOK).set('x-mock-signature', signWebhookBody(raw)).type('json').send(raw);
}

/** A placement the winner has paid for, through the real webhook. */
async function paidPlacement() {
  const context = await awardedAuction();
  const payment = await startPayment(context.winner, context.booking);
  const settled = await webhook(payment);
  if (settled.status !== 200) throw new Error(`settle fixture failed: ${settled.status}`);

  const booking = await SpaceBooking.findById(context.booking._id);
  if (booking.paymentStatus !== BOOKING_PAYMENT_STATUS.PAID) throw new Error('fixture: booking is not paid');
  return { ...context, booking, payment: await SpacePayment.findById(payment._id) };
}

/** A payment captured AFTER the slot was released: PAID, and applied to nothing. */
async function stalePayment() {
  const context = await awardedAuction();
  const payment = await startPayment(context.winner, context.booking);
  await lapse();
  await webhook(payment);

  const stale = await SpacePayment.findById(payment._id);
  if (stale.failure?.code !== 'PLACEMENT_NOT_PAYABLE') throw new Error('fixture: the payment is not stale');
  return { ...context, payment: stale };
}

const refundRoute = (token, paymentId, body = {}) =>
  authed(token).post(`${ADMIN_PAYMENTS}/${paymentId}/refund`).send(body);
const cancelRoute = (token, auctionId, body = { reason: 'Withdrawn' }) =>
  authed(token).post(`${ADMIN_AUCTIONS}/${auctionId}/cancel`).send(body);
const audits = (action, resourceId) => AuditLog.countDocuments({ action, resourceId });

/* ========================================================================== *
 * 1 · A captured placement payment can be refunded — by an administrator, once
 * ========================================================================== */

describe('refunding a sponsored placement payment', () => {
  it('is an administrator’s alone', async () => {
    const { winner, runnerUp, payment } = await paidPlacement();
    const customer = await registerAndLogin();

    expect((await api().post(`${ADMIN_PAYMENTS}/${payment._id}/refund`).send({})).status).toBe(401);
    for (const account of [customer, runnerUp, winner]) {
      // The seller who paid cannot refund themselves either.
      expect((await refundRoute(account.token, payment._id)).status).toBe(403);
      expect((await authed(account.token).get(ADMIN_PAYMENTS)).status).toBe(403);
    }

    expect((await SpacePayment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PAID);
  });

  it('refunds a paid placement: the payment, the booking and the auction move together', async () => {
    const admin = await administrator();
    const { auction, booking, payment } = await paidPlacement();
    const provider = vi.spyOn(mockProvider, 'refund');

    const res = await refundRoute(admin.token, payment._id, { reason: 'Placement withdrawn' });
    expect(res.status).toBe(200);
    expect(res.body.data.refunded).toBe(true);
    expect(res.body.data.payment).toMatchObject({
      id: payment._id.toString(),
      status: PAYMENT_TXN_STATUS.REFUNDED,
      refundedAmount: HIGH,
      refundReason: 'Placement withdrawn',
    });

    // The gateway was asked once, for the payment's own amount and id.
    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0][0]).toMatchObject({
      amount: HIGH,
      idempotencyKey: `adrefund:${payment._id}`,
      payment: expect.objectContaining({ providerPaymentId: payment.providerPaymentId }),
    });

    const after = await SpacePayment.findById(payment._id);
    expect(after.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(after.providerRefundId).toBeTruthy();
    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(BOOKING_PAYMENT_STATUS.REFUNDED);
    expect((await SpaceAuction.findById(auction._id)).winnerSettledAt).toBeNull();
    expect(await audits(AUDIT_ACTIONS.SPACE_PAYMENT_REFUNDED, payment._id)).toBe(1);
  });

  it('refunds a payment that was captured but never applied, and touches no booking or auction', async () => {
    const admin = await administrator();
    const { auction, runnerUp, payment } = await stalePayment();

    // The slot has moved on to the runner-up, who has not paid.
    const before = await SpaceAuction.findById(auction._id).lean();
    const theirs = await SpaceBooking.findOne({ auction: auction._id, seller: runnerUp.seller._id }).lean();
    const released = await SpaceBooking.findById(payment.booking).lean();

    // It is findable: this is the list an operator works from.
    const listed = await authed(admin.token).get(`${ADMIN_PAYMENTS}?notApplied=true`);
    expect(listed.status).toBe(200);
    expect(listed.body.data.map((row) => row.id)).toContain(payment._id.toString());

    const res = await refundRoute(admin.token, payment._id, { reason: 'Arrived after the slot was released' });
    expect(res.status).toBe(200);
    expect(res.body.data.refunded).toBe(true);
    expect((await SpacePayment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.REFUNDED);

    // Nothing else moved.
    const after = await SpaceAuction.findById(auction._id).lean();
    expect(after.status).toBe(before.status);
    expect(String(after.winner)).toBe(String(before.winner));
    expect(after.winnerSettledAt).toBeNull();
    expect((await SpaceBooking.findById(theirs._id)).paymentStatus).toBe(theirs.paymentStatus);
    const releasedAfter = await SpaceBooking.findById(released._id);
    expect(releasedAfter.paymentStatus).toBe(released.paymentStatus);
    expect(releasedAfter.displayStatus).toBe(BOOKING_DISPLAY_STATUS.CANCELLED);
  });

  it('refunding one payment does not un-pay a booking that a different payment settled', async () => {
    const admin = await administrator();
    const { booking, payment } = await paidPlacement();

    // A second PAID attempt on the same booking that did not settle it.
    const other = await SpacePayment.create({
      booking: booking._id,
      seller: payment.seller,
      requestedBy: payment.requestedBy,
      amount: payment.amount,
      currency: payment.currency,
      provider: 'mock',
      providerPaymentId: `mock_pay_other_${Date.now()}`,
      method: payment.method,
      status: PAYMENT_TXN_STATUS.PAID,
      idempotencyKey: `spacepay-other-${new mongoose.Types.ObjectId()}`,
    });

    expect((await refundRoute(admin.token, other._id)).status).toBe(200);

    expect((await SpacePayment.findById(other._id)).status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    // The booking is still paid, by the payment that actually paid it.
    const stillPaid = await SpaceBooking.findById(booking._id);
    expect(stillPaid.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PAID);
    expect(String(stillPaid.payment)).toBe(String(payment._id));
    expect((await SpacePayment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PAID);
  });

  it('answers a second request with the refund already made, and does not ask the gateway again', async () => {
    const admin = await administrator();
    const { payment } = await paidPlacement();
    const provider = vi.spyOn(mockProvider, 'refund');

    expect((await refundRoute(admin.token, payment._id)).body.data.refunded).toBe(true);
    const refundedAt = (await SpacePayment.findById(payment._id)).refundedAt.getTime();

    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const again = await refundRoute(admin.token, payment._id);
      expect(again.status).toBe(200);
      expect(again.body.data.refunded).toBe(false);
      expect(again.body.data.payment.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    }

    expect(provider).toHaveBeenCalledTimes(1);
    const after = await SpacePayment.findById(payment._id);
    expect(after.refundedAt.getTime()).toBe(refundedAt);
    expect(after.refundedAmount).toBe(HIGH);
    expect(await audits(AUDIT_ACTIONS.SPACE_PAYMENT_REFUNDED, payment._id)).toBe(1);
  });

  it('several requests at once: the gateway is asked once, and exactly one of them issues the refund', async () => {
    const admin = await administrator();
    const { payment } = await paidPlacement();
    const provider = vi.spyOn(mockProvider, 'refund');

    const answers = await Promise.all(Array.from({ length: 5 }, () => refundRoute(admin.token, payment._id)));

    const issued = answers.filter((answer) => answer.status === 200 && answer.body.data.refunded === true);
    expect(issued).toHaveLength(1);
    // Every other answer is "in progress" or "already refunded" — never a second refund.
    for (const answer of answers.filter((entry) => entry !== issued[0])) {
      expect([200, 409]).toContain(answer.status);
      if (answer.status === 200) expect(answer.body.data.refunded).toBe(false);
    }

    expect(provider).toHaveBeenCalledTimes(1);
    const after = await SpacePayment.findById(payment._id);
    expect(after.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(after.refundedAmount).toBe(HIGH);
    expect(after.statusHistory.filter((entry) => entry.status === PAYMENT_TXN_STATUS.REFUNDED)).toHaveLength(1);
  });

  it('refuses while another refund of the same payment is in progress', async () => {
    const admin = await administrator();
    const { payment } = await paidPlacement();
    const provider = vi.spyOn(mockProvider, 'refund');

    // A refund was claimed a moment ago and has not come back.
    await SpacePayment.updateOne({ _id: payment._id }, { $set: { refundRequestedAt: new Date() } });

    const res = await refundRoute(admin.token, payment._id);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/already in progress/i);
    expect(provider).not.toHaveBeenCalled();
    expect((await SpacePayment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PAID);

    // A claim nobody finished is taken over once it is stale — the gateway key
    // is the same, so this is the same refund, not another.
    await SpacePayment.updateOne(
      { _id: payment._id },
      { $set: { refundRequestedAt: new Date(Date.now() - REFUND_CLAIM_STALE_MS - 1000) } },
    );
    expect((await refundRoute(admin.token, payment._id)).body.data.refunded).toBe(true);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0][0].idempotencyKey).toBe(`adrefund:${payment._id}`);
  });

  it('refuses a payment that is not in a refundable state', async () => {
    const admin = await administrator();
    const { winner, booking } = await awardedAuction();
    const provider = vi.spyOn(mockProvider, 'refund');

    const pending = await startPayment(winner, booking);
    const notPaid = await refundRoute(admin.token, pending._id);
    expect(notPaid.status).toBe(409);
    expect(notPaid.body.message).toMatch(/cannot be refunded/i);

    await webhook(pending, { status: 'FAILED' });
    expect((await refundRoute(admin.token, pending._id)).status).toBe(409);

    expect(provider).not.toHaveBeenCalled();
    expect((await SpacePayment.findById(pending._id)).refundedAmount).toBe(0);
  });

  it('when the gateway cannot be reached: an error, the payment unchanged, and a record that it failed', async () => {
    const admin = await administrator();
    const { auction, booking, payment } = await paidPlacement();
    const provider = vi.spyOn(mockProvider, 'refund').mockRejectedValueOnce(new Error('gateway unreachable'));

    const res = await refundRoute(admin.token, payment._id, { reason: 'Withdrawn' });
    expect(res.status).toBe(503);
    expect(res.body.message).toMatch(/refund was not issued/i);
    expect(res.body.data?.refunded).toBeUndefined();

    // Exactly as it was: still PAID, still applied, and refundable again.
    const after = await SpacePayment.findById(payment._id);
    expect(after.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(after.refundedAmount).toBe(0);
    expect(after.refundRequestedAt).toBeNull();
    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PAID);
    expect((await SpaceAuction.findById(auction._id)).winnerSettledAt).toBeInstanceOf(Date);

    // On the record as a failure, and not as a refund.
    expect(await audits(AUDIT_ACTIONS.SPACE_PAYMENT_REFUND_FAILED, payment._id)).toBe(1);
    expect(await audits(AUDIT_ACTIONS.SPACE_PAYMENT_REFUNDED, payment._id)).toBe(0);

    // The gateway recovers; the same request now succeeds.
    const retry = await refundRoute(admin.token, payment._id, { reason: 'Withdrawn' });
    expect(retry.status).toBe(200);
    expect(retry.body.data.refunded).toBe(true);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it('when the gateway answers FAILED: nothing is recorded as refunded', async () => {
    const admin = await administrator();
    const { booking, payment } = await paidPlacement();
    vi.spyOn(mockProvider, 'refund').mockResolvedValueOnce({ providerRefundId: 'rfnd_refused', status: 'FAILED' });

    const res = await refundRoute(admin.token, payment._id);
    expect(res.status).toBe(503);

    const after = await SpacePayment.findById(payment._id);
    expect(after.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(after.providerRefundId).toBeNull();
    expect(after.refundRequestedAt).toBeNull();
    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PAID);
    expect(await audits(AUDIT_ACTIONS.SPACE_PAYMENT_REFUND_FAILED, payment._id)).toBe(1);
  });

  it('takes nothing from the caller but the payment in the URL', async () => {
    const admin = await administrator();
    const first = await paidPlacement();
    const second = await paidPlacement();
    const provider = vi.spyOn(mockProvider, 'refund');

    // A body naming another payment's gateway id, another amount and a status.
    const res = await refundRoute(admin.token, first.payment._id, {
      providerPaymentId: second.payment.providerPaymentId,
      paymentId: second.payment._id.toString(),
      amount: 1,
      status: 'REFUNDED',
      seller: second.payment.seller.toString(),
    });
    expect(res.status).toBe(200);

    expect(provider.mock.calls[0][0]).toMatchObject({
      amount: HIGH,
      payment: expect.objectContaining({ providerPaymentId: first.payment.providerPaymentId }),
    });
    expect((await SpacePayment.findById(first.payment._id)).refundedAmount).toBe(HIGH);
    // The other payment was not touched.
    const untouched = await SpacePayment.findById(second.payment._id);
    expect(untouched.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(untouched.refundedAmount).toBe(0);

    // An id that is not a payment, or is not an id at all.
    expect((await refundRoute(admin.token, new mongoose.Types.ObjectId())).status).toBe(404);
    const malformed = await refundRoute(admin.token, second.payment.providerPaymentId);
    expect(malformed.status).toBeGreaterThanOrEqual(400);
    expect(malformed.status).toBeLessThan(500);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('the service entry point other code uses still refunds, and still refuses what is not settled', async () => {
    const { payment } = await paidPlacement();

    const refunded = await adPaymentService.refund(payment._id, { reason: 'Withdrawn' });
    expect(refunded.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);

    const { winner, booking } = await awardedAuction();
    const pending = await startPayment(winner, booking);
    await expect(adPaymentService.refund(pending._id, {})).rejects.toThrow(/cannot be refunded/i);
  });
});

/* ========================================================================== *
 * 2 · A paid auction is not cancelled out from under its money
 * ========================================================================== */

describe('cancelling an auction', () => {
  it('is refused once the placement has been paid for, and nothing moves', async () => {
    const admin = await administrator();
    const { auction, winner, booking, payment } = await paidPlacement();
    const before = await SpaceAuction.findById(auction._id).lean();
    const bidsBefore = await SpaceBid.find({ auction: auction._id }).sort({ _id: 1 }).lean();

    const res = await cancelRoute(admin.token, auction._id);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/paid for/i);
    expect(res.body.message).toMatch(/refund the payment first/i);

    const after = await SpaceAuction.findById(auction._id).lean();
    expect(after.status).toBe(AUCTION_STATUS.AWARDED);
    expect(String(after.winner)).toBe(String(winner.seller._id));
    expect(after.winnerSettledAt.getTime()).toBe(before.winnerSettledAt.getTime());
    expect(after.statusHistory).toHaveLength(before.statusHistory.length);

    const sameBooking = await SpaceBooking.findById(booking._id);
    expect(sameBooking.displayStatus).toBe(booking.displayStatus);
    expect(sameBooking.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PAID);
    expect(sameBooking.cancelledAt ?? null).toBeNull();

    const samePayment = await SpacePayment.findById(payment._id);
    expect(samePayment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(samePayment.refundedAmount).toBe(0);

    const bidsAfter = await SpaceBid.find({ auction: auction._id }).sort({ _id: 1 }).lean();
    expect(bidsAfter.map((entry) => entry.status)).toEqual(bidsBefore.map((entry) => entry.status));
  });

  it('is refused by the service too, whoever calls it', async () => {
    const { auction } = await paidPlacement();

    await expect(spaceAuctionService.cancelAuction(auction._id, { reason: 'Withdrawn' })).rejects.toThrow(
      /refund the payment first/i,
    );
    expect((await SpaceAuction.findById(auction._id)).status).toBe(AUCTION_STATUS.AWARDED);
  });

  it('is allowed once the payment has been refunded: refund, then cancel', async () => {
    const admin = await administrator();
    const { auction, booking, payment } = await paidPlacement();

    expect((await refundRoute(admin.token, payment._id, { reason: 'Auction withdrawn' })).status).toBe(200);

    const res = await cancelRoute(admin.token, auction._id);
    expect(res.status).toBe(200);

    expect((await SpaceAuction.findById(auction._id)).status).toBe(AUCTION_STATUS.CANCELLED);
    const after = await SpaceBooking.findById(booking._id);
    expect(after.displayStatus).toBe(BOOKING_DISPLAY_STATUS.CANCELLED);
    expect(after.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.REFUNDED);
    expect((await SpacePayment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
  });

  it('still cancels an awarded auction nobody has paid for, with its bids and its booking', async () => {
    const admin = await administrator();
    const { auction, booking } = await awardedAuction();

    const res = await cancelRoute(admin.token, auction._id);
    expect(res.status).toBe(200);

    const after = await SpaceAuction.findById(auction._id);
    expect(after.status).toBe(AUCTION_STATUS.CANCELLED);
    expect(after.winner).toBeNull();
    expect((await SpaceBooking.findById(booking._id)).displayStatus).toBe(BOOKING_DISPLAY_STATUS.CANCELLED);
    expect(
      await SpaceBid.countDocuments({
        auction: auction._id,
        status: { $in: [SPACE_BID_STATUS.PLACED, SPACE_BID_STATUS.OUTBID, SPACE_BID_STATUS.WON] },
      }),
    ).toBe(0);

    // Cancelling again is the same answer, not an error.
    expect((await cancelRoute(admin.token, auction._id)).status).toBe(200);
  });

  it('still cancels an open auction', async () => {
    const admin = await administrator();
    const auction = await openAuction();
    await bid(await seller('Open Bidder Mills'), auction, MID);

    expect((await cancelRoute(admin.token, auction._id)).status).toBe(200);
    expect((await SpaceAuction.findById(auction._id)).status).toBe(AUCTION_STATUS.CANCELLED);
  });

  it('is an all-or-nothing write: a failure part-way leaves the auction and its booking as they were', async () => {
    const { auction, booking } = await awardedAuction();

    vi.spyOn(SpaceBid, 'updateMany').mockImplementationOnce(() => {
      throw new Error('database went away');
    });

    await expect(spaceAuctionService.cancelAuction(auction._id, { reason: 'Withdrawn' })).rejects.toThrow(
      'database went away',
    );

    expect((await SpaceAuction.findById(auction._id)).status).toBe(AUCTION_STATUS.AWARDED);
    expect((await SpaceBooking.findById(booking._id)).displayStatus).toBe(booking.displayStatus);
  });

  it('is still refused to anyone who is not an administrator', async () => {
    const { auction, winner, runnerUp } = await awardedAuction();
    const customer = await registerAndLogin();

    expect((await api().post(`${ADMIN_AUCTIONS}/${auction._id}/cancel`).send({})).status).toBe(401);
    for (const account of [customer, winner, runnerUp]) {
      expect((await cancelRoute(account.token, auction._id)).status).toBe(403);
    }
    expect((await SpaceAuction.findById(auction._id)).status).toBe(AUCTION_STATUS.AWARDED);
  });
});

/* ========================================================================== *
 * 3 · A seller cannot shield a low bid behind one they never meant to pay
 * ========================================================================== */

describe('a seller whose award lapsed unpaid is out of that auction', () => {
  it('is not re-awarded on an earlier, lower bid — the month goes unsold', async () => {
    const auction = await openAuction();
    const shielder = await seller('Shielding Traders');

    // The reserve, then an amount nobody could top. Nobody else can bid now.
    await bid(shielder, auction, RESERVE);
    await bid(shielder, auction, UNBEATABLE);
    await closeBidding();

    expect(await spaceAuctionService.awardClosed({})).toMatchObject({ awarded: 1 });
    const awarded = await SpaceAuction.findById(auction._id);
    expect(awarded.winningAmount).toBe(UNBEATABLE);
    expect(String(awarded.winner)).toBe(String(shielder.seller._id));

    // They let it lapse.
    const sweep = await lapse();
    expect(sweep).toMatchObject({ expired: 1, reAwarded: 0, unsold: 1 });

    const after = await SpaceAuction.findById(auction._id);
    expect(after.status).toBe(AUCTION_STATUS.UNSOLD);
    expect(after.winner).toBeNull();
    expect(after.winningAmount).toBeNull();
    expect(await SpaceBooking.countDocuments({ auction: auction._id, displayStatus: BOOKING_DISPLAY_STATUS.SCHEDULED })).toBe(0);
    expect(await SpaceBid.countDocuments({ auction: auction._id, status: SPACE_BID_STATUS.WON })).toBe(0);

    // However often it is tried again.
    expect(await spaceAuctionService.awardClosed({})).toMatchObject({ awarded: 0 });
    expect(await lapse()).toMatchObject({ expired: 0, reAwarded: 0 });
    expect((await SpaceAuction.findById(auction._id)).status).toBe(AUCTION_STATUS.UNSOLD);
  });

  it('gives the slot to the next seller, not back to the one who lapsed', async () => {
    const auction = await openAuction();
    const shielder = await seller('Shielding Traders');
    const honest = await seller('Honest Bidder Mills');

    await bid(shielder, auction, RESERVE);
    await bid(honest, auction, MID);
    await bid(shielder, auction, UNBEATABLE);
    await closeBidding();
    await spaceAuctionService.awardClosed({});
    expect(String((await SpaceAuction.findById(auction._id)).winner)).toBe(String(shielder.seller._id));

    const sweep = await lapse();
    expect(sweep).toMatchObject({ expired: 1, reAwarded: 1, unsold: 0 });

    const after = await SpaceAuction.findById(auction._id);
    expect(after.status).toBe(AUCTION_STATUS.AWARDED);
    expect(String(after.winner)).toBe(String(honest.seller._id));
    expect(after.winningAmount).toBe(MID);

    const live = await SpaceBooking.find({ auction: auction._id, displayStatus: BOOKING_DISPLAY_STATUS.SCHEDULED });
    expect(live).toHaveLength(1);
    expect(String(live[0].seller)).toBe(String(honest.seller._id));

    // Each is told what happened to THEM, and nothing about the other.
    const lapsedNotice = await Notification.findOne({ recipient: shielder.user.id, type: 'SPACE_AWARD_EXPIRED' }).lean();
    expect(lapsedNotice).toBeTruthy();
    expect(JSON.stringify(lapsedNotice)).not.toContain('Honest Bidder Mills');
    const wonNotice = await Notification.findOne({ recipient: honest.user.id, type: 'SPACE_AUCTION_WON' }).lean();
    expect(wonNotice).toBeTruthy();
    expect(JSON.stringify(wonNotice)).not.toContain('Shielding Traders');
  });

  it('stays out if the next winner lapses as well', async () => {
    const auction = await openAuction();
    const shielder = await seller('Shielding Traders');
    const second = await seller('Second Bidder Works');

    await bid(shielder, auction, RESERVE);
    await bid(second, auction, MID);
    await bid(shielder, auction, UNBEATABLE);
    await closeBidding();
    await spaceAuctionService.awardClosed({});

    expect(await lapse()).toMatchObject({ expired: 1, reAwarded: 1 });
    // The second winner lapses too, 49 hours after THEIR award.
    const later = await spaceAuctionService.expireUnpaidAwards({ now: new Date(Date.now() + 100 * HOUR) });
    expect(later).toMatchObject({ expired: 1, reAwarded: 0, unsold: 1 });

    const after = await SpaceAuction.findById(auction._id);
    expect(after.status).toBe(AUCTION_STATUS.UNSOLD);
    expect(after.winner).toBeNull();
  });

  it('applies to an administrator’s "award now" as well', async () => {
    const auction = await openAuction();
    const shielder = await seller('Shielding Traders');
    await bid(shielder, auction, RESERVE);
    await bid(shielder, auction, UNBEATABLE);
    await closeBidding();
    await spaceAuctionService.awardClosed({});
    await lapse();

    // Put it back to CLOSED, as it was between the lapse and the re-award.
    await SpaceAuction.updateOne({ _id: auction._id }, { $set: { status: AUCTION_STATUS.CLOSED } });
    await SpaceBid.updateMany(
      { auction: auction._id, status: SPACE_BID_STATUS.LOST },
      { $set: { status: SPACE_BID_STATUS.PLACED } },
    );

    expect(await spaceAuctionService.awardAuction(auction._id, { byType: 'ADMIN' })).toBe('UNSOLD');
    expect((await SpaceAuction.findById(auction._id)).winner).toBeNull();
  });

  it('does not exclude a lapsed seller from OTHER auctions', async () => {
    const first = await openAuction();
    const shielder = await seller('Shielding Traders');
    await bid(shielder, first, RESERVE);
    await bid(shielder, first, UNBEATABLE);
    await closeBidding();
    await spaceAuctionService.awardClosed({});
    await lapse();

    const second = await openAuction();
    await bid(shielder, second, MID);
    await closeBidding();
    await spaceAuctionService.awardClosed({});

    const after = await SpaceAuction.findById(second._id);
    expect(after.status).toBe(AUCTION_STATUS.AWARDED);
    expect(String(after.winner)).toBe(String(shielder.seller._id));
  });
});

describe('ordinary awards are unchanged', () => {
  it('the highest bid that clears the reserve wins', async () => {
    const { auction, winner, runnerUp } = await awardedAuction();

    const after = await SpaceAuction.findById(auction._id);
    expect(String(after.winner)).toBe(String(winner.seller._id));
    expect(after.winningAmount).toBe(HIGH);
    expect((await SpaceBid.findOne({ auction: auction._id, seller: runnerUp.seller._id })).status).toBe(
      SPACE_BID_STATUS.LOST,
    );
  });

  it('a seller who raises their own bid and pays is awarded their highest', async () => {
    const auction = await openAuction();
    const raiser = await seller('Raising Traders');
    await bid(raiser, auction, RESERVE);
    await bid(raiser, auction, HIGH);
    await closeBidding();
    await spaceAuctionService.awardClosed({});

    const after = await SpaceAuction.findById(auction._id);
    expect(after.winningAmount).toBe(HIGH);
    expect(await SpaceBid.countDocuments({ auction: auction._id, status: SPACE_BID_STATUS.WON })).toBe(1);
  });

  it('on equal amounts the earlier bid still wins', async () => {
    const auction = await openAuction();
    const earlier = await seller('Earlier Bidder Mills');
    const later = await seller('Later Bidder Works');

    // Equal bids cannot be placed through the API (the increment forbids it),
    // so the tie is set up directly: same amount, different moments.
    const at = Date.now();
    for (const [account, placedAt] of [
      [later, new Date(at - 1000)],
      [earlier, new Date(at - 5000)],
    ]) {
      // eslint-disable-next-line no-await-in-loop
      await SpaceBid.create({
        auction: auction._id,
        space: auction.space,
        period: auction.period,
        seller: account.seller._id,
        placedBy: account.user.id,
        amount: MID,
        status: SPACE_BID_STATUS.PLACED,
        placedAt,
      });
    }
    await closeBidding();
    await spaceAuctionService.awardClosed({});

    expect(String((await SpaceAuction.findById(auction._id)).winner)).toBe(String(earlier.seller._id));
  });

  it('an unpaid winner still rolls over to the runner-up', async () => {
    const { auction, winner, runnerUp } = await awardedAuction();

    expect(await lapse()).toMatchObject({ expired: 1, reAwarded: 1, unsold: 0 });

    const after = await SpaceAuction.findById(auction._id);
    expect(String(after.winner)).toBe(String(runnerUp.seller._id));
    expect(after.winningAmount).toBe(MID);
    expect((await SpaceBid.findOne({ auction: auction._id, seller: winner.seller._id })).status).toBe(
      SPACE_BID_STATUS.EXPIRED_UNPAID,
    );
  });
});

/* ========================================================================== *
 * 4 · A refunded placement is not an unpaid one
 * ========================================================================== */

describe('after a placement payment is refunded, nothing automatic happens to the award', () => {
  /**
   * A refund used to leave the auction looking exactly like an award nobody
   * had paid for — AWARDED, a winner, and no settled mark — and the
   * unpaid-winner sweep then treated it as one: the bid was retired as
   * "expired unpaid", the seller was told they had not paid, and the slot was
   * handed to the next bidder. None of that is true of somebody whose money
   * was sent back, and what SHOULD happen to a refunded placement has not been
   * decided. So until an administrator acts, the award stays where it is.
   */
  const countFor = (account, type) => Notification.countDocuments({ recipient: account.user.id, type });
  const muchLater = () => new Date(Date.now() + 30 * DAY - HOUR);

  async function refundedPlacement() {
    const admin = await administrator();
    const context = await paidPlacement();
    const res = await refundRoute(admin.token, context.payment._id, { reason: 'Withdrawn by the platform' });
    if (res.status !== 200) throw new Error(`refund fixture failed: ${res.status}`);
    return { admin, ...context };
  }

  it('marks the auction refunded, and leaves it awarded to the same seller', async () => {
    const { auction, winner, booking } = await refundedPlacement();

    const after = await SpaceAuction.findById(auction._id);
    expect(after.status).toBe(AUCTION_STATUS.AWARDED);
    expect(String(after.winner)).toBe(String(winner.seller._id));
    expect(after.winnerSettledAt).toBeNull();
    expect(after.winnerRefundedAt).toBeInstanceOf(Date);

    const sameBooking = await SpaceBooking.findById(booking._id);
    expect(sameBooking.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.REFUNDED);
    expect(sameBooking.displayStatus).toBe(booking.displayStatus);
  });

  it('the unpaid-winner sweep does not expire it, re-award it, or call the seller unpaid', async () => {
    const { auction, winner, runnerUp, booking } = await refundedPlacement();
    const bidsBefore = await SpaceBid.find({ auction: auction._id }).sort({ _id: 1 }).lean();

    // Long past the payment deadline, and run more than once.
    for (let i = 0; i < 2; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const sweep = await spaceAuctionService.expireUnpaidAwards({ now: muchLater() });
      expect(sweep).toMatchObject({ expired: 0, reAwarded: 0, unsold: 0 });
    }

    const after = await SpaceAuction.findById(auction._id);
    expect(after.status).toBe(AUCTION_STATUS.AWARDED);
    expect(String(after.winner)).toBe(String(winner.seller._id));

    // The winning bid is not retired as "expired unpaid", and nothing else moved.
    const bidsAfter = await SpaceBid.find({ auction: auction._id }).sort({ _id: 1 }).lean();
    expect(bidsAfter.map((entry) => entry.status)).toEqual(bidsBefore.map((entry) => entry.status));
    expect(await SpaceBid.countDocuments({ auction: auction._id, status: SPACE_BID_STATUS.EXPIRED_UNPAID })).toBe(0);

    // The booking is not cancelled by the sweep, and no second one is made.
    expect((await SpaceBooking.findById(booking._id)).displayStatus).toBe(booking.displayStatus);
    expect(await SpaceBooking.countDocuments({ auction: auction._id })).toBe(1);

    // Nobody is told the award expired, and the runner-up is not told they won.
    expect(await countFor(winner, 'SPACE_AWARD_EXPIRED')).toBe(0);
    expect(await countFor(runnerUp, 'SPACE_AUCTION_WON')).toBe(0);
  });

  it('nobody whose money was sent back is reminded to pay', async () => {
    const { winner } = await refundedPlacement();

    // Inside what would have been the second half of the payment window.
    const reminded = await spaceAuctionService.remindUnpaidWinners({ now: new Date(Date.now() + 30 * HOUR) });
    expect(reminded.reminded).toBe(0);
    expect(await countFor(winner, 'SPACE_PAYMENT_DUE')).toBe(0);
  });

  it('a whole housekeeping pass leaves it alone too', async () => {
    const { auction, winner } = await refundedPlacement();

    await spaceAuctionService.runHousekeeping({ now: new Date(Date.now() + 3 * DAY) });

    const after = await SpaceAuction.findById(auction._id);
    expect(after.status).toBe(AUCTION_STATUS.AWARDED);
    expect(String(after.winner)).toBe(String(winner.seller._id));
    expect(await countFor(winner, 'SPACE_AWARD_EXPIRED')).toBe(0);
  });

  it('the seller cannot pay for it again, and may not add content to it', async () => {
    const { winner, booking } = await refundedPlacement();

    const again = await authed(winner.token).post(`${VENDOR_BOOKINGS}/${booking._id}/payments`).send({});
    expect(again.status).toBe(409);

    const view = await authed(winner.token).get(`${VENDOR_BOOKINGS}/${booking._id}`);
    expect(view.body.data.booking.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.REFUNDED);
    expect(view.body.data.booking.canAssignContent).toBe(false);
  });

  it('an administrator can still cancel it — that decision is theirs to make', async () => {
    const { admin, auction, booking } = await refundedPlacement();

    expect((await cancelRoute(admin.token, auction._id)).status).toBe(200);
    expect((await SpaceAuction.findById(auction._id)).status).toBe(AUCTION_STATUS.CANCELLED);
    expect((await SpaceBooking.findById(booking._id)).displayStatus).toBe(BOOKING_DISPLAY_STATUS.CANCELLED);
  });

  it('refunding a payment that was never applied marks nothing on the auction', async () => {
    const admin = await administrator();
    const { auction, runnerUp, payment } = await stalePayment();

    expect((await refundRoute(admin.token, payment._id)).status).toBe(200);

    // The slot belongs to the runner-up, who has not paid: an ordinary unpaid award.
    const after = await SpaceAuction.findById(auction._id);
    expect(after.winnerRefundedAt ?? null).toBeNull();
    expect(String(after.winner)).toBe(String(runnerUp.seller._id));

    // And it still expires in the ordinary way if THEY do not pay.
    const sweep = await spaceAuctionService.expireUnpaidAwards({ now: new Date(Date.now() + 100 * HOUR) });
    expect(sweep.expired).toBe(1);
  });

  it('a genuinely unpaid award still expires, rolls over and says so', async () => {
    const { auction, winner, runnerUp } = await awardedAuction();

    expect(await lapse()).toMatchObject({ expired: 1, reAwarded: 1 });

    const after = await SpaceAuction.findById(auction._id);
    expect(String(after.winner)).toBe(String(runnerUp.seller._id));
    expect(after.winnerRefundedAt ?? null).toBeNull();
    expect(await countFor(winner, 'SPACE_AWARD_EXPIRED')).toBe(1);
  });

  it('a failed refund marks nothing: the placement is still paid, and still settled', async () => {
    const admin = await administrator();
    const { auction, payment } = await paidPlacement();
    vi.spyOn(mockProvider, 'refund').mockRejectedValueOnce(new Error('gateway unreachable'));

    expect((await refundRoute(admin.token, payment._id)).status).toBe(503);

    const after = await SpaceAuction.findById(auction._id);
    expect(after.winnerSettledAt).toBeInstanceOf(Date);
    expect(after.winnerRefundedAt ?? null).toBeNull();
    // Settled, so the sweep has nothing to do with it either.
    expect(await spaceAuctionService.expireUnpaidAwards({ now: muchLater() })).toMatchObject({ expired: 0 });
  });
});
