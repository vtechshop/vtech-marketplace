import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  PLATFORM FEATURE SWITCHES (SaaS S2)
 * ==========================================================================
 *
 * What these pin down:
 *
 *   the eight switches start exactly as the owner approved: everything for
 *     the SaaS programme OFF, Sponsor Ads and Ask AI ON
 *   only an account holding PLATFORM_FEATURES_MANAGE can change one;
 *     reading needs PLATFORM_SETTINGS_READ
 *   every real change writes one FEATURE_SWITCH_CHANGED row; a no-op writes none
 *   a feature that is not built yet cannot be switched on, and reads as off
 *     even if a value is written straight into the database
 *   Sponsor Ads ON serves as before; OFF serves nothing and refuses new
 *     campaigns, submissions and bids, and deletes nothing
 *   Ask AI ON answers as before; OFF answers nothing, and deletes nothing
 *   the existing settings (affiliate programme, B2B verification) are
 *     untouched by a switch change, and the reverse
 */

const ai = vi.hoisted(() => ({ provider: 'mock' }));

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    default: {
      ...actual.default,
      get AI_ASSISTANT_PROVIDER() {
        return ai.provider;
      },
      get aiAssistantEnabled() {
        return ai.provider !== 'off';
      },
    },
  };
});

const mongoose = (await import('mongoose')).default;
const { api, authed, registerAndLogin } = await import('../helpers/api.js');
const { makeSeller, makeProduct, b2cConfig } = await import('../helpers/factories.js');
const { ROLES } = await import('../../src/constants/roles.js');
const { PERMISSIONS, hasPermission } = await import('../../src/constants/permissions.js');
const { CHANNELS, PRODUCT_STATUS, CAMPAIGN_TARGET, AUCTION_STATUS, SPACE_PLACEMENT } = await import(
  '../../src/constants/status.js'
);
const { FEATURE_SWITCHES, FEATURES } = await import('../../src/constants/featureSwitches.js');
const { toMinor } = await import('../../src/utils/money.js');
const { default: User } = await import('../../src/models/User.js');
const { default: PlatformSetting } = await import('../../src/models/PlatformSetting.js');
const { default: AuditLog, AUDIT_ACTIONS } = await import('../../src/models/AuditLog.js');
const { default: SponsoredCampaign } = await import('../../src/models/SponsoredCampaign.js');
const { default: SponsoredSpace } = await import('../../src/models/SponsoredSpace.js');
const { default: SpaceAuction } = await import('../../src/models/SpaceAuction.js');
const { default: SpaceBid } = await import('../../src/models/SpaceBid.js');
const { default: AssistantUsage } = await import('../../src/models/AssistantUsage.js');
const { default: platformSettingsService } = await import(
  '../../src/services/platformSettings.service.js'
);
const { default: featureSwitchesService } = await import(
  '../../src/services/featureSwitches.service.js'
);

const FEATURES_URL = '/api/v1/admin/features';
const SETTINGS_URL = '/api/v1/admin/settings';
const VENDOR_ADS = '/api/v1/vendor/ads';
const ADMIN_ADS = '/api/v1/admin/ads';
const ASSISTANT = '/api/v1/support/assistant';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

/** The approved starting states, exactly. */
const EXPECTED_DEFAULTS = {
  stores: false,
  storeDirectory: false,
  storeBuilder: false,
  subscriptionPurchase: false,
  'subscriptions.enforced': false,
  storeStaff: false,
  multiSellerCheckout: false,
  sponsorAds: true,
  askAi: true,
  vendorPlatformFee: false,
};

beforeEach(() => {
  ai.provider = 'mock';
  platformSettingsService.invalidate();
});

async function adminAccount() {
  const account = await registerAndLogin();
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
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
    b2c: b2cConfig({ mrp: toMinor('599.00'), retailPrice: toMinor('499.00'), offerPrice: undefined }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  return product;
}

const statesOf = (features) => Object.fromEntries(features.map((entry) => [entry.key, entry.enabled]));

async function setSwitch(token, key, enabled) {
  return authed(token).patch(`${FEATURES_URL}/${key}`).send({ enabled });
}

const switchAudits = () => AuditLog.find({ action: AUDIT_ACTIONS.FEATURE_SWITCH_CHANGED }).lean();

/** A campaign that is approved and serving on /ads/sponsored. */
async function liveCampaign() {
  const supplier = await approvedSellerAccount();
  const product = await publishedProduct(supplier.seller);
  const created = await authed(supplier.token)
    .post(`${VENDOR_ADS}/campaigns`)
    .send({
      name: 'Switch test push',
      targetType: CAMPAIGN_TARGET.PRODUCT,
      productId: product.id,
      budget: toMinor('1000.00'),
      bidAmount: toMinor('10.00'),
      startAt: new Date(Date.now() - DAY),
      endAt: new Date(Date.now() + 7 * DAY),
    });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const campaignId = created.body.data.campaign.id;

  const submitted = await authed(supplier.token)
    .post(`${VENDOR_ADS}/campaigns/${campaignId}/submit`)
    .send({});
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);

  const admin = await adminAccount();
  const approved = await authed(admin.token)
    .post(`${ADMIN_ADS}/campaigns/${campaignId}/approve`)
    .send({});
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);

  return { supplier, product, campaignId, admin };
}

/* ========================================================================== *
 * The starting states
 * ========================================================================== */

describe('the starting states', () => {
  it('are exactly the approved ones, with nothing ever configured', async () => {
    const admin = await adminAccount();

    const res = await authed(admin.token).get(FEATURES_URL);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.features.map((entry) => entry.key)).toEqual(Object.keys(EXPECTED_DEFAULTS));
    expect(statesOf(res.body.data.features)).toEqual(EXPECTED_DEFAULTS);
    for (const entry of res.body.data.features) {
      expect(entry.label, entry.key).toBeTruthy();
      expect(entry.description, entry.key).toBeTruthy();
      expect(entry.offMeans, entry.key).toBeTruthy();
    }
  });

  it('read as the defaults on a settings document written before switches existed', async () => {
    // A production-shaped document: saved, but with no `features` at all.
    await PlatformSetting.current();
    await PlatformSetting.collection.updateOne({ key: 'platform' }, { $unset: { features: '' } });
    platformSettingsService.invalidate();

    expect(statesOf(await featureSwitchesService.listFeatures({ fresh: true }))).toEqual(
      EXPECTED_DEFAULTS,
    );
  });

  it('read as the defaults when the settings cannot be read at all', async () => {
    vi.spyOn(PlatformSetting, 'current').mockRejectedValueOnce(new Error('database unreachable'));
    platformSettingsService.invalidate();

    expect(await featureSwitchesService.isFeatureEnabled(FEATURES.SPONSOR_ADS)).toBe(true);
    expect(await featureSwitchesService.isFeatureEnabled(FEATURES.ASK_AI)).toBe(true);
    platformSettingsService.invalidate();
    vi.spyOn(PlatformSetting, 'current').mockRejectedValueOnce(new Error('database unreachable'));
    expect(await featureSwitchesService.isFeatureEnabled(FEATURES.STORES)).toBe(false);
    vi.restoreAllMocks();
  });
});

/* ========================================================================== *
 * Who may read and change them
 * ========================================================================== */

describe('authorization', () => {
  it('only administrators hold the permission to change a switch', () => {
    expect(hasPermission([ROLES.ADMIN], PERMISSIONS.PLATFORM_FEATURES_MANAGE)).toBe(true);
    for (const role of [ROLES.CUSTOMER, ROLES.B2B_BUYER, ROLES.VENDOR, ROLES.AFFILIATE]) {
      expect(hasPermission([role], PERMISSIONS.PLATFORM_FEATURES_MANAGE), role).toBe(false);
      expect(hasPermission([role], PERMISSIONS.PLATFORM_SETTINGS_READ), role).toBe(false);
    }
  });

  it('refuses a signed-out visitor', async () => {
    expect((await api().get(FEATURES_URL)).status).toBe(401);
    expect((await api().patch(`${FEATURES_URL}/sponsorAds`).send({ enabled: false })).status).toBe(401);
  });

  it('refuses customers and sellers, and changes nothing', async () => {
    const customer = await registerAndLogin();
    const seller = await approvedSellerAccount();

    for (const account of [customer, seller]) {
      expect((await authed(account.token).get(FEATURES_URL)).status).toBe(403);
      expect((await setSwitch(account.token, 'sponsorAds', false)).status).toBe(403);
    }

    expect(await featureSwitchesService.isFeatureEnabled(FEATURES.SPONSOR_ADS, { fresh: true })).toBe(
      true,
    );
    expect(await switchAudits()).toHaveLength(0);
  });

  it('refuses an unknown switch and any field besides `enabled`', async () => {
    const admin = await adminAccount();

    expect((await setSwitch(admin.token, 'payments', false)).status).toBeGreaterThanOrEqual(400);
    expect((await setSwitch(admin.token, 'payments', false)).status).toBeLessThan(500);
    const extra = await authed(admin.token)
      .patch(`${FEATURES_URL}/sponsorAds`)
      .send({ enabled: false, platformFeeBasisPoints: 0 });
    expect(extra.status).toBeGreaterThanOrEqual(400);
    expect(extra.status).toBeLessThan(500);
    const notBoolean = await authed(admin.token).patch(`${FEATURES_URL}/sponsorAds`).send({ enabled: 'no' });
    expect(notBoolean.status).toBeGreaterThanOrEqual(400);
    expect(notBoolean.status).toBeLessThan(500);

    expect(await featureSwitchesService.isFeatureEnabled(FEATURES.SPONSOR_ADS, { fresh: true })).toBe(
      true,
    );
    expect((await platformSettingsService.settlementConfig({ fresh: true })).platformFeeBasisPoints).toBe(
      1000,
    );
  });
});

/* ========================================================================== *
 * Changing a switch, and the audit trail
 * ========================================================================== */

describe('changing a switch', () => {
  it('turns Sponsor Ads off and on, one audit row per real change', async () => {
    const admin = await adminAccount();

    const off = await setSwitch(admin.token, 'sponsorAds', false);
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.data.changed).toBe(true);
    expect(statesOf(off.body.data.features)).toEqual({ ...EXPECTED_DEFAULTS, sponsorAds: false });

    // Repeating it is not a change, and is not audited.
    const again = await setSwitch(admin.token, 'sponsorAds', false);
    expect(again.status).toBe(200);
    expect(again.body.data.changed).toBe(false);

    const on = await setSwitch(admin.token, 'sponsorAds', true);
    expect(on.body.data.changed).toBe(true);
    expect(statesOf(on.body.data.features)).toEqual(EXPECTED_DEFAULTS);

    const rows = (await switchAudits()).sort((a, b) => a.createdAt - b.createdAt);
    expect(rows).toHaveLength(2);
    expect(String(rows[0].actor)).toBe(admin.user.id);
    expect(rows[0].before).toEqual({ sponsorAds: true });
    expect(rows[0].after).toEqual({ sponsorAds: false });
    expect(rows[0].message).toBe('Sponsor Ads switched OFF');
    expect(rows[1].before).toEqual({ sponsorAds: false });
    expect(rows[1].after).toEqual({ sponsorAds: true });
  });

  it('turns Ask AI off and on, audited the same way', async () => {
    const admin = await adminAccount();

    expect((await setSwitch(admin.token, 'askAi', false)).body.data.changed).toBe(true);
    expect(await featureSwitchesService.isFeatureEnabled(FEATURES.ASK_AI, { fresh: true })).toBe(false);
    expect((await setSwitch(admin.token, 'askAi', true)).body.data.changed).toBe(true);

    const rows = await switchAudits();
    expect(rows.map((row) => row.after)).toEqual(
      expect.arrayContaining([{ askAi: false }, { askAi: true }]),
    );
  });

  it.each(FEATURE_SWITCHES.filter((entry) => !entry.available).map((entry) => entry.key))(
    'cannot switch on %s, which is not built yet',
    async (key) => {
      const admin = await adminAccount();

      const res = await setSwitch(admin.token, key, true);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.code ?? res.body.error?.code).toBe('FEATURE_NOT_AVAILABLE');

      // Off is already where it is: allowed, and not a change.
      const off = await setSwitch(admin.token, key, false);
      expect(off.status).toBe(200);
      expect(off.body.data.changed).toBe(false);

      expect(await featureSwitchesService.isFeatureEnabled(key, { fresh: true })).toBe(false);
      expect(await switchAudits()).toHaveLength(0);
    },
  );

  it('keeps a not-built feature off even if the database says otherwise', async () => {
    await PlatformSetting.current();
    await PlatformSetting.collection.updateOne(
      { key: 'platform' },
      {
        $set: {
          'features.stores': true,
          'features.storeDirectory': true,
          'features.storeBuilder': true,
          'features.subscriptionPurchase': true,
          'features.subscriptionsEnforced': true,
          'features.storeStaff': true,
        },
      },
    );
    platformSettingsService.invalidate();

    expect(statesOf(await featureSwitchesService.listFeatures({ fresh: true }))).toEqual(
      EXPECTED_DEFAULTS,
    );
  });

  it('leaves the other settings alone, and is left alone by them', async () => {
    const admin = await adminAccount();
    const settingsBefore = (await authed(admin.token).get(SETTINGS_URL)).body.data.settings;

    await setSwitch(admin.token, 'sponsorAds', false);
    const settingsAfter = (await authed(admin.token).get(SETTINGS_URL)).body.data.settings;
    expect({ ...settingsAfter, updatedAt: null }).toEqual({ ...settingsBefore, updatedAt: null });

    // The existing switches still work, and do not move the feature switches.
    const changed = await authed(admin.token)
      .patch(SETTINGS_URL)
      .send({ limits: { affiliateRegistrationOpen: true }, b2bVerification: { enforced: true } });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.data.settings.limits.affiliateRegistrationOpen).toBe(true);
    expect(changed.body.data.settings.b2bVerification.enforced).toBe(true);
    expect(statesOf(await featureSwitchesService.listFeatures({ fresh: true }))).toEqual({
      ...EXPECTED_DEFAULTS,
      sponsorAds: false,
    });
  });
});

/* ========================================================================== *
 * Sponsor Ads, enforced on the server
 * ========================================================================== */

describe('Sponsor Ads', () => {
  it('ON (the default): a live campaign is served on listings and Home', async () => {
    const { campaignId } = await liveCampaign();

    const listing = await api().get('/api/v1/ads/sponsored');
    expect(listing.status).toBe(200);
    expect(listing.body.data.sponsored).toHaveLength(1);

    const home = await api().get('/api/v1/catalog/home');
    expect(home.status).toBe(200);
    expect(JSON.stringify(home.body.data)).toContain('placement');

    expect(await SponsoredCampaign.findById(campaignId)).toBeTruthy();
  });

  it('OFF: nothing is served, and the campaign is kept exactly as it was', async () => {
    const { campaignId, admin } = await liveCampaign();
    const before = await SponsoredCampaign.findById(campaignId).lean();

    await setSwitch(admin.token, 'sponsorAds', false);

    const listing = await api().get('/api/v1/ads/sponsored');
    expect(listing.status).toBe(200);
    expect(listing.body.data.sponsored).toEqual([]);

    const search = await api().get('/api/v1/catalog/search');
    expect(search.status).toBe(200);
    expect(search.body.meta?.sponsored ?? []).toEqual([]);

    const after = await SponsoredCampaign.findById(campaignId).lean();
    expect(after).toEqual(before);

    // ...and it serves again the moment the switch is back on.
    await setSwitch(admin.token, 'sponsorAds', true);
    expect((await api().get('/api/v1/ads/sponsored')).body.data.sponsored).toHaveLength(1);
  });

  it('OFF: a new campaign and a submission are refused; existing ones stay readable', async () => {
    const supplier = await approvedSellerAccount();
    const product = await publishedProduct(supplier.seller);
    const draft = await authed(supplier.token)
      .post(`${VENDOR_ADS}/campaigns`)
      .send({
        name: 'Made before the switch',
        targetType: CAMPAIGN_TARGET.PRODUCT,
        productId: product.id,
        budget: toMinor('500.00'),
        bidAmount: toMinor('5.00'),
        startAt: new Date(Date.now() - DAY),
        endAt: new Date(Date.now() + 7 * DAY),
      });
    expect(draft.status).toBe(201);
    const campaignId = draft.body.data.campaign.id;

    const admin = await adminAccount();
    await setSwitch(admin.token, 'sponsorAds', false);

    const created = await authed(supplier.token)
      .post(`${VENDOR_ADS}/campaigns`)
      .send({
        name: 'Made after the switch',
        targetType: CAMPAIGN_TARGET.PRODUCT,
        productId: product.id,
        budget: toMinor('500.00'),
        bidAmount: toMinor('5.00'),
        startAt: new Date(Date.now() - DAY),
        endAt: new Date(Date.now() + 7 * DAY),
      });
    expect(created.status).toBe(403);
    expect(created.body.code ?? created.body.error?.code).toBe('FEATURE_DISABLED');

    const submitted = await authed(supplier.token)
      .post(`${VENDOR_ADS}/campaigns/${campaignId}/submit`)
      .send({});
    expect(submitted.status).toBe(403);

    // Reading what exists is never locked.
    const list = await authed(supplier.token).get(`${VENDOR_ADS}/campaigns`);
    expect(list.status).toBe(200);
    const read = await authed(supplier.token).get(`${VENDOR_ADS}/campaigns/${campaignId}`);
    expect(read.status).toBe(200);
    expect(await SponsoredCampaign.countDocuments()).toBe(1);
  });

  it('OFF: a new bid on a sponsored space is refused; Home shows no space', async () => {
    await Promise.all([SponsoredSpace.init(), SpaceAuction.init(), SpaceBid.init()]);
    const space = await SponsoredSpace.create({
      key: `HOME_SWITCH_${Date.now()}`,
      name: 'Home hero banner',
      placement: SPACE_PLACEMENT.HOME,
      category: null,
      slotCount: 1,
      reservePrice: 0,
      isActive: true,
      createdBy: new mongoose.Types.ObjectId(),
    });
    const next = new Date();
    next.setUTCMonth(next.getUTCMonth() + 2, 1);
    const period = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}`;
    const { periodStart, periodEnd } = (
      await import('../../src/services/spaceAuction.service.js')
    ).default.periodBounds(period);
    const auction = await SpaceAuction.create({
      space: space._id,
      period,
      periodStart,
      periodEnd,
      bidsOpenAt: new Date(Date.now() - 2 * HOUR),
      bidsCloseAt: new Date(Date.now() + DAY),
      status: AUCTION_STATUS.OPEN,
      reservePrice: 0,
    });

    const bidder = await approvedSellerAccount();
    const first = await authed(bidder.token)
      .post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`)
      .send({ amount: toMinor('2500.00') });
    expect(first.status, JSON.stringify(first.body)).toBe(201);

    const admin = await adminAccount();
    await setSwitch(admin.token, 'sponsorAds', false);

    const second = await authed(bidder.token)
      .post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`)
      .send({ amount: toMinor('5000.00') });
    expect(second.status).toBe(403);
    expect(second.body.code ?? second.body.error?.code).toBe('FEATURE_DISABLED');

    // The bid already placed is kept, and the auction is still readable.
    expect(await SpaceBid.countDocuments({ auction: auction._id })).toBe(1);
    expect((await authed(bidder.token).get(`/api/v1/vendor/ad-auctions/${auction._id}`)).status).toBe(
      200,
    );

    const home = await api().get('/api/v1/spaces/home');
    expect(home.status).toBe(200);
    expect(home.body.data.spaces).toEqual([]);
    expect(await SponsoredSpace.countDocuments({ _id: space._id })).toBe(1);
  });
});

/* ========================================================================== *
 * Ask AI, enforced on the server
 * ========================================================================== */

describe('Ask AI', () => {
  const question = (text) => ({ messages: [{ role: 'user', text }] });

  it('ON (the default): the assistant is on and answers', async () => {
    const customer = await registerAndLogin();

    const status = await authed(customer.token).get(ASSISTANT);
    expect(status.status).toBe(200);
    expect(status.body.data.enabled).toBe(true);

    const res = await authed(customer.token).post(`${ASSISTANT}/messages`).send(question('Where is my order?'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.reply.text).toBeTruthy();
  });

  it('OFF: the assistant says so and answers nothing; past usage is kept', async () => {
    const customer = await registerAndLogin();
    await authed(customer.token).post(`${ASSISTANT}/messages`).send(question('Where is my order?'));
    const usageBefore = await AssistantUsage.find({}).lean();

    const admin = await adminAccount();
    await setSwitch(admin.token, 'askAi', false);

    const status = await authed(customer.token).get(ASSISTANT);
    expect(status.status).toBe(200);
    expect(status.body.data.enabled).toBe(false);

    const res = await authed(customer.token).post(`${ASSISTANT}/messages`).send(question('Where is my order?'));
    expect(res.status).toBe(503);
    expect(res.body.code ?? res.body.error?.code).toBe('ASSISTANT_OFF');

    expect(await AssistantUsage.find({}).lean()).toEqual(usageBefore);
  });

  it('stays off when the deployment has it off, whatever the switch says', async () => {
    ai.provider = 'off';
    const customer = await registerAndLogin();

    expect(await featureSwitchesService.isFeatureEnabled(FEATURES.ASK_AI)).toBe(true);
    expect((await authed(customer.token).get(ASSISTANT)).body.data.enabled).toBe(false);
  });
});
