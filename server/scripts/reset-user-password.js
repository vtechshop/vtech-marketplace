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
import { registerSchema } from '../src/modules/auth/auth.validation.js';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) continue;
    args[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[i + 1];
  }
  return args;
}

async function prompt(question, { silent = false } = {}) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });
  if (silent) rl.output.write = () => {};
  const answer = await rl.question(question);
  rl.close();
  if (silent) process.stdout.write('\n');
  return answer.trim();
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
     * Every session issued before this moment must stop working.
     *
     * `tokenVersion` is embedded in every access token and re-checked by
     * `authenticate()`, so raising it invalidates outstanding access tokens;
     * the refresh path checks it too. Without this, whoever knew the old
     * password — which is the reason a reset is being run — keeps a working
     * session for as long as their refresh token lives, which is thirty days.
     */
    user.tokenVersion += 1;

    await user.save();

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
        tokenVersion: user.tokenVersion,
        at: new Date().toISOString(),
      }),
    );

    console.log('Password reset completed for user');
    console.log(`  roles unchanged  : ${rolesBefore.join(', ')}`);
    console.log(`  status unchanged : ${statusBefore}`);
    console.log('  every existing session for this account has been signed out.');
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error) => {
  console.error('Failed:', error.message);
  process.exit(1);
});
