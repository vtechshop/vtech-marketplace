import { describe, it, expect } from 'vitest';
import { api, authed } from '../helpers/api.js';
import { ROLES } from '../../src/constants/roles.js';
import User from '../../src/models/User.js';
import RefreshToken from '../../src/models/RefreshToken.js';
import { hashRefreshToken } from '../../src/utils/token.js';
import { REFRESH_RACE_GRACE_MS } from '../../src/modules/auth/auth.service.js';

/**
 * ==========================================================================
 *  SESSIONS — ending one, and using a refresh token exactly once
 * ==========================================================================
 *
 * Two things that were not true and are now:
 *
 *   1. When an administrator revokes a user's sessions, changes their roles or
 *      suspends them, the sessions END. Those actions bumped `tokenVersion`,
 *      which kills the access token — and the client then refreshed and was
 *      handed a new one. A session is a RefreshToken row, and it is over only
 *      when that row is revoked.
 *
 *   2. A refresh token is single-use even when two requests carry it at once.
 *      Rotation read the row, judged it, and wrote afterwards, so two
 *      simultaneous requests both rotated it and both left with a valid
 *      successor.
 *
 * Every session here is made through the real endpoints. The refresh token is
 * carried in the body, which the API allows for a client that declares itself
 * native — the same token, the same rotation, without a cookie jar to juggle.
 *
 * Nothing waits. Simultaneity is `Promise.all`; the passage of time is a
 * timestamp moved in the database.
 */

const AUTH = '/api/v1/auth';
const ADMIN_USERS = '/api/v1/admin/users';
const MOBILE = ['X-Client', 'mobile'];
const PASSWORD = 'TestPass123';

let counter = 0;
const uniqueEmail = () => `session.${Date.now()}.${(counter += 1)}@example.test`;

/** A new account and its first session: access token, refresh token, user. */
async function signUp({ role = 'CUSTOMER' } = {}) {
  const email = uniqueEmail();
  const res = await api()
    .post(`${AUTH}/register`)
    .set(...MOBILE)
    .send({ firstName: 'Session', lastName: 'Tester', email, password: PASSWORD, role });
  if (res.status !== 201) throw new Error(`signUp failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { email, ...res.body.data };
}

async function signIn(email, password = PASSWORD) {
  const res = await api().post(`${AUTH}/login`).set(...MOBILE).send({ email, password });
  if (res.status !== 200) throw new Error(`signIn failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

const refresh = (refreshToken) => api().post(`${AUTH}/refresh`).set(...MOBILE).send({ refreshToken });
const me = (accessToken) => authed(accessToken).get(`${AUTH}/me`);

async function administrator() {
  const account = await signUp();
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  return signIn(account.email);
}

const rowFor = (refreshToken) => RefreshToken.findOne({ tokenHash: hashRefreshToken(refreshToken) });
const activeSessions = (userId) => RefreshToken.countDocuments({ user: userId, revokedAt: null });

/* ========================================================================== *
 * 1 · Refresh, on its own
 * ========================================================================== */

describe('a refresh token rotates', () => {
  it('exchanges for a new access token and a new refresh token, and the new one works in turn', async () => {
    const first = await signUp();

    const second = await refresh(first.refreshToken);
    expect(second.status).toBe(200);
    expect(second.body.data.accessToken).toEqual(expect.any(String));
    expect(second.body.data.refreshToken).toEqual(expect.any(String));
    expect(second.body.data.refreshToken).not.toBe(first.refreshToken);
    expect((await me(second.body.data.accessToken)).status).toBe(200);

    // The old row is spent and points at its successor; nothing stores a raw token.
    const spent = await rowFor(first.refreshToken);
    expect(spent.revokedAt).toBeInstanceOf(Date);
    expect(spent.replacedByTokenHash).toBe(hashRefreshToken(second.body.data.refreshToken));
    expect(JSON.stringify(spent.toObject())).not.toContain(first.refreshToken);

    const third = await refresh(second.body.data.refreshToken);
    expect(third.status).toBe(200);
    expect(await activeSessions(first.user.id)).toBe(1);
  });

  it('refuses a token it has never seen, a malformed one, and none at all', async () => {
    await signUp();

    for (const bad of ['not-a-token', 'a'.repeat(96), '']) {
      // eslint-disable-next-line no-await-in-loop
      const res = await refresh(bad);
      expect(res.status, `accepted ${JSON.stringify(bad)}`).toBe(401);
      expect(res.body.data?.accessToken).toBeUndefined();
    }
    expect((await api().post(`${AUTH}/refresh`).set(...MOBILE).send({})).status).toBe(401);
  });

  it('refuses an expired token, and expiry is not mistaken for theft', async () => {
    const account = await signUp();
    const other = await signIn(account.email);
    await RefreshToken.updateOne(
      { tokenHash: hashRefreshToken(account.refreshToken) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );

    const res = await refresh(account.refreshToken);
    expect(res.status).toBe(401);

    // The user's other session is untouched: an expired token is not a replay.
    expect((await refresh(other.refreshToken)).status).toBe(200);
  });
});

/* ========================================================================== *
 * 2 · One token, used once
 * ========================================================================== */

describe('a refresh token is single-use', () => {
  it('refuses a token that has already been rotated', async () => {
    const first = await signUp();
    const second = await refresh(first.refreshToken);
    expect(second.status).toBe(200);

    const again = await refresh(first.refreshToken);
    expect(again.status).toBe(401);
    expect(again.body.data?.accessToken).toBeUndefined();
  });

  it('lets exactly one of several simultaneous requests rotate it', async () => {
    const first = await signUp();

    const answers = await Promise.all(Array.from({ length: 6 }, () => refresh(first.refreshToken)));
    const won = answers.filter((answer) => answer.status === 200);
    const lost = answers.filter((answer) => answer.status === 401);

    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(5);
    for (const answer of lost) expect(answer.body.data?.refreshToken).toBeUndefined();

    // One successor exists, and it is the one the winner was given.
    const winner = won[0].body.data;
    expect(await activeSessions(first.user.id)).toBe(1);
    expect((await rowFor(first.refreshToken)).replacedByTokenHash).toBe(hashRefreshToken(winner.refreshToken));
    expect(await RefreshToken.countDocuments({ user: first.user.id })).toBe(2);

    // The winner's session is alive: losing the race did not take it down.
    expect((await me(winner.accessToken)).status).toBe(200);
    const next = await refresh(winner.refreshToken);
    expect(next.status).toBe(200);

    // And the old token is dead for good, however often a loser tries again.
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      expect((await refresh(first.refreshToken)).status).toBe(401);
    }
    expect((await refresh(next.body.data.refreshToken)).status).toBe(200);
  });

  it('a race on one user’s token does not touch another user’s session', async () => {
    const racer = await signUp();
    const bystander = await signUp();

    await Promise.all(Array.from({ length: 4 }, () => refresh(racer.refreshToken)));

    expect(await activeSessions(bystander.user.id)).toBe(1);
    expect((await refresh(bystander.refreshToken)).status).toBe(200);
  });

  it('still treats a rotated token used LATER as stolen, and ends every session for that user only', async () => {
    const account = await signUp();
    const otherDevice = await signIn(account.email);
    const bystander = await signUp();

    const rotated = await refresh(account.refreshToken);
    expect(rotated.status).toBe(200);

    // The same token again, after the race window has passed.
    await RefreshToken.updateOne(
      { tokenHash: hashRefreshToken(account.refreshToken) },
      { $set: { revokedAt: new Date(Date.now() - REFRESH_RACE_GRACE_MS - 1000) } },
    );
    expect((await refresh(account.refreshToken)).status).toBe(401);

    // Every session of that user is gone — the successor and the other device.
    expect(await activeSessions(account.user.id)).toBe(0);
    expect((await refresh(rotated.body.data.refreshToken)).status).toBe(401);
    expect((await refresh(otherDevice.refreshToken)).status).toBe(401);

    // Nobody else's.
    expect((await refresh(bystander.refreshToken)).status).toBe(200);
  });

  it('a signed-out token presented again revokes nothing further', async () => {
    const account = await signUp();
    const otherDevice = await signIn(account.email);

    await api().post(`${AUTH}/logout`).set(...MOBILE).send({ refreshToken: account.refreshToken });
    await RefreshToken.updateOne(
      { tokenHash: hashRefreshToken(account.refreshToken) },
      { $set: { revokedAt: new Date(Date.now() - REFRESH_RACE_GRACE_MS - 1000) } },
    );

    expect((await refresh(account.refreshToken)).status).toBe(401);
    // It was never rotated, so there is no theft to answer: the other device stays signed in.
    expect((await refresh(otherDevice.refreshToken)).status).toBe(200);
  });
});

/* ========================================================================== *
 * 3 · Ending a user's sessions
 * ========================================================================== */

describe('an administrator ending a user’s sessions actually ends them', () => {
  it('revoke-sessions: the old refresh token and the old access token both stop working', async () => {
    const admin = await administrator();
    const target = await signUp();
    const secondDevice = await signIn(target.email);
    const bystander = await signUp();

    const res = await authed(admin.accessToken).post(`${ADMIN_USERS}/${target.user.id}/revoke-sessions`).send({});
    expect(res.status).toBe(200);

    expect((await refresh(target.refreshToken)).status).toBe(401);
    expect((await refresh(secondDevice.refreshToken)).status).toBe(401);
    expect((await me(target.accessToken)).status).toBe(401);
    expect(await activeSessions(target.user.id)).toBe(0);

    // Nobody else is signed out — not another user, and not the administrator.
    expect((await refresh(bystander.refreshToken)).status).toBe(200);
    expect((await me(admin.accessToken)).status).toBe(200);
    expect((await refresh(admin.refreshToken)).status).toBe(200);

    // The account itself is fine: signing in again gives a session that refreshes.
    const again = await signIn(target.email);
    expect((await me(again.accessToken)).status).toBe(200);
    expect((await refresh(again.refreshToken)).status).toBe(200);
  });

  it('a role change ends the sessions issued under the old roles, and the new session carries the new ones', async () => {
    const admin = await administrator();
    const target = await signUp();
    const bystander = await signUp();

    const res = await authed(admin.accessToken)
      .patch(`${ADMIN_USERS}/${target.user.id}/roles`)
      .send({ roles: [ROLES.CUSTOMER, ROLES.B2B_BUYER] });
    expect(res.status).toBe(200);

    expect((await refresh(target.refreshToken)).status).toBe(401);
    expect((await me(target.accessToken)).status).toBe(401);
    expect((await refresh(bystander.refreshToken)).status).toBe(200);

    const again = await signIn(target.email);
    expect([...again.user.roles].sort()).toEqual([ROLES.B2B_BUYER, ROLES.CUSTOMER].sort());
    expect((await refresh(again.refreshToken)).status).toBe(200);
  });

  it('suspension ends them too, and reactivating does not bring the old ones back', async () => {
    const admin = await administrator();
    const target = await signUp();

    expect(
      (await authed(admin.accessToken).post(`${ADMIN_USERS}/${target.user.id}/suspend`).send({ reason: 'Review' })).status,
    ).toBe(200);
    expect((await refresh(target.refreshToken)).status).toBe(401);
    expect(await activeSessions(target.user.id)).toBe(0);

    expect(
      (await authed(admin.accessToken).post(`${ADMIN_USERS}/${target.user.id}/reactivate`).send({ reason: 'Cleared' })).status,
    ).toBe(200);
    // The session from before the suspension is still over.
    expect((await refresh(target.refreshToken)).status).toBe(401);

    const again = await signIn(target.email);
    expect((await refresh(again.refreshToken)).status).toBe(200);
  });

  it('these actions are still an administrator’s alone, and say nothing about whose sessions exist', async () => {
    const target = await signUp();
    const stranger = await signUp();

    const revoke = await authed(stranger.accessToken).post(`${ADMIN_USERS}/${target.user.id}/revoke-sessions`).send({});
    const roles = await authed(stranger.accessToken)
      .patch(`${ADMIN_USERS}/${target.user.id}/roles`)
      .send({ roles: [ROLES.ADMIN] });
    expect(revoke.status).toBe(403);
    expect(roles.status).toBe(403);

    // Nothing happened to the target.
    expect((await refresh(target.refreshToken)).status).toBe(200);
    expect((await User.findById(target.user.id)).roles).toEqual([ROLES.CUSTOMER]);
  });
});

describe('the ways a user ends their own sessions still work', () => {
  it('changing the password ends every earlier session, and only the new password signs in', async () => {
    const account = await signUp();
    const secondDevice = await signIn(account.email);
    const bystander = await signUp();

    const changed = await authed(account.accessToken)
      .patch(`${AUTH}/change-password`)
      .send({ currentPassword: PASSWORD, newPassword: 'Changed-Passw0rd' });
    expect(changed.status).toBe(200);

    expect((await refresh(account.refreshToken)).status).toBe(401);
    expect((await refresh(secondDevice.refreshToken)).status).toBe(401);
    expect((await me(account.accessToken)).status).toBe(401);
    expect((await refresh(bystander.refreshToken)).status).toBe(200);

    expect((await api().post(`${AUTH}/login`).send({ email: account.email, password: PASSWORD })).status).toBe(401);
    const again = await signIn(account.email, 'Changed-Passw0rd');
    expect((await refresh(again.refreshToken)).status).toBe(200);
  });

  it('logout ends that one session and leaves the user’s others alone', async () => {
    const account = await signUp();
    const secondDevice = await signIn(account.email);

    await api().post(`${AUTH}/logout`).set(...MOBILE).send({ refreshToken: account.refreshToken });

    expect((await refresh(account.refreshToken)).status).toBe(401);
    expect((await refresh(secondDevice.refreshToken)).status).toBe(200);
  });

  it('logout-all ends every session', async () => {
    const account = await signUp();
    const secondDevice = await signIn(account.email);

    expect((await authed(account.accessToken).post(`${AUTH}/logout-all`).send({})).status).toBeLessThan(300);

    expect((await refresh(account.refreshToken)).status).toBe(401);
    expect((await refresh(secondDevice.refreshToken)).status).toBe(401);
    expect(await activeSessions(account.user.id)).toBe(0);
  });
});
