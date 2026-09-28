import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import { AUCTION_STATUS, SPACE_BID_STATUS, SPACE_PLACEMENT } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import SponsoredSpace from '../../src/models/SponsoredSpace.js';
import SpaceAuction from '../../src/models/SpaceAuction.js';
import SpaceBid from '../../src/models/SpaceBid.js';
import SpaceBooking from '../../src/models/SpaceBooking.js';
import SpacePayment from '../../src/models/SpacePayment.js';
import spaceAuctionService from '../../src/services/spaceAuction.service.js';

/**
 * ONE AUCTION, TWO VENDORS, FROM THE FIRST BID TO THE WINNER'S BOOKING.
 *
 * The pieces are proved separately elsewhere — privacy in
 * `spaceAuctions.api.test.js`, booking ownership in `spaceBookings`, payment in
 * `spacePayments`, creative in `spaceContent`. This file walks the whole story
 * as the two competitors live it, and asks at each step what the OTHER one can
 * see and do:
 *
 *   1-5  while bidding: the rival's amount is visible, the rival never is
 *   6-7  at the close: the server, not a client, decides the winner
 *   8    the winner reaches the booking, the payment and the creative
 *   9-11 the loser reaches none of it — not by the UI, not by a crafted request
 *   12   the campaign-ad product beside it is untouched
 *
 * Every refusal is checked in the DATABASE as well as in the status code: a
 * handler that answered 404 while writing a payment would still be a leak.
 */

const AUCTIONS = '/api/v1/vendor/ad-auctions';
const BOOKINGS = '/api/v1/vendor/ad-bookings';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const RESERVE = toMinor('500.00');

const uniqueKey = (prefix) =>
  `${prefix}_${Date.now()}_${Math.floor(Math.random() * 100_000)}`.toUpperCase();

async function approvedVendor(businessName) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id }, businessName });
  return { ...account, seller };
}

/** An auction already open, with a reserve, built directly for control of the clock. */
async function openAuction() {
  await Promise.all([SponsoredSpace.init(), SpaceAuction.init(), SpaceBid.init(), SpaceBooking.init()]);

  const space = await SponsoredSpace.create({
    key: uniqueKey('HOME_HERO'),
    name: 'Home hero banner',
    placement: SPACE_PLACEMENT.HOME,
    slotCount: 1,
    reservePrice: RESERVE,
    isActive: true,
    createdBy: new mongoose.Types.ObjectId(),
  });

  const now = Date.now();
  const auction = await SpaceAuction.create({
    space: space._id,
    period: '2099-03',
    periodStart: new Date(now + 30 * DAY),
    periodEnd: new Date(now + 60 * DAY),
    bidsOpenAt: new Date(now - HOUR),
    bidsCloseAt: new Date(now + HOUR),
    status: AUCTION_STATUS.OPEN,
    reservePrice: RESERVE,
  });

  return { space, auction };
}

const bid = (vendor, auctionId, amount) =>
  authed(vendor.token).post(`${AUCTIONS}/${auctionId}/bids`).send({ amount });

const view = async (vendor, auctionId) =>
  (await authed(vendor.token).get(`${AUCTIONS}/${auctionId}`)).body.data.auction;

/** Everything that could name a vendor, as it would appear in a payload. */
function identityOf(vendor) {
  return [
    vendor.seller._id.toString(),
    String(vendor.user.id),
    vendor.email,
    vendor.seller.businessName,
  ].filter(Boolean);
}

function expectNoIdentity(payload, vendor) {
  const text = JSON.stringify(payload);
  for (const marker of identityOf(vendor)) expect(text).not.toContain(marker);
}

/** Close and award the auction the way the housekeeping pass does. */
async function closeAndAward() {
  await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
  await spaceAuctionService.awardClosed({});
}

describe('two vendors, one sponsored space: bidding, award and winner-only access', () => {
  it('1–5: each bidder sees the amount to beat and never who set it', async () => {
    const { auction } = await openAuction();
    const alpha = await approvedVendor('Alpha Tools Private Limited');
    const bravo = await approvedVendor('Bravo Supplies Private Limited');

    // 1. Vendor A bids.
    expect((await bid(alpha, auction._id, toMinor('600.00'))).status).toBe(201);

    // 2. Vendor B sees the current highest AMOUNT and count — not A.
    const seenByBravo = await view(bravo, auction._id);
    expect(seenByBravo.highestBidAmount).toBe(toMinor('600.00'));
    expect(seenByBravo.bidCount).toBe(1);
    expect(seenByBravo.youAreHighestBidder).toBe(false);
    expectNoIdentity(seenByBravo, alpha);
    const bravoList = (await authed(bravo.token).get(AUCTIONS)).body;
    expectNoIdentity(bravoList, alpha);

    // 3. Vendor B outbids A.
    expect((await bid(bravo, auction._id, toMinor('700.00'))).status).toBe(201);

    // 4. A is now outbid — in its own view and in its own bid history.
    const seenByAlpha = await view(alpha, auction._id);
    expect(seenByAlpha.highestBidAmount).toBe(toMinor('700.00'));
    expect(seenByAlpha.youAreHighestBidder).toBe(false);
    const alphaBids = (await authed(alpha.token).get(`${AUCTIONS}/bids`)).body.data;
    expect(alphaBids).toHaveLength(1);
    expect(alphaBids[0].status).toBe(SPACE_BID_STATUS.OUTBID);
    expect((await view(bravo, auction._id)).youAreHighestBidder).toBe(true);

    // 5. A can learn nothing about B from any vendor surface.
    expectNoIdentity(seenByAlpha, bravo);
    expectNoIdentity((await authed(alpha.token).get(AUCTIONS)).body, bravo);
    expectNoIdentity(alphaBids, bravo);
    // Its own bid history is its own: B's bid is not in it.
    expect(alphaBids.map((b) => b.amount)).not.toContain(toMinor('700.00'));
  });

  it('6–11: the server awards the highest bid, and only the winner reaches the placement', async () => {
    const { auction } = await openAuction();
    const alpha = await approvedVendor('Alpha Tools Private Limited');
    const bravo = await approvedVendor('Bravo Supplies Private Limited');

    await bid(alpha, auction._id, toMinor('600.00'));
    await bid(bravo, auction._id, toMinor('700.00'));

    // 6. The auction closes; 7. the highest bidder is the winner.
    await closeAndAward();
    const awarded = await SpaceAuction.findById(auction._id);
    expect(awarded.status).toBe(AUCTION_STATUS.AWARDED);
    expect(awarded.winner.toString()).toBe(bravo.seller._id.toString());
    expect(awarded.winningAmount).toBe(toMinor('700.00'));

    const booking = await SpaceBooking.findOne({ auction: auction._id });
    expect(booking.seller.toString()).toBe(bravo.seller._id.toString());
    expect(await SpaceBooking.countDocuments({ auction: auction._id })).toBe(1);

    // Outcomes, as each side sees them — the loser learns it lost, not who won.
    const bravoView = await view(bravo, auction._id);
    expect(bravoView.youWon).toBe(true);
    expect(bravoView.winningAmount).toBe(toMinor('700.00'));
    expect(bravoView.paymentDeadlineAt).toBeTruthy();

    const alphaView = await view(alpha, auction._id);
    expect(alphaView.status).toBe(AUCTION_STATUS.AWARDED);
    expect(alphaView.youWon).toBe(false);
    expect(alphaView.winningAmount).toBeNull();
    expect(alphaView.paymentDeadlineAt).toBeNull();
    expectNoIdentity(alphaView, bravo);
    const alphaBids = (await authed(alpha.token).get(`${AUCTIONS}/bids`)).body.data;
    expect(alphaBids[0].status).toBe(SPACE_BID_STATUS.LOST);

    // 8. The winner reaches the booking, and can start paying for it.
    const winnerList = (await authed(bravo.token).get(BOOKINGS)).body.data;
    expect(winnerList.map((b) => b.id)).toContain(booking._id.toString());
    expect((await authed(bravo.token).get(`${BOOKINGS}/${booking._id}`)).status).toBe(200);
    const winnerPays = await authed(bravo.token).post(`${BOOKINGS}/${booking._id}/payments`).send({});
    expect(winnerPays.status).toBe(201);
    expect(await SpacePayment.countDocuments({ booking: booking._id })).toBe(1);

    // 9. The loser has no booking, and cannot open the winner's.
    const loserList = (await authed(alpha.token).get(BOOKINGS)).body.data;
    expect(loserList).toHaveLength(0);
    const loserRoutes = [
      authed(alpha.token).get(`${BOOKINGS}/${booking._id}`),
      authed(alpha.token).get(`${BOOKINGS}/${booking._id}/payments`),
      authed(alpha.token).get(`${BOOKINGS}/payments/${winnerPays.body.data.payment.id}`),
      authed(alpha.token).get(`${BOOKINGS}/${booking._id}/content`),
    ];
    for (const res of await Promise.all(loserRoutes)) expect(res.status).toBe(404);

    // 10. The loser cannot pay for, or put creative on, the placement.
    const paymentsBefore = await SpacePayment.countDocuments({ booking: booking._id });
    expect((await authed(alpha.token).post(`${BOOKINGS}/${booking._id}/payments`).send({})).status).toBe(404);
    expect(
      (await authed(alpha.token).patch(`${BOOKINGS}/${booking._id}/content`).send({ headline: 'Mine now' }))
        .status,
    ).toBe(404);
    expect((await authed(alpha.token).post(`${BOOKINGS}/${booking._id}/content/submit`).send({})).status).toBe(404);

    // 11. A crafted request naming the winner changes nothing: the seller is
    // the SESSION's, never the body's. Refused at the boundary or as not found.
    const forged = await authed(alpha.token)
      .post(`${BOOKINGS}/${booking._id}/payments`)
      .send({ sellerId: bravo.seller._id.toString(), seller: bravo.seller._id.toString() });
    expect([400, 404]).toContain(forged.status);

    expect(await SpacePayment.countDocuments({ booking: booking._id })).toBe(paymentsBefore);
    const untouched = await SpaceBooking.findById(booking._id);
    expect(untouched.seller.toString()).toBe(bravo.seller._id.toString());
    expect(untouched.content?.headline ?? null).not.toBe('Mine now');
  });

  it('12: the campaign-ad product is unaffected — its vendor surface still answers', async () => {
    const vendor = await approvedVendor('Campaign Seller Private Limited');
    const res = await authed(vendor.token).get('/api/v1/vendor/ads/campaigns');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    // And the space auctions do not appear there: two products, two surfaces.
    expect(JSON.stringify(res.body)).not.toContain('HOME_HERO');
  });

  it('an unauthenticated caller reaches no part of either vendor surface', async () => {
    const { auction } = await openAuction();
    expect((await api().get(AUCTIONS)).status).toBe(401);
    expect((await api().post(`${AUCTIONS}/${auction._id}/bids`).send({ amount: RESERVE })).status).toBe(401);
    expect((await api().get(BOOKINGS)).status).toBe(401);
  });
});
