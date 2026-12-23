/**
 * Migration runner.
 *
 *   npm run migrate            apply every pending migration
 *   npm run migrate -- --status  list applied and pending, change nothing
 *   npm run migrate -- --dry     resolve and report, change nothing
 *   npm run migrate -- --allow=<name>  also apply an OWNER-GATED migration
 *
 * Owner-gated migrations (scripts/lib/migrationGates.js) change accounts or
 * business data. They are listed as HELD and never applied unless the run
 * names them with --allow. Everything else behaves as before.
 *
 * Why this exists (risk R7)
 * -------------------------
 * `config/database.js` sets `autoIndex: !env.isProduction`. That is the correct
 * production setting — building indexes implicitly on boot is how a deploy
 * stalls behind a foreground index build — but it means indexes are NEVER
 * created in production unless something creates them. With 44 collections
 * arriving over the coming phases, that would ship a production database where
 * ownership queries table-scan and unique constraints simply do not exist.
 *
 * Run this as a release step, after deploy and before the new instance takes
 * traffic.
 *
 * Migrations are ordered by filename. Each exports:
 *   export const name = '001-initial-indexes';
 *   export async function up({ db, mongoose, logger }) { ... }
 *
 * Migrations must be idempotent: `createIndexes()` and `updateMany` are safe to
 * re-run, and the ledger prevents a second run anyway.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';

import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import logger from '../src/config/logger.js';
import Migration from '../src/models/Migration.js';
import { parseAllowList, partitionPending, unknownAllowed } from './lib/migrationGates.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(here, '../migrations');

async function loadMigrations() {
  let entries;
  try {
    entries = await fs.readdir(MIGRATIONS_DIR);
  } catch {
    return [];
  }

  const files = entries.filter((file) => file.endsWith('.js')).sort();

  const migrations = [];
  for (const file of files) {
    const fullPath = path.join(MIGRATIONS_DIR, file);
    const source = await fs.readFile(fullPath, 'utf8');
    const module = await import(pathToFileURL(fullPath).href);

    if (typeof module.up !== 'function') {
      throw new Error(`Migration ${file} does not export an 'up' function`);
    }

    migrations.push({
      name: module.name ?? path.basename(file, '.js'),
      file,
      up: module.up,
      checksum: crypto.createHash('sha256').update(source).digest('hex').slice(0, 16),
    });
  }

  return migrations;
}

async function run({ dryRun = false, statusOnly = false, allowed = new Set() } = {}) {
  const typos = unknownAllowed(allowed);
  if (typos.length > 0) {
    // Refuse before connecting: a mistyped --allow must never look like approval.
    throw new Error(`--allow names a migration that is not owner-gated: ${typos.join(', ')}`);
  }

  await connectDatabase();

  const migrations = await loadMigrations();
  const applied = await Migration.find().lean();
  const appliedByName = new Map(applied.map((entry) => [entry.name, entry]));

  const pendingAll = migrations.filter((migration) => !appliedByName.has(migration.name));
  const { runnable: pending, held } = partitionPending(pendingAll, allowed);
  const heldNames = new Set(held.map((migration) => migration.name));

  console.log(`\nMigrations directory : ${MIGRATIONS_DIR}`);
  console.log(`Found                : ${migrations.length}`);
  console.log(`Already applied      : ${applied.length}`);
  console.log(`Pending              : ${pendingAll.length}`);
  console.log(`Held (owner-gated)   : ${held.length}\n`);

  for (const migration of migrations) {
    const record = appliedByName.get(migration.name);
    if (!record) {
      console.log(`  ${heldNames.has(migration.name) ? 'HELD   ' : 'PENDING'}  ${migration.name}`);
      continue;
    }
    const drifted = record.checksum && record.checksum !== migration.checksum;
    console.log(
      `  APPLIED  ${migration.name}  ${new Date(record.appliedAt).toISOString()}` +
        (drifted ? '  [FILE CHANGED SINCE IT RAN]' : ''),
    );
  }
  console.log('');

  for (const migration of held) {
    console.log(`  HELD ${migration.name}: ${migration.reason}`);
    console.log(
      `       To apply it, the owner must approve and the run must pass --allow=${migration.name}`,
    );
  }
  if (held.length > 0) console.log('');

  if (statusOnly || dryRun) {
    if (dryRun && pending.length > 0) {
      console.log(`Dry run: would apply ${pending.length} migration(s). Nothing was changed.\n`);
    }
    return { applied: 0, pending: pending.length, held: held.length };
  }

  if (pending.length === 0) {
    console.log(
      held.length > 0
        ? `Nothing to apply. ${held.length} owner-gated migration(s) held.\n`
        : 'Database is up to date.\n',
    );
    return { applied: 0, pending: 0, held: held.length };
  }

  const context = { db: mongoose.connection.db, mongoose, logger };
  let count = 0;

  for (const migration of pending) {
    const started = Date.now();
    console.log(`Applying ${migration.name} ...`);

    try {
      await migration.up(context);
      const durationMs = Date.now() - started;

      await Migration.create({
        name: migration.name,
        appliedAt: new Date(),
        durationMs,
        checksum: migration.checksum,
      });

      count += 1;
      console.log(`  done in ${durationMs}ms`);
    } catch (error) {
      console.error(`\nMigration ${migration.name} FAILED: ${error.message}`);
      console.error('Nothing after this point was applied.\n');
      throw error;
    }
  }

  console.log(`\nApplied ${count} migration(s).\n`);
  return { applied: count, pending: 0 };
}

const args = process.argv.slice(2);

run({
  dryRun: args.includes('--dry'),
  statusOnly: args.includes('--status'),
  allowed: parseAllowList(args),
})
  .then(async () => {
    await disconnectDatabase();
    process.exit(0);
  })
  .catch(async (error) => {
    logger.error('Migration run failed', { message: error.message });
    await disconnectDatabase().catch(() => {});
    process.exit(1);
  });
