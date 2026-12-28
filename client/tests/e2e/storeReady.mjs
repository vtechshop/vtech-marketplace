import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, ACCOUNTS, API_URL } from './fixtures.mjs';
import { SERVER_DIR, STATE_FILE } from './stack.mjs';

/**
 * SaaS S6a. A store opens only when it is ready: a logo, a contact email and a
 * product on sale. The seeded vendor already sells products; this gives their
 * store the other two, so a spec about something else can open it.
 *
 * The logo goes in through `server/scripts/e2e/store-media.mjs` (this suite's
 * API has no media storage); the email through the real settings API.
 */

const API = `${API_URL}/api/v1`;
const { mongoUri } = JSON.parse(readFileSync(STATE_FILE, 'utf8'));

export const READY_STORE_EMAIL = 'e2e-store@example.com';

/** Run the server's store-media fixture against this run's database. */
export function storeMedia(command) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('node', ['scripts/e2e/store-media.mjs', mongoUri, JSON.stringify(command)], {
      cwd: SERVER_DIR,
      // Named here: the script's model imports load server/.env, whose database
      // name would otherwise win over the script's own 'e2e' default.
      env: { ...process.env, MONGODB_DB_NAME: 'e2e' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const output = [];
    child.stdout.on('data', (d) => output.push(String(d)));
    child.stderr.on('data', (d) => output.push(String(d)));
    child.on('close', (code) => {
      const match = /DONE (.+)/.exec(output.join(''));
      if (code === 0 && match) resolvePromise(JSON.parse(match[1]));
      else rejectPromise(new Error(`store-media exited ${code}\n${output.join('')}`));
    });
  });
}

/**
 * Make the vendor's store ready to open (the `stores` switch must be on).
 * Creates the store if needed; keeps an email the store already has.
 */
export async function readyVendorStore(request, token, { role = 'vendor' } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  const got = await request.get(`${API}/vendor/store`, { headers });
  expect(got.ok(), await got.text()).toBe(true);
  const store = (await got.json()).data.store;
  if (!store.contact?.email) {
    const saved = await request.patch(`${API}/vendor/store`, {
      headers,
      data: { contact: { email: READY_STORE_EMAIL } },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
  }
  await storeMedia({ action: 'logo', email: ACCOUNTS[role] });
  return store;
}
