import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import {
  AUCTION_STATUS,
  SPACE_BID_STATUS,
  SPACE_PLACEMENT,
  SELLER_STATUS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import SponsoredSpace from '../../src/models/SponsoredSpace.js';
import SpaceAuction from '../../src/models/SpaceAuction.js';
import SpaceBid from '../../src/models/SpaceBid.js';
import spaceAuctionService from '../../src/services/spaceAuction.service.js';
import {
  runAuctionHousekeeping,
  parseLimit,
  DEFAULT_LIMIT,
} from '../../scripts/auction-housekeeping.js';

/**
 * STEP 2 — the monthly placement auction.
 *
 * The questions, ordered by what they cost when the answer is wrong:
 *
 *   1. Can two vendors win the same space-month?      (no)
 *   2. Can a vendor learn who they are bidding against? (no — amount only)
 *   3. Can concurrent bids both become highest?        (no)
 *   4. Can a bid dodge the reserve or the increment?   (no)
 *   5. Does an unpaid winner lose the slot?            (yes, to the next bidder)
 *
 * Assertions read the DATABASE after the fact. A handler that answers 201 while
 * writing something else is exactly the failure being tested for.
 */

const VENDOR = '/api/v1/vendor/ad-auctions';
const ADMIN = '/api/v1/admin/ad-auctions';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** The configured default: ₹100. */
const INCREMENT = 10_000;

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

/**
 * Mongoose compiles models lazily and builds indexes in the BACKGROUND, so a
 * spec that depends on a unique index can outrun its creation — and then sees
 * two rows where the product rule allows one. `init()` resolves once the builds
 * for that model are done and is cached, so calling it from the fixtures costs
 * nothing after the first. The same reason `hardening.api.test.js` does it.
 *
 * Production does not rely on this at all: `autoIndex` is off there and these
 * indexes are created by migration 019.
 */
async function ensureIndexes() {
  await Promise.all([SponsoredSpace.init(), SpaceAuction.init(), SpaceBid.init()]);
}

async function makeSpace({ isActive = true, reservePrice = 0 } = {}) {
  await ensureIndexes();
  return SponsoredSpace.create({
    key: uniqueKey('HOME_HERO'),
    name: 'Home hero banner',
    placement: SPACE_PLACEMENT.HOME,
    slotCount: 1,
    reservePrice,
    isActive,
    // Who created the space is not what these specs are about, and the
    // database is cleaned between them — reading a User here made the fixture
    // depend on another test having run first.
    createdBy: new mongoose.Types.ObjectId(),
  });
}

/**
 * An auction with its window already open.
 *
 * Built directly rather than through the generator, because these specs need
 * exact control of the clock — the generator always schedules future months.
 */
async function openAuction({ reservePrice = 0, closesInHours = 48 } = {}) {
  const space = await makeSpace({ reservePrice });
  const now = new Date();

  const auction = await SpaceAuction.create({
    space: space._id,
    period: '2099-01',
    periodStart: new Date(now.getTime() + 30 * DAY),
    periodEnd: new Date(now.getTime() + 60 * DAY),
    bidsOpenAt: new Date(now.getTime() - HOUR),
    bidsCloseAt: new Date(now.getTime() + closesInHours * HOUR),
    status: AUCTION_STATUS.OPEN,
    reservePrice,
  });

  return { space, auction };
}

const bid = (token, auctionId, amount) =>
  authed(token).post(`${VENDOR}/${auctionId}/bids`).send({ amount });

/* ========================================================================== *
 * Generation
 * ========================================================================== */

describe('auctions are generated ahead for every active space', () => {
  it('creates three months for an ACTIVE space, and is idempotent', async () => {
    const space = await makeSpace();

    const first = await spaceAuctionService.generateUpcoming({ monthsAhead: 3 });
    expect(first.created).toBeGreaterThanOrEqual(3);

    const created = await SpaceAuction.find({ space: space._id }).sort({ period: 1 });
    expect(created).toHaveLength(3);
    expect(created.every((auction) => auction.status === AUCTION_STATUS.SCHEDULED)).toBe(true);

    // The months are the next three, in Asia/Kolkata, and each carries real
    // boundaries rather than a string alone.
    expect(created.map((a) => a.period)).toEqual(spaceAuctionService.upcomingPeriods(3));
    for (const auction of created) {
      expect(auction.periodStart.getTime()).toBeLessThan(auction.periodEnd.getTime());
      // Bidding must close BEFORE the month begins, or a winner has no time to pay.
      expect(auction.bidsCloseAt.getTime()).toBeLessThan(auction.periodStart.getTime());
    }

    // A second pass creates nothing: the unique index decides, not a pre-check.
    const second = await spaceAuctionService.generateUpcoming({ monthsAhead: 3 });
    expect(second.created).toBe(0);
    expect(await SpaceAuction.countDocuments({ space: space._id })).toBe(3);
  });

  it('generates NOTHING for a retired space', async () => {
    const retired = await makeSpace({ isActive: false });

    await spaceAuctionService.generateUpcoming({ monthsAhead: 3 });

    expect(await SpaceAuction.countDocuments({ space: retired._id })).toBe(0);
  });

  it('one space and one month can only ever have one auction', async () => {
    const space = await makeSpace();
    const { periodStart, periodEnd } = spaceAuctionService.periodBounds('2099-05');

    const row = {
      space: space._id,
      period: '2099-05',
      periodStart,
      periodEnd,
      bidsOpenAt: new Date(),
      bidsCloseAt: new Date(Date.now() + DAY),
      reservePrice: 0,
    };

    await SpaceAuction.create(row);
    // The database refuses the second, whatever the application believed.
    await expect(SpaceAuction.create(row)).rejects.toMatchObject({ code: 11000 });
  });
});

/* ========================================================================== *
 * Lifecycle
 * ========================================================================== */

describe('the auction lifecycle is the server’s to advance', () => {
  it('SCHEDULED becomes OPEN once the window arrives', async () => {
    const space = await makeSpace();
    await SpaceAuction.create({
      space: space._id,
      period: '2099-02',
      periodStart: new Date(Date.now() + 30 * DAY),
      periodEnd: new Date(Date.now() + 60 * DAY),
      bidsOpenAt: new Date(Date.now() - HOUR),
      bidsCloseAt: new Date(Date.now() + DAY),
      status: AUCTION_STATUS.SCHEDULED,
      reservePrice: 0,
    });

    const result = await spaceAuctionService.openDue({});
    expect(result.opened).toBeGreaterThanOrEqual(1);

    const fresh = await SpaceAuction.findOne({ space: space._id });
    expect(fresh.status).toBe(AUCTION_STATUS.OPEN);
  });

  it('OPEN becomes CLOSED once the window elapses, then awards the highest bid', async () => {
    const { auction } = await openAuction({ closesInHours: 1 });
    const supplier = await approvedSellerAccount();
    const rival = await approvedSellerAccount();

    expect((await bid(supplier.token, auction._id, toMinor('1000.00'))).status).toBe(201);
    expect((await bid(rival.token, auction._id, toMinor('1500.00'))).status).toBe(201);

    const later = new Date(Date.now() + 2 * HOUR);
    await spaceAuctionService.closeDue({ now: later });
    await spaceAuctionService.awardClosed({});

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.status).toBe(AUCTION_STATUS.AWARDED);
    expect(fresh.winner.toString()).toBe(rival.seller._id.toString());
    expect(fresh.winningAmount).toBe(toMinor('1500.00'));
    // The 48-hour clock starts at the award.
    expect(fresh.paymentDeadlineAt.getTime()).toBeGreaterThan(fresh.awardedAt.getTime());
    expect(fresh.winnerSettledAt, 'nobody has paid — payment does not exist yet').toBeNull();

    const bids = await SpaceBid.find({ auction: auction._id }).sort({ amount: 1 });
    expect(bids.map((b) => b.status)).toEqual([SPACE_BID_STATUS.LOST, SPACE_BID_STATUS.WON]);
  });

  it('goes UNSOLD when no bid reaches the reserve, and the slot stays empty', async () => {
    const { auction } = await openAuction({ reservePrice: toMinor('5000.00'), closesInHours: 1 });
    const supplier = await approvedSellerAccount();

    // Below the reserve is refused outright — it never becomes a bid at all.
    const low = await bid(supplier.token, auction._id, toMinor('1000.00'));
    expect(low.status).toBe(400);
    expect(await SpaceBid.countDocuments({ auction: auction._id })).toBe(0);

    await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
    await spaceAuctionService.awardClosed({});

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.status).toBe(AUCTION_STATUS.UNSOLD);
    expect(fresh.winner).toBeNull();
  });

  it('awards exactly ONE winner, however many passes run', async () => {
    const { auction } = await openAuction({ closesInHours: 1 });
    const a = await approvedSellerAccount();
    const b = await approvedSellerAccount();

    await bid(a.token, auction._id, toMinor('1000.00'));
    await bid(b.token, auction._id, toMinor('2000.00'));

    await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });

    // Three award passes racing. The conditional claim lets exactly one through.
    await Promise.all([
      spaceAuctionService.awardAuction(auction._id),
      spaceAuctionService.awardAuction(auction._id),
      spaceAuctionService.awardAuction(auction._id),
    ]);

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.status).toBe(AUCTION_STATUS.AWARDED);
    expect(fresh.awardAttempts, 'awarded once, not three times').toBe(1);
    expect(await SpaceBid.countDocuments({ auction: auction._id, status: SPACE_BID_STATUS.WON }))
      .toBe(1);
  });
});

/* ========================================================================== *
 * Bidding
 * ========================================================================== */

describe('bidding is open on amount and closed on identity', () => {
  it('accepts a valid bid and records it append-only', async () => {
    const { auction } = await openAuction();
    const supplier = await approvedSellerAccount();

    const res = await bid(supplier.token, auction._id, toMinor('1000.00'));

    expect(res.status).toBe(201);
    expect(res.body.data.bid.amount).toBe(toMinor('1000.00'));
    expect(res.body.data.bid.status).toBe(SPACE_BID_STATUS.PLACED);

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.highestBid.amount).toBe(toMinor('1000.00'));
    expect(fresh.highestBid.seller.toString()).toBe(supplier.seller._id.toString());
    expect(fresh.bidCount).toBe(1);
  });

  it('allows the same vendor to re-bid, keeping every row', async () => {
    const { auction } = await openAuction();
    const supplier = await approvedSellerAccount();

    expect((await bid(supplier.token, auction._id, toMinor('1000.00'))).status).toBe(201);
    expect((await bid(supplier.token, auction._id, toMinor('1200.00'))).status).toBe(201);

    const bids = await SpaceBid.find({ auction: auction._id }).sort({ placedAt: 1 });
    expect(bids, 'a raise is a new row, never an edit').toHaveLength(2);
    expect(bids[0].status).toBe(SPACE_BID_STATUS.OUTBID);
    expect(bids[1].status).toBe(SPACE_BID_STATUS.PLACED);

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.highestBid.amount).toBe(toMinor('1200.00'));
  });

  it('refuses the standing bidder a raise that does not clear the increment', async () => {
    const { auction } = await openAuction();
    const supplier = await approvedSellerAccount();

    await bid(supplier.token, auction._id, toMinor('1000.00'));

    const same = await bid(supplier.token, auction._id, toMinor('1000.00'));
    expect(same.status).toBe(400);
    expect(same.body.message).toMatch(/already the highest bidder/i);

    // One short of the increment is still refused...
    const short = await bid(supplier.token, auction._id, toMinor('1000.00') + INCREMENT - 1);
    expect(short.status).toBe(400);

    // ...and exactly the increment is accepted.
    const ok = await bid(supplier.token, auction._id, toMinor('1000.00') + INCREMENT);
    expect(ok.status).toBe(201);
  });

  it('refuses a rival bid below the minimum increment', async () => {
    const { auction } = await openAuction();
    const holder = await approvedSellerAccount();
    const rival = await approvedSellerAccount();

    await bid(holder.token, auction._id, toMinor('1000.00'));

    const res = await bid(rival.token, auction._id, toMinor('1000.00') + INCREMENT - 1);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/at least/i);

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.highestBid.seller.toString()).toBe(holder.seller._id.toString());
  });

  it('refuses a decimal amount at the boundary', async () => {
    const { auction } = await openAuction();
    const supplier = await approvedSellerAccount();

    const res = await bid(supplier.token, auction._id, 1000.5);

    expect(res.status).toBe(422);
    expect(await SpaceBid.countDocuments({ auction: auction._id })).toBe(0);
  });

  it('refuses a bid once the window has closed', async () => {
    const { auction } = await openAuction({ closesInHours: 1 });
    const supplier = await approvedSellerAccount();

    await SpaceAuction.updateOne(
      { _id: auction._id },
      { $set: { status: AUCTION_STATUS.CLOSED } },
    );

    const res = await bid(supplier.token, auction._id, toMinor('1000.00'));
    expect(res.status).toBe(409);
    expect(await SpaceBid.countDocuments({ auction: auction._id })).toBe(0);
  });

  it('refuses a bid from a seller who is no longer approved', async () => {
    const { auction } = await openAuction();
    const supplier = await approvedSellerAccount();

    await SellerProfile.updateOne(
      { _id: supplier.seller._id },
      { $set: { status: SELLER_STATUS.SUSPENDED } },
    );

    const res = await bid(supplier.token, auction._id, toMinor('1000.00'));
    expect(res.status).toBe(403);
  });

  it('CONCURRENT bids: exactly one becomes highest, and the money is coherent', async () => {
    const { auction } = await openAuction();
    const a = await approvedSellerAccount();
    const b = await approvedSellerAccount();
    const c = await approvedSellerAccount();

    // All three clear the reserve and the increment against an EMPTY auction,
    // so without the conditional claim all three could believe they led.
    const results = await Promise.all([
      bid(a.token, auction._id, toMinor('1000.00')),
      bid(b.token, auction._id, toMinor('1000.00')),
      bid(c.token, auction._id, toMinor('1000.00')),
    ]);

    const accepted = results.filter((res) => res.status === 201);
    const rejected = results.filter((res) => res.status === 409);

    expect(accepted.length, 'only one bid can take an empty lead at this amount').toBe(1);
    expect(rejected.length).toBe(2);

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.bidCount, 'the counter moved once per accepted bid').toBe(1);
    expect(fresh.highestBid.amount).toBe(toMinor('1000.00'));

    // Every attempt is still on the record — the losers as OUTBID.
    expect(await SpaceBid.countDocuments({ auction: auction._id })).toBe(3);
    expect(
      await SpaceBid.countDocuments({ auction: auction._id, status: SPACE_BID_STATUS.OUTBID }),
    ).toBe(2);
  });
});

/* ========================================================================== *
 * Privacy
 * ========================================================================== */

describe('a vendor sees the price, never the bidder', () => {
  it('publishes the highest AMOUNT and no identity anywhere in the payload', async () => {
    const { auction } = await openAuction();
    const holder = await approvedSellerAccount();
    const watcher = await approvedSellerAccount();

    await bid(holder.token, auction._id, toMinor('1000.00'));

    const res = await authed(watcher.token).get(`${VENDOR}/${auction._id}`);

    expect(res.status).toBe(200);
    expect(res.body.data.auction.highestBidAmount).toBe(toMinor('1000.00'));
    expect(res.body.data.auction.youAreHighestBidder).toBe(false);

    // Not merely absent from a named field — absent from the whole body.
    const body = JSON.stringify(res.body);
    expect(body).not.toContain(holder.seller._id.toString());
    expect(body).not.toContain(holder.user.id);
    expect(res.body.data.auction).not.toHaveProperty('highestBid');
    expect(res.body.data.auction).not.toHaveProperty('winnerId');
  });

  /**
   * The figure the screen offers and the figure the server enforces are the
   * same number.
   *
   * The vendor bidding UI shows `minimumNextBid`. If it were derived on the
   * client from `highestBidAmount` plus an increment of its own, the two would
   * part company the first time an administrator changed the increment, and a
   * vendor would be told to bid an amount that is then refused. These prove the
   * published figure IS the accepted one, at the boundary.
   */
  it('publishes the reserve as the minimum while nobody has bid', async () => {
    const { auction } = await openAuction();
    const watcher = await approvedSellerAccount();

    const res = await authed(watcher.token).get(`${VENDOR}/${auction._id}`);

    expect(res.status).toBe(200);
    expect(res.body.data.auction.highestBidAmount).toBeNull();
    expect(res.body.data.auction.minimumNextBid).toBe(auction.reservePrice);
  });

  it('publishes the standing bid plus the increment once bidding has started', async () => {
    const { auction } = await openAuction();
    const holder = await approvedSellerAccount();
    const watcher = await approvedSellerAccount();

    await bid(holder.token, auction._id, toMinor('1000.00'));

    const res = await authed(watcher.token).get(`${VENDOR}/${auction._id}`);
    expect(res.body.data.auction.minimumNextBid).toBe(toMinor('1000.00') + INCREMENT);
  });

  it('ACCEPTS a bid of exactly the published minimum, and refuses one paise less', async () => {
    const { auction } = await openAuction();
    const holder = await approvedSellerAccount();
    const rival = await approvedSellerAccount();

    await bid(holder.token, auction._id, toMinor('1000.00'));

    const shown = (await authed(rival.token).get(`${VENDOR}/${auction._id}`)).body.data.auction
      .minimumNextBid;

    const short = await bid(rival.token, auction._id, shown - 1);
    expect(short.status, 'one paise under the published figure was accepted').toBe(400);

    const exact = await bid(rival.token, auction._id, shown);
    expect(exact.status, 'the published figure itself was refused').toBe(201);
  });

  /**
   * The exact contract the vendor bidding screens bind to.
   *
   * `VendorAdAuctions.jsx` renders the space name, the placement, the month,
   * the close time, the leading amount, the minimum and the bid count; the
   * detail page adds `isBiddable` and `yourHighestBid`. A field quietly renamed
   * or dropped would leave the UI showing blanks with nothing failing, so the
   * shape is asserted here where a change to it has to be deliberate.
   */
  it('carries every field the vendor bidding screens render', async () => {
    const { auction, space } = await openAuction();
    const bidder = await approvedSellerAccount();
    await bid(bidder.token, auction._id, toMinor('1000.00'));

    const row = (await authed(bidder.token).get(VENDOR)).body.data.find(
      (item) => item.id === auction._id.toString(),
    );

    expect(row.space?.name, 'the space has no display name').toBe(space.name);
    expect(row.space?.placement).toBe('HOME');
    expect(row.period).toMatch(/^\d{4}-\d{2}$/);
    expect(row.periodStart).toBeTruthy();
    expect(row.bidsCloseAt).toBeTruthy();
    expect(row.status).toBe('OPEN');
    expect(row.isBiddable).toBe(true);
    expect(row.bidCount).toBeGreaterThan(0);
    expect(row.highestBidAmount).toBe(toMinor('1000.00'));
    expect(row.minimumNextBid).toBe(toMinor('1000.00') + INCREMENT);
    expect(row.youAreHighestBidder).toBe(true);

    const detail = (await authed(bidder.token).get(`${VENDOR}/${auction._id}`)).body.data.auction;
    expect(detail.yourHighestBid).toBe(toMinor('1000.00'));
    expect(detail.reservePrice).toBeTypeOf('number');
  });

  it('carries the minimum on the LIST as well as the detail', async () => {
    const { auction } = await openAuction();
    const holder = await approvedSellerAccount();
    await bid(holder.token, auction._id, toMinor('1000.00'));

    const res = await authed(holder.token).get(VENDOR);
    const row = res.body.data.find((item) => item.id === auction._id.toString());

    expect(row, 'the auction is missing from the vendor list').toBeTruthy();
    expect(row.minimumNextBid).toBe(toMinor('1000.00') + INCREMENT);
    // Still no identity, on the list shape too.
    expect(JSON.stringify(row)).not.toContain(holder.seller._id.toString());
  });

  it('tells a vendor when the standing bid is their OWN', async () => {
    const { auction } = await openAuction();
    const holder = await approvedSellerAccount();

    await bid(holder.token, auction._id, toMinor('1000.00'));

    const res = await authed(holder.token).get(`${VENDOR}/${auction._id}`);
    expect(res.body.data.auction.youAreHighestBidder).toBe(true);
    expect(res.body.data.auction.yourHighestBid).toBe(toMinor('1000.00'));
  });

  it('a vendor’s bid list contains only their own bids', async () => {
    const { auction } = await openAuction();
    const mine = await approvedSellerAccount();
    const theirs = await approvedSellerAccount();

    await bid(mine.token, auction._id, toMinor('1000.00'));
    await bid(theirs.token, auction._id, toMinor('1000.00') + INCREMENT);

    const res = await authed(mine.token).get(`${VENDOR}/bids`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].amount).toBe(toMinor('1000.00'));
    expect(JSON.stringify(res.body)).not.toContain(theirs.seller._id.toString());
  });

  it('there is no vendor route that returns the bid history', async () => {
    const { auction } = await openAuction();
    const supplier = await approvedSellerAccount();
    await bid(supplier.token, auction._id, toMinor('1000.00'));

    expect((await authed(supplier.token).get(`${VENDOR}/${auction._id}/bids`)).status).toBe(404);
  });

  it('an ADMINISTRATOR can see the full history, bidders included', async () => {
    const { auction } = await openAuction();
    const a = await approvedSellerAccount();
    const b = await approvedSellerAccount();

    await bid(a.token, auction._id, toMinor('1000.00'));
    await bid(b.token, auction._id, toMinor('1000.00') + INCREMENT);

    const token = await adminToken();
    const res = await authed(token).get(`${ADMIN}/${auction._id}/bids`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    // The one surface where identity is shown, and it is shown deliberately.
    expect(res.body.data.every((row) => row.sellerId)).toBe(true);
    expect(JSON.stringify(res.body)).toContain(a.seller._id.toString());

    const detail = await authed(token).get(`${ADMIN}/${auction._id}`);
    expect(detail.body.data.auction.highestBid.sellerId).toBe(b.seller._id.toString());
  });
});

/* ========================================================================== *
 * The unpaid winner
 * ========================================================================== */

describe('a winner who does not pay loses the slot', () => {
  it('expires the award after the deadline and awards the NEXT highest bidder', async () => {
    const { auction } = await openAuction({ closesInHours: 1 });
    const winner = await approvedSellerAccount();
    const runnerUp = await approvedSellerAccount();

    await bid(runnerUp.token, auction._id, toMinor('1000.00'));
    await bid(winner.token, auction._id, toMinor('2000.00'));

    await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
    await spaceAuctionService.awardClosed({});

    const awarded = await SpaceAuction.findById(auction._id);
    expect(awarded.winner.toString()).toBe(winner.seller._id.toString());

    // 49 hours later, still unsettled.
    const result = await spaceAuctionService.expireUnpaidAwards({
      now: new Date(Date.now() + 49 * HOUR),
    });

    expect(result.expired).toBe(1);
    expect(result.reAwarded).toBe(1);

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.status).toBe(AUCTION_STATUS.AWARDED);
    expect(fresh.winner.toString(), 'the slot passed to the runner-up').toBe(
      runnerUp.seller._id.toString(),
    );
    expect(fresh.winningAmount).toBe(toMinor('1000.00'));
    expect(fresh.awardAttempts).toBe(2);

    // The lapsed bid cannot win again.
    const bids = await SpaceBid.find({ auction: auction._id });
    const lapsed = bids.find((b) => b.seller.toString() === winner.seller._id.toString());
    expect(lapsed.status).toBe(SPACE_BID_STATUS.EXPIRED_UNPAID);
  });

  it('goes UNSOLD when the only bidder lapses', async () => {
    const { auction } = await openAuction({ closesInHours: 1 });
    const only = await approvedSellerAccount();

    await bid(only.token, auction._id, toMinor('1000.00'));
    await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
    await spaceAuctionService.awardClosed({});

    const result = await spaceAuctionService.expireUnpaidAwards({
      now: new Date(Date.now() + 49 * HOUR),
    });

    expect(result.expired).toBe(1);
    expect(result.unsold).toBe(1);

    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.status).toBe(AUCTION_STATUS.UNSOLD);
    expect(fresh.winner).toBeNull();
  });

  it('does NOT expire an award that has been settled', async () => {
    const { auction } = await openAuction({ closesInHours: 1 });
    const winner = await approvedSellerAccount();

    await bid(winner.token, auction._id, toMinor('1000.00'));
    await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
    await spaceAuctionService.awardClosed({});

    // The seam the payment step will set. Nothing else about payment exists.
    await SpaceAuction.updateOne({ _id: auction._id }, { $set: { winnerSettledAt: new Date() } });

    const result = await spaceAuctionService.expireUnpaidAwards({
      now: new Date(Date.now() + 49 * HOUR),
    });

    expect(result.expired).toBe(0);
    const fresh = await SpaceAuction.findById(auction._id);
    expect(fresh.status).toBe(AUCTION_STATUS.AWARDED);
    expect(fresh.winner.toString()).toBe(winner.seller._id.toString());
  });

  it('leaves an award alone before its deadline', async () => {
    const { auction } = await openAuction({ closesInHours: 1 });
    const winner = await approvedSellerAccount();

    await bid(winner.token, auction._id, toMinor('1000.00'));
    await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
    await spaceAuctionService.awardClosed({});

    const result = await spaceAuctionService.expireUnpaidAwards({
      now: new Date(Date.now() + 12 * HOUR),
    });

    expect(result.expired).toBe(0);
    expect((await SpaceAuction.findById(auction._id)).status).toBe(AUCTION_STATUS.AWARDED);
  });
});

/* ========================================================================== *
 * Authorization
 * ========================================================================== */

describe('who may bid, and who may watch', () => {
  it('a customer cannot reach the vendor auction surface', async () => {
    const { auction } = await openAuction();
    const customer = await registerAndLogin();

    expect((await authed(customer.token).get(VENDOR)).status).toBe(403);
    expect((await authed(customer.token).get(`${VENDOR}/${auction._id}`)).status).toBe(403);
    expect((await bid(customer.token, auction._id, toMinor('1000.00'))).status).toBe(403);
  });

  it('a vendor cannot reach the admin auction surface', async () => {
    const { auction } = await openAuction();
    const supplier = await approvedSellerAccount();

    expect((await authed(supplier.token).get(ADMIN)).status).toBe(403);
    expect((await authed(supplier.token).get(`${ADMIN}/${auction._id}`)).status).toBe(403);
    expect((await authed(supplier.token).get(`${ADMIN}/${auction._id}/bids`)).status).toBe(403);
    expect(
      (await authed(supplier.token).post(`${ADMIN}/${auction._id}/close`).send({})).status,
    ).toBe(403);
    expect(
      (await authed(supplier.token).post(`${ADMIN}/${auction._id}/award`).send({})).status,
    ).toBe(403);
  });

  it('none of it is public', async () => {
    const { auction } = await openAuction();

    expect((await api().get(VENDOR)).status).toBe(401);
    expect((await api().get(ADMIN)).status).toBe(401);
    expect((await api().post(`${VENDOR}/${auction._id}/bids`).send({ amount: 1 })).status).toBe(401);
  });

  it('an administrator can close and award early, through the same path', async () => {
    const { auction } = await openAuction();
    const supplier = await approvedSellerAccount();
    await bid(supplier.token, auction._id, toMinor('1000.00'));

    const token = await adminToken();

    const closed = await authed(token).post(`${ADMIN}/${auction._id}/close`).send({});
    expect(closed.status).toBe(200);
    expect(closed.body.data.auction.status).toBe(AUCTION_STATUS.CLOSED);

    const awarded = await authed(token).post(`${ADMIN}/${auction._id}/award`).send({});
    expect(awarded.status).toBe(200);
    expect(awarded.body.data.auction.winnerId).toBe(supplier.seller._id.toString());
  });

  it('an administrator can cancel, and live bids are recorded as lost', async () => {
    const { auction } = await openAuction();
    const supplier = await approvedSellerAccount();
    await bid(supplier.token, auction._id, toMinor('1000.00'));

    const token = await adminToken();
    const res = await authed(token)
      .post(`${ADMIN}/${auction._id}/cancel`)
      .send({ reason: 'Placement withdrawn' });

    expect(res.status).toBe(200);
    expect(res.body.data.auction.status).toBe(AUCTION_STATUS.CANCELLED);

    const bids = await SpaceBid.find({ auction: auction._id });
    expect(bids, 'the bid is kept, not deleted').toHaveLength(1);
    expect(bids[0].status).toBe(SPACE_BID_STATUS.LOST);

    // ...and bidding is over.
    expect((await bid(supplier.token, auction._id, toMinor('5000.00'))).status).toBe(409);
  });
});

/* ========================================================================== *
 * Housekeeping
 * ========================================================================== */

/* ========================================================================== *
 * Generation at any point in the month
 *
 * The month-end defect: generating in the last `bidCloseLeadDays` of a month
 * used to create next month's auction with its bidding window already over, so
 * it could never open and that month could never be sold. Every case below
 * passes an explicit `now` to the service — a test fixture, not production
 * logic — so each lands on the calendar edge it is about, whatever the date the
 * suite happens to run on.
 * ========================================================================== */

describe('auctions are generated for a biddable window, at any point in the month', () => {
  const LEAD_DAYS = 7; // the platform default, which these specs do not change

  /** Generate at `now`, then open at `now`: what a single housekeeping pass does. */
  async function generateAndOpenAt(now) {
    const space = await makeSpace();
    const generated = await spaceAuctionService.generateUpcoming({ monthsAhead: 3, now });
    const opened = await spaceAuctionService.openDue({ now });
    const auctions = await SpaceAuction.find({ space: space._id }).sort({ period: 1 });
    return { generated, opened, auctions };
  }

  function expectBiddableAt(auctions, now) {
    for (const auction of auctions) {
      const { periodStart } = spaceAuctionService.periodBounds(auction.period);
      // Closes exactly LEAD_DAYS before its month begins...
      expect(auction.bidsCloseAt.getTime()).toBe(periodStart.getTime() - LEAD_DAYS * DAY);
      // ...and that is still in the future: never born closed.
      expect(auction.bidsCloseAt.getTime()).toBeGreaterThan(now.getTime());
      expect(auction.status).toBe(AUCTION_STATUS.OPEN);
    }
  }

  it('mid-month: the next three months, all open for bidding', async () => {
    const now = new Date('2026-03-10T06:00:00.000Z');
    const { generated, opened, auctions } = await generateAndOpenAt(now);

    expect(auctions.map((a) => a.period)).toEqual(['2026-04', '2026-05', '2026-06']);
    expect(generated.created).toBe(3);
    expect(opened.opened).toBe(3);
    expectBiddableAt(auctions, now);
  });

  it('in the last seven days of a month: skips the month already past its close, still yields three', async () => {
    // 28 March: April's bidding closed on 25 March (1 April minus 7 days, IST).
    const now = new Date('2026-03-28T06:00:00.000Z');
    const { generated, opened, auctions } = await generateAndOpenAt(now);

    expect(auctions.map((a) => a.period)).toEqual(['2026-05', '2026-06', '2026-07']);
    expect(auctions.some((a) => a.period === '2026-04')).toBe(false);
    expect(generated.created).toBe(3);
    expect(opened.opened).toBe(3);
    expectBiddableAt(auctions, now);
  });

  it('one moment before a close, that month is still generated and opens', async () => {
    const aprilClose = spaceAuctionService.bidsCloseFor('2026-04', LEAD_DAYS);
    const now = new Date(aprilClose.getTime() - 60_000);
    const { auctions } = await generateAndOpenAt(now);

    expect(auctions[0].period).toBe('2026-04');
    expectBiddableAt(auctions, now);
  });

  it('at the close itself, that month is no longer generated', async () => {
    const now = spaceAuctionService.bidsCloseFor('2026-04', LEAD_DAYS);
    const { auctions } = await generateAndOpenAt(now);

    expect(auctions.map((a) => a.period)).toEqual(['2026-05', '2026-06', '2026-07']);
    expectBiddableAt(auctions, now);
  });

  it('a generated auction closes at its intended time — not a moment before', async () => {
    const now = new Date('2026-03-28T06:00:00.000Z');
    const { auctions } = await generateAndOpenAt(now);
    const first = auctions[0];

    const early = await spaceAuctionService.closeDue({
      now: new Date(first.bidsCloseAt.getTime() - 1),
    });
    expect(early.closed).toBe(0);
    expect((await SpaceAuction.findById(first._id)).status).toBe(AUCTION_STATUS.OPEN);

    await spaceAuctionService.closeDue({ now: first.bidsCloseAt });
    expect([AUCTION_STATUS.CLOSED, AUCTION_STATUS.UNSOLD]).toContain(
      (await SpaceAuction.findById(first._id)).status,
    );
  });

  it('across the year boundary in early December: January of the next year leads', async () => {
    const now = new Date('2026-12-10T06:00:00.000Z');
    const { auctions } = await generateAndOpenAt(now);

    expect(auctions.map((a) => a.period)).toEqual(['2027-01', '2027-02', '2027-03']);
    // January 2027 begins at midnight IST — 18:30 UTC on 31 December 2026.
    expect(auctions[0].periodStart.toISOString()).toBe('2026-12-31T18:30:00.000Z');
    expectBiddableAt(auctions, now);
  });

  it('across the year boundary in the last days of December: skips January, starts at February', async () => {
    const now = new Date('2026-12-27T06:00:00.000Z');
    const { auctions } = await generateAndOpenAt(now);

    expect(auctions.map((a) => a.period)).toEqual(['2027-02', '2027-03', '2027-04']);
    expectBiddableAt(auctions, now);
  });

  it('the period list honours a configured lead time', () => {
    const now = new Date('2026-03-28T06:00:00.000Z');
    expect(spaceAuctionService.upcomingPeriods(3, now, { bidCloseLeadDays: 0 })).toEqual([
      '2026-04',
      '2026-05',
      '2026-06',
    ]);
    expect(spaceAuctionService.upcomingPeriods(3, now, { bidCloseLeadDays: 7 })).toEqual([
      '2026-05',
      '2026-06',
      '2026-07',
    ]);
  });
});

describe('the auction housekeeping script', () => {
  it('is importable without running or connecting to anything', () => {
    expect(typeof runAuctionHousekeeping).toBe('function');
    expect(DEFAULT_LIMIT).toBe(200);
  });

  it('reads --limit, and refuses to turn a typo into a no-op', () => {
    expect(parseLimit(['--limit=50'])).toBe(50);
    expect(parseLimit(['--limit=oops'])).toBe(DEFAULT_LIMIT);
    expect(parseLimit(['--limit=0'])).toBe(DEFAULT_LIMIT);
    expect(parseLimit([])).toBe(DEFAULT_LIMIT);
  });

  it('carries an auction from generation to open in a single pass', async () => {
    const space = await makeSpace();

    const result = await runAuctionHousekeeping({});

    expect(result.action).toBe('SPACE_AUCTION_HOUSEKEEPING');
    expect(result.generated).toBeGreaterThanOrEqual(3);
    // Generated with `bidsOpenAt: now`, so the same pass opens them.
    expect(result.opened).toBeGreaterThanOrEqual(3);

    const auctions = await SpaceAuction.find({ space: space._id });
    expect(auctions).toHaveLength(3);
    expect(auctions.every((a) => a.status === AUCTION_STATUS.OPEN)).toBe(true);
  });

  it('is idempotent: a second pass finds nothing new to generate', async () => {
    await makeSpace();

    await runAuctionHousekeeping({});
    const second = await runAuctionHousekeeping({});

    expect(second.generated).toBe(0);
    expect(second.opened).toBe(0);
  });
});

/* ========================================================================== *
 * What this step deliberately does NOT build
 * ========================================================================== */

describe('STEP 2 STOPS AT THE AWARD', () => {
  /**
   * UPDATED IN STEP 3. Bookings now exist and are covered by
   * `spaceBookings.api.test.js`; what this still pins is PAYMENT and CONTENT,
   * which remain unbuilt. Leaving the old list here would have kept passing
   * while asserting something that had stopped being true.
   */
  it('exposes no payment or content surface yet', async () => {
    const token = await adminToken();

    for (const path of [
      '/api/v1/admin/space-payments',
      '/api/v1/vendor/space-payments',
      '/api/v1/vendor/ad-payments',
      '/api/v1/vendor/ad-content',
    ]) {
      // eslint-disable-next-line no-await-in-loop
      expect((await authed(token).get(path)).status, `${path} should not exist yet`).toBe(404);
    }
  });

  it('a winning auction carries no product, payment or booking', async () => {
    const { auction } = await openAuction({ closesInHours: 1 });
    const supplier = await approvedSellerAccount();

    await bid(supplier.token, auction._id, toMinor('1000.00'));
    await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
    await spaceAuctionService.awardClosed({});

    const token = await adminToken();
    const res = await authed(token).get(`${ADMIN}/${auction._id}`);

    for (const field of ['product', 'productId', 'payment', 'paymentId', 'booking', 'content']) {
      expect(res.body.data.auction, `an auction must not carry ${field}`).not.toHaveProperty(field);
    }
  });
});
