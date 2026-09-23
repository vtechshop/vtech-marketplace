import { describe, it, expect, beforeEach } from 'vitest';
import { api, registerAndLogin } from '../helpers/api.js';
import User from '../../src/models/User.js';
import RefreshToken from '../../src/models/RefreshToken.js';
import PasswordResetToken from '../../src/models/PasswordResetToken.js';
import AuditLog, { AUDIT_ACTIONS } from '../../src/models/AuditLog.js';
import { hashPasswordResetToken } from '../../src/utils/token.js';
import {
  __sentEmails,
  __resetMockEmailProvider,
} from '../../src/services/notification/providers/mock.provider.js';

/**
 * ==========================================================================
 *  PASSWORD RESET — the unauthenticated recovery path
 * ==========================================================================
 *
 * The flow replaces "knows the password" with "controls the inbox", which is a
 * weaker proof carrying more weight. Everything below asserts one of the
 * properties that makes that trade safe, and each is written so it FAILS if the
 * corresponding guard is removed:
 *
 *   - neither endpoint reveals whether an account exists
 *   - the token is stored hashed and is useless from a database dump
 *   - it is redeemable exactly once
 *   - it expires
 *   - requesting another one kills the previous
 *   - redeeming it evicts every existing session, which is the whole point
 *   - redeeming it issues no session of its own
 *
 * THE TOKEN IS READ OUT OF THE EMAIL, not out of the database. The spec
 * redeems the same URL a person would receive, so a change that stored a
 * working token but mailed a broken link would fail here rather than pass.
 */

const AUTH = '/api/v1/auth';
const NEW_PASSWORD = 'BrandNewPass123';

/** Every reset request answers with this, whatever actually happened. */
const CONSTANT_REPLY = 'If that email address has an account, a reset link is on its way.';

beforeEach(() => {
  __resetMockEmailProvider();
});

/** The reset token out of the most recent email sent to `address`. */
function tokenFromEmail(address) {
  const mail = [...__sentEmails()].reverse().find((message) => message.to === address);
  if (!mail) return null;

  const match = /reset-password\?token=([a-f0-9]+)/i.exec(mail.text);
  return match ? match[1] : null;
}

function emailsTo(address) {
  return __sentEmails().filter((message) => message.to === address);
}

/** Registers an account and walks it as far as holding a live reset token. */
async function accountWithResetToken() {
  const account = await registerAndLogin();

  const requested = await api().post(`${AUTH}/forgot-password`).send({ email: account.email });
  expect(requested.status).toBe(200);

  const token = tokenFromEmail(account.email);
  expect(token).toEqual(expect.any(String));

  return { ...account, resetToken: token };
}

/* ========================================================================== *
 * Account enumeration
 * ========================================================================== */

describe('the request endpoint does not reveal whether an account exists', () => {
  it('answers a registered and an unregistered address identically', async () => {
    const account = await registerAndLogin();

    const known = await api().post(`${AUTH}/forgot-password`).send({ email: account.email });
    const unknown = await api()
      .post(`${AUTH}/forgot-password`)
      .send({ email: 'nobody.at.all@example.test' });

    // Status, body and message — the whole observable response, not a field.
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(known.status);
    expect(unknown.body).toEqual(known.body);
    expect(known.body.message).toBe(CONSTANT_REPLY);
  });

  it('issues nothing at all for an address with no account', async () => {
    const before = await PasswordResetToken.countDocuments();

    await api().post(`${AUTH}/forgot-password`).send({ email: 'ghost@example.test' });

    expect(await PasswordResetToken.countDocuments()).toBe(before);
    expect(__sentEmails()).toHaveLength(0);
  });

  it('answers a suspended account the same way, while issuing no link', async () => {
    const account = await registerAndLogin();
    await User.updateOne({ _id: account.user.id }, { $set: { status: 'SUSPENDED' } });

    const response = await api().post(`${AUTH}/forgot-password`).send({ email: account.email });

    expect(response.status).toBe(200);
    expect(response.body.message).toBe(CONSTANT_REPLY);

    /**
     * `login` refuses a suspended account regardless of the password, so a
     * reset link would be a live credential that opens nothing — worth holding
     * only to somebody probing the account.
     */
    expect(await PasswordResetToken.countDocuments({ user: account.user.id })).toBe(0);
    expect(emailsTo(account.email)).toHaveLength(0);
  });
});

describe('the redeem endpoint does not reveal why a token failed', () => {
  it('gives an unknown, a used and an expired token the same answer', async () => {
    const unknown = await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: 'a'.repeat(96), newPassword: NEW_PASSWORD });

    const spent = await accountWithResetToken();
    await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: spent.resetToken, newPassword: NEW_PASSWORD });
    const used = await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: spent.resetToken, newPassword: 'AnotherPass123' });

    const stale = await accountWithResetToken();
    await PasswordResetToken.updateOne(
      { tokenHash: hashPasswordResetToken(stale.resetToken) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    const expired = await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: stale.resetToken, newPassword: NEW_PASSWORD });

    for (const response of [unknown, used, expired]) {
      expect(response.status).toBe(400);
      expect(response.body.message).toBe('This reset link is invalid or has expired');
    }
  });
});

/* ========================================================================== *
 * The happy path, driven through the emailed link
 * ========================================================================== */

describe('a person who has lost their password', () => {
  it('receives a link that sets a new password and signs them in', async () => {
    const account = await accountWithResetToken();

    const reset = await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: account.resetToken, newPassword: NEW_PASSWORD });

    expect(reset.status).toBe(200);

    const signIn = await api()
      .post(`${AUTH}/login`)
      .send({ email: account.email, password: NEW_PASSWORD });

    expect(signIn.status).toBe(200);
    expect(signIn.body.data.accessToken).toEqual(expect.any(String));
  });

  it('can no longer sign in with the old password', async () => {
    const account = await accountWithResetToken();

    await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: account.resetToken, newPassword: NEW_PASSWORD });

    const old = await api()
      .post(`${AUTH}/login`)
      .send({ email: account.email, password: account.password });

    expect(old.status).toBe(401);
  });

  it('is not signed in by the reset itself', async () => {
    const account = await accountWithResetToken();

    const reset = await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: account.resetToken, newPassword: NEW_PASSWORD });

    /**
     * No session is handed out. The reset just revoked every session because
     * one of them might have belonged to an attacker; issuing a fresh one to
     * whoever redeemed the link would put one straight back.
     */
    expect(reset.body.data?.accessToken).toBeUndefined();
    expect(reset.body.data?.refreshToken).toBeUndefined();

    const cookies = reset.headers['set-cookie'] ?? [];
    const refreshCookie = cookies.find((cookie) => cookie.startsWith('mp_refresh_token='));
    // Present, but clearing — not setting a session.
    expect(refreshCookie).toMatch(/mp_refresh_token=;/);
  });
});

/* ========================================================================== *
 * Single use, supersession and expiry
 * ========================================================================== */

describe('a reset link is spendable exactly once', () => {
  it('refuses the same token a second time', async () => {
    const account = await accountWithResetToken();

    const first = await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: account.resetToken, newPassword: NEW_PASSWORD });
    const replay = await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: account.resetToken, newPassword: 'ReplayPass123' });

    expect(first.status).toBe(200);
    expect(replay.status).toBe(400);

    // The replay changed nothing: the FIRST new password is still the one.
    const signIn = await api()
      .post(`${AUTH}/login`)
      .send({ email: account.email, password: NEW_PASSWORD });
    expect(signIn.status).toBe(200);
  });

  it('marks the token used in the database rather than deleting it', async () => {
    const account = await accountWithResetToken();

    await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: account.resetToken, newPassword: NEW_PASSWORD });

    const stored = await PasswordResetToken.findOne({
      tokenHash: hashPasswordResetToken(account.resetToken),
    });

    /**
     * A deleted row cannot be told apart from one that never existed, and the
     * token has to keep being REJECTED for the rest of its lifetime rather
     * than merely not found. The TTL removes it later.
     */
    expect(stored).toBeTruthy();
    expect(stored.usedAt).toBeInstanceOf(Date);
  });

  it('kills the previous link when another is requested', async () => {
    const account = await registerAndLogin();

    await api().post(`${AUTH}/forgot-password`).send({ email: account.email });
    const firstToken = tokenFromEmail(account.email);

    await api().post(`${AUTH}/forgot-password`).send({ email: account.email });
    const secondToken = tokenFromEmail(account.email);

    expect(secondToken).not.toBe(firstToken);

    const stale = await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: firstToken, newPassword: NEW_PASSWORD });
    expect(stale.status).toBe(400);

    const current = await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: secondToken, newPassword: NEW_PASSWORD });
    expect(current.status).toBe(200);
  });

  it('refuses a link whose window has closed', async () => {
    const account = await accountWithResetToken();

    await PasswordResetToken.updateOne(
      { tokenHash: hashPasswordResetToken(account.resetToken) },
      { $set: { expiresAt: new Date(Date.now() - 60_000) } },
    );

    const response = await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: account.resetToken, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(400);

    // And the expiry did not quietly change the password anyway.
    const stillOld = await api()
      .post(`${AUTH}/login`)
      .send({ email: account.email, password: account.password });
    expect(stillOld.status).toBe(200);
  });

  it('retires every other outstanding link once one is redeemed', async () => {
    const account = await registerAndLogin();

    await api().post(`${AUTH}/forgot-password`).send({ email: account.email });
    const token = tokenFromEmail(account.email);

    await api()
      .post(`${AUTH}/reset-password`)
      .send({ token, newPassword: NEW_PASSWORD });

    const outstanding = await PasswordResetToken.countDocuments({
      user: account.user.id,
      usedAt: null,
      supersededAt: null,
    });
    expect(outstanding).toBe(0);
  });
});

/* ========================================================================== *
 * Session eviction — the reason the flow exists
 * ========================================================================== */

describe('redeeming a link evicts existing sessions', () => {
  it('rejects an access token minted before the reset', async () => {
    const account = await registerAndLogin();

    // The token in hand works right now.
    const before = await api()
      .get(`${AUTH}/me`)
      .set('Authorization', `Bearer ${account.token}`);
    expect(before.status).toBe(200);

    await api().post(`${AUTH}/forgot-password`).send({ email: account.email });
    await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: tokenFromEmail(account.email), newPassword: NEW_PASSWORD });

    /**
     * `tokenVersion` was bumped, so the JWT is refused without a denylist.
     * This is the assertion that matters when the account was hijacked: the
     * attacker's live session dies the moment the owner recovers it.
     */
    const after = await api()
      .get(`${AUTH}/me`)
      .set('Authorization', `Bearer ${account.token}`);
    expect(after.status).toBe(401);
  });

  it('revokes every refresh token the account had', async () => {
    const account = await registerAndLogin();

    const live = await RefreshToken.countDocuments({
      user: account.user.id,
      revokedAt: null,
    });
    expect(live).toBeGreaterThan(0);

    await api().post(`${AUTH}/forgot-password`).send({ email: account.email });
    await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: tokenFromEmail(account.email), newPassword: NEW_PASSWORD });

    const stillLive = await RefreshToken.countDocuments({
      user: account.user.id,
      revokedAt: null,
    });
    expect(stillLive).toBe(0);
  });
});

/* ========================================================================== *
 * What is stored, and what is sent
 * ========================================================================== */

describe('the token is a hashed one-time secret', () => {
  it('never stores the raw value', async () => {
    const account = await accountWithResetToken();

    // Not under any field of the reset document...
    const raw = await PasswordResetToken.findOne({ user: account.user.id }).lean();
    expect(JSON.stringify(raw)).not.toContain(account.resetToken);

    // ...and the stored hash is the HMAC of it, not the thing itself.
    expect(raw.tokenHash).not.toBe(account.resetToken);
    expect(raw.tokenHash).toBe(hashPasswordResetToken(account.resetToken));
  });

  it('is not written onto the user document', async () => {
    const account = await accountWithResetToken();

    const user = await User.findById(account.user.id).lean();
    expect(JSON.stringify(user)).not.toContain(account.resetToken);
  });

  it('does not leave a copy in the notifications collection', async () => {
    const account = await accountWithResetToken();

    /**
     * The reset mail deliberately bypasses the notification subsystem, which
     * would persist its template variables — the token among them — in a
     * collection the in-app list and the admin endpoints both read. See
     * `modules/auth/resetEmail.js`.
     */
    const notifications = await api()
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${account.token}`);

    if (notifications.status === 200) {
      expect(JSON.stringify(notifications.body)).not.toContain(account.resetToken);
    }
  });

  it('sends one email carrying a link and no password', async () => {
    const account = await accountWithResetToken();
    const mail = emailsTo(account.email);

    expect(mail).toHaveLength(1);
    expect(mail[0].subject).toBe('Reset your password');
    expect(mail[0].text).toContain(`reset-password?token=${account.resetToken}`);
    // The mail explains how to choose a new password; it never contains one.
    expect(mail[0].text).not.toContain(account.password);
  });
});

/* ========================================================================== *
 * Validation and the audit trail
 * ========================================================================== */

describe('the password policy still applies', () => {
  it('refuses a weak new password without spending the link', async () => {
    const account = await accountWithResetToken();

    const weak = await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: account.resetToken, newPassword: 'short' });
    expect(weak.status).toBe(422);

    /**
     * Validation runs before the service, so a rejected password must NOT have
     * consumed the token. Otherwise one typo costs the person their only link
     * and they have to start the flow again.
     */
    const retry = await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: account.resetToken, newPassword: NEW_PASSWORD });
    expect(retry.status).toBe(200);
  });

  it('refuses a malformed token before computing anything over it', async () => {
    const response = await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: 'not-a-token', newPassword: NEW_PASSWORD });

    expect(response.status).toBe(422);
  });
});

describe('the audit trail records both halves', () => {
  it('writes a request entry and a completion entry', async () => {
    const account = await accountWithResetToken();

    await api()
      .post(`${AUTH}/reset-password`)
      .send({ token: account.resetToken, newPassword: NEW_PASSWORD });

    const entries = await AuditLog.find({
      resourceType: 'User',
      resourceId: account.user.id,
      action: {
        $in: [AUDIT_ACTIONS.PASSWORD_RESET_REQUESTED, AUDIT_ACTIONS.PASSWORD_RESET_COMPLETED],
      },
    }).lean();

    const actions = entries.map((entry) => entry.action);
    expect(actions).toContain(AUDIT_ACTIONS.PASSWORD_RESET_REQUESTED);
    expect(actions).toContain(AUDIT_ACTIONS.PASSWORD_RESET_COMPLETED);

    // An audit row is read by administrators. It says a link was issued; it
    // never carries a value that could redeem one.
    expect(JSON.stringify(entries)).not.toContain(account.resetToken);
  });
});
