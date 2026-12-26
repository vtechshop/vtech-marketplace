import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  OWNER_GATED_MIGRATIONS,
  parseAllowList,
  partitionPending,
  unknownAllowed,
} from '../../scripts/lib/migrationGates.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(here, '../../migrations');

const B2B_031 = '031-b2b-buyers-to-verification';
const pending = [
  { name: '030-affiliate-role-follows-status' },
  { name: B2B_031 },
  { name: '032-replacement-request-indexes' },
];

describe('owner-gated migrations', () => {
  it('holds 031 by default and still applies the migrations around it, in order', () => {
    const { runnable, held } = partitionPending(pending, new Set());
    expect(runnable.map((m) => m.name)).toEqual([
      '030-affiliate-role-follows-status',
      '032-replacement-request-indexes',
    ]);
    expect(held.map((m) => m.name)).toEqual([B2B_031]);
    expect(held[0].reason).toMatch(/owner/i);
  });

  it('applies 031 only when the run names it with --allow', () => {
    const allowed = parseAllowList(['--status', `--allow=${B2B_031}`]);
    const { runnable, held } = partitionPending(pending, allowed);
    expect(held).toEqual([]);
    expect(runnable.map((m) => m.name)).toContain(B2B_031);
  });

  it('parses comma lists and repeated flags, ignoring blanks and other flags', () => {
    const allowed = parseAllowList(['--allow=a, b', '--allow=', '--allow=c', '--dry', 'allow=d']);
    expect([...allowed].sort()).toEqual(['a', 'b', 'c']);
  });

  it('reports --allow names that are not gated, so a typo is never mistaken for approval', () => {
    expect(unknownAllowed(new Set([B2B_031]))).toEqual([]);
    expect(unknownAllowed(new Set(['031-b2b-buyer-to-verification']))).toEqual([
      '031-b2b-buyer-to-verification',
    ]);
  });

  it('holds 034 (store indexes) too, until the owner names it', () => {
    const list = [...pending, { name: '034-store-indexes' }];
    expect(partitionPending(list, new Set()).held.map((m) => m.name)).toEqual([
      B2B_031,
      '034-store-indexes',
    ]);
    const allowed = partitionPending(list, parseAllowList(['--allow=034-store-indexes']));
    expect(allowed.runnable.map((m) => m.name)).toContain('034-store-indexes');
    expect(allowed.held.map((m) => m.name)).toEqual([B2B_031]);
  });

  it('every gated name matches a migration file that exists', () => {
    const names = new Set(
      fs
        .readdirSync(MIGRATIONS_DIR)
        .filter((file) => file.endsWith('.js'))
        .map((file) => path.basename(file, '.js')),
    );
    for (const name of Object.keys(OWNER_GATED_MIGRATIONS)) {
      expect(names.has(name), `${name} is gated but has no migration file`).toBe(true);
    }
  });

  it('the gated migration 031 exports the name the gate uses', async () => {
    const mod = await import(pathToFileURL(path.join(MIGRATIONS_DIR, `${B2B_031}.js`)).href);
    expect(mod.name).toBe(B2B_031);
  });
});
