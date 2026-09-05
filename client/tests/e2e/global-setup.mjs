/**
 * Bring the stack up once for the whole run.
 *
 * Boots an in-memory replica set, starts the real API against it, then seeds it
 * by RUNNING THE EXISTING `npm run seed:demo` — not by writing a second seeder.
 * That script already creates every role, takes two sellers through the real
 * approval flow, publishes products and registers affiliates, and it does it
 * through the API with its guards in place. A browser suite with its own
 * private fixture builder would drift from it within a week.
 *
 * Vite is started by Playwright's own `webServer`, pointed at this API.
 */

import { spawn } from 'node:child_process';
import { startDatabase, startApi, writeState, apiEnvironment, SERVER_DIR, API_URL, WEB_URL, ensureArtifactDir } from './stack.mjs';

/** Run the project's own seeder against the ephemeral stack. */
function seed(mongoUri) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('node', ['scripts/seed-demo.js'], {
      cwd: SERVER_DIR,
      env: {
        ...process.env,
        ...apiEnvironment(mongoUri),
        // seed-demo drives the API over HTTP; point it at the ephemeral one.
        AUDIT_API_BASE: API_URL,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const output = [];
    child.stdout.on('data', (d) => output.push(String(d)));
    child.stderr.on('data', (d) => output.push(String(d)));
    child.on('close', (code) =>
      code === 0
        ? resolvePromise(output.join(''))
        : rejectPromise(new Error(`seed:demo exited ${code}\n${output.join('')}`)),
    );
  });
}

export default async function globalSetup() {
  ensureArtifactDir();
  const started = Date.now();

  process.stdout.write('  e2e: booting an in-memory replica set…\n');
  const database = await startDatabase();

  process.stdout.write('  e2e: starting the API…\n');
  const api = await startApi(database.uri);

  process.stdout.write('  e2e: seeding through the real endpoints…\n');
  await seed(database.uri);

  writeState({
    apiUrl: API_URL,
    webUrl: WEB_URL,
    mongoUri: database.uri,
    password: 'Str0ngPassword1',
    accounts: {
      admin: 'audit.admin@example.com',
      vendor: 'audit.vendor.a@example.com',
      vendorB: 'audit.vendor.b@example.com',
      customer: 'audit.customer@example.com',
      b2bBuyer: 'audit.b2b@example.com',
      affiliate: 'audit.affiliate@example.com',
    },
    startedAt: new Date().toISOString(),
  });

  process.stdout.write(`  e2e: stack ready in ${((Date.now() - started) / 1000).toFixed(1)}s — API ${API_URL}, web ${WEB_URL}\n`);

  // Playwright calls the returned function after every project finishes.
  globalThis.__E2E_STACK__ = { database, api };
  return async () => {
    api.child.kill();
    await database.stop();
  };
}
