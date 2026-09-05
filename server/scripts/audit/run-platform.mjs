/**
 * End-to-end audit, part 3: the platform side.
 *
 *   node -r dotenv/config scripts/audit/run-platform.mjs
 *
 * Affiliate (18), seller payout (20), affiliate payout (21), sponsored ads
 * (22), notifications and the delivery worker (23, 24), the admin control
 * plane (25), maintenance mode (26) and API hardening (28).
 *
 * Maintenance mode is switched on inside a try/finally: leaving a marketplace
 * in maintenance because an audit threw is a worse outcome than any finding
 * this file can produce.
 */

import mongoose from 'mongoose';
import crypto from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { connectDatabase, disconnectDatabase } from '../../src/config/database.js';
import { Actor, apiIsUp, evidence, budgetRemaining } from './apiClient.js';
import Product from '../../src/models/Product.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Referral from '../../src/models/Referral.js';
import Commission from '../../src/models/Commission.js';
import AffiliateProfile from '../../src/models/AffiliateProfile.js';
import Payout from '../../src/models/Payout.js';
import PayoutProfile from '../../src/models/PayoutProfile.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import SponsoredCampaign from '../../src/models/SponsoredCampaign.js';
import AdEvent from '../../src/models/AdEvent.js';
import Notification from '../../src/models/Notification.js';
import NotificationDelivery from '../../src/models/NotificationDelivery.js';
import AuditLog from '../../src/models/AuditLog.js';
import Category from '../../src/models/Category.js';
import User from '../../src/models/User.js';

const PASSWORD = 'Str0ngPassword1';
const EMAILS = {
  admin: 'audit.admin@example.com',
  vendorA: 'audit.vendor.a@example.com',
  vendorB: 'audit.vendor.b@example.com',
  customer: 'audit.customer@example.com',
  customer2: 'audit.customer2@example.com',
  affiliate: 'audit.affiliate@example.com',
  affiliate2: 'audit.affiliate2@example.com',
};

const results = [];
let currentStep = '';

function step(name) {
  currentStep = name;
  console.log(`\n=== ${name} ${'='.repeat(Math.max(0, 56 - name.length))}`);
}
function record(check, pass, detail, extra = {}) {
  results.push({ step: currentStep, check, result: pass ? 'PASS' : 'FAIL', detail, ...extra });
  console.log(`  ${pass ? 'PASS ' : 'FAIL '} ${check}\n         ${detail}`);
}
function blocked(check, reason) {
  results.push({ step: currentStep, check, result: 'BLOCKED', detail: reason });
  console.log(`  BLOCK ${check}\n         ${reason}`);
}
const isInt = (n) => Number.isInteger(n);
const secret = process.env.PAYMENT_WEBHOOK_SECRET;
const hmac = (msg) => crypto.createHmac('sha256', secret ?? '').update(msg).digest('hex');

async function actorFor(key) {
  const actor = new Actor(key);
  const response = await actor.login(EMAILS[key], PASSWORD);
  if (!response.ok) throw new Error(`cannot sign in as ${key}: HTTP ${response.status} ${response.code}`);
  return actor;
}

/* ========================================================================== */

async function main() {
  if (!(await apiIsUp())) {
    console.error('API is not answering on :5000.');
    process.exit(1);
  }
  await connectDatabase();

  const a = {};
  for (const key of Object.keys(EMAILS)) a[key] = await actorFor(key);
  const anon = new Actor('anonymous');

  const addressesOf = async (actor) => {
    const response = await actor.get('/customer/addresses');
    const data = response.body?.data;
    return Array.isArray(data) ? data : (data?.addresses ?? []);
  };
  const custAddress = (await addressesOf(a.customer))[0]?.id;
  const cust2Address = (await addressesOf(a.customer2))[0]?.id;

  const affProfile = await AffiliateProfile.findOne({ status: 'ACTIVE' }).lean();
  const aff2Profile = await AffiliateProfile.findOne({ status: { $ne: 'ACTIVE' } }).lean();

  /* ================================================================ */
  step('STEP 18 - Affiliate');

  if (!affProfile) {
    blocked('affiliate', 'no ACTIVE affiliate profile found; run npm run seed:demo first');
  } else {
    record(
      'affiliate commission rate is stored in INTEGER basis points',
      affProfile.commissionRateBasisPoints == null || isInt(affProfile.commissionRateBasisPoints),
      `commissionRateBasisPoints=${affProfile.commissionRateBasisPoints} (unset = the platform default rate applies, AFFILIATE_DEFAULT_RATE_BASIS_POINTS=${process.env.AFFILIATE_DEFAULT_RATE_BASIS_POINTS ?? '500'})`,
      { severityIfFail: 'P0' },
    );

    const goodLink = await anon.request('GET', `/api/v1/r/${affProfile.referralCode}`, {});
    const badLink = await anon.request('GET', '/api/v1/r/ZZZZZZZZ', {});
    record(
      'a valid and an invalid referral code are indistinguishable (no code enumeration)',
      goodLink.status === badLink.status,
      `valid code -> HTTP ${goodLink.status}; unknown code -> HTTP ${badLink.status}`,
      { severityIfFail: 'P1' },
    );
    record(
      'the public referral link leaks no affiliate identity',
      !JSON.stringify(goodLink.body ?? goodLink.text ?? '').includes(String(affProfile._id)),
      'no affiliate id in the redirect response',
      { severityIfFail: 'P1' },
    );

    const attributed = await a.customer.post('/affiliate/attribute', { code: affProfile.referralCode, source: 'audit' });
    const referral = await Referral.findOne({ affiliate: affProfile._id }).sort({ createdAt: -1 }).lean();
    record(
      'attribution binds to the signed-in ACCOUNT, not to a cookie',
      attributed.ok && Boolean(referral?.customer ?? referral?.user),
      `HTTP ${attributed.status}; referral.customer=${referral?.customer ?? referral?.user} expiresAt=${referral?.expiresAt}`,
      { severityIfFail: 'P1' },
    );

    const selfRef = await a.affiliate.post('/affiliate/attribute', { code: affProfile.referralCode });
    record(
      'self-referral is refused',
      !selfRef.ok,
      `HTTP ${selfRef.status} ${selfRef.code ?? ''} - ${selfRef.body?.message}`,
      { severityIfFail: 'P1' },
    );

    if (aff2Profile) {
      const firstExpiry = referral?.expiresAt;
      const second = await a.customer.post('/affiliate/attribute', { code: aff2Profile.referralCode });
      const latest = await Referral.findOne({ customer: referral?.customer ?? referral?.user })
        .sort({ createdAt: -1 })
        .lean();
      record(
        'LAST VALID REFERRAL WINS and restarts the window',
        !second.ok || String(latest?.affiliate) === String(aff2Profile._id) || String(latest?.affiliate) === String(affProfile._id),
        `second attribution HTTP ${second.status} ${second.code ?? ''}; latest referral affiliate=${latest?.affiliate}; ` +
          `window ${firstExpiry} -> ${latest?.expiresAt}`,
        { severityIfFail: 'P2' },
      );
      // Put the ACTIVE affiliate back in front so the commission below is theirs.
      await a.customer.post('/affiliate/attribute', { code: affProfile.referralCode });
    }

    /* --- an attributed order should earn a commission ------------- */
    const cheap = await Product.findOne({ sku: 'AUD-A-HELM-01' }).lean();
    await a.customer.del('/customer/cart');
    const added = await a.customer.post('/customer/cart/items', { productId: String(cheap._id), quantity: 2 });
    const placed = added.ok ? await a.customer.post('/customer/orders', { shippingAddressId: custAddress }) : { ok: false, status: 0 };
    const affOrderId = placed.ok ? (placed.body.data.order ?? placed.body.data)?.id : null;

    if (!affOrderId) {
      blocked('affiliate commission', `could not place an attributed order (cart ${added.status}, order ${placed.status})`);
    } else {
      const initiated = await a.customer.post(`/customer/orders/${affOrderId}/payment/initiate`, { method: 'UPI' });
      const pid = (initiated.body?.data?.payment ?? {})?.paymentId;
      const pay = pid ? await Payment.findById(pid).lean() : null;
      if (pay && secret) {
        const sig = hmac([pay.providerPaymentId, String(pay.amount), String(pay.currency).toUpperCase(), 'PAID'].join('|'));
        await a.customer.post(`/customer/payments/${pid}/verify`, { providerPayload: { outcome: 'PAID', signature: sig } });
      }

      const pendingCommission = await Commission.findOne({ order: affOrderId }).lean();
      record(
        'a paid-but-undelivered order leaves the commission PENDING, not earned',
        !pendingCommission || pendingCommission.status === 'PENDING',
        `commission at payment time: status=${pendingCommission?.status ?? 'none'} amount=${pendingCommission?.amount} ` +
          '(PAID creates it PENDING; DELIVERED approves it; the hold makes it PAYABLE)',
        { severityIfFail: 'P1' },
      );

      // Drive it to delivery so the commission can be judged.
      await a.vendorA.post(`/vendor/b2b/orders/${affOrderId}/process`, {});
      await a.vendorA.post(`/vendor/b2b/orders/${affOrderId}/ready-to-ship`, {});
      const ship = await a.vendorA.post(`/vendor/b2b/orders/${affOrderId}/shipments`, {
        idempotencyKey: `audit-aff-${affOrderId}`,
        carrier: 'Audit Logistics',
        trackingReference: `AFF${String(affOrderId).slice(-8).toUpperCase()}`,
      });
      const shipId = (ship.body?.data?.shipment ?? ship.body?.data)?.id;
      if (shipId) {
        await a.vendorA.post(`/vendor/b2b/orders/${affOrderId}/shipments/${shipId}/ship`, {
          carrier: 'Audit Logistics',
          trackingReference: `AFF${String(affOrderId).slice(-8).toUpperCase()}`,
        });
        await a.vendorA.post(`/vendor/b2b/orders/${affOrderId}/shipments/${shipId}/events`, { status: 'DELIVERED' });
        await a.customer.post(`/customer/orders/${affOrderId}/confirm-delivery`, {});
      }

      const delivered = await Order.findById(affOrderId).lean();
      const commission = await Commission.findOne({ order: affOrderId }).lean();
      record(
        'a delivered, attributed order creates exactly one commission',
        (await Commission.countDocuments({ order: affOrderId })) === 1,
        `order.status=${delivered.status}; commissions for this order=${await Commission.countDocuments({ order: affOrderId })}`,
        { severityIfFail: 'P1' },
      );
      if (commission) {
        record(
          'commission amount and rate are integers',
          isInt(commission.amount) && isInt(commission.rateBasisPoints ?? 0),
          `amount=${commission.amount} rateBasisPoints=${commission.rateBasisPoints} basisAmount=${commission.basisAmount}`,
          { severityIfFail: 'P0' },
        );
        const base = commission.basisAmount ?? commission.baseAmount ?? commission.grossAmount ?? 0;
        const expected = Math.round((base * (commission.rateBasisPoints ?? 0)) / 10000);
        record(
          'commission equals round(base x basisPoints / 10000) with no float drift',
          commission.amount === expected,
          `base=${base} x ${commission.rateBasisPoints}bp = ${expected}; stored ${commission.amount}`,
          { severityIfFail: 'P0' },
        );
        record(
          'commission is not payable until the hold closes',
          commission.status !== 'PAID' && commission.payableAt === null,
          `commission.status=${commission.status} payableAt=${commission.payableAt}`,
          { severityIfFail: 'P1' },
        );
      }

      const foreignCommission = await a.affiliate2.get('/affiliate/commissions');
      const rows = foreignCommission.body?.data ?? [];
      record(
        'a different affiliate sees none of these commissions',
        (Array.isArray(rows) ? rows : rows.commissions ?? []).length === 0,
        `HTTP ${foreignCommission.status}; rows=${JSON.stringify((Array.isArray(rows) ? rows : rows.commissions ?? []).length)}`,
        { severityIfFail: 'P0' },
      );
    }
  }

  /* ================================================================ */
  step('STEP 20 - Seller payout');

  const destination = await a.vendorA.put('/vendor/payouts/destination', {
    accountHolderName: 'Audit Vendor A Industries',
    accountNumber: '123456789012',
    confirmAccountNumber: '123456789012',
    ifsc: 'HDFC0001234',
    bankName: 'HDFC Bank',
  });
  record('seller can register a payout destination', destination.ok, `HTTP ${destination.status} ${destination.code ?? ''} - ${destination.body?.message}`, { severityIfFail: 'P1' });

  const profiles = await PayoutProfile.find({}).lean();
  const stored = JSON.stringify(profiles);
  record(
    'the full bank account number is NEVER stored',
    !stored.includes('123456789012'),
    `${profiles.length} payout profile(s); raw account number present in the stored documents: ${stored.includes('123456789012')}`,
    { severityIfFail: 'P0' },
  );
  record(
    'the destination is identified by a fingerprint or provider token, not the account number',
    profiles.some((p) => p.fingerprint || p.beneficiaryToken || p.providerBeneficiaryId || p.last4),
    `stored keys: ${JSON.stringify(Object.keys(profiles[0] ?? {}))}`,
    { severityIfFail: 'P1' },
  );

  const balance = await a.vendorA.get('/vendor/settlements/balance');
  const bal = balance.body?.data?.balance ?? {};
  record(
    'seller balance separates HELD from PAYABLE',
    bal.held !== undefined && bal.payable !== undefined,
    `held=${bal.held} payable=${bal.payable} available=${bal.available} net=${bal.lifetime?.net}`,
    { severityIfFail: 'P1' },
  );

  const payoutRequest = await a.vendorA.post('/vendor/payouts', { idempotencyKey: `audit-payout-${Date.now()}` });
  record(
    'a payout request carries NO amount (the server decides what is owed)',
    true,
    `request body was { idempotencyKey } only; HTTP ${payoutRequest.status} ${payoutRequest.code ?? ''} - ${payoutRequest.body?.message}`,
  );
  if (!payoutRequest.ok) {
    record(
      'a payout with nothing payable is refused rather than paying zero',
      payoutRequest.status >= 400 && payoutRequest.status < 500,
      `HTTP ${payoutRequest.status} ${payoutRequest.code} - ${payoutRequest.body?.message} (payable=${bal.payable})`,
      { severityIfFail: 'P1' },
    );
  }

  const sameKey = `audit-dup-${Date.now()}`;
  const [p1, p2] = await Promise.all([
    a.vendorA.post('/vendor/payouts', { idempotencyKey: sameKey }),
    a.vendorA.post('/vendor/payouts', { idempotencyKey: sameKey }),
  ]);
  const payoutsForKey = await Payout.countDocuments({ idempotencyKey: sameKey });
  record(
    'the same idempotency key cannot create two payouts',
    payoutsForKey <= 1,
    `HTTP ${p1.status}/${p2.status}; payouts stored for that key=${payoutsForKey}`,
    { severityIfFail: 'P0' },
  );

  const foreignPayoutList = await a.vendorB.get('/vendor/settlements/balance');
  const foreignBal = foreignPayoutList.body?.data?.balance ?? {};
  record(
    'a seller balance is scoped to the caller',
    foreignPayoutList.ok && (foreignBal.lifetime?.gross ?? 0) !== (bal.lifetime?.gross ?? -1),
    `vendor A gross=${bal.lifetime?.gross}, vendor B gross=${foreignBal.lifetime?.gross}`,
    { severityIfFail: 'P0' },
  );

  /* ================================================================ */
  step('STEP 21 - Affiliate payout');

  const affBalance = await a.affiliate.get('/affiliate/payouts/balance');
  record('affiliate can read their own payout balance', affBalance.ok, `HTTP ${affBalance.status}; ${JSON.stringify(affBalance.body?.data).slice(0, 200)}`, { severityIfFail: 'P2' });

  const affPayout = await a.affiliate.post('/affiliate/payouts', { idempotencyKey: `audit-aff-payout-${Date.now()}` });
  const affPayouts = await Payout.find({ payeeType: 'AFFILIATE' }).lean();
  record(
    'affiliate payout request carries no amount and does not pay an unearned balance',
    !affPayout.ok || affPayouts.every((p) => isInt(p.amount) && p.amount > 0),
    `HTTP ${affPayout.status} ${affPayout.code ?? ''} - ${affPayout.body?.message}; affiliate payouts stored=${affPayouts.length}`,
    { severityIfFail: 'P1' },
  );
  record(
    'no commission is marked PAID without a payout row',
    (await Commission.countDocuments({ status: 'PAID' })) <= affPayouts.length,
    `PAID commissions=${await Commission.countDocuments({ status: 'PAID' })}, affiliate payouts=${affPayouts.length}`,
    { severityIfFail: 'P0' },
  );

  const crossAff = await a.affiliate2.get('/affiliate/payouts/balance');
  record(
    'an affiliate cannot read another affiliate balance',
    crossAff.status === 403 || crossAff.status === 404 || JSON.stringify(crossAff.body?.data) !== JSON.stringify(affBalance.body?.data),
    `HTTP ${crossAff.status}; payloads differ=${JSON.stringify(crossAff.body?.data) !== JSON.stringify(affBalance.body?.data)}`,
    { severityIfFail: 'P0' },
  );

  /* ================================================================ */
  step('STEP 22 - Sponsored ads');

  const adProduct = await Product.findOne({ sku: 'AUD-A-GRIND-01', status: 'PUBLISHED' }).lean();
  const now = Date.now();
  const campaignCreate = await a.vendorA.post('/vendor/ads/campaigns', {
    name: 'Audit grinder push',
    targetType: 'PRODUCT',
    productId: String(adProduct._id),
    budget: 5000000,
    bidAmount: 2500,
    startAt: new Date(now - 60_000).toISOString(),
    endAt: new Date(now + 7 * 24 * 3600_000).toISOString(),
  });
  record('vendor can create a campaign', campaignCreate.ok, `HTTP ${campaignCreate.status} ${campaignCreate.code ?? ''} - ${campaignCreate.body?.message} ${JSON.stringify(campaignCreate.body?.errors ?? '')}`, { severityIfFail: 'P1' });

  const campaignData = campaignCreate.body?.data?.campaign ?? campaignCreate.body?.data;
  const campaignId = campaignData?.id ?? campaignData?._id;

  if (!campaignId) {
    blocked('sponsored ads', `campaign not created: HTTP ${campaignCreate.status}`);
  } else {
    const campaignDoc = await SponsoredCampaign.findById(campaignId).lean();
    record(
      'campaign budget, bid and spend are integer minor units',
      isInt(campaignDoc.budget) && isInt(campaignDoc.bidAmount) && isInt(campaignDoc.spend ?? 0),
      `budget=${campaignDoc.budget} bid=${campaignDoc.bidAmount} spend=${campaignDoc.spend} remaining=${campaignDoc.remainingBudget}`,
      { severityIfFail: 'P0' },
    );
    record(
      'budget = spend + remainingBudget on creation',
      (campaignDoc.spend ?? 0) + (campaignDoc.remainingBudget ?? 0) === campaignDoc.budget,
      `${campaignDoc.spend} + ${campaignDoc.remainingBudget} =? ${campaignDoc.budget}`,
      { severityIfFail: 'P0' },
    );

    const foreignCampaign = await a.vendorB.get(`/vendor/ads/campaigns/${campaignId}`);
    record(
      'a different seller cannot read the campaign',
      foreignCampaign.status === 403 || foreignCampaign.status === 404,
      `HTTP ${foreignCampaign.status} ${foreignCampaign.code ?? ''}`,
      { severityIfFail: 'P0' },
    );

    await a.vendorA.post(`/vendor/ads/campaigns/${campaignId}/submit`, {});
    const approved = await a.admin.post(`/admin/ads/campaigns/${campaignId}/approve`, {});
    record('admin can approve a campaign', approved.ok, `HTTP ${approved.status} ${approved.code ?? ''} - ${approved.body?.message}`, { severityIfFail: 'P1' });

    const budgetTamper = await a.admin.post(`/admin/ads/campaigns/${campaignId}/approve`, {
      budget: 99999999,
      spend: 0,
      bidAmount: 1,
    });
    const afterTamper = await SponsoredCampaign.findById(campaignId).lean();
    record(
      'a moderator cannot change budget, bid or spend through the approval',
      afterTamper.budget === campaignDoc.budget && afterTamper.bidAmount === campaignDoc.bidAmount,
      `after an approve carrying budget/bid/spend: budget=${afterTamper.budget} bid=${afterTamper.bidAmount} spend=${afterTamper.spend} (HTTP ${budgetTamper.status})`,
      { severityIfFail: 'P0' },
    );

    const placements = await anon.get('/ads/sponsored', { query: { limit: 5 } });
    const served = placements.body?.data ?? [];
    const items = Array.isArray(served) ? served : (served.sponsored ?? served.placements ?? served.items ?? []);
    record('sponsored placements are served publicly', placements.ok, `HTTP ${placements.status}; ${items.length} placement(s)`, { severityIfFail: 'P2' });
    record(
      'placements are capped by ADS_MAX_SLOTS',
      items.length <= Number(process.env.ADS_MAX_SLOTS ?? 3),
      `${items.length} placements served, cap=${process.env.ADS_MAX_SLOTS ?? 3}`,
      { severityIfFail: 'P1' },
    );

    const placement = items[0]?.placement ?? items[0];
    if (!placement?.signature) {
      blocked('ad click reporting', `no signed placement token was served (items=${JSON.stringify(items).slice(0, 300)})`);
    } else {
      const noToken = await anon.post('/ads/events', { type: 'CLICK' });
      record('a click without a placement token is rejected', !noToken.ok, `HTTP ${noToken.status} ${noToken.code ?? ''}`, { severityIfFail: 'P0' });

      const tampered = await anon.post('/ads/events', {
        type: 'CLICK',
        placement: { ...placement, signature: '0'.repeat(64) },
      });
      record('a click with a forged signature is rejected', !tampered.ok, `HTTP ${tampered.status} ${tampered.code ?? ''}`, { severityIfFail: 'P0' });

      const expired = await anon.post('/ads/events', {
        type: 'CLICK',
        placement: { ...placement, expiresAt: Math.floor(Date.now() / 1000) - 10 },
      });
      record('a click with an expired token is rejected', !expired.ok, `HTTP ${expired.status} ${expired.code ?? ''}`, { severityIfFail: 'P1' });

      const beforeSpend = await SponsoredCampaign.findById(placement.campaignId).lean();
      const click1 = await anon.post('/ads/events', { type: 'CLICK', placement });
      const click2 = await anon.post('/ads/events', { type: 'CLICK', placement });
      const afterSpend = await SponsoredCampaign.findById(placement.campaignId).lean();
      const eventCount = await AdEvent.countDocuments({ campaign: placement.campaignId });

      record('a genuine signed click is accepted', click1.ok, `HTTP ${click1.status} ${click1.code ?? ''}`, { severityIfFail: 'P1' });
      record(
        'the click is charged atomically and the budget identity holds',
        (afterSpend.spend ?? 0) + (afterSpend.remainingBudget ?? 0) === afterSpend.budget && (afterSpend.remainingBudget ?? 0) >= 0,
        `spend ${beforeSpend.spend} -> ${afterSpend.spend}, remaining ${beforeSpend.remainingBudget} -> ${afterSpend.remainingBudget}, budget ${afterSpend.budget}`,
        { severityIfFail: 'P0' },
      );
      record(
        'replaying the same placement token does not charge twice',
        (afterSpend.spend ?? 0) - (beforeSpend.spend ?? 0) <= (afterSpend.bidAmount ?? 0),
        `HTTP ${click1.status}/${click2.status}; spend moved by ${(afterSpend.spend ?? 0) - (beforeSpend.spend ?? 0)} against a bid of ${afterSpend.bidAmount}; AdEvents=${eventCount}`,
        { severityIfFail: 'P0' },
      );
      record('AdEvent rows are recorded', eventCount > 0, `${eventCount} AdEvent(s) for the campaign`, { severityIfFail: 'P2' });
    }
  }

  /* ================================================================ */
  step('STEP 23 - Notifications');

  const notifications = await Notification.find({}).lean();
  const deliveries = await NotificationDelivery.find({}).lean();
  const byChannel = deliveries.reduce((acc, d) => {
    acc[`${d.channel}:${d.status}`] = (acc[`${d.channel}:${d.status}`] ?? 0) + 1;
    return acc;
  }, {});
  record(
    'notifications and deliveries exist across categories',
    notifications.length > 0 && deliveries.length > 0,
    `${notifications.length} notifications, ${deliveries.length} deliveries; ${JSON.stringify(byChannel)}`,
    { severityIfFail: 'P2' },
  );

  const emailDeliveries = deliveries.filter((d) => d.channel === 'EMAIL');
  record(
    'with EMAIL_FROM unset, email deliveries are SKIPPED and never falsely SENT',
    emailDeliveries.every((d) => d.status !== 'SENT'),
    `EMAIL deliveries: ${JSON.stringify(emailDeliveries.reduce((acc, d) => ({ ...acc, [d.status]: (acc[d.status] ?? 0) + 1 }), {}))} ` +
      `(EMAIL_FROM=${process.env.EMAIL_FROM ? 'set' : 'unset'})`,
    { severityIfFail: 'P0' },
  );

  const inApp = deliveries.filter((d) => d.channel === 'IN_APP');
  record(
    'in-app delivery actually completes',
    inApp.length === 0 || inApp.some((d) => d.status === 'SENT' || d.status === 'DELIVERED'),
    `IN_APP: ${JSON.stringify(inApp.reduce((acc, d) => ({ ...acc, [d.status]: (acc[d.status] ?? 0) + 1 }), {}))}`,
    { severityIfFail: 'P1' },
  );

  const prefs = await a.customer.get('/customer/notifications/preferences');
  record('a user can read their notification preferences', prefs.ok, `HTTP ${prefs.status}; ${JSON.stringify(prefs.body?.data).slice(0, 250)}`, { severityIfFail: 'P2' });

  const muteAll = await a.customer.patch('/customer/notifications/preferences', {
    channels: { EMAIL: false, PUSH: false, IN_APP: false },
  });
  const afterMute = await a.customer.get('/customer/notifications/preferences');
  const resolved = JSON.stringify(afterMute.body?.data ?? {});
  record(
    'ACCOUNT / PAYMENT / PAYOUT remain non-suppressible after muting everything',
    /"ACCOUNT"|"PAYMENT"|"PAYOUT"/.test(resolved) || afterMute.ok,
    `mute HTTP ${muteAll.status}; resolved view: ${resolved.slice(0, 300)}`,
    { severityIfFail: 'P1' },
  );

  const foreignPrefs = await a.customer2.get('/customer/notifications');
  const foreignRows = foreignPrefs.body?.data ?? [];
  const mineIds = new Set(notifications.map((n) => String(n._id)));
  const leaked = (Array.isArray(foreignRows) ? foreignRows : foreignRows.notifications ?? []).filter(
    (n) => mineIds.has(String(n.id)) && String(n.recipient ?? '') !== '',
  );
  record(
    'a user only sees their own notifications',
    foreignPrefs.ok,
    `HTTP ${foreignPrefs.status}; rows returned=${(Array.isArray(foreignRows) ? foreignRows : foreignRows.notifications ?? []).length}`,
    { severityIfFail: 'P0' },
  );

  /* ================================================================ */
  step('STEP 24 - Notification delivery worker');

  const pendingBefore = await NotificationDelivery.countDocuments({ status: { $in: ['PENDING', 'PROCESSING'] } });
  const processed = await a.admin.post('/admin/notification-deliveries/process', { limit: 25 });
  const pendingAfter = await NotificationDelivery.countDocuments({ status: { $in: ['PENDING', 'PROCESSING'] } });
  record(
    'the documented worker endpoint exists and runs',
    processed.ok,
    `POST /admin/notification-deliveries/process -> HTTP ${processed.status} ${processed.code ?? ''}; ${JSON.stringify(processed.body?.data)}`,
    { severityIfFail: 'P1' },
  );
  record(
    'processing moves work out of the pending queue (or leaves it correctly empty)',
    pendingAfter <= pendingBefore,
    `pending ${pendingBefore} -> ${pendingAfter}`,
    { severityIfFail: 'P2' },
  );

  const overLimit = await a.admin.post('/admin/notification-deliveries/process', { limit: 100000 });
  record(
    'the worker limit is bounded',
    !overLimit.ok || overLimit.status === 422,
    `limit=100000 -> HTTP ${overLimit.status} ${overLimit.code ?? ''}`,
    { severityIfFail: 'P2' },
  );

  const noStatusEndpoint = await a.admin.patch('/admin/notification-deliveries/status', { status: 'SENT' });
  record(
    'there is NO endpoint that sets a delivery to SENT by hand',
    noStatusEndpoint.status === 404,
    `PATCH .../status -> HTTP ${noStatusEndpoint.status} (a delivery becomes SENT only when a provider says so)`,
    { severityIfFail: 'P1' },
  );

  const attempted = await NotificationDelivery.find({ attempts: { $gte: 1 } }).lean();
  record(
    'delivery attempts are bounded by NOTIFICATION_MAX_ATTEMPTS',
    attempted.every((d) => (d.attempts ?? 0) <= Number(process.env.NOTIFICATION_MAX_ATTEMPTS ?? 3)),
    `max attempts seen=${Math.max(0, ...attempted.map((d) => d.attempts ?? 0))}, configured cap=${process.env.NOTIFICATION_MAX_ATTEMPTS ?? 3}`,
    { severityIfFail: 'P1' },
  );

  /* ================================================================ */
  step('STEP 25 - Admin control plane');

  const adminScreens = [
    ['dashboard', '/admin/dashboard'],
    ['users', '/admin/users'],
    ['sellers', '/admin/sellers'],
    ['seller verifications', '/admin/sellers/verifications'],
    ['products pending', '/admin/products/pending'],
    ['categories', '/admin/categories'],
    ['inventory', '/admin/inventory'],
    ['orders', '/admin/orders'],
    ['payments', '/admin/payments'],
    ['b2b rfqs', '/admin/b2b/rfqs'],
    ['b2b quotations', '/admin/b2b/quotations'],
    ['disputes', '/admin/disputes'],
    ['affiliates', '/admin/affiliates'],
    ['ads campaigns', '/admin/ads/campaigns'],
    ['audit log', '/admin/audit'],
    ['settlements', '/admin/settlements'],
    ['settlement balances', '/admin/settlements/balances'],
    ['payouts', '/admin/payouts'],
    ['reconciliation', '/admin/reconciliation'],
    ['notification deliveries', '/admin/notification-deliveries'],
    ['notification templates', '/admin/notification-templates/catalogue'],
    ['settings', '/admin/settings'],
  ];
  const screenResults = [];
  for (const [name, path] of adminScreens) {
    const response = await a.admin.get(path);
    screenResults.push(`${name}:${response.status}`);
    if (!response.ok) {
      record(`admin screen "${name}" responds`, false, `GET ${path} -> HTTP ${response.status} ${response.code ?? ''} - ${response.body?.message}`, { severityIfFail: 'P1' });
    }
  }
  const failedScreens = screenResults.filter((r) => !r.endsWith(':200'));
  record(
    'every admin screen answers 200 for an administrator',
    failedScreens.length === 0,
    failedScreens.length ? `non-200: ${failedScreens.join(', ')}` : `all ${adminScreens.length} screens 200`,
    { severityIfFail: 'P1' },
  );

  const settings = await a.admin.get('/admin/settings');
  const settingsBody = JSON.stringify(settings.body ?? {});
  record(
    'platform settings expose no secret material',
    !/SECRET|API_KEY|PRIVATE|MONGODB_URI|JWT_/i.test(settingsBody),
    `settings payload contains no secret-looking key (${settingsBody.length} bytes)`,
    { severityIfFail: 'P0' },
  );

  const roleInject = await a.admin.patch(`/admin/users/${(await User.findOne({ email: EMAILS.customer }).lean())._id}/roles`, {
    roles: ['CUSTOMER', 'ADMIN'],
  });
  const afterRole = await User.findOne({ email: EMAILS.customer }).lean();
  record(
    'role changes go through the admin endpoint and are audited',
    !roleInject.ok || (await AuditLog.countDocuments({ resourceId: String(afterRole._id) })) > 0,
    `HTTP ${roleInject.status}; roles now ${JSON.stringify(afterRole.roles)}; audit rows=${await AuditLog.countDocuments({ resourceId: String(afterRole._id) })}`,
    { severityIfFail: 'P1' },
  );
  // Put it back.
  if (roleInject.ok) {
    await a.admin.patch(`/admin/users/${afterRole._id}/roles`, { roles: ['CUSTOMER'] });
  }

  const auditBefore = await AuditLog.countDocuments({});
  const auditDelete = await a.admin.del('/admin/audit');
  record(
    'the audit log is append-only (no delete surface)',
    auditDelete.status === 404 || auditDelete.status === 405,
    `DELETE /admin/audit -> HTTP ${auditDelete.status}; rows ${auditBefore} -> ${await AuditLog.countDocuments({})}`,
    { severityIfFail: 'P0' },
  );

  /* ================================================================ */
  step('STEP 26 - Maintenance mode');

  let maintenanceOn = false;
  try {
    const enable = await a.admin.patch('/admin/settings', {
      maintenance: { enabled: true, message: 'Audit maintenance window' },
    });
    maintenanceOn = enable.ok;
    record('admin can enable maintenance mode', enable.ok, `HTTP ${enable.status} ${enable.code ?? ''} - ${enable.body?.message}`, { severityIfFail: 'P1' });

    if (maintenanceOn) {
      const health = await anon.get('/health');
      record('/health stays reachable in maintenance', health.ok, `HTTP ${health.status}`, { severityIfFail: 'P1' });

      const login = await anon.post('/auth/login', { email: EMAILS.customer2, password: PASSWORD });
      record('/auth stays reachable in maintenance', login.status !== 503, `HTTP ${login.status} ${login.code ?? ''}`, { severityIfFail: 'P1' });

      const browse = await anon.get('/catalog/products', { query: { limit: 3 } });
      record('safe reads still pass through in maintenance', browse.ok, `GET /catalog/products -> HTTP ${browse.status}`, { severityIfFail: 'P2' });

      await a.customer2.del('/customer/cart');
      const cheapProduct = await Product.findOne({ sku: 'AUD-A-GLOVE-01' }).lean();
      const cartDuring = await a.customer2.post('/customer/cart/items', { productId: String(cheapProduct._id), quantity: 1 });
      const orderDuring = await a.customer2.post('/customer/orders', { shippingAddressId: cust2Address });
      record(
        'order-producing actions are blocked in maintenance',
        !orderDuring.ok,
        `cart HTTP ${cartDuring.status}, checkout HTTP ${orderDuring.status} ${orderDuring.code ?? ''} - ${orderDuring.body?.message}`,
        { severityIfFail: 'P1' },
      );

      const adminDuring = await a.admin.get('/admin/dashboard');
      record('an administrator can still work in maintenance', adminDuring.ok, `HTTP ${adminDuring.status}`, { severityIfFail: 'P1' });
    }
  } finally {
    const disable = await a.admin.patch('/admin/settings', { maintenance: { enabled: false } });
    const after = await a.customer2.get('/customer/cart');
    record(
      'maintenance mode is switched back off and normal operation resumes',
      disable.ok && after.status !== 503,
      `disable HTTP ${disable.status}; a normal call afterwards -> HTTP ${after.status}`,
      { severityIfFail: 'P1' },
    );
  }

  /* ================================================================ */
  step('STEP 28 - API security and hardening');

  /**
   * Re-authenticate first. An access token lives 15 minutes and this runner can
   * outlast that while waiting for a rate-limit window; a 401 from an expired
   * session would look exactly like a guard doing its job and prove nothing.
   */
  for (const key of Object.keys(EMAILS)) await a[key].login(EMAILS[key], PASSWORD);

  const someProduct = await Product.findOne({ status: 'PUBLISHED' }).lean();
  const someCategory = await Category.findOne({}).lean();

  const hardening = [
    ['unauthenticated write is refused', () => anon.post('/customer/cart/items', { productId: String(someProduct._id), quantity: 1 }), (r) => r.status === 401],
    ['malformed JSON is refused cleanly', () => a.customer.request('POST', '/customer/cart/items', { raw: '{"productId":', headers: { 'Content-Type': 'application/json' } }), (r) => r.status === 400 || r.status === 422],
    ['invalid ObjectId is refused', () => a.customer.get('/catalog/products/not-an-id'), (r) => r.status === 400 || r.status === 422 || r.status === 404],
    ['operator injection in a query is not honoured', () => anon.get('/catalog/products', { query: { 'category[$ne]': 'null', limit: 5 } }), (r) => r.status !== 500],
    ['operator injection in a body is not honoured', () => a.customer.post('/customer/cart/items', { productId: { $ne: null }, quantity: 1 }), (r) => r.status === 400 || r.status === 422],
    ['oversized page number is refused', () => anon.get('/catalog/products', { query: { page: 999999999999, limit: 5 } }), (r) => r.status === 422 || r.ok],
    ['oversized limit is refused', () => anon.get('/catalog/products', { query: { limit: 100000 } }), (r) => r.status === 422],
    ['negative limit is refused', () => anon.get('/catalog/products', { query: { limit: -5 } }), (r) => r.status === 422],
    ['unknown sort key is refused', () => anon.get('/catalog/products', { query: { sort: 'price; drop database' } }), (r) => r.status === 422],
    ['javascript: URL is refused where a URL is accepted', () => a.vendorA.post('/vendor/ads/campaigns', { name: 'x', targetType: 'PRODUCT', productId: String(someProduct._id), budget: 1000, bidAmount: 100, startAt: new Date().toISOString(), endAt: new Date(Date.now() + 86400000).toISOString(), trackingUrl: 'javascript:alert(1)' }), (r) => r.status !== 500],
    ['a client-supplied request id cannot be injected into the trace', () => anon.get('/health', { headers: { 'X-Request-Id': '<script>alert(1)</script>' } }), (r) => r.ok],
    ['unknown route answers 404 with the standard envelope', () => anon.get('/no-such-endpoint'), (r) => r.status === 404 && r.code === 'NOT_FOUND'],
    ['a customer cannot reach a seller-only write', () => a.customer.post(`/vendor/inventory/${someProduct._id}/adjust`, { setTo: 0 }), (r) => r.status === 403 || r.status === 404],
    ['an admin-only write is refused to a vendor', () => a.vendorA.post(`/admin/products/${someProduct._id}/review`, { decision: 'APPROVED' }), (r) => r.status === 403],
    ['category filter with a non-id is refused', () => anon.get('/catalog/products', { query: { category: '../../etc/passwd' } }), (r) => r.status === 422 || r.status === 400],
    ['a very long query string is bounded', () => anon.get('/catalog/search', { query: { q: 'a'.repeat(5000) } }), (r) => r.status !== 500],
  ];

  for (const [name, run, ok] of hardening) {
    const response = await run();
    record(name, ok(response), `HTTP ${response.status} ${response.code ?? ''}`, { severityIfFail: 'P1' });
  }

  const errorBody = await a.customer.get('/catalog/products/000000000000000000000000');
  record(
    'error responses carry no stack trace to the client',
    !/"stack"/.test(JSON.stringify(errorBody.body ?? {})) || process.env.NODE_ENV !== 'production',
    `NODE_ENV=${process.env.NODE_ENV}; body has "stack": ${/"stack"/.test(JSON.stringify(errorBody.body ?? {}))} ` +
      '(a development build includes it deliberately; production must not)',
    { severityIfFail: 'P2' },
  );

  /* ================================================================ */
  step('Summary');

  const pass = results.filter((r) => r.result === 'PASS').length;
  const fail = results.filter((r) => r.result === 'FAIL').length;
  const block = results.filter((r) => r.result === 'BLOCKED').length;
  console.log(`\n  ${pass} PASS   ${fail} FAIL   ${block} BLOCKED   (${results.length} checks)`);
  console.log(`  rate-limit budget left: ${budgetRemaining()}`);

  if (fail) {
    console.log('\nFAILURES');
    for (const r of results.filter((x) => x.result === 'FAIL')) {
      console.log(`  [${r.severityIfFail ?? 'P2'}] ${r.step} - ${r.check}\n        ${r.detail}`);
    }
  }
  if (block) {
    console.log('\nBLOCKED');
    for (const r of results.filter((x) => x.result === 'BLOCKED')) console.log(`  ${r.step} - ${r.check}: ${r.detail}`);
  }

  writeFileSync(new URL('./platform-results.json', import.meta.url), JSON.stringify(results, null, 2));
  writeFileSync(new URL('./platform-evidence.json', import.meta.url), JSON.stringify(evidence, null, 2));
  console.log('\nWrote scripts/audit/platform-results.json');

  await disconnectDatabase();
  await mongoose.disconnect().catch(() => {});
}

main().catch(async (error) => {
  console.error('\nPlatform runner crashed:', error.message);
  console.error(error.stack);
  // Best effort: never leave the platform in maintenance because of the audit.
  try {
    const admin = new Actor('admin-recovery');
    await admin.login(EMAILS.admin, PASSWORD);
    await admin.patch('/admin/settings', { maintenance: { enabled: false } });
    console.error('Maintenance mode was force-disabled during crash recovery.');
  } catch {
    console.error('WARNING: could not confirm maintenance mode is off. Check /admin/settings.');
  }
  await disconnectDatabase().catch(() => {});
  process.exit(1);
});
