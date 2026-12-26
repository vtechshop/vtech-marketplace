/**
 * SaaS S4b — DRY RUN for migration 037 (product handles).
 *
 * READ-ONLY: it reads products and existing handles and prints the handle
 * each product WOULD get. Nothing is written.
 *
 *   node scripts/product-handles-dry-run.js            readable report
 *   node scripts/product-handles-dry-run.js --json     the full plan as JSON
 *
 * Prints product names and ids only: no prices, no seller account details.
 */

import { pathToFileURL } from 'node:url';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { planProductHandles } from '../src/services/productHandleMigration.service.js';

const SAMPLE = 50;

export function formatReport(plan) {
  const s = plan.summary;
  const lines = [
    'MIGRATION 037 — DRY RUN (nothing was changed)',
    `Generated: ${new Date(plan.generatedAt).toISOString()}`,
    '',
    `Products:                         ${s.products}`,
    `Already have a handle:            ${s.alreadyHandled}`,
    `Handles to create:                ${s.toCreate}  (across ${s.sellers} seller(s))`,
    `  with a number added (-2, -3…):  ${s.numbered}`,
    `  not valid (must be 0):          ${s.invalid}`,
    '',
    'Writes only the producthandles collection. No product is changed.',
  ];

  const numbered = plan.assignments.filter((entry) => entry.numbered);
  if (numbered.length) {
    lines.push(
      '',
      `Numbered handles (same name twice for one seller) — first ${Math.min(SAMPLE, numbered.length)}:`,
    );
    for (const entry of numbered.slice(0, SAMPLE)) {
      lines.push(`  ${entry.handle.padEnd(40)}  ${entry.name}  [${entry.productId}]`);
    }
  }

  lines.push('', `Sample — first ${Math.min(SAMPLE, plan.assignments.length)}:`);
  for (const entry of plan.assignments.slice(0, SAMPLE)) {
    lines.push(`  ${entry.handle.padEnd(40)}  ${entry.name}  [${entry.productId}]`);
  }
  return lines.join('\n');
}

async function main() {
  const json = process.argv.slice(2).includes('--json');
  await connectDatabase();
  try {
    const plan = await planProductHandles();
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
