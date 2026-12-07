import { test, expect, ACCOUNTS, PASSWORD, API_URL, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  ADMIN SETTINGS — the AI auto-approval ON/OFF switch
 * ==========================================================================
 *
 * The switch, its state in words ("ON · Enabled" / "OFF · Disabled"), and that
 * the state survives a reload. Against the real API: the test stack allows
 * auto-approval (AI_AUTO_APPROVE_ALLOWED, see stack.mjs) but never runs
 * Gemini, so turning it on here approves nothing.
 *
 * The deployment switch is a server environment variable and cannot change
 * during a run, so the "deployment off" cases rewrite the settings response
 * the page reads. The server's own refusal (409) is covered by the server
 * suite (productAiAutoApprove.api.test.js).
 *
 * Leaves the switch OFF, as it found it.
 */

const API = `${API_URL}/api/v1`;
const SETTINGS = `${API}/admin/settings`;
/** The page reaches the API through the web server, so match the path, not the host. */
const SETTINGS_PATH = '/api/v1/admin/settings';
const isSettings = (url) => new URL(url).pathname === SETTINGS_PATH;

test.describe.configure({ mode: 'serial' });

async function adminToken(request) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS.admin, password: PASSWORD } });
  expect(response.status()).toBe(200);
  return (await response.json()).data.accessToken;
}

async function setOnServer(request, enabled) {
  const token = await adminToken(request);
  const response = await request.patch(SETTINGS, {
    headers: { Authorization: `Bearer ${token}` },
    data: { aiAutoApprove: { enabled } },
  });
  expect(response.status()).toBe(200);
}

const toggle = (page) => page.getByRole('switch', { name: /approve products automatically/i });
const status = (page) => page.getByTestId('ai-auto-approve-status');

/** Click the switch and wait for the existing settings endpoint to save it. */
async function flip(page) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => isSettings(r.url()) && r.request().method() === 'PATCH'),
    toggle(page).click(),
  ]);
  expect(response.status(), 'saving the switch was refused').toBe(200);
  return (await response.json()).data.settings.aiAutoApprove;
}

test.beforeAll(async ({ request }) => setOnServer(request, false));
test.afterAll(async ({ request }) => setOnServer(request, false));

test('the admin turns AI auto-approval ON and OFF; the state is shown in words and persists', async ({ page, signIn }) => {
  await signIn('admin');
  await page.goto('/admin/settings');
  await settled(page);

  // Starts OFF.
  await expect(toggle(page)).toBeVisible();
  await expect(toggle(page)).toBeEnabled();
  await expect(toggle(page)).not.toBeChecked();
  await expect(status(page)).toHaveText('OFF · Disabled');

  // ON.
  const on = await flip(page);
  expect(on).toMatchObject({ enabled: true, allowedByDeployment: true });
  expect(on.enabledAt).toBeTruthy();
  await expect(toggle(page)).toBeChecked();
  await expect(status(page)).toHaveText('ON · Enabled');
  await expect(page.getByText(/^On since /)).toBeVisible();
  await expect(page.getByText('Turned on, but not operating')).toHaveCount(0);

  // Still ON after a reload: the server stored it, with the same start time.
  await page.reload();
  await settled(page);
  await expect(toggle(page)).toBeChecked();
  await expect(status(page)).toHaveText('ON · Enabled');
  await expect(page.getByText(/^On since /)).toBeVisible();

  // OFF.
  const off = await flip(page);
  expect(off).toMatchObject({ enabled: false, enabledAt: null });
  await expect(toggle(page)).not.toBeChecked();
  await expect(status(page)).toHaveText('OFF · Disabled');
  await expect(page.getByText(/^On since /)).toHaveCount(0);

  // Still OFF after a reload.
  await page.reload();
  await settled(page);
  await expect(toggle(page)).not.toBeChecked();
  await expect(status(page)).toHaveText('OFF · Disabled');
});

/** Serve the real settings, with the deployment switch reported off (and `enabled` as given). */
async function deploymentOff(page, enabled) {
  await page.route((url) => isSettings(String(url)), async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    body.data.settings.aiAutoApprove = {
      ...body.data.settings.aiAutoApprove,
      enabled,
      enabledAt: enabled ? new Date(Date.now() - 60_000).toISOString() : null,
      allowedByDeployment: false,
    };
    return route.fulfill({ response, json: body });
  });
}

test('deployment switch OFF, setting on: shown as not operating, and it can still be turned off', async ({ page, signIn }) => {
  await signIn('admin');
  await deploymentOff(page, true);
  await page.goto('/admin/settings');

  await expect(status(page)).toHaveText('ON · Not operating');
  await expect(toggle(page)).toBeChecked();
  await expect(toggle(page), 'an admin must still be able to switch it off').toBeEnabled();
  await expect(page.getByText('Turned on, but not operating')).toBeVisible();
  await expect(page.getByText(/no product is approved automatically even though this setting is on/i)).toBeVisible();
  await expect(page.getByText('ON · Enabled')).toHaveCount(0);
});

test('deployment switch OFF, setting off: shown as disabled, and it cannot be turned on', async ({ page, signIn }) => {
  await signIn('admin');
  await deploymentOff(page, false);
  await page.goto('/admin/settings');

  await expect(status(page)).toHaveText('OFF · Disabled');
  await expect(toggle(page)).not.toBeChecked();
  await expect(toggle(page)).toBeDisabled();
  await expect(page.getByText('Not available in this deployment')).toBeVisible();
  await expect(page.getByText('Turned on, but not operating')).toHaveCount(0);
});
