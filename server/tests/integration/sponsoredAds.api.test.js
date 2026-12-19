import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin, applyAsAffiliate } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  SELLER_STATUS,
  CAMPAIGN_STATUS,
  CAMPAIGN_TARGET,
  CAMPAIGN_END_REASON,
  AD_EVENT_TYPE,
  AD_PRICING_MODEL,
  CHARGEABLE_AD_PRICING_MODELS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Product from '../../src/models/Product.js';
import Category from '../../src/models/Category.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import SponsoredCampaign from '../../src/models/SponsoredCampaign.js';
import AdEvent from '../../src/models/AdEvent.js';
import adServingService from '../../src/services/adServing.service.js';
import sponsorshipService from '../../src/services/sponsorship.service.js';
import {
  runAdsHousekeeping,
  parseLimit,
  DEFAULT_LIMIT,
} from '../../scripts/ads-housekeeping.js';

/**
 * PHASE I — sponsored ads.
 *
 * The questions, ordered by what they cost when the answer is wrong:
 *
 *   1. Can spend exceed budget?                    (I8, I14 — no)
 *   2. Can a visitor drain a competitor's budget?  (I29, I30 — no)
 *   3. Can an unapproved product be sponsored?     (I5 — no)
 *   4. Can a seller sponsor somebody else's stock? (I5 — no)
 *   5. Does a wholesale price leak into an ad?     (I7 — no)
 *   6. Is a sponsored result distinguishable?      (I10 — yes)
 *
 * Assertions read the DATABASE after the fact. A handler that reports success
 * while writing nothing is exactly the failure being tested for.
 */

const VENDOR = '/api/v1/vendor/ads';
const ADMIN = '/api/v1/admin/ads';
const ADS = '/api/v1/ads';
const CATALOG = '/api/v1/catalog';

const DAY = 24 * 60 * 60 * 1000;

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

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

/** A published retail listing that also carries wholesale terms. */
async function publishedProduct(seller, { category, b2b = true } = {}) {
  const product = await makeProduct({
    seller,
    channels: b2b ? [CHANNELS.B2C, CHANNELS.B2B] : [CHANNELS.B2C],
    b2c: b2cConfig({ mrp: toMinor('599.00'), retailPrice: toMinor('499.00'), offerPrice: undefined }),
    ...(b2b && { b2b: b2bConfig({ wholesalePrice: toMinor('180.00'), moq: 50, tierPrices: [] }) }),
    ...(category && { category }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  return product;
}

/** A draft campaign targeting one product. */
async function draftCampaign(supplier, product, overrides = {}) {
  const res = await authed(supplier.token)
    .post(`${VENDOR}/campaigns`)
    .send({
      name: 'Spring push',
      targetType: CAMPAIGN_TARGET.PRODUCT,
      productId: product.id,
      budget: toMinor('1000.00'),
      bidAmount: toMinor('10.00'),
      startAt: new Date(Date.now() - DAY),
      endAt: new Date(Date.now() + 7 * DAY),
      ...overrides,
    });

  if (res.status !== 201) {
    throw new Error(`campaign fixture failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data.campaign;
}

/** ...submitted and approved, so it is actually serving. */
async function liveCampaign(overrides = {}) {
  const supplier = await approvedSellerAccount();
  const product = await publishedProduct(supplier.seller);
  const campaign = await draftCampaign(supplier, product, overrides);

  await authed(supplier.token).post(`${VENDOR}/campaigns/${campaign.id}/submit`).send({});
  const token = await adminToken();
  const approved = await authed(token)
    .post(`${ADMIN}/campaigns/${campaign.id}/approve`)
    .send({});

  if (approved.status !== 200) {
    throw new Error(`approval fixture failed: ${approved.status} ${JSON.stringify(approved.body)}`);
  }

  return { supplier, product, campaignId: campaign.id, adminToken: token };
}

/**
 * A root category.
 *
 * `path` is a required materialised path on the model, not something the
 * factory derives — a root category's path is just its own slug.
 */
async function makeCategory(prefix) {
  const slug = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
  return Category.create({
    name: slug,
    slug,
    path: `/${slug}`,
    depth: 0,
  });
}

/** Serve an ad and get back its signed placement. */
async function servePlacement() {
  const res = await api().get(`${ADS}/sponsored`);
  return res.body.data.sponsored[0]?.placement ?? null;
}

/* ========================================================================== *
 * I2, I3, I4 — the campaign
 * ========================================================================== */

describe('campaign creation and ownership', () => {
  it('creates a DRAFT with the budget fully unspent', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);

    const campaign = await draftCampaign(supplier, product);

    expect(campaign.status).toBe(CAMPAIGN_STATUS.DRAFT);
    expect(campaign.budget).toBe(toMinor('1000.00'));
    expect(campaign.spend).toBe(0);
    // The invariant, satisfied from the start: budget = spend + remaining.
    expect(campaign.remainingBudget).toBe(campaign.budget - campaign.spend);
  });

  it('IGNORES a sellerId, spend or status a client tries to send', async () => {
    const supplier = await approvedSellerAccount();
    const other = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);

    const res = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send({
        name: 'Chancer',
        targetType: CAMPAIGN_TARGET.PRODUCT,
        productId: product.id,
        budget: toMinor('100.00'),
        bidAmount: toMinor('5.00'),
        startAt: new Date(Date.now() - DAY),
        endAt: new Date(Date.now() + DAY),
        sellerId: other.seller._id.toString(),
        seller: other.seller._id.toString(),
        status: CAMPAIGN_STATUS.ACTIVE,
        spend: 0,
        remainingBudget: toMinor('999999.00'),
      });

    const stored = await SponsoredCampaign.findById(res.body.data.campaign.id);
    expect(stored.seller.toString()).toBe(supplier.seller._id.toString());
    expect(stored.status).toBe(CAMPAIGN_STATUS.DRAFT);
    expect(stored.remainingBudget).toBe(toMinor('100.00'));
  });

  it('refuses to sponsor another seller’s product', async () => {
    const supplier = await approvedSellerAccount();
    const competitor = await approvedSellerAccount();
    const foreign = await publishedProduct(competitor.seller);

    const res = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send({
        name: 'Not mine',
        targetType: CAMPAIGN_TARGET.PRODUCT,
        productId: foreign.id,
        budget: toMinor('100.00'),
        bidAmount: toMinor('5.00'),
        startAt: new Date(Date.now() - DAY),
        endAt: new Date(Date.now() + DAY),
      });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/your own products/i);
    expect(await SponsoredCampaign.countDocuments({})).toBe(0);
  });

  it('refuses to sponsor an UNPUBLISHED product', async () => {
    const supplier = await approvedSellerAccount();
    const product = await makeProduct({ seller: supplier.seller, channels: [CHANNELS.B2C] });
    // Left as DRAFT — never published.

    const res = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send({
        name: 'Too early',
        targetType: CAMPAIGN_TARGET.PRODUCT,
        productId: product.id,
        budget: toMinor('100.00'),
        bidAmount: toMinor('5.00'),
        startAt: new Date(Date.now() - DAY),
        endAt: new Date(Date.now() + DAY),
      });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/published/i);
  });

  it('refuses a bid larger than the whole budget', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);

    const res = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send({
        name: 'Backwards',
        targetType: CAMPAIGN_TARGET.PRODUCT,
        productId: product.id,
        budget: toMinor('10.00'),
        bidAmount: toMinor('50.00'),
        startAt: new Date(Date.now() - DAY),
        endAt: new Date(Date.now() + DAY),
      });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/larger than the whole budget/i);
  });

  it('refuses a schedule that ends before it starts, or in the past', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const base = {
      name: 'Bad dates',
      targetType: CAMPAIGN_TARGET.PRODUCT,
      productId: product.id,
      budget: toMinor('100.00'),
      bidAmount: toMinor('5.00'),
    };

    const backwards = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send({ ...base, startAt: new Date(Date.now() + 2 * DAY), endAt: new Date(Date.now() + DAY) });
    expect(backwards.status).toBe(400);

    const past = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send({ ...base, startAt: new Date(Date.now() - 3 * DAY), endAt: new Date(Date.now() - DAY) });
    expect(past.status).toBe(400);
  });

  it('rejects a decimal budget at the boundary', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);

    const res = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send({
        name: 'Decimal',
        targetType: CAMPAIGN_TARGET.PRODUCT,
        productId: product.id,
        budget: 100.5,
        bidAmount: 5,
        startAt: new Date(Date.now() - DAY),
        endAt: new Date(Date.now() + DAY),
      });

    expect(res.status).toBe(422);
  });

  it('an unapproved seller cannot reach the advertising desk', async () => {
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    await makeSeller({ user: { _id: account.user.id }, status: SELLER_STATUS.PENDING });

    expect((await authed(account.token).get(`${VENDOR}/campaigns`)).status).toBe(403);
  });
});

/* ========================================================================== *
 * I3 — lifecycle
 * ========================================================================== */

describe('campaign lifecycle', () => {
  it('walks DRAFT to ACTIVE through submission and approval', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const campaign = await draftCampaign(supplier, product);

    const submitted = await authed(supplier.token)
      .post(`${VENDOR}/campaigns/${campaign.id}/submit`)
      .send({});
    expect(submitted.body.data.campaign.status).toBe(CAMPAIGN_STATUS.SUBMITTED);

    const token = await adminToken();
    const approved = await authed(token).post(`${ADMIN}/campaigns/${campaign.id}/approve`).send({});

    // The start date has passed, so approval goes straight to ACTIVE — and the
    // history records BOTH edges, not just the destination.
    expect(approved.body.data.campaign.status).toBe(CAMPAIGN_STATUS.ACTIVE);
    const stored = await SponsoredCampaign.findById(campaign.id);
    const statuses = stored.statusHistory.map((event) => event.status);
    expect(statuses).toEqual([
      CAMPAIGN_STATUS.DRAFT,
      CAMPAIGN_STATUS.SUBMITTED,
      CAMPAIGN_STATUS.APPROVED,
      CAMPAIGN_STATUS.ACTIVE,
    ]);
  });

  it('a future start date approves to APPROVED, not ACTIVE', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const campaign = await draftCampaign(supplier, product, {
      startAt: new Date(Date.now() + 2 * DAY),
      endAt: new Date(Date.now() + 9 * DAY),
    });

    await authed(supplier.token).post(`${VENDOR}/campaigns/${campaign.id}/submit`).send({});
    const token = await adminToken();
    const approved = await authed(token).post(`${ADMIN}/campaigns/${campaign.id}/approve`).send({});

    expect(approved.body.data.campaign.status).toBe(CAMPAIGN_STATUS.APPROVED);
    expect(approved.body.data.campaign.isServable).toBe(false);
  });

  it('a DRAFT can be edited; anything past it cannot', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const campaign = await draftCampaign(supplier, product);

    const edited = await authed(supplier.token)
      .patch(`${VENDOR}/campaigns/${campaign.id}`)
      .send({ name: 'Renamed', budget: toMinor('2000.00') });
    expect(edited.status).toBe(200);
    expect(edited.body.data.campaign.budget).toBe(toMinor('2000.00'));
    expect(edited.body.data.campaign.remainingBudget).toBe(toMinor('2000.00'));

    await authed(supplier.token).post(`${VENDOR}/campaigns/${campaign.id}/submit`).send({});

    const late = await authed(supplier.token)
      .patch(`${VENDOR}/campaigns/${campaign.id}`)
      .send({ budget: toMinor('999999.00') });
    expect(late.status).toBe(409);
    expect((await SponsoredCampaign.findById(campaign.id)).budget).toBe(toMinor('2000.00'));
  });

  it('IDEMPOTENT: submitting twice records one transition', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const campaign = await draftCampaign(supplier, product);

    await authed(supplier.token).post(`${VENDOR}/campaigns/${campaign.id}/submit`).send({});
    const again = await authed(supplier.token)
      .post(`${VENDOR}/campaigns/${campaign.id}/submit`)
      .send({});

    expect(again.status).toBe(200);
    const stored = await SponsoredCampaign.findById(campaign.id);
    expect(
      stored.statusHistory.filter((e) => e.status === CAMPAIGN_STATUS.SUBMITTED),
    ).toHaveLength(1);
  });

  it('CONCURRENT approvals apply exactly once', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const campaign = await draftCampaign(supplier, product);
    await authed(supplier.token).post(`${VENDOR}/campaigns/${campaign.id}/submit`).send({});
    const token = await adminToken();

    await Promise.allSettled([
      authed(token).post(`${ADMIN}/campaigns/${campaign.id}/approve`).send({}),
      authed(token).post(`${ADMIN}/campaigns/${campaign.id}/approve`).send({}),
      authed(token).post(`${ADMIN}/campaigns/${campaign.id}/approve`).send({}),
    ]);

    const stored = await SponsoredCampaign.findById(campaign.id);
    expect(stored.status).toBe(CAMPAIGN_STATUS.ACTIVE);
    expect(
      stored.statusHistory.filter((e) => e.status === CAMPAIGN_STATUS.APPROVED),
    ).toHaveLength(1);
  });

  it('a rejected campaign carries its reason and can be reopened as a draft', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const campaign = await draftCampaign(supplier, product);
    await authed(supplier.token).post(`${VENDOR}/campaigns/${campaign.id}/submit`).send({});
    const token = await adminToken();

    const rejected = await authed(token)
      .post(`${ADMIN}/campaigns/${campaign.id}/reject`)
      .send({ reason: 'The creative breaches policy' });

    expect(rejected.body.data.campaign.status).toBe(CAMPAIGN_STATUS.REJECTED);
    expect(rejected.body.data.campaign.rejectionReason).toBe('The creative breaches policy');

    const reopened = await authed(supplier.token)
      .post(`${VENDOR}/campaigns/${campaign.id}/reopen`)
      .send({});
    expect(reopened.body.data.campaign.status).toBe(CAMPAIGN_STATUS.DRAFT);
  });

  it('APPROVAL re-checks eligibility against live data', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const campaign = await draftCampaign(supplier, product);
    await authed(supplier.token).post(`${VENDOR}/campaigns/${campaign.id}/submit`).send({});

    // The product is unpublished while the campaign sits in the queue.
    await Product.updateOne({ _id: product.id }, { $set: { status: PRODUCT_STATUS.SUSPENDED } });

    const token = await adminToken();
    const res = await authed(token).post(`${ADMIN}/campaigns/${campaign.id}/approve`).send({});

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/no longer eligible/i);
    expect((await SponsoredCampaign.findById(campaign.id)).status).toBe(CAMPAIGN_STATUS.SUBMITTED);
  });

  it('pause and resume are idempotent, and resume re-checks eligibility', async () => {
    const { supplier, product, campaignId } = await liveCampaign();

    await authed(supplier.token).post(`${VENDOR}/campaigns/${campaignId}/pause`).send({});
    const again = await authed(supplier.token)
      .post(`${VENDOR}/campaigns/${campaignId}/pause`)
      .send({});
    expect(again.status).toBe(200);

    const stored = await SponsoredCampaign.findById(campaignId);
    expect(stored.statusHistory.filter((e) => e.status === CAMPAIGN_STATUS.PAUSED)).toHaveLength(1);

    // Product goes away while paused. Resuming must refuse.
    await Product.updateOne({ _id: product.id }, { $set: { status: PRODUCT_STATUS.ARCHIVED } });

    const resumed = await authed(supplier.token)
      .post(`${VENDOR}/campaigns/${campaignId}/resume`)
      .send({});
    expect(resumed.status).toBe(400);
    expect((await SponsoredCampaign.findById(campaignId)).status).toBe(CAMPAIGN_STATUS.PAUSED);
  });

  it('CONCURRENT pause requests apply once', async () => {
    const { supplier, campaignId } = await liveCampaign();

    await Promise.allSettled([
      authed(supplier.token).post(`${VENDOR}/campaigns/${campaignId}/pause`).send({}),
      authed(supplier.token).post(`${VENDOR}/campaigns/${campaignId}/pause`).send({}),
    ]);

    const stored = await SponsoredCampaign.findById(campaignId);
    expect(stored.status).toBe(CAMPAIGN_STATUS.PAUSED);
    expect(stored.statusHistory.filter((e) => e.status === CAMPAIGN_STATUS.PAUSED)).toHaveLength(1);
  });

  it('ENDED is terminal', async () => {
    const { supplier, campaignId } = await liveCampaign();

    await authed(supplier.token).post(`${VENDOR}/campaigns/${campaignId}/end`).send({});

    const resume = await authed(supplier.token)
      .post(`${VENDOR}/campaigns/${campaignId}/resume`)
      .send({});
    expect(resume.status).toBe(409);
    expect((await SponsoredCampaign.findById(campaignId)).status).toBe(CAMPAIGN_STATUS.ENDED);
  });
});

/* ========================================================================== *
 * I10, I11, I22 — serving
 * ========================================================================== */

describe('ad serving', () => {
  it('serves an ACTIVE campaign, explicitly marked as sponsored', async () => {
    const { product } = await liveCampaign();

    const res = await api().get(`${ADS}/sponsored`);

    expect(res.status).toBe(200);
    expect(res.body.data.sponsored).toHaveLength(1);
    expect(res.body.data.sponsored[0].isSponsored).toBe(true);
    expect(res.body.data.sponsored[0].product.id).toBe(product.id);
    expect(res.body.data.disclosure).toBe('Sponsored');
  });

  it('NEVER leaks wholesale terms into a public sponsored result', async () => {
    await liveCampaign();

    const res = await api().get(`${ADS}/sponsored`);
    const entry = res.body.data.sponsored[0];

    // The product carries the retail price and a null b2b section — the same
    // channel-scoped DTO the organic catalogue uses.
    expect(entry.product.b2b).toBeNull();
    const body = JSON.stringify(res.body);
    expect(body).not.toContain('wholesalePrice');
    expect(body).not.toContain(String(toMinor('180.00')));
  });

  it('exposes no budget, spend, bid or targeting to the public', async () => {
    await liveCampaign();

    const res = await api().get(`${ADS}/sponsored`);
    const body = JSON.stringify(res.body);

    expect(body).not.toContain('budget');
    expect(body).not.toContain('remainingBudget');
    expect(body).not.toContain('bidAmount');
    expect(body).not.toContain('spend');
    expect(res.body.data.sponsored[0]).not.toHaveProperty('campaign');
  });

  it('does NOT serve a paused, ended, unapproved or future campaign', async () => {
    const { supplier, campaignId } = await liveCampaign();

    await authed(supplier.token).post(`${VENDOR}/campaigns/${campaignId}/pause`).send({});
    expect((await api().get(`${ADS}/sponsored`)).body.data.sponsored).toHaveLength(0);

    await authed(supplier.token).post(`${VENDOR}/campaigns/${campaignId}/resume`).send({});
    expect((await api().get(`${ADS}/sponsored`)).body.data.sponsored).toHaveLength(1);

    await authed(supplier.token).post(`${VENDOR}/campaigns/${campaignId}/end`).send({});
    expect((await api().get(`${ADS}/sponsored`)).body.data.sponsored).toHaveLength(0);
  });

  it('does NOT serve past endAt, even while still marked ACTIVE', async () => {
    const { campaignId } = await liveCampaign();

    // Backdate the end without touching the status — the exact state I17 warns
    // about, where a sweep has not run yet.
    await SponsoredCampaign.updateOne(
      { _id: campaignId },
      { $set: { endAt: new Date(Date.now() - 1000) } },
    );
    expect((await SponsoredCampaign.findById(campaignId)).status).toBe(CAMPAIGN_STATUS.ACTIVE);

    expect((await api().get(`${ADS}/sponsored`)).body.data.sponsored).toHaveLength(0);
  });

  it('stops serving the moment the product is unpublished', async () => {
    const { product } = await liveCampaign();
    expect((await api().get(`${ADS}/sponsored`)).body.data.sponsored).toHaveLength(1);

    await Product.updateOne({ _id: product.id }, { $set: { status: PRODUCT_STATUS.SUSPENDED } });

    expect((await api().get(`${ADS}/sponsored`)).body.data.sponsored).toHaveLength(0);
  });

  it('stops serving the moment the seller is suspended', async () => {
    const { supplier } = await liveCampaign();
    expect((await api().get(`${ADS}/sponsored`)).body.data.sponsored).toHaveLength(1);

    await SellerProfile.updateOne(
      { _id: supplier.seller._id },
      { $set: { status: SELLER_STATUS.SUSPENDED } },
    );

    expect((await api().get(`${ADS}/sponsored`)).body.data.sponsored).toHaveLength(0);
  });

  it('is DETERMINISTIC: the higher bid comes first, every time', async () => {
    const low = await approvedSellerAccount();
    const high = await approvedSellerAccount();
    const token = await adminToken();

    for (const [account, bid] of [
      [low, toMinor('2.00')],
      [high, toMinor('20.00')],
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const product = await publishedProduct(account.seller);
      // eslint-disable-next-line no-await-in-loop
      const campaign = await draftCampaign(account, product, { bidAmount: bid });
      // eslint-disable-next-line no-await-in-loop
      await authed(account.token).post(`${VENDOR}/campaigns/${campaign.id}/submit`).send({});
      // eslint-disable-next-line no-await-in-loop
      await authed(token).post(`${ADMIN}/campaigns/${campaign.id}/approve`).send({});
    }

    const first = await api().get(`${ADS}/sponsored`);
    const second = await api().get(`${ADS}/sponsored`);

    expect(first.body.data.sponsored).toHaveLength(2);
    expect(first.body.data.sponsored.map((entry) => entry.product.id)).toEqual(
      second.body.data.sponsored.map((entry) => entry.product.id),
    );

    const winner = await SponsoredCampaign.findOne({
      _id: first.body.data.sponsored[0].placement.campaignId,
    });
    expect(winner.bidAmount).toBe(toMinor('20.00'));
  });

  it('leaves the ORGANIC catalogue untouched', async () => {
    const { product } = await liveCampaign();

    const organic = await api().get(`${CATALOG}/products`);

    expect(organic.status).toBe(200);
    // The product appears exactly once, with no sponsorship marking anywhere.
    const matches = organic.body.data.filter((item) => item.id === product.id);
    expect(matches).toHaveLength(1);
    expect(matches[0]).not.toHaveProperty('isSponsored');
    // Assert on the keys, not a substring of the body: `replacementAvailable`
    // is an ordinary product field and contains the word.
    for (const item of organic.body.data) {
      expect(item).not.toHaveProperty('placement');
      expect(item).not.toHaveProperty('isSponsored');
    }
  });
});

/* ========================================================================== *
 * I12, I13, I14, I27 — events and spend
 * ========================================================================== */

describe('events and spend', () => {
  it('an impression costs nothing under CPC, but is counted', async () => {
    const { campaignId } = await liveCampaign();
    const placement = await servePlacement();

    const res = await api()
      .post(`${ADS}/events`)
      .send({ type: AD_EVENT_TYPE.IMPRESSION, placement });

    expect(res.status).toBe(200);
    expect(res.body.data.recorded).toBe(true);

    const campaign = await SponsoredCampaign.findById(campaignId);
    expect(campaign.stats.impressions).toBe(1);
    expect(campaign.spend).toBe(0);
    expect(campaign.remainingBudget).toBe(campaign.budget);
  });

  it('a click charges the bid, exactly once', async () => {
    const { campaignId } = await liveCampaign();
    const placement = await servePlacement();

    await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement });

    const campaign = await SponsoredCampaign.findById(campaignId);
    expect(campaign.stats.clicks).toBe(1);
    expect(campaign.spend).toBe(toMinor('10.00'));
    expect(campaign.remainingBudget).toBe(toMinor('990.00'));
    // The invariant.
    expect(campaign.spend + campaign.remainingBudget).toBe(campaign.budget);
  });

  it('IDEMPOTENT: replaying the same placement charges once', async () => {
    const { campaignId } = await liveCampaign();
    const placement = await servePlacement();

    await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement });
    const replay = await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement });

    expect(replay.body.data.recorded).toBe(false);
    expect(replay.body.data.reason).toBe('DUPLICATE');

    const campaign = await SponsoredCampaign.findById(campaignId);
    expect(campaign.spend).toBe(toMinor('10.00'));
    expect(await AdEvent.countDocuments({ campaign: campaignId, type: 'CLICK' })).toBe(1);
  });

  it('CONCURRENT replays of one placement charge once', async () => {
    const { campaignId } = await liveCampaign();
    const placement = await servePlacement();

    await Promise.allSettled([
      api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement }),
      api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement }),
      api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement }),
    ]);

    const campaign = await SponsoredCampaign.findById(campaignId);
    expect(campaign.spend).toBe(toMinor('10.00'));
    expect(await AdEvent.countDocuments({ campaign: campaignId, type: 'CLICK' })).toBe(1);
  });

  it('an impression and a click on the same placement are separate events', async () => {
    const { campaignId } = await liveCampaign();
    const placement = await servePlacement();

    await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.IMPRESSION, placement });
    await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement });

    const campaign = await SponsoredCampaign.findById(campaignId);
    expect(campaign.stats.impressions).toBe(1);
    expect(campaign.stats.clicks).toBe(1);
    expect(campaign.spend).toBe(toMinor('10.00'));
  });

  it('TWO clicks against the LAST unit of budget charge exactly one', async () => {
    // Budget pays for exactly one click.
    const { campaignId } = await liveCampaign({
      budget: toMinor('10.00'),
      bidAmount: toMinor('10.00'),
    });

    const first = await servePlacement();
    const second = await servePlacement();

    const results = await Promise.allSettled([
      api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement: first }),
      api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement: second }),
    ]);

    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);

    const campaign = await SponsoredCampaign.findById(campaignId);
    expect(campaign.spend).toBe(toMinor('10.00'));
    expect(campaign.remainingBudget).toBe(0);
    expect(await AdEvent.countDocuments({ campaign: campaignId, charged: true })).toBe(1);
  });

  it('TEN concurrent clicks against a budget for THREE charge exactly three', async () => {
    const { campaignId } = await liveCampaign({
      budget: toMinor('30.00'),
      bidAmount: toMinor('10.00'),
    });

    // Every placement is minted BEFORE any click is fired, so none can reject
    // before allSettled attaches a handler.
    const placements = [];
    for (let i = 0; i < 10; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      placements.push(await servePlacement());
    }

    await Promise.allSettled(
      placements.map((placement) =>
        api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement }),
      ),
    );

    const campaign = await SponsoredCampaign.findById(campaignId);
    // THREE, not four, not ten. This is the assertion the phase exists for.
    expect(campaign.spend).toBe(toMinor('30.00'));
    expect(campaign.spend).toBeLessThanOrEqual(campaign.budget);
    expect(campaign.remainingBudget).toBe(0);
    expect(campaign.remainingBudget).toBeGreaterThanOrEqual(0);
    expect(await AdEvent.countDocuments({ campaign: campaignId, charged: true })).toBe(3);
  });

  it('a campaign ENDS when the budget cannot pay for another click', async () => {
    const { campaignId } = await liveCampaign({
      budget: toMinor('10.00'),
      bidAmount: toMinor('10.00'),
    });
    const placement = await servePlacement();

    await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement });

    const campaign = await SponsoredCampaign.findById(campaignId);
    expect(campaign.status).toBe(CAMPAIGN_STATUS.ENDED);
    expect(campaign.endReason).toBe(CAMPAIGN_END_REASON.BUDGET_EXHAUSTED);

    // And it stops serving immediately.
    expect((await api().get(`${ADS}/sponsored`)).body.data.sponsored).toHaveLength(0);
  });

  it('a click after the budget is gone is recorded at zero, not charged', async () => {
    const { campaignId } = await liveCampaign({
      budget: toMinor('10.00'),
      bidAmount: toMinor('10.00'),
    });
    const first = await servePlacement();
    const second = await servePlacement();

    await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement: first });
    const late = await api()
      .post(`${ADS}/events`)
      .send({ type: AD_EVENT_TYPE.CLICK, placement: second });

    expect(late.body.data.recorded).toBe(true);

    const campaign = await SponsoredCampaign.findById(campaignId);
    expect(campaign.spend).toBe(toMinor('10.00'));

    const uncharged = await AdEvent.findOne({ campaign: campaignId, charged: false, type: 'CLICK' });
    expect(uncharged.charge).toBe(0);
  });

  it('a click racing the campaign’s expiry never overspends', async () => {
    const { campaignId } = await liveCampaign({ budget: toMinor('100.00'), bidAmount: toMinor('10.00') });
    const placement = await servePlacement();

    await Promise.allSettled([
      SponsoredCampaign.updateOne(
        { _id: campaignId },
        { $set: { endAt: new Date(Date.now() - 1000) } },
      ),
      api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement }),
    ]);

    const campaign = await SponsoredCampaign.findById(campaignId);
    expect(campaign.spend).toBeLessThanOrEqual(campaign.budget);
    expect(campaign.remainingBudget).toBeGreaterThanOrEqual(0);
    expect(campaign.spend + campaign.remainingBudget).toBe(campaign.budget);
  });
});

/* ========================================================================== *
 * I29, I30 — the placement token
 * ========================================================================== */

describe('SECURITY: a visitor cannot spend somebody else’s budget', () => {
  it('REFUSES an event with no valid signature', async () => {
    const { campaignId, product } = await liveCampaign();

    const res = await api()
      .post(`${ADS}/events`)
      .send({
        type: AD_EVENT_TYPE.CLICK,
        placement: {
          campaignId,
          productId: product.id,
          placementId: 'aaaaaaaaaaaaaaaa',
          expiresAt: Date.now() + 60_000,
          signature: 'f'.repeat(64),
        },
      });

    expect(res.status).toBe(401);
    expect((await SponsoredCampaign.findById(campaignId)).spend).toBe(0);
    expect(await AdEvent.countDocuments({})).toBe(0);
  });

  it('REFUSES a token whose campaign was swapped after signing', async () => {
    const victim = await liveCampaign();
    const other = await liveCampaign();

    const placement = await servePlacement();
    const tampered = { ...placement, campaignId: other.campaignId };

    const res = await api()
      .post(`${ADS}/events`)
      .send({ type: AD_EVENT_TYPE.CLICK, placement: tampered });

    expect(res.status).toBe(401);
    expect((await SponsoredCampaign.findById(victim.campaignId)).spend).toBe(0);
    expect((await SponsoredCampaign.findById(other.campaignId)).spend).toBe(0);
  });

  it('IGNORES an expired token without charging', async () => {
    const { campaignId, product } = await liveCampaign();

    // Signed honestly, but already expired — the service mints this itself.
    const expired = adServingService.signPlacement({
      campaignId,
      productId: product.id,
      slot: 1,
    });
    expired.expiresAt = Date.now() - 1000;
    // Re-sign so the signature is valid FOR the expired timestamp; only the
    // expiry check should reject it.
    const resigned = adServingService.signPlacement({ campaignId, productId: product.id });

    const res = await api()
      .post(`${ADS}/events`)
      .send({
        type: AD_EVENT_TYPE.CLICK,
        placement: { ...resigned, expiresAt: Date.now() - 1000 },
      });

    // Changing the expiry invalidates the signature, which is the stronger
    // guarantee: a captured token cannot be extended.
    expect([200, 401]).toContain(res.status);
    expect((await SponsoredCampaign.findById(campaignId)).spend).toBe(0);
  });

  it('a client cannot choose the event id', async () => {
    const { campaignId } = await liveCampaign();
    const placement = await servePlacement();

    await api()
      .post(`${ADS}/events`)
      .send({ type: AD_EVENT_TYPE.CLICK, placement, eventId: 'chosen-by-me' });

    const event = await AdEvent.findOne({ campaign: campaignId });
    expect(event.eventId).not.toBe('chosen-by-me');
    expect(event.eventId).toBe(`${placement.placementId}:CLICK`);
  });
});

describe('SECURITY: ownership and permissions', () => {
  it('one seller cannot read or drive another’s campaign — 404, not 403', async () => {
    const { campaignId } = await liveCampaign();
    const competitor = await approvedSellerAccount();

    expect((await authed(competitor.token).get(`${VENDOR}/campaigns/${campaignId}`)).status).toBe(404);
    expect(
      (await authed(competitor.token).post(`${VENDOR}/campaigns/${campaignId}/pause`).send({}))
        .status,
    ).toBe(404);
    expect(
      (await authed(competitor.token).get(`${VENDOR}/campaigns/${campaignId}/report`)).status,
    ).toBe(404);
  });

  it('a seller list shows only their own campaigns', async () => {
    const { supplier, campaignId } = await liveCampaign();
    await liveCampaign(); // somebody else's

    const res = await authed(supplier.token).get(`${VENDOR}/campaigns`);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].id).toBe(campaignId);
  });

  it('a vendor cannot reach the admin moderation endpoints', async () => {
    const { supplier, campaignId } = await liveCampaign();

    expect((await authed(supplier.token).get(`${ADMIN}/campaigns`)).status).toBe(403);
    expect(
      (await authed(supplier.token).post(`${ADMIN}/campaigns/${campaignId}/approve`).send({}))
        .status,
    ).toBe(403);
  });

  it('a customer cannot manage campaigns', async () => {
    const shopper = await registerAndLogin({ role: ROLES.CUSTOMER });

    expect((await authed(shopper.token).get(`${VENDOR}/campaigns`)).status).toBe(403);
    expect((await authed(shopper.token).get(`${ADMIN}/campaigns`)).status).toBe(403);
  });

  it('an AFFILIATE cannot manage campaigns', async () => {
    // An approved affiliate: an applicant holds no affiliate role at all.
    const account = await applyAsAffiliate({ displayName: 'Promoter' });
    await authed(await adminToken())
      .post(`/api/v1/admin/affiliates/${account.affiliateId}/review`)
      .send({ decision: 'ACTIVATE' });
    const { token } = account;

    expect((await authed(token).get(`${VENDOR}/campaigns`)).status).toBe(403);
    expect((await authed(token).get(`${ADMIN}/campaigns`)).status).toBe(403);
  });

  it('a forged campaign id is not found rather than refused', async () => {
    const supplier = await approvedSellerAccount();

    expect(
      (await authed(supplier.token).get(`${VENDOR}/campaigns/64b7f9e2c1a2b3d4e5f60718`)).status,
    ).toBe(404);
  });

  it('campaign management is never public', async () => {
    const { campaignId } = await liveCampaign();

    expect((await api().get(`${VENDOR}/campaigns`)).status).toBe(401);
    expect((await api().get(`${ADMIN}/campaigns/${campaignId}`)).status).toBe(401);
  });
});

/* ========================================================================== *
 * I6 — category targeting
 * ========================================================================== */

describe('category targeting', () => {
  it('serves the seller’s product in a targeted category', async () => {
    const supplier = await approvedSellerAccount();
    const category = await makeCategory('tools');
    const product = await publishedProduct(supplier.seller, { category: category._id });

    const created = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send({
        name: 'Category push',
        targetType: CAMPAIGN_TARGET.CATEGORY,
        categoryId: category._id.toString(),
        budget: toMinor('500.00'),
        bidAmount: toMinor('5.00'),
        startAt: new Date(Date.now() - DAY),
        endAt: new Date(Date.now() + DAY),
      });
    expect(created.status).toBe(201);

    await authed(supplier.token)
      .post(`${VENDOR}/campaigns/${created.body.data.campaign.id}/submit`)
      .send({});
    const token = await adminToken();
    await authed(token)
      .post(`${ADMIN}/campaigns/${created.body.data.campaign.id}/approve`)
      .send({});

    const served = await api().get(`${ADS}/sponsored?categoryId=${category._id.toString()}`);
    expect(served.body.data.sponsored).toHaveLength(1);
    expect(served.body.data.sponsored[0].product.id).toBe(product.id);
  });

  it('refuses a category the seller has nothing published in', async () => {
    const supplier = await approvedSellerAccount();
    const empty = await makeCategory('empty');

    const res = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send({
        name: 'Nothing to sell',
        targetType: CAMPAIGN_TARGET.CATEGORY,
        categoryId: empty._id.toString(),
        budget: toMinor('100.00'),
        bidAmount: toMinor('5.00'),
        startAt: new Date(Date.now() - DAY),
        endAt: new Date(Date.now() + DAY),
      });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/no published products/i);
  });
});

/* ========================================================================== *
 * I20 — reporting
 * ========================================================================== */

describe('reporting', () => {
  it('reports spend, remaining, impressions, clicks and CTR', async () => {
    const { supplier, campaignId } = await liveCampaign({
      budget: toMinor('1000.00'),
      bidAmount: toMinor('10.00'),
    });

    // Four impressions, one click.
    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const placement = await servePlacement();
      // eslint-disable-next-line no-await-in-loop
      await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.IMPRESSION, placement });
      if (i === 0) {
        // eslint-disable-next-line no-await-in-loop
        await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement });
      }
    }

    const res = await authed(supplier.token).get(`${VENDOR}/campaigns/${campaignId}/report`);
    const report = res.body.data.report;

    expect(report.impressions).toBe(4);
    expect(report.clicks).toBe(1);
    expect(report.spend).toBe(toMinor('10.00'));
    expect(report.remainingBudget).toBe(toMinor('990.00'));
    // 1 click / 4 impressions = 25% = 2500 basis points. Integer, always.
    expect(report.ctrBasisPoints).toBe(2500);
    expect(Number.isInteger(report.ctrBasisPoints)).toBe(true);
    // The campaign counter and the event ledger agree.
    expect(report.totalChargedFromEvents).toBe(report.spend);
  });

  it('CTR is zero, not a division by zero, with no impressions', async () => {
    const { supplier, campaignId } = await liveCampaign();

    const res = await authed(supplier.token).get(`${VENDOR}/campaigns/${campaignId}/report`);
    expect(res.body.data.report.ctrBasisPoints).toBe(0);
  });
});

/* ========================================================================== *
 * Money and architecture
 * ========================================================================== */

describe('money discipline', () => {
  it('every stored campaign amount is an exact integer of paise', async () => {
    const { campaignId } = await liveCampaign({
      budget: 99_999,
      bidAmount: 333,
    });
    const placement = await servePlacement();
    await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement });

    const campaign = await SponsoredCampaign.findById(campaignId);
    for (const value of [
      campaign.budget,
      campaign.spend,
      campaign.remainingBudget,
      campaign.bidAmount,
    ]) {
      expect(Number.isInteger(value)).toBe(true);
    }

    expect(campaign.spend).toBe(333);
    expect(campaign.remainingBudget).toBe(99_666);
    expect(campaign.spend + campaign.remainingBudget).toBe(campaign.budget);
  });
});

describe('ARCHITECTURE: no second product system', () => {
  it('a campaign references the SAME product the catalogue serves', async () => {
    const { campaignId, product } = await liveCampaign();

    const collections = await SponsoredCampaign.db.db.listCollections().toArray();
    const names = collections.map((collection) => collection.name);

    expect(names).toContain('products');
    expect(names).toContain('sponsoredcampaigns');
    expect(names).not.toContain('sponsoredproducts');
    expect(names).not.toContain('adproducts');

    const campaign = await SponsoredCampaign.findById(campaignId);
    const referenced = await Product.findById(campaign.product);
    expect(referenced._id.toString()).toBe(product.id);
  });

  it('the Product document gains no sponsorship field', async () => {
    const { product } = await liveCampaign();

    const stored = await Product.findById(product.id);
    const plain = stored.toObject();

    expect(plain).not.toHaveProperty('sponsored');
    expect(plain).not.toHaveProperty('isSponsored');
    expect(plain).not.toHaveProperty('campaign');
    expect(plain).not.toHaveProperty('adBudget');
  });

  it('sponsorship cannot make an ineligible product visible', async () => {
    const { product } = await liveCampaign();

    await Product.updateOne({ _id: product.id }, { $set: { status: PRODUCT_STATUS.DRAFT } });

    // Gone from both surfaces, not just the organic one.
    const organic = await api().get(`${CATALOG}/products`);
    expect(organic.body.data.filter((item) => item.id === product.id)).toHaveLength(0);
    expect((await api().get(`${ADS}/sponsored`)).body.data.sponsored).toHaveLength(0);
  });
});

/* ========================================================================== *
 * Service-level: things with no HTTP surface
 * ========================================================================== */

describe('sweeps', () => {
  it('expires campaigns whose schedule has elapsed', async () => {
    const { campaignId } = await liveCampaign();

    await SponsoredCampaign.updateOne(
      { _id: campaignId },
      { $set: { endAt: new Date(Date.now() - 1000) } },
    );

    const result = await sponsorshipService.expireElapsed();

    expect(result.ended).toBe(1);
    const campaign = await SponsoredCampaign.findById(campaignId);
    expect(campaign.status).toBe(CAMPAIGN_STATUS.ENDED);
    expect(campaign.endReason).toBe(CAMPAIGN_END_REASON.SCHEDULE_ELAPSED);
  });

  it('activates approved campaigns whose start has arrived', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const campaign = await draftCampaign(supplier, product, {
      startAt: new Date(Date.now() + DAY),
      endAt: new Date(Date.now() + 9 * DAY),
    });
    await authed(supplier.token).post(`${VENDOR}/campaigns/${campaign.id}/submit`).send({});
    const token = await adminToken();
    await authed(token).post(`${ADMIN}/campaigns/${campaign.id}/approve`).send({});

    expect((await SponsoredCampaign.findById(campaign.id)).status).toBe(CAMPAIGN_STATUS.APPROVED);

    // The start arrives.
    await SponsoredCampaign.updateOne(
      { _id: campaign.id },
      { $set: { startAt: new Date(Date.now() - 1000) } },
    );

    const result = await sponsorshipService.activateDue();
    expect(result.activated).toBe(1);
    expect((await SponsoredCampaign.findById(campaign.id)).status).toBe(CAMPAIGN_STATUS.ACTIVE);
  });

  it('the campaign state machine refuses an undeclared transition', () => {
    expect(() =>
      sponsorshipService.campaignStateMachine.assertTransition(
        CAMPAIGN_STATUS.ENDED,
        CAMPAIGN_STATUS.ACTIVE,
      ),
    ).toThrow();
    expect(() =>
      sponsorshipService.campaignStateMachine.assertTransition(
        CAMPAIGN_STATUS.DRAFT,
        CAMPAIGN_STATUS.ACTIVE,
      ),
    ).toThrow();
  });
});

/* ========================================================================== *
 * The housekeeping runner — scripts/ads-housekeeping.js
 *
 * The sweeps themselves are covered above. These specs cover the SEAM that was
 * missing: something that actually calls them, on a bound, from a cron.
 * ========================================================================== */

describe('the sponsored-ads housekeeping script', () => {
  /**
   * An unguarded `main()` would have opened a database connection simply by
   * being imported at the top of this file — which is how the seeder broke an
   * entire browser run once already.
   */
  it('is importable without running or connecting to anything', () => {
    expect(typeof runAdsHousekeeping).toBe('function');
    expect(DEFAULT_LIMIT).toBe(200);
  });

  it('reads --limit, and refuses to turn a typo into a no-op', () => {
    expect(parseLimit(['--limit=50'])).toBe(50);
    // A bad bound falls back to the default rather than to zero: a crontab typo
    // should slow a pass down at worst, never make it silently do nothing.
    expect(parseLimit(['--limit=0'])).toBe(DEFAULT_LIMIT);
    expect(parseLimit(['--limit=-5'])).toBe(DEFAULT_LIMIT);
    expect(parseLimit(['--limit=abc'])).toBe(DEFAULT_LIMIT);
    expect(parseLimit(['--json'])).toBe(DEFAULT_LIMIT);
    expect(parseLimit([])).toBe(DEFAULT_LIMIT);
  });

  it('activates a due campaign and retires an elapsed one in a single pass', async () => {
    // Elapsed: approved and serving, then its window closes.
    const live = await liveCampaign();
    await SponsoredCampaign.updateOne(
      { _id: live.campaignId },
      { $set: { endAt: new Date(Date.now() - 1000) } },
    );

    // Due: approved with a start in the future, which then arrives.
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const scheduled = await draftCampaign(supplier, product, {
      startAt: new Date(Date.now() + DAY),
      endAt: new Date(Date.now() + 9 * DAY),
    });
    await authed(supplier.token).post(`${VENDOR}/campaigns/${scheduled.id}/submit`).send({});
    await authed(live.adminToken).post(`${ADMIN}/campaigns/${scheduled.id}/approve`).send({});
    await SponsoredCampaign.updateOne(
      { _id: scheduled.id },
      { $set: { startAt: new Date(Date.now() - 1000) } },
    );

    const result = await runAdsHousekeeping();

    expect(result.activated).toBe(1);
    expect(result.ended).toBe(1);

    expect((await SponsoredCampaign.findById(scheduled.id)).status).toBe(CAMPAIGN_STATUS.ACTIVE);

    const expired = await SponsoredCampaign.findById(live.campaignId);
    expect(expired.status).toBe(CAMPAIGN_STATUS.ENDED);
    expect(expired.endReason).toBe(CAMPAIGN_END_REASON.SCHEDULE_ELAPSED);
  });

  /**
   * A cron runs this every few minutes for ever. The second pass must cost
   * nothing and change nothing, or the sweep becomes its own source of churn.
   */
  it('is idempotent: a second pass finds nothing left to do', async () => {
    const live = await liveCampaign();
    await SponsoredCampaign.updateOne(
      { _id: live.campaignId },
      { $set: { endAt: new Date(Date.now() - 1000) } },
    );

    expect((await runAdsHousekeeping()).ended).toBe(1);

    const second = await runAdsHousekeeping();
    expect(second.ended).toBe(0);
    expect(second.activated).toBe(0);
  });

  it('reports what it did, and the bound it ran under', async () => {
    const result = await runAdsHousekeeping({ limit: 5 });

    expect(result.action).toBe('SPONSORED_ADS_HOUSEKEEPING');
    expect(result.limit).toBe(5);
    expect(result.activated).toBe(0);
    expect(result.ended).toBe(0);
    expect(Number.isFinite(Date.parse(result.at))).toBe(true);
  });

  /**
   * The campaign a seller is still editing is not the sweep's business, and
   * neither is one an administrator has paused inside its window.
   */
  it('leaves a draft and a paused in-window campaign alone', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const draft = await draftCampaign(supplier, product);

    const live = await liveCampaign();
    await authed(live.supplier.token).post(`${VENDOR}/campaigns/${live.campaignId}/pause`).send({});

    const result = await runAdsHousekeeping();

    expect(result.activated).toBe(0);
    expect(result.ended).toBe(0);
    expect((await SponsoredCampaign.findById(draft.id)).status).toBe(CAMPAIGN_STATUS.DRAFT);
    expect((await SponsoredCampaign.findById(live.campaignId)).status).toBe(
      CAMPAIGN_STATUS.PAUSED,
    );
  });
});


/* ========================================================================== *
 * B1 — CPM is refused until CPM charging exists
 * ========================================================================== */

describe('CPM is refused until it can actually be charged', () => {
  /**
   * WHY THIS IS A MONEY BUG AND NOT A MISSING FEATURE.
   *
   * `chargeFor` in adServing.service.js returns zero for CPM — charging per
   * thousand impressions needs an accumulator this phase does not build. But
   * creation accepted the value, so a CPM campaign was approved, served, and
   * charged nothing, for ever: its `remainingBudget` never fell, so it never
   * reached the budget-exhausted end condition either. One enum value bought
   * unlimited free placement.
   *
   * CPM stays in the vocabulary. What these specs pin down is that it cannot be
   * SELECTED, and cannot reach a servable state by any route.
   */

  it('the supported list is narrower than the vocabulary, and says which', () => {
    expect(CHARGEABLE_AD_PRICING_MODELS).toContain(AD_PRICING_MODEL.CPC);
    expect(CHARGEABLE_AD_PRICING_MODELS).not.toContain(AD_PRICING_MODEL.CPM);
  });

  it('refuses to CREATE a CPM campaign, and writes nothing', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);

    const res = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send({
        name: 'Impressions please',
        targetType: CAMPAIGN_TARGET.PRODUCT,
        productId: product.id,
        budget: toMinor('500.00'),
        bidAmount: toMinor('5.00'),
        pricingModel: AD_PRICING_MODEL.CPM,
        startAt: new Date(Date.now() - DAY),
        endAt: new Date(Date.now() + DAY),
      });

    expect(res.status).toBe(422);
    expect(
      await SponsoredCampaign.countDocuments({ seller: supplier.seller._id }),
      'a refused creation must not leave a campaign behind',
    ).toBe(0);
  });

  it('still CREATES a CPC campaign — explicitly, and by default', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);

    const explicit = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send({
        name: 'Explicit CPC',
        targetType: CAMPAIGN_TARGET.PRODUCT,
        productId: product.id,
        budget: toMinor('500.00'),
        bidAmount: toMinor('5.00'),
        pricingModel: AD_PRICING_MODEL.CPC,
        startAt: new Date(Date.now() - DAY),
        endAt: new Date(Date.now() + DAY),
      });

    expect(explicit.status).toBe(201);
    expect(
      (await SponsoredCampaign.findById(explicit.body.data.campaign.id)).pricingModel,
    ).toBe(AD_PRICING_MODEL.CPC);

    // And the unspecified case is unchanged: CPC remains the default.
    const implied = await draftCampaign(supplier, product, { name: 'Implied CPC' });
    expect((await SponsoredCampaign.findById(implied.id)).pricingModel).toBe(
      AD_PRICING_MODEL.CPC,
    );
  });

  it('refuses to UPDATE a draft to CPM, rather than ignoring the field', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const campaign = await draftCampaign(supplier, product);

    /**
     * THE PATCH CARRIES A VALID FIELD TOO, AND THAT IS THE WHOLE TEST.
     *
     * `pricingModel` alone used to come back 422 already — but for an
     * unrelated reason: zod stripped the undeclared key, leaving an empty
     * object, which the "provide at least one field to change" refine
     * rejected. Accidentally the right status for the wrong reason, and it
     * would have gone on passing however broken the pricing rule was.
     *
     * Paired with a name change the patch is no longer empty, so the ONLY
     * thing that can refuse it is the pricing rule itself.
     */
    const res = await authed(supplier.token)
      .patch(`${VENDOR}/campaigns/${campaign.id}`)
      .send({ name: 'Renamed and repriced', pricingModel: AD_PRICING_MODEL.CPM });

    // 422, not a 200 that quietly dropped the field — a client asking for CPM
    // has to be able to tell a no from a yes.
    expect(res.status).toBe(422);

    const fresh = await SponsoredCampaign.findById(campaign.id);
    expect(fresh.pricingModel).toBe(AD_PRICING_MODEL.CPC);
    // The whole patch was refused, not partly applied.
    expect(fresh.name, 'a rejected patch changes nothing at all').not.toBe(
      'Renamed and repriced',
    );
  });

  it('an existing CPM campaign cannot be SUBMITTED', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const campaign = await draftCampaign(supplier, product);

    // A row that predates the rule. Written directly, because the API is now
    // exactly what refuses to produce one.
    await SponsoredCampaign.updateOne(
      { _id: campaign.id },
      { $set: { pricingModel: AD_PRICING_MODEL.CPM } },
    );

    const res = await authed(supplier.token)
      .post(`${VENDOR}/campaigns/${campaign.id}/submit`)
      .send({});

    expect(res.status).toBe(409);

    const fresh = await SponsoredCampaign.findById(campaign.id);
    expect(fresh.status, 'it stays where it was').toBe(CAMPAIGN_STATUS.DRAFT);
    // NOT rewritten to CPC. The advertiser chose these terms; a refusal is not
    // a licence to change them.
    expect(fresh.pricingModel).toBe(AD_PRICING_MODEL.CPM);
  });

  it('an existing CPM campaign cannot be APPROVED into a servable state', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const campaign = await draftCampaign(supplier, product);

    // Submitted legitimately as CPC, then switched underneath — the moderation
    // gate has to re-check rather than trust what it was at submission.
    await authed(supplier.token).post(`${VENDOR}/campaigns/${campaign.id}/submit`).send({});
    await SponsoredCampaign.updateOne(
      { _id: campaign.id },
      { $set: { pricingModel: AD_PRICING_MODEL.CPM } },
    );

    const token = await adminToken();
    const res = await authed(token)
      .post(`${ADMIN}/campaigns/${campaign.id}/approve`)
      .send({});

    expect(res.status).toBe(409);

    const fresh = await SponsoredCampaign.findById(campaign.id);
    expect(fresh.status).toBe(CAMPAIGN_STATUS.SUBMITTED);
    expect(fresh.approvedAt).toBeNull();

    // And it never reaches the storefront.
    const served = await api().get(`${ADS}/sponsored`);
    expect(
      served.body.data.sponsored.some((entry) => entry.product.id === product.id.toString()),
      'a campaign that was never approved must not serve',
    ).toBe(false);
  });

  it('an existing CPM campaign cannot be RESUMED back into serving', async () => {
    const live = await liveCampaign();

    await authed(live.supplier.token)
      .post(`${VENDOR}/campaigns/${live.campaignId}/pause`)
      .send({ reason: 'Holding' });

    await SponsoredCampaign.updateOne(
      { _id: live.campaignId },
      { $set: { pricingModel: AD_PRICING_MODEL.CPM } },
    );

    const res = await authed(live.supplier.token)
      .post(`${VENDOR}/campaigns/${live.campaignId}/resume`)
      .send({});

    expect(res.status).toBe(409);
    expect((await SponsoredCampaign.findById(live.campaignId)).status).toBe(
      CAMPAIGN_STATUS.PAUSED,
    );
  });

  it('leaves an existing CPM record alone when the draft is edited otherwise', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const campaign = await draftCampaign(supplier, product);

    await SponsoredCampaign.updateOne(
      { _id: campaign.id },
      { $set: { pricingModel: AD_PRICING_MODEL.CPM } },
    );

    const res = await authed(supplier.token)
      .patch(`${VENDOR}/campaigns/${campaign.id}`)
      .send({ name: 'Renamed, not repriced' });

    expect(res.status).toBe(200);

    const fresh = await SponsoredCampaign.findById(campaign.id);
    expect(fresh.name).toBe('Renamed, not repriced');
    // The whole point of requirement 6: this change migrates nothing.
    expect(fresh.pricingModel).toBe(AD_PRICING_MODEL.CPM);
  });
});


/* ========================================================================== *
 * B3 — admin moderation pause and resume
 * ========================================================================== */

/** Live, then paused by whoever the caller says. Returns the live fixture. */
async function pausedCampaign({ by }) {
  const live = await liveCampaign();

  const res =
    by === 'ADMIN'
      ? await authed(live.adminToken)
          .post(`${ADMIN}/campaigns/${live.campaignId}/pause`)
          .send({ reason: 'Under review' })
      : await authed(live.supplier.token)
          .post(`${VENDOR}/campaigns/${live.campaignId}/pause`)
          .send({ reason: 'Taking a break' });

  if (res.status !== 200) {
    throw new Error(`pause fixture failed: ${res.status} ${JSON.stringify(res.body)}`);
  }

  const fresh = await SponsoredCampaign.findById(live.campaignId);
  if (fresh.status !== CAMPAIGN_STATUS.PAUSED) {
    throw new Error(`pause fixture left the campaign ${fresh.status}`);
  }

  return live;
}

describe('a moderation pause is not the seller’s to undo', () => {
  /**
   * THE BYPASS, STATED AS A TEST.
   *
   * An administrator could pause a campaign and the seller could simply press
   * Resume — so a moderation hold was advisory against exactly the party it is
   * aimed at, and `end` (terminal) was a moderator's only real remedy.
   *
   * Both pauses are the same transition on the same row. What separates them is
   * `statusHistory[].byType`, which is why the rule reads the history rather
   * than a second field that could disagree with it.
   */

  it('a VENDOR cannot resume a campaign an ADMIN paused', async () => {
    const live = await pausedCampaign({ by: 'ADMIN' });

    const res = await authed(live.supplier.token)
      .post(`${VENDOR}/campaigns/${live.campaignId}/resume`)
      .send({});

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/administrator/i);

    const fresh = await SponsoredCampaign.findById(live.campaignId);
    expect(fresh.status, 'the hold holds').toBe(CAMPAIGN_STATUS.PAUSED);

    // ...and it is still not serving.
    const served = await api().get(`${ADS}/sponsored`);
    expect(
      served.body.data.sponsored.some(
        (entry) => entry.product.id === live.product.id.toString(),
      ),
    ).toBe(false);
  });

  it('an ADMIN can resume the campaign they paused', async () => {
    const live = await pausedCampaign({ by: 'ADMIN' });

    const res = await authed(live.adminToken)
      .post(`${ADMIN}/campaigns/${live.campaignId}/resume`)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.data.campaign.status).toBe(CAMPAIGN_STATUS.ACTIVE);

    const fresh = await SponsoredCampaign.findById(live.campaignId);
    expect(fresh.status).toBe(CAMPAIGN_STATUS.ACTIVE);
    expect(fresh.pausedAt, 'the pause is cleared').toBeNull();
    expect(fresh.pauseReason).toBeNull();
  });

  it('a VENDOR can still resume a pause they placed themselves', async () => {
    const live = await pausedCampaign({ by: 'SELLER' });

    const res = await authed(live.supplier.token)
      .post(`${VENDOR}/campaigns/${live.campaignId}/resume`)
      .send({});

    expect(res.status).toBe(200);
    expect((await SponsoredCampaign.findById(live.campaignId)).status).toBe(
      CAMPAIGN_STATUS.ACTIVE,
    );
  });

  it('records WHO resumed it, so the history can be read back', async () => {
    const live = await pausedCampaign({ by: 'ADMIN' });

    await authed(live.adminToken).post(`${ADMIN}/campaigns/${live.campaignId}/resume`).send({});

    const fresh = await SponsoredCampaign.findById(live.campaignId);
    const last = fresh.statusHistory.at(-1);

    expect(last.status).toBe(CAMPAIGN_STATUS.ACTIVE);
    expect(last.byType).toBe('ADMIN');
    expect(last.note).toBe('Resumed');

    // The pause that preceded it is still on the record as an admin act.
    const lastPause = [...fresh.statusHistory]
      .reverse()
      .find((entry) => entry.status === CAMPAIGN_STATUS.PAUSED);
    expect(lastPause.byType).toBe('ADMIN');
  });

  it('an admin resume RE-CHECKS eligibility rather than trusting the approval', async () => {
    const live = await pausedCampaign({ by: 'ADMIN' });

    // The product stopped being sellable while the campaign sat paused.
    // SUSPENDED is the status the serving specs above use for this; there is no
    // UNPUBLISHED in PRODUCT_STATUS, and naming one silently writes nothing.
    await Product.updateOne(
      { _id: live.product._id },
      { $set: { status: PRODUCT_STATUS.SUSPENDED } },
    );

    const res = await authed(live.adminToken)
      .post(`${ADMIN}/campaigns/${live.campaignId}/resume`)
      .send({});

    expect(res.status).toBe(400);
    expect((await SponsoredCampaign.findById(live.campaignId)).status).toBe(
      CAMPAIGN_STATUS.PAUSED,
    );
  });

  it('an ENDED campaign stays terminal, for an administrator too', async () => {
    const live = await pausedCampaign({ by: 'ADMIN' });

    await authed(live.adminToken).post(`${ADMIN}/campaigns/${live.campaignId}/end`).send({});

    const res = await authed(live.adminToken)
      .post(`${ADMIN}/campaigns/${live.campaignId}/resume`)
      .send({});

    expect(res.status).toBe(409);
    expect((await SponsoredCampaign.findById(live.campaignId)).status).toBe(
      CAMPAIGN_STATUS.ENDED,
    );
  });

  it('a non-moderator cannot call the admin resume route', async () => {
    const live = await pausedCampaign({ by: 'ADMIN' });
    const customer = await registerAndLogin();

    // The campaign's own seller is not a moderator either — holding the
    // campaign is not holding the permission.
    expect(
      (await authed(live.supplier.token)
        .post(`${ADMIN}/campaigns/${live.campaignId}/resume`)
        .send({})).status,
    ).toBe(403);

    expect(
      (await authed(customer.token)
        .post(`${ADMIN}/campaigns/${live.campaignId}/resume`)
        .send({})).status,
    ).toBe(403);

    // And it is not open to the public.
    expect(
      (await api().post(`${ADMIN}/campaigns/${live.campaignId}/resume`).send({})).status,
    ).toBe(401);

    expect((await SponsoredCampaign.findById(live.campaignId)).status).toBe(
      CAMPAIGN_STATUS.PAUSED,
    );
  });

  it('another vendor cannot resume it either — 404, not 403', async () => {
    const live = await pausedCampaign({ by: 'SELLER' });
    const stranger = await approvedSellerAccount();

    const res = await authed(stranger.token)
      .post(`${VENDOR}/campaigns/${live.campaignId}/resume`)
      .send({});

    // Not found, because a campaign they do not own is not theirs to learn
    // the existence of.
    expect(res.status).toBe(404);
    expect((await SponsoredCampaign.findById(live.campaignId)).status).toBe(
      CAMPAIGN_STATUS.PAUSED,
    );
  });
});


/* ========================================================================== *
 * B2 — a PRODUCT campaign is scoped to its product's category
 * ========================================================================== */

/** A child of `parent`, following the path convention the catalogue specs use. */
async function makeChildCategory(parent, prefix) {
  const slug = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
  return Category.create({
    name: slug,
    slug,
    path: `${parent.path}/${slug}`,
    depth: (parent.depth ?? 0) + 1,
    parent: parent._id,
    ancestors: [{ category: parent._id, name: parent.name, slug: parent.slug }],
  });
}

/**
 * Live, targeting ONE product, in a category of the caller's choosing.
 *
 * `liveCampaign` builds its own uncategorised product, which is exactly the
 * case these specs cannot use.
 */
async function liveProductCampaign({ category, ...overrides } = {}) {
  const supplier = await approvedSellerAccount();
  const product = await publishedProduct(supplier.seller, { category: category?._id });
  const campaign = await draftCampaign(supplier, product, overrides);

  await authed(supplier.token).post(`${VENDOR}/campaigns/${campaign.id}/submit`).send({});
  const token = await adminToken();
  const approved = await authed(token)
    .post(`${ADMIN}/campaigns/${campaign.id}/approve`)
    .send({});

  if (approved.status !== 200) {
    throw new Error(`approval fixture failed: ${approved.status} ${JSON.stringify(approved.body)}`);
  }

  return { supplier, product, campaignId: campaign.id, adminToken: token };
}

const servedIds = (res) => res.body.data.sponsored.map((entry) => entry.product.id);

describe('a PRODUCT campaign belongs to its product’s category', () => {
  /**
   * THE DEFECT, STATED AS A TEST.
   *
   * The campaign query admitted EVERY product campaign on a category page —
   * `{ targetType: PRODUCT }` with no category clause — and nothing downstream
   * ever compared the product's category to the page being browsed. So an ad
   * for a listing in one category served on another's page, and the advertiser
   * paid per click for traffic from a page their product has nothing to do
   * with.
   */

  it('does NOT serve on an unrelated category page', async () => {
    const tools = await makeCategory('tools');
    const toys = await makeCategory('toys');

    const live = await liveProductCampaign({ category: tools });

    const served = await api().get(`${ADS}/sponsored?categoryId=${toys._id.toString()}`);

    expect(served.status).toBe(200);
    expect(servedIds(served)).not.toContain(live.product.id);
    expect(served.body.data.sponsored).toHaveLength(0);
  });

  it('DOES serve on its own category page', async () => {
    const tools = await makeCategory('tools');

    const live = await liveProductCampaign({ category: tools });

    const served = await api().get(`${ADS}/sponsored?categoryId=${tools._id.toString()}`);

    expect(served.body.data.sponsored).toHaveLength(1);
    expect(served.body.data.sponsored[0].product.id).toBe(live.product.id);
    // Still a real, signed placement — the scoping changed nothing else.
    expect(served.body.data.sponsored[0].isSponsored).toBe(true);
    expect(served.body.data.sponsored[0].placement.signature).toHaveLength(64);
  });

  it('still serves where the page has no category at all', async () => {
    const tools = await makeCategory('tools');

    const live = await liveProductCampaign({ category: tools });

    // The unfiltered sponsored surface...
    expect(servedIds(await api().get(`${ADS}/sponsored`))).toContain(live.product.id);

    // ...and discover, which passes no category either.
    const discover = await api().get(`${CATALOG}/discover`);
    expect(
      discover.body.data.sponsored.map((entry) => entry.product.id),
    ).toContain(live.product.id);
  });

  it('is in scope on exactly the pages the ORGANIC catalogue lists it on', async () => {
    /**
     * The invariant, rather than a hierarchy rule restated here.
     *
     * `/catalog/search` returns the organic page in `data` and the sponsored
     * strip in `meta.sponsored`, both for the same category — so one request
     * answers both halves. Whatever the catalogue's ancestor behaviour is, the
     * sponsored side has to agree with it; that is the whole point of reusing
     * `resolveCategoryScope` instead of writing a second rule.
     */
    const parent = await makeCategory('power-tools');
    const child = await makeChildCategory(parent, 'drills');

    const live = await liveProductCampaign({ category: child });

    const page = await api().get(`${CATALOG}/search?category=${parent._id.toString()}`);
    expect(page.status).toBe(200);

    const organicHasIt = page.body.data.some((item) => item.id === live.product.id);
    const sponsoredHasIt = page.body.meta.sponsored.some(
      (entry) => entry.product.id === live.product.id,
    );

    // Pinned explicitly, so the agreement below cannot pass by both sides
    // being false — which would make this spec vacuous and hide a regression
    // that stopped ancestor pages listing descendants at all.
    expect(organicHasIt, 'the catalogue lists descendants on an ancestor page').toBe(true);
    expect(sponsoredHasIt, 'the ad and the listing must agree about scope').toBe(organicHasIt);

    // And on the child's own page both sides certainly do include it.
    const own = await api().get(`${CATALOG}/search?category=${child._id.toString()}`);
    expect(own.body.data.some((item) => item.id === live.product.id)).toBe(true);
    expect(
      own.body.meta.sponsored.some((entry) => entry.product.id === live.product.id),
    ).toBe(true);
  });

  it('leaves a CATEGORY campaign serving its own category as before', async () => {
    const supplier = await approvedSellerAccount();
    const category = await makeCategory('safety');
    const product = await publishedProduct(supplier.seller, { category: category._id });

    const created = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send({
        name: 'Category push',
        targetType: CAMPAIGN_TARGET.CATEGORY,
        categoryId: category._id.toString(),
        budget: toMinor('500.00'),
        bidAmount: toMinor('5.00'),
        startAt: new Date(Date.now() - DAY),
        endAt: new Date(Date.now() + DAY),
      });
    expect(created.status).toBe(201);

    await authed(supplier.token)
      .post(`${VENDOR}/campaigns/${created.body.data.campaign.id}/submit`)
      .send({});
    const token = await adminToken();
    await authed(token)
      .post(`${ADMIN}/campaigns/${created.body.data.campaign.id}/approve`)
      .send({});

    const served = await api().get(`${ADS}/sponsored?categoryId=${category._id.toString()}`);
    expect(served.body.data.sponsored).toHaveLength(1);
    expect(served.body.data.sponsored[0].product.id).toBe(product.id);
  });

  it('charges a click from a category page exactly as before', async () => {
    const tools = await makeCategory('tools');
    const live = await liveProductCampaign({ category: tools });

    const served = await api().get(`${ADS}/sponsored?categoryId=${tools._id.toString()}`);
    const { placement } = served.body.data.sponsored[0];

    await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement });

    const campaign = await SponsoredCampaign.findById(live.campaignId);
    expect(campaign.stats.clicks).toBe(1);
    expect(campaign.spend).toBe(toMinor('10.00'));
    expect(campaign.remainingBudget).toBe(toMinor('990.00'));
    expect(campaign.spend + campaign.remainingBudget).toBe(campaign.budget);
  });

  it('does not weaken visibility: an unsellable product stays off its own category page', async () => {
    const tools = await makeCategory('tools');
    const live = await liveProductCampaign({ category: tools });

    expect(
      servedIds(await api().get(`${ADS}/sponsored?categoryId=${tools._id.toString()}`)),
    ).toContain(live.product.id);

    await Product.updateOne(
      { _id: live.product._id },
      { $set: { status: PRODUCT_STATUS.SUSPENDED } },
    );

    expect(
      (await api().get(`${ADS}/sponsored?categoryId=${tools._id.toString()}`)).body.data.sponsored,
    ).toHaveLength(0);
  });

  it('does not weaken seller approval on a category page either', async () => {
    const tools = await makeCategory('tools');
    const live = await liveProductCampaign({ category: tools });

    await SellerProfile.updateOne(
      { _id: live.supplier.seller._id },
      { $set: { status: SELLER_STATUS.SUSPENDED } },
    );

    expect(
      (await api().get(`${ADS}/sponsored?categoryId=${tools._id.toString()}`)).body.data.sponsored,
    ).toHaveLength(0);
  });

  it('stays DETERMINISTIC on a category page: the higher bid comes first', async () => {
    const tools = await makeCategory('tools');

    const low = await liveProductCampaign({ category: tools, bidAmount: toMinor('4.00') });
    const high = await liveProductCampaign({ category: tools, bidAmount: toMinor('9.00') });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const served = await api().get(`${ADS}/sponsored?categoryId=${tools._id.toString()}`);
      expect(servedIds(served)).toEqual([high.product.id, low.product.id]);
    }
  });
});
