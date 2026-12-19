/**
 * The one-time notice to existing business buyers moved to verification by
 * migration 031 (Phase 3, owner's decision 6).
 *
 * REPORTS ONLY by default: how many notices are prepared. Nothing is sent.
 *
 *   node scripts/send-b2b-verification-notice.js                 # report
 *   node scripts/send-b2b-verification-notice.js --send --confirm # send
 *
 * Send ONLY after the owner has reviewed the migration result and approved
 * the wording (template B2B_VERIFICATION_REQUIRED). Each notice is sent once:
 * the application is marked SENT and the notification is keyed per
 * application, so a second run sends nothing new.
 */

import { pathToFileURL } from 'node:url';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { verificationNotices } from '../src/services/businessBuyerMaintenance.service.js';

export function parseArgs(argv = []) {
  return { send: argv.includes('--send') && argv.includes('--confirm') };
}

async function main() {
  const argv = process.argv.slice(2);
  const { send } = parseArgs(argv);
  if (argv.includes('--send') && !send) {
    console.error('Refusing to send: add --confirm as well as --send.');
    process.exit(2);
  }

  await connectDatabase();
  try {
    const result = await verificationNotices({ send });
    console.log(JSON.stringify(result));
  } finally {
    await disconnectDatabase();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error('Verification notice failed:', error.message);
    process.exit(1);
  });
}
