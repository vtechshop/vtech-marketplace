/**
 * Business buyer document retention (Phase 3, owner's decision 5).
 *
 * Does NOTHING while Admin → Settings has no retention period (the default:
 * the period awaits legal/CA confirmation). With a period set it REPORTS ONLY
 * unless --confirm is given:
 *
 *   node scripts/buyer-document-retention.js            # report
 *   node scripts/buyer-document-retention.js --confirm  # delete stored files
 *
 * Deletes the stored FILES of rejected and revoked applications, and of
 * documents the applicant removed, once older than the period. Records stay
 * (type, dates, decision, masked PAN/GSTIN) as the audit trail.
 */

import { pathToFileURL } from 'node:url';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { purgeExpiredDocuments } from '../src/services/businessBuyerMaintenance.service.js';

async function main() {
  const confirm = process.argv.slice(2).includes('--confirm');
  await connectDatabase();
  try {
    console.log(JSON.stringify(await purgeExpiredDocuments({ confirm })));
  } finally {
    await disconnectDatabase();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error('Buyer document retention failed:', error.message);
    process.exit(1);
  });
}
