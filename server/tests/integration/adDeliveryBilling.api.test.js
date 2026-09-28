import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  CAMPAIGN_STATUS,
  CAMPAIGN_TARGET,
  AD_EVENT_TYPE,
  AD_PRICING_MODEL,
  CHARGEABLE_AD_PRICING_MODELS,
  isChargeablePricingModel,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import SponsoredCampaign from '../../src/models/SponsoredCampaign.js';
import AdEvent from '../../src/models/AdEvent.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';

/**
 * ==========================================================================
 *  DELIVERED ADVERTISING MUST BE BILLED
 * ==========================================================================
 *
 * The pricing vocabulary is deliberately wider than the billing code. CPM is a
 * declared value so the field never has to be widened later, and
 * `constants/status.js` says of it: "the service refuses anything it cannot
 * actually charge."
 *
 * NOTHING REFUSED IT. `ads.validation.js` accepted `pricingModel: 'CPM'`,
 * `createCampaign` stored it, moderation approved it, and `selectForListing`
 * served it. Then `chargeFor` — which has only a CPC branch — priced every
 * event at zero. So the budget never fell, the exhaustion check that ends a
 * campaign never fired, and the campaign advertised free until its end date
 * with `spend` reading zero the whole time.
 *
 * Twenty clicks against a live CPM campaign produced twenty AdEvents, twenty
 * counted clicks, and a charge of nothing.
 *
 * What is asserted here: a campaign we can bill is billed exactly once per
 * placement at the agreed bid, and a campaign we cannot bill never runs.
 */

const VENDOR = '/api/v1/vendor/ads';
const ADMIN = '/api/v1/admin/ads';
const ADS = '/api/v1/ads';
const DAY = 24 * 60 * 60 * 1000;

/* -------------------------------------------------------------------------- */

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

async function publishedProduct(seller) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({ mrp: toMinor('1000.00'), retailPrice: toMinor('800.00') }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  return product;
}

function campaignBody(product, overrides = {}) {
  return {
    name: 'Delivery billing',
    targetType: CAMPAIGN_TARGET.PRODUCT,
    productId: product.id,
    budget: toMinor('1000.00'),
    bidAmount: toMinor('10.00'),
    startAt: new Date(Date.now() - DAY),
    endAt: new Date(Date.now() + 7 * DAY),
    ...overrides,
  };
}

/** A campaign approved and serving, on whatever pricing model is asked for. */
async function liveCampaign(overrides = {}) {
  const supplier = await approvedSellerAccount();
  const product = await publishedProduct(supplier.seller);

  const created = await authed(supplier.token)
    .post(`${VENDOR}/campaigns`)
    .send(campaignBody(product, overrides));
  expect(created.status, JSON.stringify(created.body)).toBe(201);

  const campaignId = created.body.data.campaign.id;
  await authed(supplier.token).post(`${VENDOR}/campaigns/${campaignId}/submit`).send({});
  const token = await adminToken();
  const approved = await authed(token).post(`${ADMIN}/campaigns/${campaignId}/approve`).send({});
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);

  return { supplier, product, campaignId, adminToken: token };
}

const servePlacement = async () => {
  const res = await api().get(`${ADS}/sponsored`);
  return res.body.data.sponsored[0]?.placement ?? null;
};

const reportEvent = (placement, type) =>
  api().post(`${ADS}/events`).send({ type, placement });

const billingOf = async (campaignId) => {
  const campaign = await SponsoredCampaign.findById(campaignId);
  const events = await AdEvent.find({ campaign: campaignId });
  return {
    campaign,
    events,
    chargedEvents: events.filter((event) => event.charged),
    totalCharged: events.reduce((sum, event) => sum + event.charge, 0),
  };
};

/* ========================================================================== *
 * 1. A billable delivery is billed
 * ========================================================================== */

describe('a delivered click on a billable campaign', () => {
  it('charges the agreed bid, once, and records it on the event', async () => {
    const { campaignId } = await liveCampaign({ pricingModel: AD_PRICING_MODEL.CPC });
    const placement = await servePlacement();
    expect(placement).not.toBeNull();

    const reported = await reportEvent(placement, AD_EVENT_TYPE.CLICK);
    expect(reported.status).toBe(200);

    const { campaign, chargedEvents, totalCharged } = await billingOf(campaignId);

    // The billing record: the AdEvent carries what it cost.
    expect(chargedEvents).toHaveLength(1);
    expect(chargedEvents[0].charge).toBe(toMinor('10.00'));
    expect(totalCharged).toBe(toMinor('10.00'));

    // And the campaign's money moved by exactly that.
    expect(campaign.spend).toBe(toMinor('10.00'));
    expect(campaign.remainingBudget).toBe(campaign.budget - campaign.spend);
    expect(campaign.stats.clicks).toBe(1);
  });

  it('keeps the budget invariant across several deliveries', async () => {
    const { campaignId } = await liveCampaign({ pricingModel: AD_PRICING_MODEL.CPC });

    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const placement = await servePlacement();
      // eslint-disable-next-line no-await-in-loop
      await reportEvent(placement, AD_EVENT_TYPE.CLICK);
    }

    const { campaign, totalCharged } = await billingOf(campaignId);
    expect(campaign.spend).toBe(toMinor('40.00'));
    expect(totalCharged).toBe(campaign.spend);
    // budget = spend + remainingBudget, always.
    expect(campaign.spend + campaign.remainingBudget).toBe(campaign.budget);
  });

  it('bills a replayed placement only once', async () => {
    const { campaignId } = await liveCampaign({ pricingModel: AD_PRICING_MODEL.CPC });
    const placement = await servePlacement();

    const first = await reportEvent(placement, AD_EVENT_TYPE.CLICK);
    const second = await reportEvent(placement, AD_EVENT_TYPE.CLICK);
    const third = await reportEvent(placement, AD_EVENT_TYPE.CLICK);

    expect(first.body.data.recorded).toBe(true);
    expect(second.body.data.recorded).toBe(false);
    expect(third.body.data.recorded).toBe(false);

    const { campaign, chargedEvents } = await billingOf(campaignId);
    expect(chargedEvents).toHaveLength(1);
    expect(campaign.spend).toBe(toMinor('10.00'));
  });

  it('counts an impression without billing for it, under CPC', async () => {
    const { campaignId } = await liveCampaign({ pricingModel: AD_PRICING_MODEL.CPC });
    const placement = await servePlacement();

    await reportEvent(placement, AD_EVENT_TYPE.IMPRESSION);

    const { campaign, chargedEvents } = await billingOf(campaignId);
    expect(chargedEvents).toHaveLength(0);
    expect(campaign.spend).toBe(0);
    expect(campaign.stats.impressions).toBe(1);
  });
});

/* ========================================================================== *
 * 2. A campaign we cannot bill never runs — the defect
 * ========================================================================== */

describe('a campaign on a pricing model that cannot be billed', () => {
  it('is refused at creation rather than served for nothing', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);

    const refused = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send(campaignBody(product, { pricingModel: AD_PRICING_MODEL.CPM }));

    /**
     * THE REGRESSION: this was a 201, and the campaign then ran free.
     *
     * 422 rather than 400 since the request validator also refuses an
     * unsupported model, so the refusal now happens at the boundary before the
     * service is reached. Earlier and stricter — the promise asserted here is
     * that it is refused and nothing is stored, which both hold.
     */
    expect(refused.status).toBe(422);
    // The validator names the offending FIELD rather than echoing the value it
    // rejected, so the refusal is still identifiably about the pricing model.
    expect(JSON.stringify(refused.body)).toMatch(/pricingModel/i);

    expect(await SponsoredCampaign.countDocuments({ seller: supplier.seller._id })).toBe(0);
  });

  /**
   * The edit schema carries no `pricingModel` at all, so the model is fixed at
   * creation and the request is refused before it reaches the service. Asserted
   * as "refused, and the stored model did not move" rather than on one status
   * code, because which layer says no is not the promise — that it cannot be
   * switched onto an unbillable model after approval is.
   */
  it('cannot be switched onto after the campaign exists', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);

    const created = await authed(supplier.token)
      .post(`${VENDOR}/campaigns`)
      .send(campaignBody(product));
    expect(created.status).toBe(201);

    const edited = await authed(supplier.token)
      .patch(`${VENDOR}/campaigns/${created.body.data.campaign.id}`)
      .send({ pricingModel: AD_PRICING_MODEL.CPM });

    expect(edited.status).toBeGreaterThanOrEqual(400);
    expect(edited.status).toBeLessThan(500);

    const stored = await SponsoredCampaign.findById(created.body.data.campaign.id);
    expect(stored.pricingModel).toBe(AD_PRICING_MODEL.CPC);
  });

  it('is never served, even if one is already stored from before the guard', async () => {
    const { campaignId } = await liveCampaign({ pricingModel: AD_PRICING_MODEL.CPC });

    // Exactly the row the old code could produce: live, approved, and unbillable.
    await SponsoredCampaign.updateOne(
      { _id: campaignId },
      { $set: { pricingModel: AD_PRICING_MODEL.CPM } },
    );
    const stored = await SponsoredCampaign.findById(campaignId);
    expect(stored.status).toBe(CAMPAIGN_STATUS.ACTIVE);

    const placement = await servePlacement();

    // Declining to serve is the same judgement the budget check makes: never
    // run an ad that can never be charged for.
    expect(placement).toBeNull();

    const { campaign, chargedEvents } = await billingOf(campaignId);
    expect(chargedEvents).toHaveLength(0);
    expect(campaign.spend).toBe(0);
  });

  it('declares exactly which models are billable, in one place', () => {
    expect(CHARGEABLE_AD_PRICING_MODELS).toEqual([AD_PRICING_MODEL.CPC]);
    expect(isChargeablePricingModel(AD_PRICING_MODEL.CPC)).toBe(true);
    expect(isChargeablePricingModel(AD_PRICING_MODEL.CPM)).toBe(false);
    expect(isChargeablePricingModel(undefined)).toBe(false);
  });
});

/* ========================================================================== *
 * 3. Nothing else moved
 * ========================================================================== */

describe('the rest of the advertising contract is unchanged', () => {
  it('still defaults to the billable model when none is asked for', async () => {
    const { campaignId } = await liveCampaign();
    const campaign = await SponsoredCampaign.findById(campaignId);
    expect(campaign.pricingModel).toBe(AD_PRICING_MODEL.CPC);
    expect(campaign.status).toBe(CAMPAIGN_STATUS.ACTIVE);
  });

  it('still ends a campaign when the budget cannot pay another click', async () => {
    const { campaignId } = await liveCampaign({
      budget: toMinor('10.00'),
      bidAmount: toMinor('10.00'),
    });

    const placement = await servePlacement();
    await reportEvent(placement, AD_EVENT_TYPE.CLICK);

    const campaign = await SponsoredCampaign.findById(campaignId);
    expect(campaign.spend).toBe(toMinor('10.00'));
    expect(campaign.remainingBudget).toBe(0);
    expect(campaign.status).toBe(CAMPAIGN_STATUS.ENDED);
    expect(campaign.endReason).toBe('BUDGET_EXHAUSTED');
  });

  it('still refuses to bill against a forged placement', async () => {
    const { campaignId } = await liveCampaign();
    const placement = await servePlacement();

    const forged = await reportEvent(
      { ...placement, signature: 'f'.repeat(64) },
      AD_EVENT_TYPE.CLICK,
    );

    expect(forged.status).toBe(401);
    const { campaign, events } = await billingOf(campaignId);
    expect(events).toHaveLength(0);
    expect(campaign.spend).toBe(0);
  });

  /**
   * This assertion used to read "writes nothing to the settlement ledger —
   * advertising has never touched it", and it was true: the chargeability fix
   * deliberately stopped at the campaign budget and left monetisation alone.
   *
   * The postpaid decision crossed that boundary on purpose — a billable click
   * is now credit extended to the seller and books an AD_SPEND debit. So the
   * test keeps its job, pinning where advertising money goes, and states the
   * contract that now holds instead of the one that no longer does.
   */
  it('books the charge to the settlement ledger, once, for what it cost', async () => {
    const { campaignId } = await liveCampaign();
    const placement = await servePlacement();
    await reportEvent(placement, AD_EVENT_TYPE.CLICK);

    const { campaign, chargedEvents } = await billingOf(campaignId);
    expect(campaign.spend).toBe(toMinor('10.00'));

    const debits = await SettlementLedgerEntry.find({ type: 'AD_SPEND' });
    expect(debits).toHaveLength(1);
    expect(debits[0].amount).toBe(chargedEvents[0].charge);
    expect(debits[0].direction).toBe('DEBIT');
  });
});
