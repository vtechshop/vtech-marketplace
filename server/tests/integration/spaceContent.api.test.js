import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import env from '../../src/config/env.js';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig } from '../helpers/factories.js';
import {
  AUCTION_STATUS,
  BOOKING_APPROVAL_STATUS,
  BOOKING_DISPLAY_STATUS,
  BOOKING_PAYMENT_STATUS,
  CHANNELS,
  PRODUCT_STATUS,
  SPACE_PLACEMENT,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Product from '../../src/models/Product.js';
import SponsoredSpace from '../../src/models/SponsoredSpace.js';
import SpaceAuction from '../../src/models/SpaceAuction.js';
import SpaceBooking from '../../src/models/SpaceBooking.js';
import SpacePayment from '../../src/models/SpacePayment.js';
import spaceAuctionService from '../../src/services/spaceAuction.service.js';
import { signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';

/**
 * STEP 5 — the creative, and the gate in front of it.
 *
 * The questions, ordered by what they cost when the answer is wrong:
 *
 *   1. Can content be added before paying?            (no)
 *   2. Can a vendor advertise a product not theirs?   (no)
 *   3. Can approved creative be swapped afterwards?   (no — the snapshot)
 *   4. Can a vendor approve their own creative?       (no)
 *   5. Does a rejected revision take a live ad down?  (no)
 *
 * Assertions read the DATABASE after the fact. A handler that answers 200 while
 * writing something else is exactly the failure being tested for.
 */

const VENDOR = '/api/v1/vendor/ad-bookings';
const ADMIN = '/api/v1/admin/ad-bookings';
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

/** A published retail listing belonging to `seller`. */
async function publishedProduct(seller) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({ mrp: toMinor('599.00'), retailPrice: toMinor('499.00'), offerPrice: undefined }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  return product;
}

/**
 * A won booking, optionally paid — the two states everything here turns on.
 *
 * Driven through the real bid, sweep and webhook paths, so what is under test
 * is the booking the product would actually produce.
 */
async function wonBooking({ paid = false, contentSpec } = {}) {
  await ensureIndexes();

  const space = await SponsoredSpace.create({
    key: uniqueKey('HOME_HERO'),
    name: 'Home hero banner',
    placement: SPACE_PLACEMENT.HOME,
    slotCount: 1,
    reservePrice: 0,
    isActive: true,
    ...(contentSpec && { contentSpec }),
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

  const winner = await approvedSellerAccount();
  await authed(winner.token)
    .post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`)
    .send({ amount: PRICE });

  await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
  await spaceAuctionService.awardClosed({});

  let booking = await SpaceBooking.findOne({ auction: auction._id });

  if (paid) {
    const started = await authed(winner.token)
      .post(`${VENDOR}/${booking._id}/payments`)
      .send({});
    const payment = await SpacePayment.findById(started.body.data.payment.id);

    const body = JSON.stringify({
      id: `evt_${Math.random().toString(16).slice(2)}`,
      paymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
      currency: 'INR',
    });
    await api().post(WEBHOOK).set('x-mock-signature', signWebhookBody(body)).type('json').send(body);

    booking = await SpaceBooking.findById(booking._id);
  }

  const product = await publishedProduct(winner.seller);

  return { space, auction, winner, booking, product };
}

const patchContent = (token, bookingId, body) =>
  authed(token).patch(`${VENDOR}/${bookingId}/content`).send(body);

const submit = (token, bookingId) =>
  authed(token).post(`${VENDOR}/${bookingId}/content/submit`).send({});

/* ========================================================================== *
 * The payment gate
 * ========================================================================== */

describe('creative is behind payment, on the server', () => {
  it('an UNPAID booking refuses every content route', async () => {
    const { winner, booking, product } = await wonBooking({ paid: false });

    const patched = await patchContent(winner.token, booking._id, { productId: product.id });
    expect(patched.status).toBe(409);
    expect(patched.body.message).toMatch(/payment/i);

    expect((await submit(winner.token, booking._id)).status).toBe(409);

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.content, 'nothing was written').toBeNull();
    expect(stored.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.DRAFT);
  });

  it('a PAID booking accepts it', async () => {
    const { winner, booking, product } = await wonBooking({ paid: true });

    const res = await patchContent(winner.token, booking._id, {
      productId: product.id,
      headline: 'Winter tools sale',
      subtext: 'Up to 30% off',
      ctaUrl: '/products?category=winter-tools',
    });

    expect(res.status).toBe(200);

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.content.product.toString()).toBe(product.id);
    expect(stored.content.headline).toBe('Winter tools sale');
    expect(stored.approvalStatus, 'saving is not submitting').toBe(BOOKING_APPROVAL_STATUS.DRAFT);
    // The working copy is not what serves.
    expect(stored.approvedContent).toBeNull();
  });

  it('refuses a booking whose month has already run', async () => {
    const { winner, booking, product } = await wonBooking({ paid: true });

    await SpaceBooking.updateOne(
      { _id: booking._id },
      { $set: { periodEnd: new Date(Date.now() - DAY) } },
    );

    const res = await patchContent(winner.token, booking._id, { productId: product.id });
    expect(res.status).toBe(409);
    expect(res.body.errors?.[0]?.message).toBe('PERIOD_ELAPSED');
  });

  it('refuses a cancelled booking', async () => {
    const { winner, booking, product } = await wonBooking({ paid: true });

    await SpaceBooking.updateOne(
      { _id: booking._id },
      { $set: { displayStatus: BOOKING_DISPLAY_STATUS.CANCELLED } },
    );

    expect((await patchContent(winner.token, booking._id, { productId: product.id })).status).toBe(
      409,
    );
  });
});

/* ========================================================================== *
 * Ownership and product eligibility
 * ========================================================================== */

describe('a vendor may only advertise their own, sellable product', () => {
  it('another vendor cannot touch the booking at all — 404', async () => {
    const { booking, product } = await wonBooking({ paid: true });
    const stranger = await approvedSellerAccount();

    expect((await authed(stranger.token).get(`${VENDOR}/${booking._id}/content`)).status).toBe(404);
    expect((await patchContent(stranger.token, booking._id, { productId: product.id })).status).toBe(
      404,
    );
    expect((await submit(stranger.token, booking._id)).status).toBe(404);
  });

  it('refuses a product belonging to somebody else', async () => {
    const { winner, booking } = await wonBooking({ paid: true });
    const rival = await approvedSellerAccount();
    const theirs = await publishedProduct(rival.seller);

    const res = await patchContent(winner.token, booking._id, { productId: theirs.id });

    expect(res.status).toBe(400);
    expect(res.body.errors?.[0]?.message).toBe('PRODUCT_NOT_YOURS');
    expect((await SpaceBooking.findById(booking._id)).content).toBeNull();
  });

  it('refuses a product that is not published', async () => {
    const { winner, booking, product } = await wonBooking({ paid: true });

    await Product.updateOne({ _id: product._id }, { $set: { status: PRODUCT_STATUS.SUSPENDED } });

    const res = await patchContent(winner.token, booking._id, { productId: product.id });
    expect(res.status).toBe(400);
    expect(res.body.errors?.[0]?.message).toBe('PRODUCT_NOT_PUBLISHED');
  });

  it('refuses a product that is not on the retail storefront', async () => {
    const { winner, booking, product } = await wonBooking({ paid: true });

    await Product.updateOne({ _id: product._id }, { $set: { channels: [CHANNELS.B2B] } });

    const res = await patchContent(winner.token, booking._id, { productId: product.id });
    expect(res.status).toBe(400);
    expect(res.body.errors?.[0]?.message).toBe('PRODUCT_NOT_IN_CHANNEL');
  });

  it('refuses a malformed product id, and a forged one', async () => {
    const { winner, booking } = await wonBooking({ paid: true });

    expect((await patchContent(winner.token, booking._id, { productId: 'nope' })).status).toBe(422);

    const forged = await patchContent(winner.token, booking._id, {
      productId: '64b7f2a1c8e4a51234567890',
    });
    expect(forged.status).toBe(400);
    expect(forged.body.errors?.[0]?.message).toBe('PRODUCT_NOT_YOURS');
  });

  it('stores a REFERENCE, never a copy of the product', async () => {
    const { winner, booking, product } = await wonBooking({ paid: true });

    await patchContent(winner.token, booking._id, { productId: product.id });

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.content.product.toString()).toBe(product.id);
    // Nothing about the listing is duplicated onto the booking.
    for (const field of ['name', 'price', 'b2c', 'slug', 'images']) {
      expect(stored.content, `content must not copy ${field}`).not.toHaveProperty(field);
    }
  });
});

/* ========================================================================== *
 * The space's own requirements
 * ========================================================================== */

describe('the space decides what the creative must contain', () => {
  it('refuses submission with no product when the space requires one', async () => {
    const { winner, booking } = await wonBooking({ paid: true });

    await patchContent(winner.token, booking._id, { headline: 'Just words' });

    const res = await submit(winner.token, booking._id);
    expect(res.status).toBe(400);
    expect(res.body.errors?.some((e) => e.message === 'PRODUCT_REQUIRED')).toBe(true);
  });

  it('refuses submission with no image when the space requires one', async () => {
    const { winner, booking, product } = await wonBooking({
      paid: true,
      contentSpec: { requiresProduct: true, requiresImage: true },
    });

    await patchContent(winner.token, booking._id, { productId: product.id });

    const res = await submit(winner.token, booking._id);
    expect(res.status).toBe(400);
    expect(res.body.errors?.some((e) => e.message === 'IMAGE_REQUIRED')).toBe(true);

    await patchContent(winner.token, booking._id, {
      imageUrl: 'https://cdn.example.test/banner.png',
    });
    expect((await submit(winner.token, booking._id)).status).toBe(200);
  });

  it('refuses a headline longer than the space allows', async () => {
    const { winner, booking, product } = await wonBooking({
      paid: true,
      contentSpec: { requiresProduct: true, headlineMaxLength: 10 },
    });

    await patchContent(winner.token, booking._id, {
      productId: product.id,
      headline: 'Far too long to fit in this banner',
    });

    const res = await submit(winner.token, booking._id);
    expect(res.status).toBe(400);
    expect(res.body.errors?.some((e) => e.message === 'HEADLINE_TOO_LONG')).toBe(true);
  });

  it('refuses a headline at all when the space shows none', async () => {
    const { winner, booking, product } = await wonBooking({
      paid: true,
      contentSpec: { requiresProduct: true, headlineMaxLength: 0 },
    });

    await patchContent(winner.token, booking._id, { productId: product.id, headline: 'Hello' });

    const res = await submit(winner.token, booking._id);
    expect(res.status).toBe(400);
    // Said out loud rather than silently dropped: a vendor who wrote copy
    // deserves to know it will never appear.
    expect(res.body.errors?.some((e) => e.message === 'HEADLINE_NOT_SUPPORTED')).toBe(true);
  });

  it('refuses a non-https image or link at the boundary', async () => {
    const { winner, booking } = await wonBooking({ paid: true });

    expect(
      (await patchContent(winner.token, booking._id, { imageUrl: 'http://cdn.example.test/x.png' }))
        .status,
    ).toBe(422);
    expect(
      (await patchContent(winner.token, booking._id, { ctaUrl: 'javascript:alert(1)' })).status,
    ).toBe(422);
  });

  it('sends a shopper only to a page on this website, never another site', async () => {
    const { winner, booking } = await wonBooking({ paid: true });
    const platform = env.CORS_ORIGINS[0].replace(/\/+$/, '');

    for (const ctaUrl of [
      'https://example.test/offers',
      '//example.test/offers',
      '/\\example.test',
      'https://khirana.in.example.test/store/x',
      'ftp://example.test/x',
      'data:text/html,hi',
    ]) {
      const res = await patchContent(winner.token, booking._id, { ctaUrl });
      expect(res.status, ctaUrl).toBe(422);
    }

    for (const ctaUrl of ['/store/sellerone', '/products?category=x', `${platform}/store/sellerone`]) {
      const res = await patchContent(winner.token, booking._id, { ctaUrl });
      expect(res.status, `${ctaUrl}: ${JSON.stringify(res.body)}`).toBe(200);
      expect((await SpaceBooking.findById(booking._id)).content.ctaUrl).toBe(ctaUrl);
    }
  });
});

/* ========================================================================== *
 * Submission and moderation
 * ========================================================================== */

describe('the creative goes through a moderator, not the vendor', () => {
  async function submittedBooking(overrides = {}) {
    const fixture = await wonBooking({ paid: true, ...overrides });
    await patchContent(fixture.winner.token, fixture.booking._id, {
      productId: fixture.product.id,
      headline: 'Winter sale',
    });
    const res = await submit(fixture.winner.token, fixture.booking._id);
    if (res.status !== 200) {
      throw new Error(`submit fixture failed: ${res.status} ${JSON.stringify(res.body)}`);
    }
    return fixture;
  }

  it('submits, and submitting twice is idempotent', async () => {
    const { winner, booking } = await submittedBooking();

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.SUBMITTED);
    expect(stored.content.submittedAt).not.toBeNull();
    // Still nothing serving — approval is what writes the snapshot.
    expect(stored.approvedContent).toBeNull();

    expect((await submit(winner.token, booking._id)).status).toBe(200);
    const again = await SpaceBooking.findById(booking._id);
    expect(
      again.statusHistory.filter(
        (e) => e.axis === 'APPROVAL' && e.to === BOOKING_APPROVAL_STATUS.SUBMITTED,
      ),
    ).toHaveLength(1);
  });

  it('an ADMIN approves, and only then is a snapshot taken', async () => {
    const { booking, product } = await submittedBooking();
    const token = await adminToken();

    const res = await authed(token).post(`${ADMIN}/${booking._id}/content/approve`).send({});

    expect(res.status).toBe(200);

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.APPROVED);
    expect(stored.approvedAt).not.toBeNull();
    expect(stored.approvedBy).not.toBeNull();
    expect(stored.approvedContent.product.toString()).toBe(product.id);
    expect(stored.approvedContent.headline).toBe('Winter sale');
  });

  it('an ADMIN rejects with a reason, and a reason is required', async () => {
    const { booking } = await submittedBooking();
    const token = await adminToken();

    expect(
      (await authed(token).post(`${ADMIN}/${booking._id}/content/reject`).send({})).status,
    ).toBe(422);

    const res = await authed(token)
      .post(`${ADMIN}/${booking._id}/content/reject`)
      .send({ reason: 'The headline overstates the discount' });

    expect(res.status).toBe(200);

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.REJECTED);
    expect(stored.rejectionReason).toMatch(/overstates/i);
    expect(stored.approvedContent, 'nothing was ever approved').toBeNull();
  });

  it('a rejected vendor reworks and resubmits', async () => {
    const { winner, booking } = await submittedBooking();
    const token = await adminToken();

    await authed(token)
      .post(`${ADMIN}/${booking._id}/content/reject`)
      .send({ reason: 'Fix the headline' });

    // Editing answers the objection, so the booking returns to DRAFT.
    await patchContent(winner.token, booking._id, { headline: 'Winter sale on selected tools' });

    const reworked = await SpaceBooking.findById(booking._id);
    expect(reworked.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.DRAFT);
    expect(reworked.rejectionReason, 'the objection was answered').toBeNull();

    expect((await submit(winner.token, booking._id)).status).toBe(200);
    expect((await SpaceBooking.findById(booking._id)).approvalStatus).toBe(
      BOOKING_APPROVAL_STATUS.SUBMITTED,
    );

    const approved = await authed(token).post(`${ADMIN}/${booking._id}/content/approve`).send({});
    expect(approved.status).toBe(200);
    expect((await SpaceBooking.findById(booking._id)).approvedContent.headline).toBe(
      'Winter sale on selected tools',
    );
  });

  it('a VENDOR cannot approve or reject their own creative', async () => {
    const { winner, booking } = await submittedBooking();

    expect(
      (await authed(winner.token).post(`${ADMIN}/${booking._id}/content/approve`).send({})).status,
    ).toBe(403);
    expect(
      (await authed(winner.token)
        .post(`${ADMIN}/${booking._id}/content/reject`)
        .send({ reason: 'no' })).status,
    ).toBe(403);

    // And there is no vendor-side route for it either.
    expect(
      (await authed(winner.token).post(`${VENDOR}/${booking._id}/content/approve`).send({})).status,
    ).toBe(404);

    expect((await SpaceBooking.findById(booking._id)).approvalStatus).toBe(
      BOOKING_APPROVAL_STATUS.SUBMITTED,
    );
  });

  it('a customer cannot reach the moderation queue, and nor can the public', async () => {
    await submittedBooking();
    const customer = await registerAndLogin();

    expect((await authed(customer.token).get(`${ADMIN}/content`)).status).toBe(403);
    expect((await api().get(`${ADMIN}/content`)).status).toBe(401);
  });

  it('the queue lists what is awaiting review, with seller, space and month', async () => {
    const { winner, space, booking } = await submittedBooking();
    const token = await adminToken();

    const res = await authed(token).get(`${ADMIN}/content`);

    expect(res.status).toBe(200);
    const row = res.body.data.find((entry) => entry.id === booking._id.toString());
    expect(row).toBeTruthy();
    expect(row.sellerId).toBe(winner.seller._id.toString());
    expect(row.spaceId).toBe(space._id.toString());
    expect(row.period).toBe('2099-08');
    expect(row.winningAmount).toBe(PRICE);
    expect(row.content.headline).toBe('Winter sale');
  });

  it('refuses to approve creative that was never submitted', async () => {
    const { booking } = await wonBooking({ paid: true });
    const token = await adminToken();

    const res = await authed(token).post(`${ADMIN}/${booking._id}/content/approve`).send({});
    expect(res.status).toBe(409);
  });
});

/* ========================================================================== *
 * The snapshot
 * ========================================================================== */

describe('approved creative is frozen, and a revision does not replace it', () => {
  async function approvedBooking() {
    const fixture = await wonBooking({ paid: true });
    await patchContent(fixture.winner.token, fixture.booking._id, {
      productId: fixture.product.id,
      headline: 'Original approved copy',
    });
    await submit(fixture.winner.token, fixture.booking._id);

    const token = await adminToken();
    await authed(token).post(`${ADMIN}/${fixture.booking._id}/content/approve`).send({});

    return { ...fixture, token };
  }

  it('editing after approval changes the draft and NOT what is approved', async () => {
    const { winner, booking } = await approvedBooking();

    await patchContent(winner.token, booking._id, { headline: 'Sneaky replacement copy' });

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.content.headline).toBe('Sneaky replacement copy');
    // THE WHOLE POINT. What would serve is still what the moderator saw.
    expect(stored.approvedContent.headline).toBe('Original approved copy');
    // ...and the revision is back in the queue.
    expect(stored.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.SUBMITTED);
  });

  it('a REJECTED revision leaves the approved creative in place', async () => {
    const { winner, booking, token } = await approvedBooking();

    await patchContent(winner.token, booking._id, { headline: 'Something objectionable' });
    await authed(token)
      .post(`${ADMIN}/${booking._id}/content/reject`)
      .send({ reason: 'Not acceptable' });

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.REJECTED);
    // Declining a change must not take a live placement down.
    expect(stored.approvedContent.headline).toBe('Original approved copy');
  });

  it('re-approval replaces the snapshot', async () => {
    const { winner, booking, token } = await approvedBooking();

    await patchContent(winner.token, booking._id, { headline: 'Revised and reviewed' });
    await authed(token).post(`${ADMIN}/${booking._id}/content/approve`).send({});

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.APPROVED);
    expect(stored.approvedContent.headline).toBe('Revised and reviewed');
  });

  it('the vendor can see both the draft and what is still running', async () => {
    const { winner, booking } = await approvedBooking();

    await patchContent(winner.token, booking._id, { headline: 'Pending revision' });

    const res = await authed(winner.token).get(`${VENDOR}/${booking._id}/content`);

    expect(res.status).toBe(200);
    expect(res.body.data.content.headline).toBe('Pending revision');
    expect(res.body.data.approvedContent.headline).toBe('Original approved copy');
    expect(res.body.data.booking.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.SUBMITTED);
  });
});

/* ========================================================================== *
 * What STEP 5 still does NOT do
 * ========================================================================== */

describe('unreviewed creative never reaches the storefront', () => {
  /**
   * UPDATED IN STEP 6. Serving now exists, so this stopped being a question of
   * "is there a route" and became the only question that matters: does anything
   * a moderator has not seen ever reach a shopper. The serving rules themselves
   * are covered in `spaceServing.api.test.js`; this is the moderation side of
   * the same seam.
   */
  it('a paid but unapproved booking has no approved snapshot to serve', async () => {
    const { winner, booking, product } = await wonBooking({ paid: true });

    await patchContent(winner.token, booking._id, {
      productId: product.id,
      headline: 'Never reviewed',
    });
    await submit(winner.token, booking._id);

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.SUBMITTED);
    // The serving query keys on this field, so a null here is the whole reason
    // an unreviewed placement cannot run.
    expect(stored.approvedContent).toBeNull();
    expect(stored.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PAID);
  });

  it('there is still no public route that exposes a booking or a draft', async () => {
    const { booking } = await wonBooking({ paid: true });

    for (const path of [
      `/api/v1/spaces/booking/${booking._id}`,
      '/api/v1/catalog/sponsored-spaces',
      '/api/v1/ad-space/serve',
    ]) {
      // eslint-disable-next-line no-await-in-loop
      expect((await api().get(path)).status, `${path} must not exist`).toBe(404);
    }
  });
});
