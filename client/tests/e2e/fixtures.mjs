import { test as base, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { STATE_FILE } from './stack.mjs';

/**
 * Fixtures for the browser suite.
 *
 * AUTHENTICATION IS NOT BYPASSED. Every role signs in by typing into the real
 * login form and waiting for the app to navigate. Seeding a token into storage
 * would be faster and would stop testing the one thing a browser suite is for:
 * that a person can actually get in. If the login page breaks, every spec here
 * should fail, and with this fixture they do.
 *
 * Every page also carries two recorders — console errors and failed network
 * calls — asserted at the end of each test unless a spec opts out. A page that
 * renders correctly while throwing in the console is a page about to break.
 */

const state = JSON.parse(readFileSync(STATE_FILE, 'utf8'));

export const ACCOUNTS = state.accounts;
export const PASSWORD = state.password;
export const API_URL = state.apiUrl;

/**
 * Console noise that is not a defect.
 *
 * Kept deliberately short. Anything added here is a thing the suite has stopped
 * being able to see, so each entry needs a reason.
 */
const IGNORED_CONSOLE = [
  /Download the React DevTools/i,
  /\[vite\] connect/i,
  /React Router Future Flag/i,
  /**
   * The browser's own generic line for any non-2xx subresource. It carries no
   * URL, so it cannot be judged on its own — and it duplicates something the
   * network recorder below already sees WITH the URL and the status. Two
   * recorders, each judging what it can actually identify: the network one is
   * authoritative for API failures, this one for thrown JavaScript.
   */
  /^Failed to load resource: the server responded with a status of \d+/i,
];

/** API calls that are EXPECTED to fail, because the app probes them. */
const EXPECTED_FAILURES = [
  // The app asks whether a session can be restored on every cold load. A
  // signed-out visitor gets 401, and that is the answer, not a fault.
  { url: /\/api\/v1\/auth\/refresh$/, status: 401 },
];

function isIgnorable(text) {
  return IGNORED_CONSOLE.some((pattern) => pattern.test(text));
}

function isExpectedFailure(url, status) {
  return EXPECTED_FAILURES.some((e) => e.url.test(url) && e.status === status);
}

/**
 * WebKit's report of an XMLHttpRequest that a navigation cancelled.
 *
 * When a test moves to the next page while the app's own requests are still in
 * flight, WebKit logs each one as
 *
 *   XMLHttpRequest cannot load http://host/path due to access control checks.
 *
 * and Playwright delivers that line as a page error, split at its first colon:
 * `name` is "XMLHttpRequest cannot load http", `message` is the rest. It is the
 * same event the `requestfailed` recorder below already sets aside as
 * `ERR_ABORTED` (Chromium) or "Load request cancelled" (WebKit).
 *
 * THE WORDING ALONE IS NOT ENOUGH. A genuine CORS failure in WebKit is reported
 * in exactly these words, so this answers true only when the URL in the line is
 * on the APPLICATION'S OWN ORIGIN — a same-origin request is never subject to an
 * access-control check, so there it can only be a cancellation. For any other
 * origin, any other browser and any other message it answers false, and the
 * error is recorded as before.
 */
export function isWebKitSameOriginAbort(error, { browserName, appOrigin }) {
  if (browserName !== 'webkit' || !appOrigin) return false;
  const scheme = /^XMLHttpRequest cannot load (https?)$/.exec(error?.name ?? '');
  const rest = /^\/(\/?[^\s/][^\s]*) due to access control checks\.$/.exec(error?.message ?? '');
  if (!scheme || !rest) return false;
  try {
    return new URL(`${scheme[1]}://${rest[1].replace(/^\//, '')}`).origin === new URL(appOrigin).origin;
  } catch {
    return false;
  }
}

export const test = base.extend({
  /** A page that records console errors and failed API responses. */
  page: async ({ page, browserName, baseURL }, use) => {
    const consoleErrors = [];
    const networkFailures = [];

    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (isIgnorable(text)) return;
      consoleErrors.push(text);
    });

    page.on('pageerror', (error) => {
      // WebKit only, and only for the application's own origin — see the helper.
      if (isWebKitSameOriginAbort(error, { browserName, appOrigin: baseURL })) return;
      consoleErrors.push(`uncaught: ${error.message}`);
    });

    page.on('requestfailed', (request) => {
      const failure = request.failure()?.errorText ?? 'unknown';
      // A navigation the test itself aborted is not a failure. Chromium calls
      // it `net::ERR_ABORTED`; WebKit calls the same thing "Load request cancelled".
      if (/ERR_ABORTED|^Load request cancelled$/.test(failure)) return;
      networkFailures.push(`${request.method()} ${request.url()} — ${failure}`);
    });

    page.on('response', (response) => {
      const url = response.url();
      if (!url.includes('/api/')) return;
      const status = response.status();
      if (status < 400) return;
      if (isExpectedFailure(url, status)) return;
      networkFailures.push(`${response.request().method()} ${url} — HTTP ${status}`);
    });

    page.consoleErrors = consoleErrors;
    page.networkFailures = networkFailures;

    /** Assert the page stayed clean. Call at the end of a spec. */
    page.expectClean = () => {
      expect(consoleErrors, `console errors:\n${consoleErrors.join('\n')}`).toEqual([]);
      expect(networkFailures, `failed API calls:\n${networkFailures.join('\n')}`).toEqual([]);
    };

    await use(page);
  },

  /** Signs in through the real form. Returns a helper bound to that session. */
  signIn: async ({ page }, use) => {
    await use(async (role) => {
      const email = ACCOUNTS[role];
      if (!email) throw new Error(`no seeded account for role "${role}"`);

      /**
       * Start signed out, every time.
       *
       * `GuestRoute` correctly redirects an authenticated visitor away from
       * /login, so signing in as a second role without clearing the first
       * session lands on /dashboard and the form is never there. Clearing makes
       * this helper idempotent whatever ran before it.
       *
       * Clear from a STATIC file on the same origin, not from the app. Loading
       * the app starts a background session refresh; if its reply lands after
       * clearCookies() it sets a fresh refresh cookie, /login restores the old
       * session and redirects away, and the form never appears (seen in CI on
       * PR #32, spec 80, twice). Navigating to an image runs no app code, so no
       * request can be in flight, and it is still this origin, so localStorage
       * can be cleared.
       */
      await page.goto('/favicon.png');
      await page.context().clearCookies();
      await page.evaluate(() => {
        try {
          localStorage.clear();
          sessionStorage.clear();
        } catch {
          /* a context that blocks storage is still a valid signed-out state */
        }
      });

      await page.goto('/login');

      // The shell renders a loading state while it asks whether a session can
      // be restored. Wait for the form itself rather than assuming it is there
      // — and give it a real timeout, so a genuinely stuck login page fails
      // with "the form never appeared" instead of a bare locator timeout.
      const emailField = page.getByLabel(/email/i);
      await expect(emailField, 'the login form never rendered').toBeVisible({ timeout: 30_000 });

      await emailField.fill(email);
      /**
       * The FIELD, by name — not by label.
       *
       * The password field now carries a reveal button whose accessible name is
       * "Show password", so `getByLabel(/password/i)` matches two controls and
       * Playwright refuses the ambiguity. Naming the input is also closer to
       * what this line means: type the password into the password field.
       */
      await page.locator('input[name="password"]').fill(PASSWORD);

      // The navbar carries a "Sign in" button too, so scope to the form's own
      // submit rather than matching by name across the whole document.
      await page.locator('form').getByRole('button', { name: /sign in/i }).click();

      // The app navigates away from /login once the session is real.
      await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
      return { email };
    });
  },
});

export { expect };

/**
 * Assert a route rendered something a person could use.
 *
 * Three failure modes this project can actually produce, in order of how
 * quietly they fail:
 *   1. the lazy chunk never loaded — React Router shows its error boundary
 *   2. the route rendered an empty shell
 *   3. the page dumped a raw API error envelope at the reader
 */
export async function expectRendered(page, { allowEmpty = false } = {}) {
  const body = page.locator('body');
  await expect(body).toBeVisible();

  const text = (await body.innerText()).trim();

  expect(text, 'the page rendered the router error boundary').not.toMatch(
    /Unexpected Application Error|Failed to fetch dynamically imported module/i,
  );
  expect(text, 'the page dumped a raw API envelope at the reader').not.toMatch(
    /"success"\s*:\s*false|\bINTERNAL_ERROR\b|\bVALIDATION_ERROR\b/,
  );
  if (!allowEmpty) {
    expect(text.length, 'the page rendered nothing').toBeGreaterThan(40);
  }
  return text;
}

/** Wait for the app to settle: no spinner, network quiet. */
export async function settled(page) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page
    .locator('[role="status"], .animate-spin')
    .first()
    .waitFor({ state: 'hidden', timeout: 10_000 })
    .catch(() => {});
}

/**
 * A retail product to buy, chosen by what it IS rather than where it is listed.
 *
 * Specs that add to the cart used to open whichever card came first in
 * `/products`. That order shifts as the run goes on, and the first card was at
 * times the seed's deliberately scarce two-unit listing, already bought out by
 * an earlier spec — so a later spec found "Add to cart" disabled. The answer
 * depended on which specs ran before it.
 *
 * This picks the seeded vendor's published, retail, stock-tracked product with
 * the lowest SKU, and makes sure at least `quantity` units are available,
 * topping the shelf up through the seller's own inventory API if an earlier
 * spec has sold it down. Only ever upwards, and only when short: a spec never
 * takes stock away from the ones after it.
 *
 * Returns `{ id, name }`; open it with `productCard(page, product)`.
 */
export async function stockedRetailProduct(request, { quantity = 5 } = {}) {
  const api = `${API_URL}/api/v1`;
  const login = await request.post(`${api}/auth/login`, {
    data: { email: ACCOUNTS.vendor, password: PASSWORD },
  });
  expect(login.status(), 'the seeded vendor could not sign in over the API').toBe(200);
  const auth = { headers: { Authorization: `Bearer ${(await login.json()).data.accessToken}` } };

  const rows = (await (await request.get(`${api}/vendor/inventory?limit=100`, auth)).json()).data;
  const candidates = rows
    .filter(
      (row) =>
        row.product?.status === 'PUBLISHED' &&
        row.product.channels.includes('B2C') &&
        row.mode === 'SHARED' &&
        row.trackInventory,
    )
    .sort((a, b) => a.product.sku.localeCompare(b.product.sku));
  expect(candidates.length, 'the seeded vendor has no published, stock-tracked retail product').toBeGreaterThan(0);
  const [row] = candidates;

  const { onHand, reserved } = row.buckets.ALL;
  if (onHand - reserved < quantity) {
    const topUp = await request.post(`${api}/vendor/inventory/${row.product.id}/adjust`, {
      ...auth,
      data: { setTo: reserved + quantity, reason: 'E2E: stock for a purchase flow' },
    });
    expect(topUp.status(), 'the seller API refused the stock top-up').toBe(200);
  }

  return { id: row.product.id, name: row.product.name };
}

/** That product's card in a listing — the link a shopper taps. */
export function productCard(page, product) {
  return page.locator(`#main-content a[href="/products/${product.id}"]`).filter({ hasText: /\S/ }).first();
}
