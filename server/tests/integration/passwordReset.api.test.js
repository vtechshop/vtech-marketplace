import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { api, registerAndLogin } from '../helpers/api.js';
import User from '../../src/models/User.js';
import RefreshToken from '../../src/models/RefreshToken.js';

/**
 * ==========================================================================
 *  MAINTENANCE PASSWORD RESET
 * ==========================================================================
 *
 * `scripts/reset-user-password.js` is the only way back into an account whose
 * password has been lost — `create-admin` promotes but never overwrites, and
 * there is no self-service reset flow.
 *
 * A script that quietly did nothing, or that reset the password without ending
 * the sessions the old password was holding open, would look identical from the
 * command line. So these specs drive the REAL script as a subprocess and then
 * assert against the API, not against the script's own output.
 *
 * What the script must get right, and what each spec here pins down:
 *
 *   1. the stored hash changes                (nothing silently no-ops)
 *   2. the old password stops working         (the reset actually took)
 *   3. the new password works                 (through the real login route)
 *   4. sessions issued before it are dead     (the reason a reset is run)
 *
 * It must also NOT touch anything else on the document, and must never print
 * the password or the hash.
 */

const SERVER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Run the script the way an operator would.
 *
 * The child inherits this process's environment, which is what points it at
 * the in-memory replica set the suite is already using — the same database the
 * API under test is talking to.
 */
function runReset({ email, password }) {
  return new Promise((resolvePromise) => {
    const child = spawn(
      process.execPath,
      ['scripts/reset-user-password.js', '--email', email, '--password', password],
      { cwd: SERVER_DIR, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    child.on('close', (code) => resolvePromise({ code, stdout, stderr }));
  });
}

const login = (email, password) => api().post('/api/v1/auth/login').send({ email, password });

describe('resetting a forgotten password', () => {
  it('changes the stored hash, and only the password', async () => {
    const account = await registerAndLogin();

    const before = await User.findById(account.user.id).select('+password');
    const rolesBefore = [...before.roles];

    const result = await runReset({ email: account.email, password: 'ReplacedPass1' });
    expect(result.code, result.stderr).toBe(0);

    const after = await User.findById(account.user.id).select('+password');

    expect(after.password).not.toBe(before.password);
    // Still a bcrypt hash, not the plain text the operator typed.
    expect(after.password).toMatch(/^\$2[aby]\$\d{2}\$/);
    expect(after.password).not.toContain('ReplacedPass1');

    // Nothing else moved.
    expect(after.roles).toEqual(rolesBefore);
    expect(after.status).toBe(before.status);
    expect(after.email).toBe(before.email);
  });

  it('stops the old password working and starts the new one', async () => {
    const account = await registerAndLogin();

    expect((await login(account.email, account.password)).status).toBe(200);

    await runReset({ email: account.email, password: 'ReplacedPass1' });

    const withOld = await login(account.email, account.password);
    expect(withOld.status).toBe(401);
    expect(withOld.body.code).toBe('INVALID_CREDENTIALS');

    const withNew = await login(account.email, 'ReplacedPass1');
    expect(withNew.status).toBe(200);
    expect(withNew.body.data.accessToken).toBeTruthy();
  });

  /**
   * THE REASON A RESET IS RUN.
   *
   * Whoever knew the old password is holding a session, and it has to end.
   */
  it('invalidates the access tokens that existed before it', async () => {
    const account = await registerAndLogin();

    // A live session, proved live.
    const before = await api()
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${account.token}`);
    expect(before.status).toBe(200);

    const versionBefore = (await User.findById(account.user.id)).tokenVersion;

    await runReset({ email: account.email, password: 'ReplacedPass1' });

    const after = await api()
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${account.token}`);
    expect(after.status, 'the old access token still works').toBe(401);

    expect((await User.findById(account.user.id)).tokenVersion).toBe(versionBefore + 1);
  });

  /**
   * THE HALF THAT IS EASY TO MISS, AND THE ONE THAT MATTERS MOST.
   *
   * An earlier version of this suite asserted only that the ACCESS token died,
   * and passed against a script that raised `tokenVersion` and nothing else.
   * That is not enough: `refresh()` looks a token up by hash, checks it is
   * active and checks the user is not suspended — it never reads
   * `tokenVersion` (auth.service.js:97-126). So the old refresh cookie would
   * quietly mint a NEW access token carrying the NEW version, and the session
   * the reset was run to end would continue for up to thirty days.
   *
   * This drives the real HTTP refresh route with the real cookie, which is the
   * only thing that can tell those two states apart.
   */
  it('kills the refresh session, not just the access token', async () => {
    const account = await registerAndLogin();

    const signedIn = await login(account.email, account.password);
    expect(signedIn.status).toBe(200);

    /**
     * THE COOKIE UNDER TEST IS THE ONE THE PRE-CHECK HANDS BACK, NOT THE ONE
     * BEFORE IT.
     *
     * Refreshing ROTATES: the presented token is revoked and a new one issued.
     * A first version of this spec proved the cookie worked and then re-used
     * that same cookie after the reset — which returns 401 because the
     * pre-check consumed it, whether or not the reset did anything. It passed
     * against a script that revoked nothing, which is the exact defect it was
     * written to catch.
     *
     * So the live cookie is carried forward, and what is presented after the
     * reset is a token that was valid the instant before it.
     */
    let cookie = signedIn.headers['set-cookie'];
    expect(cookie, 'login issued no refresh cookie').toBeTruthy();

    const preCheck = await api().post('/api/v1/auth/refresh').set('Cookie', cookie);
    expect(preCheck.status, 'the cookie did not work even before the reset').toBe(200);

    cookie = preCheck.headers['set-cookie'];
    expect(cookie, 'refresh returned no rotated cookie').toBeTruthy();

    await runReset({ email: account.email, password: 'ReplacedPass1' });

    const afterReset = await api().post('/api/v1/auth/refresh').set('Cookie', cookie);

    expect(
      afterReset.status,
      'the pre-reset refresh cookie still mints tokens — the old session survived',
    ).toBe(401);

    // And in the database: nothing of this user's is still redeemable.
    const stillActive = await RefreshToken.countDocuments({
      user: account.user.id,
      revokedAt: null,
    });
    expect(stillActive, 'an un-revoked refresh token survived the reset').toBe(0);
  });

  it('refuses an email that does not exist, rather than creating one', async () => {
    const missing = `nobody.${Date.now()}@example.com`;

    const result = await runReset({ email: missing, password: 'ReplacedPass1' });

    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/No user found/i);
    expect(await User.findOne({ email: missing })).toBeNull();
  });

  /**
   * The policy is imported from `auth.validation.js`, so a password this script
   * accepts is exactly one `POST /auth/register` would accept. These cases pin
   * that down: a second, weaker policy in a maintenance script is how a
   * one-character admin password gets set at two in the morning.
   */
  it.each([
    ['too short', 'Ab1'],
    ['no digit', 'abcdefghij'],
    ['no letter', '1234567890'],
  ])('refuses a password that is %s, leaving the old one working', async (_label, weak) => {
    const account = await registerAndLogin();
    const before = await User.findById(account.user.id).select('+password');

    const result = await runReset({ email: account.email, password: weak });

    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/does not meet the policy/i);

    // Unchanged, and the original password still signs in.
    const after = await User.findById(account.user.id).select('+password');
    expect(after.password).toBe(before.password);
    expect((await login(account.email, account.password)).status).toBe(200);
  });

  it('never prints the password or the hash', async () => {
    const account = await registerAndLogin();
    const newPassword = 'VerySecretValue9';

    const { stdout, stderr } = await runReset({ email: account.email, password: newPassword });
    const printed = `${stdout}\n${stderr}`;

    expect(printed).not.toContain(newPassword);
    expect(printed).not.toContain(account.password);
    // Not the hash, and not even a fragment of it — a bcrypt prefix in a log
    // still tells a reader the cost factor and that the field is populated.
    expect(printed).not.toMatch(/\$2[aby]\$/);

    const { password } = await User.findById(account.user.id).select('+password');
    expect(printed).not.toContain(password);
  });

  it('confirms what it did, in terms an operator can act on', async () => {
    const account = await registerAndLogin();

    const { stdout } = await runReset({ email: account.email, password: 'ReplacedPass1' });

    expect(stdout).toContain('Password reset completed for user');
    expect(stdout).toContain(account.email);
    expect(stdout).toMatch(/signed out/i);

    // The machine-readable line, for a maintenance log.
    const line = stdout.split('\n').find((l) => l.trim().startsWith('{'));
    expect(line, 'no structured audit line was printed').toBeTruthy();

    const record = JSON.parse(line);
    expect(record.action).toBe('ADMIN_MAINTENANCE_PASSWORD_RESET');
    expect(record.email).toBe(account.email);
    expect(record.sessionsInvalidated).toBe(true);
    expect(new Date(record.at).toString()).not.toBe('Invalid Date');
  });
});
