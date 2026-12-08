import crypto from 'node:crypto';
import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed } from '../helpers/api.js';
import User from '../../src/models/User.js';
import RefreshToken from '../../src/models/RefreshToken.js';
import PasswordResetToken from '../../src/models/PasswordResetToken.js';
import NotificationDevice from '../../src/models/NotificationDevice.js';
import NotificationDelivery from '../../src/models/NotificationDelivery.js';
import notificationService from '../../src/services/notification.service.js';
import notificationDeliveryService from '../../src/services/notificationDelivery.service.js';
import notificationDeviceService from '../../src/services/notificationDevice.service.js';
import { generatePasswordResetToken, hashRefreshToken } from '../../src/utils/token.js';
import { ROLES } from '../../src/constants/roles.js';
import {
  DELIVERY_STATUS,
  NOTIFICATION_CHANNEL,
  pushLockScreenText,
} from '../../src/constants/notifications.js';
import {
  __outbox,
  __resetMockPushProvider,
} from '../../src/services/notification/pushProviders/mock.provider.js';

/**
 * ==========================================================================
 *  SECURITY FIX 2 — A PHONE RECEIVES PUSH ONLY WHILE IT IS SIGNED IN
 * ==========================================================================
 *
 * Every push device is bound to the sign-in that registered it. These specs
 * walk real accounts through the real endpoints — two people, several phones —
 * and look at what the push provider was actually asked to send.
 *
 *   - signing out on one phone stops that phone, and only that phone
 *   - every "end all sessions" event stops every phone
 *   - a suspended account is never pushed to, even by a push queued earlier
 *   - a phone that changes hands receives for its new owner only
 *   - the lock screen never shows what the in-app notification says
 *
 * The provider is the deterministic mock; no real push service is called.
 */

const AUTH = '/api/v1/auth';
const DEVICES = '/api/v1/customer/notifications/devices';
const INBOX = '/api/v1/customer/notifications';
const ADMIN_USERS = '/api/v1/admin/users';
const MOBILE = ['X-Client', 'mobile'];
const PASSWORD = 'TestPass123';

let counter = 0;
const uniqueEmail = () => `pushlife.${Date.now()}.${(counter += 1)}@example.test`;

/** A handset's push token. Distinct per letter, never starting with a mock failure prefix. */
const phoneToken = (letter) => `ExponentPushToken[${letter.repeat(16)}]`;

/** A new account and its first sign-in (= its first phone). */
async function signUp(firstName = 'Alpha') {
  const email = uniqueEmail();
  const res = await api()
    .post(`${AUTH}/register`)
    .set(...MOBILE)
    .send({ firstName, lastName: 'Tester', email, password: PASSWORD });
  if (res.status !== 201) throw new Error(`signUp failed: ${res.status}`);
  return { email, ...res.body.data };
}

/** Another sign-in for an existing account — another phone. */
async function signIn(email, password = PASSWORD) {
  const res = await api().post(`${AUTH}/login`).set(...MOBILE).send({ email, password });
  if (res.status !== 200) throw new Error(`signIn failed: ${res.status}`);
  return res.body.data;
}

/** What the app does on launch: register this handset under the current sign-in. */
async function registerPhone(session, token) {
  const res = await authed(session.accessToken).post(DEVICES).send({ token, platform: 'ANDROID' });
  expect(res.status).toBe(200);
  return res.body.data.device.deviceKey;
}

const device = (token) => NotificationDevice.findOne({ token });

/**
 * One notification on a type that declares push, with the private details a
 * real one carries. Email deliveries are set aside so a sweep only pushes.
 */
async function notify(userId, { type = 'ORDER_PAYMENT_SUCCESS', data } = {}) {
  const result = await notificationService.create({
    type,
    recipientId: userId,
    scope: 'pushlife',
    scopeId: `${userId}-${(counter += 1)}`,
    data: data ?? { orderNumber: 'ORD-PRIVATE-7731', amount: 987654, orderId: String(userId) },
  });
  if (!result.created) throw new Error(`notify failed: ${result.reason}`);
  await NotificationDelivery.updateMany(
    { notification: result.notification._id, channel: NOTIFICATION_CHANNEL.EMAIL },
    { $set: { status: DELIVERY_STATUS.SKIPPED } },
  );
  return result.notification;
}

const pushRowFor = (notification) =>
  NotificationDelivery.findOne({ notification: notification._id, channel: NOTIFICATION_CHANNEL.PUSH });

/** Same short fingerprint the mock records, so a spec can say WHICH phones were addressed. */
const fingerprint = (token) => crypto.createHash('sha256').update(token).digest('hex').slice(0, 12);

/** Run the worker, and return the phones the provider was asked to reach. */
async function sweep() {
  __resetMockPushProvider();
  await notificationDeliveryService.processDue({ limit: 50 });
  return __outbox().flatMap((entry) => entry.fingerprints);
}

async function administrator() {
  const account = await signUp('Admin');
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  return signIn(account.email);
}

beforeEach(() => {
  __resetMockPushProvider();
});

/* ========================================================================== *
 * One phone versus every phone
 * ========================================================================== */

describe('signing out on one phone stops that phone only', () => {
  it('A on phones 1 and 2; signing out on phone 1 leaves phone 2 receiving — and another user untouched', async () => {
    const phone1 = await signUp('Alpha');
    const phone2 = await signIn(phone1.email);
    const other = await signUp('Charlie');

    await registerPhone(phone1, phoneToken('a'));
    await registerPhone(phone2, phoneToken('b'));
    await registerPhone(other, phoneToken('c'));

    // The app's sign-out on phone 1 — the server's half alone, as if the app's
    // own "remove this device" call never made it.
    const out = await api().post(`${AUTH}/logout`).set(...MOBILE).send({ refreshToken: phone1.refreshToken });
    expect(out.status).toBe(200);

    expect((await device(phoneToken('a'))).active).toBe(false);
    expect((await device(phoneToken('a'))).inactiveReason).toBe('SIGNED_OUT');
    expect((await device(phoneToken('b'))).active).toBe(true);
    expect((await device(phoneToken('c'))).active).toBe(true);

    // A's next notification reaches phone 2 and nothing else.
    await notify(phone1.user.id);
    expect(await sweep()).toEqual([fingerprint(phoneToken('b'))]);

    // The bystander is unaffected too.
    await notify(other.user.id);
    expect(await sweep()).toEqual([fingerprint(phoneToken('c'))]);
  });

  it('the app’s own one-device removal touches only that device', async () => {
    const phone1 = await signUp();
    const phone2 = await signIn(phone1.email);
    const key1 = await registerPhone(phone1, phoneToken('d'));
    await registerPhone(phone2, phoneToken('e'));

    expect((await authed(phone1.accessToken).delete(`${DEVICES}/${key1}`)).status).toBe(200);

    expect((await device(phoneToken('d'))).active).toBe(false);
    expect((await device(phoneToken('e'))).active).toBe(true);
  });

  it('a phone whose sign-in ended without telling anybody (expired, or force-signed-out offline) is not pushed to', async () => {
    const phone1 = await signUp();
    const phone2 = await signIn(phone1.email);
    await registerPhone(phone1, phoneToken('f'));
    await registerPhone(phone2, phoneToken('g'));

    // Phone 1's sign-in lapses. Nobody removed its device row.
    await RefreshToken.updateOne(
      { tokenHash: hashRefreshToken(phone1.refreshToken) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    expect((await device(phoneToken('f'))).active).toBe(true);

    await notify(phone1.user.id);
    expect(await sweep()).toEqual([fingerprint(phoneToken('g'))]);
  });

  it('a phone keeps receiving across refreshes of its own sign-in', async () => {
    const phone = await signUp();
    await registerPhone(phone, phoneToken('h'));

    const rotated = await api().post(`${AUTH}/refresh`).set(...MOBILE).send({ refreshToken: phone.refreshToken });
    expect(rotated.status).toBe(200);
    const again = await api()
      .post(`${AUTH}/refresh`)
      .set(...MOBILE)
      .send({ refreshToken: rotated.body.data.refreshToken });
    expect(again.status).toBe(200);

    await notify(phone.user.id);
    expect(await sweep()).toEqual([fingerprint(phoneToken('h'))]);
  });
});

describe('ending every session stops every phone', () => {
  async function twoPhones(letters) {
    const phone1 = await signUp();
    const phone2 = await signIn(phone1.email);
    await registerPhone(phone1, phoneToken(letters[0]));
    await registerPhone(phone2, phoneToken(letters[1]));
    const bystander = await signUp('Bystander');
    await registerPhone(bystander, phoneToken(letters[2]));
    return { phone1, phone2, bystander };
  }

  async function expectAllRetired(userId, letters) {
    for (const letter of letters) {
      const row = await device(phoneToken(letter));
      expect(row.active).toBe(false);
      expect(row.inactiveReason).toBe('SESSIONS_REVOKED');
    }
    await notify(userId);
    expect(await sweep()).toEqual([]);
  }

  it('sign out everywhere', async () => {
    const { phone1, bystander } = await twoPhones(['i', 'j', 'k']);
    expect((await authed(phone1.accessToken).post(`${AUTH}/logout-all`).send({})).status).toBe(200);
    await expectAllRetired(phone1.user.id, ['i', 'j']);
    expect((await device(phoneToken('k'))).active).toBe(true);
    await notify(bystander.user.id);
    expect(await sweep()).toEqual([fingerprint(phoneToken('k'))]);
  });

  it('password change', async () => {
    const { phone1 } = await twoPhones(['l', 'm', 'n']);
    const changed = await authed(phone1.accessToken)
      .patch(`${AUTH}/change-password`)
      .send({ currentPassword: PASSWORD, newPassword: 'Changed-Passw0rd' });
    expect(changed.status).toBe(200);
    await expectAllRetired(phone1.user.id, ['l', 'm']);
    expect((await device(phoneToken('n'))).active).toBe(true);
  });

  it('password reset', async () => {
    const { phone1 } = await twoPhones(['o', 'p', 'q']);
    const { token, tokenHash, expiresAt } = generatePasswordResetToken();
    await PasswordResetToken.create({ user: phone1.user.id, tokenHash, expiresAt });

    const reset = await api().post(`${AUTH}/reset-password`).send({ token, newPassword: 'Reset-Passw0rd' });
    expect(reset.status).toBe(200);
    await expectAllRetired(phone1.user.id, ['o', 'p']);
    expect((await device(phoneToken('q'))).active).toBe(true);
  });

  it('an administrator revoking the account’s sessions', async () => {
    const admin = await administrator();
    const { phone1 } = await twoPhones(['r', 's', 't']);
    const res = await authed(admin.accessToken).post(`${ADMIN_USERS}/${phone1.user.id}/revoke-sessions`).send({});
    expect(res.status).toBe(200);
    await expectAllRetired(phone1.user.id, ['r', 's']);
    expect((await device(phoneToken('t'))).active).toBe(true);
  });

  it('refresh-token reuse (theft) ends every phone', async () => {
    const { phone1 } = await twoPhones(['u', 'v', 'w']);
    const rotated = await api().post(`${AUTH}/refresh`).set(...MOBILE).send({ refreshToken: phone1.refreshToken });
    expect(rotated.status).toBe(200);
    // The old token, replayed after the race window.
    await RefreshToken.updateOne(
      { tokenHash: hashRefreshToken(phone1.refreshToken) },
      { $set: { revokedAt: new Date(Date.now() - 60_000) } },
    );
    const replay = await api().post(`${AUTH}/refresh`).set(...MOBILE).send({ refreshToken: phone1.refreshToken });
    expect(replay.status).toBe(401);
    await expectAllRetired(phone1.user.id, ['u', 'v']);
    expect((await device(phoneToken('w'))).active).toBe(true);
  });
});

/* ========================================================================== *
 * Suspension
 * ========================================================================== */

describe('a suspended account is never pushed to', () => {
  it('suspension retires its phones, and new notifications queue no push', async () => {
    const admin = await administrator();
    const target = await signUp();
    await registerPhone(target, phoneToken('x'));

    const res = await authed(admin.accessToken)
      .post(`${ADMIN_USERS}/${target.user.id}/suspend`)
      .send({ reason: 'Private reason for the suspension' });
    expect(res.status).toBe(200);

    expect((await device(phoneToken('x'))).active).toBe(false);

    const later = await notify(target.user.id);
    // The in-app notification stands; no push was queued for it.
    expect(later.channels).not.toContain(NOTIFICATION_CHANNEL.PUSH);
    expect(await pushRowFor(later)).toBeNull();
    expect(await sweep()).toEqual([]);
  });

  it('a push queued BEFORE suspension is not sent after it', async () => {
    const admin = await administrator();
    const target = await signUp();
    await registerPhone(target, phoneToken('y'));

    const queued = await notify(target.user.id);
    expect((await pushRowFor(queued)).status).toBe(DELIVERY_STATUS.PENDING);

    expect(
      (await authed(admin.accessToken).post(`${ADMIN_USERS}/${target.user.id}/suspend`).send({ reason: 'Abuse' }))
        .status,
    ).toBe(200);

    expect(await sweep()).toEqual([]);
    const settled = await pushRowFor(queued);
    expect(settled.status).toBe(DELIVERY_STATUS.SKIPPED);
    expect(settled.failureReason).toMatch(/suspended/i);
  });

  it('the send-time check stands on its own: a suspended account with a still-active phone is skipped', async () => {
    // As if the suspension's device retirement had not landed yet.
    const target = await signUp();
    await registerPhone(target, phoneToken('z'));
    const queued = await notify(target.user.id);

    await User.updateOne({ _id: target.user.id }, { $set: { status: 'SUSPENDED' } });
    expect((await device(phoneToken('z'))).active).toBe(true);

    expect(await sweep()).toEqual([]);
    const settled = await pushRowFor(queued);
    expect(settled.status).toBe(DELIVERY_STATUS.SKIPPED);
    expect(settled.failureReason).toMatch(/suspended/i);
  });
});

/* ========================================================================== *
 * A shared phone
 * ========================================================================== */

describe('a phone that changes hands receives for its new owner only', () => {
  it('B signs in on A’s phone 1: the row moves to B, A’s pushes go to A’s phone 2 only', async () => {
    const a1 = await signUp('Alpha');
    const a2 = await signIn(a1.email);
    await registerPhone(a1, phoneToken('A'));
    await registerPhone(a2, phoneToken('B'));

    // A signs out of phone 1; B signs in there; the app registers on sign-in.
    await api().post(`${AUTH}/logout`).set(...MOBILE).send({ refreshToken: a1.refreshToken });
    const b = await signUp('Bravo');
    await registerPhone(b, phoneToken('A'));

    const row = await device(phoneToken('A'));
    expect(String(row.user)).toBe(String(b.user.id));
    expect(row.active).toBe(true);

    await notify(a1.user.id);
    expect(await sweep()).toEqual([fingerprint(phoneToken('B'))]);

    await notify(b.user.id);
    expect(await sweep()).toEqual([fingerprint(phoneToken('A'))]);
  });

  it('even if A never signed out (forced out offline), B registering takes the phone over', async () => {
    const a = await signUp('Alpha');
    await registerPhone(a, phoneToken('C'));
    const b = await signUp('Bravo');
    await registerPhone(b, phoneToken('C'));

    await notify(a.user.id);
    expect(await sweep()).toEqual([]);
    await notify(b.user.id);
    expect(await sweep()).toEqual([fingerprint(phoneToken('C'))]);
  });

  it('repeated registration — every launch, and a fresh sign-in — keeps one row', async () => {
    const first = await signUp();
    for (let i = 0; i < 3; i += 1) await registerPhone(first, phoneToken('D'));
    const second = await signIn(first.email);
    await registerPhone(second, phoneToken('D'));

    expect(await NotificationDevice.countDocuments({ token: phoneToken('D') })).toBe(1);
    // And it now follows the newer sign-in: ending the first does not silence it.
    await api().post(`${AUTH}/logout`).set(...MOBILE).send({ refreshToken: first.refreshToken });
    await notify(first.user.id);
    expect(await sweep()).toEqual([fingerprint(phoneToken('D'))]);
  });

  it('a device registered before session binding still works while the account is signed in somewhere, and stops after sign-out everywhere', async () => {
    const account = await signUp();
    await notificationDeviceService.registerDevice(account.user.id, { token: phoneToken('E'), platform: 'IOS' });
    expect((await device(phoneToken('E'))).session).toBeNull();

    await notify(account.user.id);
    expect(await sweep()).toEqual([fingerprint(phoneToken('E'))]);

    await authed(account.accessToken).post(`${AUTH}/logout-all`).send({});
    await notify(account.user.id);
    expect(await sweep()).toEqual([]);
  });
});

/* ========================================================================== *
 * What leaves the server
 * ========================================================================== */

describe('the lock screen shows nothing private', () => {
  const CASES = [
    {
      type: 'ORDER_PAYMENT_SUCCESS',
      data: { orderNumber: 'ORD-PRIVATE-7731', amount: 987654, orderId: 'x' },
      secrets: ['ORD-PRIVATE-7731', '987654', '9,876.54', '9876.54'],
    },
    {
      type: 'B2B_QUOTATION_SUBMITTED',
      data: {
        quotationNumber: 'QT-SECRET-55',
        rfqNumber: 'RFQ-SECRET-66',
        amount: 4321000,
        productName: 'Confidential Turbine',
        priceSummary: '₹43,210 for 10 units',
        rfqId: 'r',
      },
      secrets: ['Confidential Turbine', 'RFQ-SECRET-66', 'QT-SECRET-55', '43,210', '4321000'],
    },
    {
      type: 'B2B_DISPUTE_OPENED',
      data: { disputeNumber: 'DSP-HIDDEN-9', orderNumber: 'ORD-HIDDEN-8', reason: 'Damaged on arrival', disputeId: 'd' },
      secrets: ['DSP-HIDDEN-9', 'ORD-HIDDEN-8', 'Damaged on arrival'],
    },
    {
      type: 'AFFILIATE_SUSPENDED',
      data: { displayName: 'Priya Sharma Deals', reason: 'Internal fraud review note' },
      secrets: ['Priya Sharma Deals', 'Internal fraud review note'],
    },
  ];

  for (const { type, data, secrets } of CASES) {
    it(`${type}: generic text, the notification id and nothing else`, async () => {
      const account = await signUp('Priya');
      await registerPhone(account, phoneToken('F'));

      const notification = await notify(account.user.id, { type, data });
      expect(notification.channels).toContain(NOTIFICATION_CHANNEL.PUSH);
      await sweep();

      const [sent] = __outbox();
      expect(sent).toBeTruthy();

      // Fixed words for the category; no variables at all.
      expect({ title: sent.title, body: sent.body }).toEqual(pushLockScreenText(notification.category));
      expect(Object.keys(sent.data)).toEqual(['notificationId']);
      expect(sent.data.notificationId).toBe(String(notification._id));

      const wire = JSON.stringify({ title: sent.title, body: sent.body, data: sent.data });
      for (const secret of [...secrets, account.user.email, account.user.firstName, notification.title, notification.body]) {
        expect(wire, secret).not.toContain(secret);
      }

      // The full detail is still there — in the app, for its recipient. (Read
      // by id, which serves every audience's notification to its recipient;
      // the listing is per inbox, and two of these belong to seller/affiliate.)
      expect(notification.body).toContain(secrets[0]);
      const opened = await authed(account.accessToken).post(`${INBOX}/${notification._id}/read`).send({});
      expect(opened.status).toBe(200);
      expect(opened.body.data.notification.body).toBe(notification.body);
    });
  }
});

describe('a notification opens only for its own recipient', () => {
  it('the id in a push resolves for its recipient and is 404 for anybody else', async () => {
    const a = await signUp('Alpha');
    const b = await signUp('Bravo');
    const notification = await notify(a.user.id);

    // This is what the app asks when a push is tapped.
    const asB = await authed(b.accessToken).post(`${INBOX}/${notification._id}/read`).send({});
    expect(asB.status).toBe(404);
    expect(JSON.stringify(asB.body)).not.toContain('ORD-PRIVATE-7731');

    const asA = await authed(a.accessToken).post(`${INBOX}/${notification._id}/read`).send({});
    expect(asA.status).toBe(200);
    expect(asA.body.data.notification.link).toBe(notification.link);
  });
});
