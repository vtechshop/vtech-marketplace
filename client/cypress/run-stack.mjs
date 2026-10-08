/**
 * Run Cypress against the isolated end-to-end stack.
 *
 *   npm run test:cypress        headless (`cypress run`)
 *   npm run test:cypress:open   the interactive runner (`cypress open`)
 *
 * WHAT IT BRINGS UP, AND WHERE IT COMES FROM
 * ------------------------------------------
 * The stack is the Playwright suite's own, called rather than copied:
 * `tests/e2e/global-setup.mjs` boots a private in-memory MongoDB replica set,
 * starts the real API against it with the payment, payout, email and push
 * providers on their mocks, and seeds it by running the server's own
 * `seed:demo` through the real endpoints. Its returned function tears all of
 * that down. Nothing in the Playwright suite knows Cypress exists.
 *
 * The one thing Playwright starts by itself is Vite, through its `webServer`
 * option, so this script starts Vite the same way: on the same port, with the
 * same environment, proxying `/api` to the ephemeral API.
 *
 * WHAT IT DOES NOT TOUCH
 * ----------------------
 * The server's own `.env`. The API is spawned with an explicit environment
 * (`apiEnvironment` in `tests/e2e/stack.mjs`) whose `MONGODB_URI` is the
 * in-memory one, so no external database is ever reached.
 *
 * The ports are Playwright's (5199 and 5099, or E2E_WEB_PORT / E2E_API_PORT),
 * so the two suites run one at a time. If either port already answers, this
 * stops before starting anything rather than testing somebody else's server.
 */
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import cypress from 'cypress';
import globalSetup from '../tests/e2e/global-setup.mjs';
import { API_PORT, API_URL, WEB_PORT, WEB_URL } from '../tests/e2e/stack.mjs';

const CLIENT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] === 'open' ? 'open' : 'run';

/** Something is already listening and answering at this URL. */
async function answers(url) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}

/** Vite, exactly as Playwright's `webServer` starts it. */
async function startVite() {
  const child = spawn(
    process.execPath,
    [resolve(CLIENT_DIR, 'node_modules/vite/bin/vite.js'), '--port', String(WEB_PORT), '--strictPort', '--host', '127.0.0.1'],
    {
      cwd: CLIENT_DIR,
      env: {
        ...process.env,
        VITE_DEV_API_PROXY: API_URL,
        VITE_API_URL: '',
        VITE_API_PREFIX: '/api/v1',
        VITE_APP_NAME: 'Marketplace',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  const log = [];
  child.stdout.on('data', (d) => log.push(String(d)));
  child.stderr.on('data', (d) => log.push(String(d)));

  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Vite exited ${child.exitCode}\n${log.join('')}`);
    if (await answers(WEB_URL)) return child;
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error(`Vite did not answer at ${WEB_URL} within 120s\n${log.join('')}`);
}

async function main() {
  for (const [url, port] of [
    [WEB_URL, WEB_PORT],
    [`${API_URL}/health`, API_PORT],
  ]) {
    if (await answers(url)) {
      throw new Error(
        `Port ${port} is already in use (${url} answered). Stop that server, or set E2E_WEB_PORT / E2E_API_PORT, and run again.`,
      );
    }
  }

  // The database, the API and the seed data: Playwright's global setup, as is.
  const teardownStack = await globalSetup();
  let vite = null;

  try {
    process.stdout.write('  cypress: starting Vite…\n');
    vite = await startVite();
    process.stdout.write(`  cypress: web ready at ${WEB_URL}\n`);

    if (mode === 'open') {
      /**
       * The interactive runner, straight into a visible browser's spec list.
       * Nothing runs until a spec is clicked, and only that spec runs.
       *
       * Chrome by default, so the test is watched in a real browser window;
       * CYPRESS_BROWSER picks another (`edge`, `electron`) where Chrome is not
       * installed. The stack stays up until the Cypress window is closed.
       */
      const browser = process.env.CYPRESS_BROWSER || 'chrome';
      process.stdout.write(`  cypress: opening the interactive runner in ${browser} — close it to stop the stack\n`);
      await cypress.open({ project: CLIENT_DIR, e2e: true, browser });
      return 0;
    }

    const result = await cypress.run({ project: CLIENT_DIR, e2e: true });
    if (result.status === 'failed') {
      process.stderr.write(`  cypress: could not run — ${result.message}\n`);
      return 1;
    }
    return result.totalFailed > 0 ? 1 : 0;
  } finally {
    vite?.kill();
    await teardownStack();
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`  cypress: ${error.message}\n`);
    process.exit(1);
  },
);
