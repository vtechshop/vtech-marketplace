/**
 * End-to-end architecture check.
 *
 *   npm run smoke
 *
 * Boots the real app against the real database on an ephemeral port and walks
 * the whole auth + RBAC path: register, login, authenticated read, permission
 * denial, refresh-token rotation, stolen-token detection, logout. Cleans up
 * after itself.
 *
 * Run this after changing anything in auth, middleware or the role matrix.
 * It is a smoke test, not a unit-test suite — it answers "is the foundation
 * still wired together correctly?" in a few seconds.
 */

import app from '../src/app.js';
import env from '../src/config/env.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import User from '../src/models/User.js';
import RefreshToken from '../src/models/RefreshToken.js';
import { ROLES } from '../src/constants/roles.js';
import { PERMISSIONS } from '../src/constants/permissions.js';

const results = [];

function check(label, passed, detail = '') {
  results.push({ label, passed });
  const mark = passed ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m';
  console.log(`  ${mark}  ${label}${detail ? `  \x1b[90m${detail}\x1b[0m` : ''}`);
}

/** Minimal cookie jar — enough to carry the refresh cookie between calls. */
function readCookie(res, name) {
  const raw = res.headers.getSetCookie?.() ?? [];
  const match = raw.find((cookie) => cookie.startsWith(`${name}=`));
  return match ? match.split(';')[0].slice(name.length + 1) : null;
}

async function main() {
  const testEmail = `smoke.${Date.now()}@example.test`;
  const password = 'SmokeTest123';

  await connectDatabase();

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}${env.API_PREFIX}/v1`;

  const json = async (path, init = {}) => {
    const res = await fetch(base + path, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...init.headers },
    });
    return { res, body: await res.json().catch(() => ({})) };
  };

  try {
    console.log('\n\x1b[1mDatabase\x1b[0m');
    check('connected to MongoDB', true, env.MONGODB_DB_NAME ?? '');

    console.log('\n\x1b[1mRegistration\x1b[0m');
    const registered = await json('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        firstName: 'Smoke',
        lastName: 'Test',
        email: testEmail,
        password,
        role: ROLES.VENDOR,
      }),
    });
    check('POST /auth/register returns 201', registered.res.status === 201);
    check('response uses the success envelope', registered.body.success === true);
    check('password is not echoed back', !JSON.stringify(registered.body).includes(password));
    check(
      'VENDOR receives catalog:manage',
      registered.body.data?.user?.permissions?.includes(PERMISSIONS.CATALOG_MANAGE) === true,
    );
    check(
      'VENDOR does NOT receive user:read:any',
      registered.body.data?.user?.permissions?.includes(PERMISSIONS.USER_READ_ANY) === false,
    );
    check('refresh token set as httpOnly cookie', Boolean(readCookie(registered.res, env.REFRESH_COOKIE_NAME)));

    console.log('\n\x1b[1mLogin\x1b[0m');
    const duplicate = await json('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        firstName: 'Smoke', lastName: 'Test', email: testEmail, password, role: ROLES.CUSTOMER,
      }),
    });
    check('duplicate email rejected with 409', duplicate.res.status === 409, duplicate.body.code);

    const wrongPassword = await json('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: testEmail, password: 'WrongPassword1' }),
    });
    check('wrong password rejected with 401', wrongPassword.res.status === 401);
    check(
      'error does not reveal whether the email exists',
      wrongPassword.body.message === 'Invalid email or password',
    );

    const loggedIn = await json('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: testEmail, password }),
    });
    check('POST /auth/login returns 200', loggedIn.res.status === 200);

    const accessToken = loggedIn.body.data?.accessToken;
    const refreshCookie = readCookie(loggedIn.res, env.REFRESH_COOKIE_NAME);
    check('access token issued', typeof accessToken === 'string' && accessToken.length > 0);

    console.log('\n\x1b[1mAuthenticated access\x1b[0m');
    const me = await json('/users/me', { headers: { Authorization: `Bearer ${accessToken}` } });
    check('GET /users/me returns 200 with token', me.res.status === 200);
    check('returns the right account', me.body.data?.user?.email === testEmail);

    const noToken = await json('/users/me');
    check('GET /users/me returns 401 without token', noToken.res.status === 401);

    console.log('\n\x1b[1mRBAC\x1b[0m');
    const forbidden = await json('/users', { headers: { Authorization: `Bearer ${accessToken}` } });
    check('VENDOR blocked from admin listing (403)', forbidden.res.status === 403, forbidden.body.code);
    check('denial names the missing permission', forbidden.body.errors?.[0]?.permission === PERMISSIONS.USER_READ_ANY);

    console.log('\n\x1b[1mRefresh token rotation\x1b[0m');
    const refreshed = await json('/auth/refresh', {
      method: 'POST',
      headers: { Cookie: `${env.REFRESH_COOKIE_NAME}=${refreshCookie}` },
    });
    check('POST /auth/refresh returns 200', refreshed.res.status === 200);
    const rotatedCookie = readCookie(refreshed.res, env.REFRESH_COOKIE_NAME);
    check('refresh token was rotated', Boolean(rotatedCookie) && rotatedCookie !== refreshCookie);

    const reused = await json('/auth/refresh', {
      method: 'POST',
      headers: { Cookie: `${env.REFRESH_COOKIE_NAME}=${refreshCookie}` },
    });
    check('reusing the old refresh token is rejected (401)', reused.res.status === 401);

    const afterBreach = await json('/auth/refresh', {
      method: 'POST',
      headers: { Cookie: `${env.REFRESH_COOKIE_NAME}=${rotatedCookie}` },
    });
    check('token-reuse revoked every session', afterBreach.res.status === 401);

    console.log('\n\x1b[1mLogout\x1b[0m');
    const loggedOut = await json('/auth/logout', { method: 'POST' });
    check('POST /auth/logout returns 200', loggedOut.res.status === 200);
  } finally {
    const user = await User.findOne({ email: testEmail });
    if (user) {
      await RefreshToken.deleteMany({ user: user._id });
      await User.deleteOne({ _id: user._id });
    }
    server.close();
    await disconnectDatabase();
  }

  const failed = results.filter((result) => !result.passed);
  console.log(
    failed.length === 0
      ? `\n\x1b[32m${results.length}/${results.length} checks passed.\x1b[0m\n`
      : `\n\x1b[31m${failed.length} of ${results.length} checks failed.\x1b[0m\n`,
  );

  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('\n\x1b[31mSmoke test crashed:\x1b[0m', error.message);
  console.error(error.stack);
  process.exit(1);
});
