/**
 * DRY RUN of migration 031 (existing business buyers → verification).
 *
 * READ-ONLY. It writes nothing: no roles, no applications, no orders, no
 * notifications. It prints what the migration WOULD do right now:
 *
 *   - every account that would be moved, with its e-mail masked;
 *   - its roles before and after;
 *   - whether an application is created or an open one is marked;
 *   - the unpaid wholesale orders that would stay payable;
 *   - warnings (orders that would NOT stay payable, skipped administrators,
 *     accounts moved by an earlier run that hold the role again).
 *
 *   node scripts/b2b-migration-031-dry-run.js          # readable report
 *   node scripts/b2b-migration-031-dry-run.js --json   # the same, as JSON
 *
 * Run it against production only with the owner's go-ahead, and give the
 * report to the owner BEFORE migration 031 is run.
 */

import { pathToFileURL } from 'node:url';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { planB2bBuyerMigration } from '../src/services/b2bVerificationMigration.service.js';

const rupees = (minor) => `₹${(Number(minor ?? 0) / 100).toFixed(2)}`;

export function formatReport(plan) {
  const lines = [];
  const s = plan.summary;
  lines.push('MIGRATION 031 — DRY RUN (nothing was changed)');
  lines.push(`Generated: ${new Date(plan.generatedAt).toISOString()}`);
  lines.push('');
  lines.push(`Accounts to move to verification:     ${s.accountsToMove}`);
  lines.push(`  new DRAFT applications:             ${s.draftsToCreate}`);
  lines.push(`  open applications marked legacy:    ${s.openApplicationsToMark}`);
  lines.push(
    `Unpaid wholesale orders kept payable: ${s.unpaidOrdersToKeepPayable} (${rupees(s.unpaidOrdersAmount)})`,
  );
  lines.push(`Unpaid wholesale orders NOT recorded: ${s.unpaidOrdersNotRecorded}`);
  lines.push(`Approved buyers left unchanged:       ${s.approvedBuyersKept}`);
  lines.push(`Administrators skipped:               ${s.administratorsSkipped}`);
  lines.push('');
  lines.push('Expected changes per account: role B2B_BUYER removed, CUSTOMER kept/added;');
  lines.push('orders, payments, quotations, RFQs, chats and disputes are NOT changed.');

  for (const account of plan.accounts) {
    lines.push('');
    lines.push(`- ${account.email ?? '(no e-mail)'}  [${account.userId}]`);
    lines.push(`    roles: ${account.rolesBefore.join(', ')}  →  ${account.rolesAfter.join(', ')}`);
    const app = account.application;
    lines.push(
      app.action === 'CREATE_DRAFT'
        ? '    application: new DRAFT (source MIGRATION)'
        : `    application: existing ${app.status} marked legacy${app.alreadyMigrated ? ' (already migrated before)' : ''}`,
    );
    if (account.unpaidOrders.length === 0) {
      lines.push('    unpaid orders kept payable: none');
    } else {
      lines.push('    unpaid orders kept payable:');
      for (const order of account.unpaidOrders) {
        lines.push(
          `      ${order.orderNumber}  ${order.status}  ${rupees(order.grandTotal)}  ${new Date(order.createdAt).toISOString()}`,
        );
      }
    }
    if (account.unpaidOrdersNotRecorded > 0) {
      lines.push(
        `    WARNING: ${account.unpaidOrdersNotRecorded} unpaid order(s) not from a quotation — not kept payable`,
      );
    }
  }

  if (plan.warnings.length) {
    lines.push('');
    lines.push('WARNINGS');
    for (const warning of plan.warnings) lines.push(`  - ${warning}`);
  }
  return lines.join('\n');
}

async function main() {
  const json = process.argv.slice(2).includes('--json');
  await connectDatabase();
  try {
    const plan = await planB2bBuyerMigration();
    console.log(json ? JSON.stringify(plan, null, 2) : formatReport(plan));
  } finally {
    await disconnectDatabase();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error('Dry run failed:', error.message);
    process.exit(1);
  });
}
