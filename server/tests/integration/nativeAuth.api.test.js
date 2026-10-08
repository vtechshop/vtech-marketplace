import { describe, it, expect } from 'vitest';
import { api } from '../helpers/api.js';
import User from '../../src/models/User.js';
import RefreshToken from '../../src/models/RefreshToken.js';
import { hashRefreshToken } from '../../src/utils/token.js';
import { REFRESH_RACE_GRACE_MS } from '../../src/modules/auth/auth.service.js';

/**
 * ==========================================================================
 *  PHASE P — THE NATIVE-CLIENT AUTH SEAM
 * ==========================================================================
 *
 * Two things have to be true at once, and the second is the one that is easy
 * to break:
 *
 *   1. A native client can hold and send its own refresh token, because it has
 *      no cookie jar it can read, secure or clear.
 *   2. A browser sees NO change whatsoever — same status, same keys, same
 *      cookie, same refusal to put the token in a body.
 *
 * The second is the backward-compatibility proof Phase P17 requires, so it is
 * asserted at the level of the response's key set rather than by spot-checking
 * a field.
 */

const AUTH = '/api/v1/auth';
const MOBILE = ['X-Client', 'mobile'];

let seq = 0;
const uniqueEmail = () => {
  seq += 1;
  return `native.${Date.now().toString(36)}.${seq}@example.test`;
};

const credentials = () => ({
  firstName: 'Native',
  lastName: 'Tester',
  email: uniqueEmail(),
  password: 'TestPass123',
  role: 'CUSTOMER',
});

/** The refresh cookie, if the response set one. */
function refreshCookie(response) {
  const raw = response.headers['set-cookie'] ?? [];
  const match = raw.find((cookie) => cookie.startsWith('mp_refresh_token='));
  return match ? match.split(';')[0] : null;
}

describe('P4 — a native client carries its own refresh token', () => {
  it('returns the refresh token in the body when the client declares itself mobile', async () => {
    const body = credentials();
    const res = await api().post(`${AUTH}/register`).set(...MOBILE).send(body);

    expect(res.status).toBe(201);
    expect(res.body.data.accessToken).toEqual(expect.any(String));
    expect(res.body.data.refreshToken).toEqual(expect.any(String));

    // It is the REAL session token, not a decorative copy: it hashes to a
    // stored, live RefreshToken row.
    const stored = await RefreshToken.findOne({
      tokenHash: hashRefreshToken(res.body.data.refreshToken),
    });
    expect(stored).toBeTruthy();
    expect(stored.revokedAt).toBeNull();
  });

  it('refreshes from the request body, with no cookie in play at all', async () => {
    const body = credentials();
    const registered = await api().post(`${AUTH}/register`).set(...MOBILE).send(body);
    const first = registered.body.data.refreshToken;

    // No cookie header is sent — exactly the situation a native app is in.
    const refreshed = await api()
      .post(`${AUTH}/refresh`)
      .set(...MOBILE)
      .send({ refreshToken: first });

    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.accessToken).toEqual(expect.any(String));
    expect(refreshed.body.data.refreshToken).toEqual(expect.any(String));
    // Rotation still happens. A native session is not a longer-lived one.
    expect(refreshed.body.data.refreshToken).not.toBe(first);
  });

  it('still detects reuse of a rotated native token, and revokes every session', async () => {
    const body = credentials();
    const registered = await api().post(`${AUTH}/register`).set(...MOBILE).send(body);
    const first = registered.body.data.refreshToken;

    await api().post(`${AUTH}/refresh`).set(...MOBILE).send({ refreshToken: first });

    /**
     * A rotated token arriving again within a few seconds is a lost race between
     * two requests, and is simply refused (see `authSessions.api.test.js`). It
     * is a replay once that window has passed, so the rotation is aged past it
     * here rather than waited out.
     */
    await RefreshToken.updateOne(
      { tokenHash: hashRefreshToken(first) },
      { $set: { revokedAt: new Date(Date.now() - REFRESH_RACE_GRACE_MS - 1000) } },
    );

    // Replaying the consumed token is the stolen-token signal.
    const replay = await api()
      .post(`${AUTH}/refresh`)
      .set(...MOBILE)
      .send({ refreshToken: first });

    expect(replay.status).toBe(401);

    const user = await User.findOne({ email: body.email.toLowerCase() });
    const live = await RefreshToken.countDocuments({ user: user._id, revokedAt: null });
    expect(live).toBe(0);
  });

  it('logs out from the body token, ending that session', async () => {
    const body = credentials();
    const registered = await api().post(`${AUTH}/register`).set(...MOBILE).send(body);
    const token = registered.body.data.refreshToken;

    const out = await api().post(`${AUTH}/logout`).set(...MOBILE).send({ refreshToken: token });
    expect(out.status).toBe(200);

    const reuse = await api()
      .post(`${AUTH}/refresh`)
      .set(...MOBILE)
      .send({ refreshToken: token });
    expect(reuse.status).toBe(401);
  });

  it('supports account switching — two sessions, independently revocable', async () => {
    const first = credentials();
    const second = credentials();

    const a = await api().post(`${AUTH}/register`).set(...MOBILE).send(first);
    const b = await api().post(`${AUTH}/register`).set(...MOBILE).send(second);

    await api().post(`${AUTH}/logout`).set(...MOBILE).send({ refreshToken: a.body.data.refreshToken });

    // Signing the first account out must not touch the second.
    const stillValid = await api()
      .post(`${AUTH}/refresh`)
      .set(...MOBILE)
      .send({ refreshToken: b.body.data.refreshToken });
    expect(stillValid.status).toBe(200);
  });

  it('refuses a refresh with no token from anywhere', async () => {
    const res = await api().post(`${AUTH}/refresh`).set(...MOBILE).send({});
    expect(res.status).toBe(401);
  });

  it('refuses a forged refresh token', async () => {
    const res = await api()
      .post(`${AUTH}/refresh`)
      .set(...MOBILE)
      .send({ refreshToken: 'a'.repeat(96) });
    expect(res.status).toBe(401);
  });
});

describe('P17 — the browser contract is byte-identical', () => {
  /**
   * The header is the ONLY thing that changes behaviour. These specs pin that
   * by comparing the whole key set, so a future change that starts leaking the
   * refresh token to browsers fails here rather than in production.
   */
  it('never puts the refresh token in a body for a request without the header', async () => {
    const body = credentials();

    const registered = await api().post(`${AUTH}/register`).send(body);
    expect(registered.status).toBe(201);
    expect(Object.keys(registered.body.data).sort()).toEqual(['accessToken', 'user']);

    const login = await api()
      .post(`${AUTH}/login`)
      .send({ email: body.email, password: body.password });
    expect(Object.keys(login.body.data).sort()).toEqual(['accessToken', 'user']);
  });

  it('still sets the httpOnly cookie for a browser, and for a native client too', async () => {
    const web = await api().post(`${AUTH}/register`).send(credentials());
    const native = await api().post(`${AUTH}/register`).set(...MOBILE).send(credentials());

    expect(refreshCookie(web)).toBeTruthy();
    // The cookie is still set for native callers; they simply ignore it. That
    // keeps one code path for issuing a session rather than two.
    expect(refreshCookie(native)).toBeTruthy();

    const attributes = (web.headers['set-cookie'] ?? []).join(';');
    expect(attributes).toMatch(/HttpOnly/i);
  });

  it('a browser cannot smuggle a token through the body', async () => {
    // Without the header the body is not consulted at all, so exactly one
    // credential path exists per client type.
    const body = credentials();
    const registered = await api().post(`${AUTH}/register`).set(...MOBILE).send(body);

    const withoutHeader = await api()
      .post(`${AUTH}/refresh`)
      .send({ refreshToken: registered.body.data.refreshToken });

    expect(withoutHeader.status).toBe(401);
  });

  it('refreshes a browser session from the cookie, exactly as before', async () => {
    const body = credentials();
    const registered = await api().post(`${AUTH}/register`).send(body);
    const cookie = refreshCookie(registered);

    const refreshed = await api().post(`${AUTH}/refresh`).set('Cookie', cookie);

    expect(refreshed.status).toBe(200);
    expect(Object.keys(refreshed.body.data).sort()).toEqual(['accessToken', 'user']);
  });
});
