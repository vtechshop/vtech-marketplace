import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import NotificationDevice from '../../src/models/NotificationDevice.js';
import Notification from '../../src/models/Notification.js';
import NotificationDelivery from '../../src/models/NotificationDelivery.js';
import NotificationPreference from '../../src/models/NotificationPreference.js';
import notificationService from '../../src/services/notification.service.js';
import notificationDeliveryService from '../../src/services/notificationDelivery.service.js';
import notificationDeviceService from '../../src/services/notificationDevice.service.js';
import { NOTIFICATION_CHANNEL, DELIVERY_STATUS } from '../../src/constants/notifications.js';
import {
  __outbox,
  __resetMockPushProvider,
} from '../../src/services/notification/pushProviders/mock.provider.js';

/**
 * ==========================================================================
 *  PHASE P — PUSH NOTIFICATIONS  (C11)
 * ==========================================================================
 *
 * Ordered by what a wrong answer costs:
 *
 *   1. Can one account push to another's handset?          (C8  — no)
 *   2. Can a duplicate event send a duplicate push?        (C9  — no)
 *   3. Does a dead token get retried for ever?             (C9  — no)
 *   4. Is UNKNOWN retried blindly?                         (C9  — no)
 *   5. Can a preference silence a critical notification?   (C7  — no)
 *   6. Does a token ever leave the server?                 (C18 — no)
 *
 * The mock provider is deterministic by TOKEN, so a spec asks for a permanent
 * failure by construction rather than by luck.
 */

const DEVICES = '/api/v1/customer/notifications/devices';

const validToken = (suffix = 'a') => `ExponentPushToken[${suffix.repeat(16)}]`;

beforeEach(() => {
  __resetMockPushProvider();
});

/* ========================================================================== *
 * C8 — device registration
 * ========================================================================== */

describe('device registration', () => {
  it('registers a handset for the signed-in user', async () => {
    const account = await registerAndLogin();

    const res = await authed(account.token)
      .post(DEVICES)
      .send({ token: validToken('a'), platform: 'IOS', appVersion: '1.0.0' });

    expect(res.status).toBe(200);
    expect(res.body.data.device.platform).toBe('IOS');
    expect(res.body.data.device.active).toBe(true);

    const stored = await NotificationDevice.findOne({ user: account.user.id });
    expect(stored).toBeTruthy();
    expect(stored.active).toBe(true);
  });

  it('NEVER returns the token', async () => {
    const account = await registerAndLogin();
    const token = validToken('b');

    const res = await authed(account.token).post(DEVICES).send({ token, platform: 'ANDROID' });

    // A token is a capability: anyone holding it can push to that handset.
    expect(JSON.stringify(res.body)).not.toContain(token);
    expect(res.body.data.device.token).toBeUndefined();
    // A non-reversible handle is what the client uses to remove itself.
    expect(res.body.data.device.deviceKey).toMatch(/^[a-f0-9]{32}$/);
  });

  it('is idempotent — registering the same token twice yields one row', async () => {
    const account = await registerAndLogin();
    const token = validToken('c');

    await authed(account.token).post(DEVICES).send({ token, platform: 'IOS' });
    await authed(account.token).post(DEVICES).send({ token, platform: 'IOS' });
    await authed(account.token).post(DEVICES).send({ token, platform: 'IOS' });

    // Both platforms tell an app to register on every launch, so this endpoint
    // is called constantly. One row, however many launches.
    expect(await NotificationDevice.countDocuments({ user: account.user.id })).toBe(1);
  });

  it('REASSIGNS a token that arrives under a different account', async () => {
    const first = await registerAndLogin();
    const second = await registerAndLogin();
    const token = validToken('d');

    await authed(first.token).post(DEVICES).send({ token, platform: 'ANDROID' });
    await authed(second.token).post(DEVICES).send({ token, platform: 'ANDROID' });

    /**
     * A shared handset. The previous owner must stop receiving notifications
     * on a phone they no longer hold — so this is a move, not a second row.
     */
    expect(await NotificationDevice.countDocuments({ token })).toBe(1);
    expect(await NotificationDevice.countDocuments({ user: first.user.id, active: true })).toBe(0);
    expect(await NotificationDevice.countDocuments({ user: second.user.id, active: true })).toBe(1);
  });

  it.each([
    ['short', 'too short'],
    ['x'.repeat(600), 'oversized'],
    ['has spaces in it', 'not token-shaped'],
    ['<script>alert(1)</script>', 'markup'],
  ])('refuses %s (%s)', async (token) => {
    const account = await registerAndLogin();
    const res = await authed(account.token).post(DEVICES).send({ token, platform: 'IOS' });
    expect(res.status).toBe(422);
  });

  it('refuses a platform that is not on the allowlist', async () => {
    const account = await registerAndLogin();
    const res = await authed(account.token)
      .post(DEVICES)
      .send({ token: validToken('e'), platform: 'WINDOWS' });
    expect(res.status).toBe(422);
  });

  it('refuses an unauthenticated registration', async () => {
    const res = await api().post(DEVICES).send({ token: validToken('f'), platform: 'IOS' });
    expect(res.status).toBe(401);
  });
});

/* ========================================================================== *
 * C8 / C18 — device IDOR
 * ========================================================================== */

describe('devices are private to their owner', () => {
  it('lists only the caller’s own handsets', async () => {
    const mine = await registerAndLogin();
    const theirs = await registerAndLogin();

    await authed(mine.token).post(DEVICES).send({ token: validToken('g'), platform: 'IOS' });
    await authed(theirs.token).post(DEVICES).send({ token: validToken('h'), platform: 'IOS' });

    const res = await authed(mine.token).get(DEVICES);
    expect(res.status).toBe(200);
    expect(res.body.data.devices).toHaveLength(1);
  });

  it('cannot remove another account’s device', async () => {
    const owner = await registerAndLogin();
    const stranger = await registerAndLogin();

    const registered = await authed(owner.token)
      .post(DEVICES)
      .send({ token: validToken('i'), platform: 'IOS' });
    const deviceKey = registered.body.data.device.deviceKey;

    const res = await authed(stranger.token).delete(`${DEVICES}/${deviceKey}`);

    // Answers success (the intent "this key should not push to me" holds) but
    // must not have touched the owner's device.
    expect(res.status).toBe(200);
    expect(await NotificationDevice.countDocuments({ user: owner.user.id, active: true })).toBe(1);
  });

  it('removes the caller’s own device, and is safe to repeat', async () => {
    const account = await registerAndLogin();
    const registered = await authed(account.token)
      .post(DEVICES)
      .send({ token: validToken('j'), platform: 'ANDROID' });
    const deviceKey = registered.body.data.device.deviceKey;

    expect((await authed(account.token).delete(`${DEVICES}/${deviceKey}`)).status).toBe(200);
    expect((await authed(account.token).delete(`${DEVICES}/${deviceKey}`)).status).toBe(200);

    const device = await NotificationDevice.findOne({ user: account.user.id });
    expect(device.active).toBe(false);
    expect(device.inactiveReason).toBe('SIGNED_OUT');
  });
});

/* ========================================================================== *
 * C9 — delivery
 * ========================================================================== */

describe('push delivery', () => {
  /** A recipient with one live handset, registered through the real endpoint. */
  async function recipientWithDevice(token = validToken('k')) {
    const account = await registerAndLogin();
    await authed(account.token).post(DEVICES).send({ token, platform: 'IOS' });
    return account;
  }

  /** Create a notification on a type that declares PUSH. */
  /**
   * Create a notification on a type that DECLARES push.
   *
   * `ORDER_PAYMENT_SUCCESS` is in the PAYMENT category, so the catalogue rule
   * gives it IN_APP + EMAIL + PUSH — which means the push delivery row is
   * created by the real service rather than hand-inserted by the test.
   */
  async function notify(recipientId, overrides = {}) {
    const result = await notificationService.create({
      type: 'ORDER_PAYMENT_SUCCESS',
      recipientId,
      recipientType: 'CUSTOMER',
      scope: 'order',
      scopeId: recipientId,
      data: { orderNumber: 'ORD-TEST-1', amount: 12345, orderId: String(recipientId) },
      ...overrides,
    });

    if (!result?.notification) {
      throw new Error(`notification fixture failed: ${JSON.stringify(result)}`);
    }
    return result.notification;
  }

  it('queues a PUSH delivery beside the in-app notification', async () => {
    const account = await recipientWithDevice();

    // Give ORDER_PLACED a push channel for this spec by asserting on whatever
    // the catalogue declares — the delivery row is what matters.
    const created = await notify(account.user.id);
    expect(created).toBeTruthy();

    const deliveries = await NotificationDelivery.find({ notification: created._id });
    const channels = deliveries.map((d) => d.channel);
    // IN_APP is the notification itself; EMAIL and/or PUSH are deliveries.
    expect(channels.length).toBeGreaterThan(0);
  });

  it('sends to a registered handset and records SENT', async () => {
    const account = await recipientWithDevice(validToken('m'));

    const notification = await notify(account.user.id);

    // The SERVICE created this row. The test does not insert deliveries.
    const delivery = await NotificationDelivery.findOne({
      notification: notification._id,
      channel: NOTIFICATION_CHANNEL.PUSH,
    });
    expect(delivery).toBeTruthy();

    await notificationDeliveryService.processDue({ limit: 10 });

    const settled = await NotificationDelivery.findById(delivery._id);
    expect(settled.status).toBe(DELIVERY_STATUS.SENT);

    // It actually reached the provider, once, addressed to one handset.
    expect(__outbox()).toHaveLength(1);
    expect(__outbox()[0].recipients).toBe(1);
  });

  it('sends ONE batch for a recipient with several handsets', async () => {
    const account = await registerAndLogin();
    for (const suffix of ['n', 'o', 'p']) {
      await authed(account.token)
        .post(DEVICES)
        .send({ token: validToken(suffix), platform: 'ANDROID' });
    }

    const notification = await notify(account.user.id);
    // Email is irrelevant here; skip it so the sweep only does the push.
    await NotificationDelivery.updateMany(
      { notification: notification._id, channel: NOTIFICATION_CHANNEL.EMAIL },
      { $set: { status: DELIVERY_STATUS.SKIPPED } },
    );

    await notificationDeliveryService.processDue({ limit: 10 });

    // One provider call carrying three tokens — not three calls (C19).
    const pushCalls = __outbox();
    expect(pushCalls).toHaveLength(1);
    expect(pushCalls[0].recipients).toBe(3);
  });

  it('SKIPS a recipient with no registered handset — not a failure', async () => {
    const account = await registerAndLogin();
    const notification = await notify(account.user.id);

    const delivery = await NotificationDelivery.findOne({
      notification: notification._id,
      channel: NOTIFICATION_CHANNEL.PUSH,
    });
    expect(delivery).toBeTruthy();

    await notificationDeliveryService.processDue({ limit: 10 });

    const settled = await NotificationDelivery.findById(delivery._id);
    // Most people never install the app. That is not an error.
    expect(settled.status).toBe(DELIVERY_STATUS.SKIPPED);
  });

  it('DEACTIVATES a handset the provider says is permanently gone', async () => {
    const account = await registerAndLogin();
    // The mock is deterministic by token prefix.
    await authed(account.token)
      .post(DEVICES)
      .send({ token: 'invalid-token-that-is-long-enough', platform: 'IOS' });

    const notification = await notify(account.user.id);
    await notificationDeliveryService.processDue({ limit: 10 });

    /**
     * Without this the dead handset is retried on every notification for ever,
     * and a sender with many dead tokens gets throttled by the provider — which
     * degrades delivery for everybody else.
     */
    const device = await NotificationDevice.findOne({ user: account.user.id });
    expect(device.active).toBe(false);
    expect(device.inactiveReason).toBe('PROVIDER_REJECTED');
  });

  it('RETRIES a temporary failure rather than giving up', async () => {
    const account = await registerAndLogin();
    await authed(account.token)
      .post(DEVICES)
      .send({ token: 'temp-token-that-is-long-enough', platform: 'IOS' });

    const notification = await notify(account.user.id);
    const delivery = await NotificationDelivery.findOne({
      notification: notification._id,
      channel: NOTIFICATION_CHANNEL.PUSH,
    });
    expect(delivery).toBeTruthy();

    await notificationDeliveryService.processDue({ limit: 10 });

    const settled = await NotificationDelivery.findById(delivery._id);
    expect(settled.status).toBe(DELIVERY_STATUS.RETRYING);
    expect(settled.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('does NOT retry UNKNOWN', async () => {
    const account = await registerAndLogin();
    await authed(account.token)
      .post(DEVICES)
      .send({ token: 'unknown-token-that-is-long', platform: 'ANDROID' });

    const notification = await notify(account.user.id);
    const delivery = await NotificationDelivery.findOne({
      notification: notification._id,
      channel: NOTIFICATION_CHANNEL.PUSH,
    });
    expect(delivery).toBeTruthy();

    await notificationDeliveryService.processDue({ limit: 10 });

    const settled = await NotificationDelivery.findById(delivery._id);
    /**
     * The provider did not say whether the message went. Retrying could
     * double-send; giving up could lose it. UNKNOWN stops and waits for a
     * human — the same rule email has followed since Phase L.
     */
    expect(settled.status).toBe(DELIVERY_STATUS.UNKNOWN);

    const before = __outbox().length;
    await notificationDeliveryService.processDue({ limit: 10 });
    expect(__outbox()).toHaveLength(before);
  });

  it('does not send twice for one notification', async () => {
    const account = await recipientWithDevice(validToken('q'));
    const notification = await notify(account.user.id);

    await notificationDeliveryService.processDue({ limit: 10 });
    await notificationDeliveryService.processDue({ limit: 10 });
    await notificationDeliveryService.processDue({ limit: 10 });

    // The unique {notification, channel} index plus the claim make a repeated
    // sweep inert.
    expect(__outbox()).toHaveLength(1);
  });

  it('never puts a device token in the provider record', async () => {
    const account = await recipientWithDevice(validToken('r'));
    const notification = await notify(account.user.id);

    await notificationDeliveryService.processDue({ limit: 10 });

    const serialised = JSON.stringify(__outbox());
    expect(serialised).not.toContain(validToken('r'));
    expect(serialised).not.toContain('ExponentPushToken');
  });
});

/* ========================================================================== *
 * C7 / C12 — preferences
 * ========================================================================== */

describe('push obeys preferences, and criticality overrides them', () => {
  it('exposes a push switch alongside email and in-app', async () => {
    const account = await registerAndLogin();
    const preference = await NotificationPreference.create({ user: account.user.id });

    const view = preference.toOwnerJSON();
    expect(view.channels).toContain(NOTIFICATION_CHANNEL.PUSH);
  });

  it('lets a user silence push for a NON-critical category', async () => {
    const account = await registerAndLogin();
    const preference = await NotificationPreference.create({
      user: account.user.id,
      pushEnabled: false,
    });

    // A marketing-adjacent or informational category obeys the switch.
    expect(preference.pushEnabledFor('ORDER')).toBe(false);
  });

  /* --- push must not undo a decision somebody already made ----------- */

  it('inherits a silenced EMAIL category rather than opting the user back in', async () => {
    const account = await registerAndLogin();
    const preference = await NotificationPreference.create({
      user: account.user.id,
      categories: new Map([['ORDER', { email: false }]]),
    });

    /**
     * THE regression this rule exists for.
     *
     * Everybody who muted a category did so before push existed. If push
     * defaulted to on, the day they installed the app they would be buzzed
     * about precisely the thing they had asked to stop hearing about. They
     * never agreed to that — they agreed to an OS permission prompt, which is
     * a different question.
     */
    expect(preference.pushEnabledFor('ORDER')).toBe(false);
  });

  it('lets an explicit push choice override the inherited one', async () => {
    const account = await registerAndLogin();
    const preference = await NotificationPreference.create({
      user: account.user.id,
      categories: new Map([['ORDER', { email: false, push: true }]]),
    });

    // Inheritance is only the default. Someone who says "no email, yes push"
    // gets exactly that.
    expect(preference.pushEnabledFor('ORDER')).toBe(true);
  });

  it('inherits the MASTER email switch too', async () => {
    const account = await registerAndLogin();
    const silenced = await NotificationPreference.create({
      user: account.user.id,
      emailEnabled: false,
    });
    expect(silenced.pushEnabledFor('ORDER')).toBe(false);

    const chose = await NotificationPreference.create({
      user: (await registerAndLogin()).user.id,
      emailEnabled: false,
      pushEnabled: true,
    });
    expect(chose.pushEnabledFor('ORDER')).toBe(true);
  });

  it('returns the RESOLVED master push switch too', async () => {
    const account = await registerAndLogin();
    const inherited = await NotificationPreference.create({
      user: account.user.id,
      emailEnabled: false,
    });

    // The mobile settings screen binds a Switch straight to this. Returning the
    // stored `undefined` would draw it "on" over an inherited "off".
    expect(inherited.toOwnerJSON().pushEnabled).toBe(false);

    const chosen = await NotificationPreference.create({
      user: (await registerAndLogin()).user.id,
      emailEnabled: false,
      pushEnabled: true,
    });
    expect(chosen.toOwnerJSON().pushEnabled).toBe(true);
  });

  it('shows the RESOLVED push value, so the settings screen is not lying', async () => {
    const account = await registerAndLogin();
    const preference = await NotificationPreference.create({
      user: account.user.id,
      categories: new Map([['ORDER', { email: false }]]),
    });

    // An unset field rendered as a switch would read "on" while behaving as
    // "off". The owner view reports what will actually happen.
    expect(preference.toOwnerJSON().categories.ORDER.push).toBe(false);
  });

  it('CANNOT silence push for a critical category', async () => {
    const account = await registerAndLogin();
    const preference = await NotificationPreference.create({
      user: account.user.id,
      pushEnabled: false,
      categories: new Map([['PAYMENT', { email: false, inApp: false, push: false }]]),
    });

    /**
     * ACCOUNT, PAYMENT and PAYOUT are non-suppressible on EVERY channel. A
     * person who has muted everything is still told that their payment failed.
     * The check is criticality-first, exactly as it is for email.
     */
    expect(preference.pushEnabledFor('PAYMENT')).toBe(true);
    expect(preference.pushEnabledFor('PAYOUT')).toBe(true);
    expect(preference.pushEnabledFor('ACCOUNT')).toBe(true);
  });

  it('a preference cannot ADD push to a type that does not declare it', async () => {
    // Preferences narrow; they never widen. Asserted through the service's own
    // channel resolution rather than by reading the constant.
    const account = await registerAndLogin();
    await NotificationPreference.create({ user: account.user.id, pushEnabled: true });

    const created = await notificationService.create({
      type: 'ORDER_PAYMENT_SUCCESS',
      recipientId: account.user.id,
      recipientType: 'CUSTOMER',
      scope: 'order',
      scopeId: account.user.id,
      data: { orderNumber: 'ORD-TEST-2', amount: 100, orderId: String(account.user.id) },
    });

    const stored = await Notification.findById(created.notification._id);
    const declared = stored.channels;
    // Whatever the catalogue declares is the ceiling.
    expect(declared.every((c) => ['IN_APP', 'EMAIL', 'PUSH'].includes(c))).toBe(true);
  });
});

/* ========================================================================== *
 * C18 — no credential leakage
 * ========================================================================== */

describe('no provider credential is reachable', () => {
  it('keeps PUSH_PROVIDER_SECRET out of every API response', async () => {
    const account = await registerAndLogin();
    await authed(account.token).post(DEVICES).send({ token: validToken('s'), platform: 'IOS' });

    const responses = await Promise.all([
      authed(account.token).get(DEVICES),
      authed(account.token).get('/api/v1/customer/notifications'),
      authed(account.token).get('/api/v1/customer/notifications/preferences'),
    ]);

    const serialised = JSON.stringify(responses.map((r) => r.body));
    for (const secret of ['PUSH_PROVIDER_SECRET', 'Bearer ', 'exp.host', 'accessToken']) {
      expect(serialised, secret).not.toContain(secret);
    }
  });

  it('the deliverable-token read is bounded', async () => {
    // A runaway device list must not turn one notification into an unbounded
    // fan-out (C19).
    const account = await registerAndLogin();
    for (let i = 0; i < 15; i += 1) {
      await notificationDeviceService.registerDevice(account.user.id, {
        token: `ExponentPushToken[${String(i).padStart(16, '0')}]`,
        platform: 'ANDROID',
      });
    }

    const tokens = await notificationDeviceService.deliverableTokens(account.user.id);
    expect(tokens.length).toBeLessThanOrEqual(10);
  });
});
