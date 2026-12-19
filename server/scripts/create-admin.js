/**
 * Creates or promotes the first ADMIN account.
 *
 *   npm run create-admin -- --email you@example.com --password 'Str0ngPass' --name "Jane Doe"
 *
 * ADMIN is deliberately absent from SELF_ASSIGNABLE_ROLES, so it cannot be
 * claimed through the public registration endpoint. This script is the only
 * bootstrap path, and it runs against the database directly rather than the
 * API, so it needs shell access to the environment to be used at all.
 */

import readline from 'node:readline/promises';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import User from '../src/models/User.js';
import { ROLES } from '../src/constants/roles.js';
import { checkNewPassword } from '../src/modules/shared/fieldRules.js';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) continue;
    args[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[i + 1];
  }
  return args;
}

async function prompt(question, { silent = false } = {}) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (silent) rl.output.write = () => {};
  const answer = await rl.question(question);
  rl.close();
  if (silent) process.stdout.write('\n');
  return answer.trim();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  const email = (args.email ?? (await prompt('Admin email: '))).toLowerCase().trim();
  const password = args.password ?? (await prompt('Admin password (8-64 chars, upper, lower, digit): ', { silent: true }));
  const fullName = args.name ?? (await prompt('Full name: '));

  // The same password rule as registration (shared/fieldRules.js).
  const passwordProblem = password ? checkNewPassword(password).error : 'Password is required';
  if (!email || passwordProblem) {
    console.error(email ? passwordProblem : 'An email is required.');
    process.exit(1);
  }

  const [firstName, ...rest] = fullName.split(' ').filter(Boolean);
  const lastName = rest.join(' ') || 'Admin';

  await connectDatabase();

  try {
    const existing = await User.findOne({ email });

    if (existing) {
      if (existing.roles.includes(ROLES.ADMIN)) {
        console.log(`${email} is already an admin.`);
        return;
      }
      existing.roles.push(ROLES.ADMIN);
      // Invalidate tokens issued before the promotion so the new role takes
      // effect on the next request rather than at token expiry.
      existing.tokenVersion += 1;
      await existing.save();
      console.log(`Promoted ${email} to ADMIN.`);
      return;
    }

    const user = await User.create({
      firstName: firstName ?? 'Platform',
      lastName,
      email,
      password,
      roles: [ROLES.ADMIN],
      emailVerifiedAt: new Date(),
    });

    console.log(`Created admin ${user.email} (${user._id.toString()}).`);
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error) => {
  console.error('Failed:', error.message);
  process.exit(1);
});
