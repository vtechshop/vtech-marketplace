/**
 * Resets the password of an EXISTING user.
 *
 *   node scripts/reset-user-password.js --email you@example.com --password 'NewStr0ngPass'
 *   node scripts/reset-user-password.js --email you@example.com          (prompts, hidden)
 *
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS, AND WHY IT IS A SCRIPT
 * ---------------------------------------------------------------------------
 * There is no self-service password reset in the platform yet, and
 * `create-admin` deliberately refuses to touch an account that is already an
 * admin — it promotes, it does not overwrite. So an operator who has forgotten
 * the password to a live admin account has no way back in.
 *
 * A maintenance SCRIPT rather than an endpoint, for the same reason
 * `create-admin` is one: it runs against the database directly and therefore
 * needs shell access to the environment to be used at all. An HTTP route that
 * could set anybody's password would need an authorisation story of its own,
 * and the account most likely to need this is the one nobody can authenticate
 * as.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT DELIBERATELY DOES NOT DO
 * ---------------------------------------------------------------------------
 *   - it does not hash anything itself. Assigning to `user.password` and
 *     saving runs the model's `pre('save')` hook, which is the ONE place
 *     hashing happens (models/User.js). A script with its own `bcrypt.hash`
 *     call is a second implementation that will eventually disagree with the
 *     first about the cost factor.
 *   - it does not define a password policy. It imports the API's own, so a
 *     password this script accepts is exactly a password `POST /auth/register`
 *     would accept. Two policies drift, and the weaker one wins.
 *   - it does not create users. A typo in the email must fail, not quietly
 *     produce a second account with admin rights.
 *   - it does not touch roles, status, or anything else on the document.
 */

import readline from 'node:readline/promises';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import User from '../src/models/User.js';
import RefreshToken from '../src/models/RefreshToken.js';
import { registerSchema } from '../src/modules/auth/auth.validation.js';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) continue;
    args[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[i + 1];
  }
  return args;
}

/**
 * Reads one answer from the operator, optionally without echoing it.
 *
 * Hiding a typed password means silencing the stream readline echoes to, and
 * `rl.output` IS `process.stdout` — so muting it mutes the whole process, not
 * just the prompt. An earlier version assigned the no-op and never put the real
 * `write` back, which left the script working perfectly and reporting nothing:
 * the reset happened, the exit code was 0, and the operator saw a blank screen
 * where the confirmation and the audit line should have been.
 *
 * So the original is captured, and restored in `finally` rather than after the
 * await — a throw, or a Ctrl-C landing between the two, would otherwise leave
 * the process with no stdout for the rest of its life, which is the same defect
 * with a rarer trigger.
 *
 * The question itself is written BEFORE the mute goes on. Hiding the prompt as
 * well as the answer is what makes a password prompt look like a hung program.
 */
async function prompt(question, { silent = false } = {}) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });

  const originalWrite = process.stdout.write;

  try {
    if (!silent) return (await rl.question(question)).trim();

    process.stdout.write(question);
    // `true` because that is what `write` returns; handing back `undefined`
    // would tell any caller checking backpressure that the stream is full.
    process.stdout.write = () => true;
    return (await rl.question('')).trim();
  } finally {
    process.stdout.write = originalWrite;
    rl.close();
    // The newline the hidden Enter keypress could not echo.
    if (silent) process.stdout.write('\n');
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  const email = (args.email ?? (await prompt('Email: '))).toLowerCase().trim();
  const password = args.password ?? (await prompt('New password: ', { silent: true }));

  if (!email) {
    console.error('An --email is required.');
    process.exit(1);
  }

  /**
   * The API's own rule, imported rather than restated.
   *
   * `registerSchema.shape.password` is the exact schema `POST /auth/register`
   * applies: 8-128 characters, at least one letter and at least one digit.
   * Copying those rules here would create a second policy that drifts from the
   * first, and the drift is only ever discovered as a weaker one.
   */
  const policy = registerSchema.shape.password.safeParse(password);

  if (!policy.success) {
    console.error('The new password does not meet the policy:');
    for (const issue of policy.error.issues) console.error(`  - ${issue.message}`);
    process.exit(1);
  }

  await connectDatabase();

  try {
    /**
     * `+password` because the field is `select: false`. It is loaded to prove a
     * hash was replaced, never to read or print — see the summary below.
     */
    const user = await User.findOne({ email }).select('+password');

    if (!user) {
      // Named, because the whole point of the run is that this account exists.
      console.error(`No user found with the email ${email}. Nothing was changed.`);
      process.exit(1);
    }

    const hashBefore = user.password;
    const rolesBefore = [...user.roles];
    const statusBefore = user.status;

    /**
     * Assign the PLAIN password and let the model hash it.
     *
     * `pre('save')` fires on `isModified('password')` and replaces it with a
     * bcrypt hash at the configured cost. The plain value never reaches the
     * database, and it exists in this process only for the moment between the
     * assignment and the save.
     */
    user.password = password;

    /**
     * Outstanding ACCESS tokens.
     *
     * `tokenVersion` is embedded in every access token and re-checked by
     * `authenticate()` (middleware/authenticate.js), so raising it makes every
     * token minted before this moment fail on its next request.
     */
    user.tokenVersion += 1;

    await user.save();

    /**
     * Outstanding REFRESH tokens — and this half is not optional.
     *
     * `refresh()` looks the token up by hash, checks it is active, and checks
     * the user is not suspended. It does NOT check `tokenVersion`
     * (modules/auth/auth.service.js:97-126). So raising the version alone
     * kills the access token and leaves the refresh token able to mint a new
     * one — carrying the NEW version — and the session whoever knew the old
     * password was holding simply continues for up to thirty days.
     *
     * Revoking the rows is what actually ends those sessions. This mirrors the
     * platform's own `changePassword`, which does both for the same reason; a
     * maintenance reset must not be weaker than the self-service path.
     */
    const revoked = await RefreshToken.updateMany(
      { user: user._id, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );

    // A defence against a future change to the hook, not a check on bcrypt.
    if (user.password === hashBefore) {
      console.error('The stored password did not change. Nothing was reset.');
      process.exit(1);
    }

    /**
     * Nothing but identity and time. No password, no hash, no prefix, no
     * length — a maintenance log is read by more people than the person who
     * ran the command, and it is kept for longer.
     */
    console.log(
      JSON.stringify({
        action: 'ADMIN_MAINTENANCE_PASSWORD_RESET',
        email: user.email,
        userId: user._id.toString(),
        sessionsInvalidated: true,
        refreshSessionsRevoked: revoked.modifiedCount,
        tokenVersion: user.tokenVersion,
        at: new Date().toISOString(),
      }),
    );

    console.log('Password reset completed for user');
    console.log(`  roles unchanged  : ${rolesBefore.join(', ')}`);
    console.log(`  status unchanged : ${statusBefore}`);
    console.log(
      `  sessions signed out : ${revoked.modifiedCount} refresh session(s) revoked, all access tokens invalidated.`,
    );
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error) => {
  console.error('Failed:', error.message);
  process.exit(1);
});
