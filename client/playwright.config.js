import { defineConfig, devices } from '@playwright/test';

/**
 * Browser end-to-end configuration.
 *
 * WHAT THIS SUITE IS FOR, AND WHAT IT IS NOT FOR
 * ----------------------------------------------
 * The backend already proves the business logic: 1,278 tests, and
 * docs/RELEASE_READINESS.md §3 names the API journey suites as the smoke
 * sequence. Re-asserting "a paid order settles correctly" through a browser
 * would be slower, flakier and no more true.
 *
 * So these tests assert what ONLY a browser can tell you:
 *   - the route renders at all, rather than a blank page or an error boundary
 *   - the lazily-imported chunk actually loads (this project has shipped a
 *     broken dynamic import before)
 *   - the console stays clean
 *   - no API call behind the page fails
 *   - forms submit, and the result appears
 *   - loading and empty states exist rather than a flash of nothing
 *
 * The stack is ephemeral and self-contained — see tests/e2e/stack.mjs. No
 * Docker, no Atlas, no credentials, nothing touching a real database.
 */

const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 5199);
const API_PORT = Number(process.env.E2E_API_PORT ?? 5099);

/** The specs written for a phone: `NN-mobile-*.spec.js`. */
const MOBILE_SPECS = /[\\/]\d+-mobile-[^\\/]+\.spec\.js$/;
/** The one of them that sets its own device, and so belongs to no phone project. */
const SELF_PROFILED_SPECS = /[\\/]43-mobile-navigation\.spec\.js$/;

export default defineConfig({
  testDir: './tests/e2e/specs',
  outputDir: './test-results/artifacts',

  // The stack takes a while to boot and the journeys are multi-step.
  timeout: 90_000,
  expect: { timeout: 15_000 },

  // Serial. The suite shares one seeded database, and a vendor approving a
  // product while another spec reads the storefront is a flake, not a finding.
  fullyParallel: false,
  workers: 1,

  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,

  reporter: [
    ['list'],
    ['html', { outputFolder: 'test-results/html', open: 'never' }],
    ['json', { outputFile: 'test-results/results.json' }],
  ],

  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    // Evidence for a failure, and nothing for a pass — a green run should not
    // leave a gigabyte of video behind.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },

  globalSetup: './tests/e2e/global-setup.mjs',

  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },

    /**
     * Two phones, for the specs written to be taken by touch.
     *
     * Playwright's own device profiles, unaltered: Pixel 5 is Chromium at
     * 393 × 727 and a scale of 2.75; iPhone 13 is WebKit at 390 × 664 and a
     * scale of 3. Both are mobile, with touch and the device's user agent.
     *
     * THEY RUN THE PHONE SPECS AND NOTHING ELSE (`MOBILE_SPECS`). The rest of
     * the suite is the desktop project's, and running all of it three times
     * would triple a serial run to say the same thing. Those phone specs skip
     * themselves under a project that is not a phone, so each one runs once
     * per phone and never on the desktop.
     *
     * 43-mobile-navigation is left to the desktop project: it carries its own
     * Pixel 5 profile, so it is a phone wherever it runs, and it already does.
     */
    {
      name: 'mobile-pixel-chromium',
      testMatch: MOBILE_SPECS,
      testIgnore: SELF_PROFILED_SPECS,
      use: { ...devices['Pixel 5'] },
    },
    // CI installs Chromium only (see the workflow's "Install Chromium" step),
    // and a project whose browser is missing fails every test in it. So the
    // WebKit phone runs wherever WebKit is installed, and not in CI until that
    // step installs it too — at which point this condition should go.
    ...(process.env.CI
      ? []
      : [
          {
            name: 'mobile-iphone-webkit',
            testMatch: MOBILE_SPECS,
            testIgnore: SELF_PROFILED_SPECS,
            use: { ...devices['iPhone 13'] },
          },
        ]),
  ],

  /**
   * Vite, pointed at the ephemeral API.
   *
   * `VITE_DEV_API_PROXY` is read by vite.config.js, so the browser talks to
   * `/api` on its own origin and Vite forwards it — the same path a developer
   * uses, which is the point: testing a different wiring than people run would
   * verify a configuration nobody has.
   */
  webServer: {
    // `--host 127.0.0.1` is not cosmetic. Vite otherwise binds [::1] only, and
    // a readiness probe against 127.0.0.1 is refused while the server is
    // perfectly healthy — the run then fails with a webServer timeout that
    // says nothing about the application. Forcing IPv4 makes the address the
    // config declares the address the server actually holds.
    command: `npm run dev -- --port ${WEB_PORT} --strictPort --host 127.0.0.1`,
    url: `http://127.0.0.1:${WEB_PORT}`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      VITE_DEV_API_PROXY: `http://127.0.0.1:${API_PORT}`,
      VITE_API_URL: '',
      VITE_API_PREFIX: '/api/v1',
      VITE_APP_NAME: 'Marketplace',
    },
  },
});
