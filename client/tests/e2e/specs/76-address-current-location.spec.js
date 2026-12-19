import { test, expect, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  DELIVERY ADDRESSES: "USE CURRENT LOCATION", OPTIONAL AND NEVER AUTOMATIC
 * ==========================================================================
 *
 *   1. "Add address" works exactly as before and never asks for a location.
 *   2. "Use current location" asks the browser only after it is pressed.
 *   3. Permission denied (or a timeout): a clear message, and the manual form
 *      still saves.
 *   4. Allowed: the address is prefilled from the location.
 *   5. The prefilled address can be edited, and nothing is stored until the
 *      customer's own "Save address" — which sends the edited text and the
 *      coordinates.
 *   6. No address can be worked out (this stack has reverse geocoding switched
 *      off): the coordinates are kept, and the customer types the address.
 *
 * The browser's real geolocation is used where Playwright can grant it. Only
 * the reverse-geocoding answer for the "prefilled" case is stubbed: the stack's
 * API has no geocoding provider (and none should be called from a test); the
 * server's own mapping of a real provider response is covered by
 * server/tests/integration/addressLocation.api.test.js.
 */

const API = `${API_URL}/api/v1`;
const CHENNAI = { latitude: 13.0827, longitude: 80.2707 };

async function freshCustomer(request) {
  const email = `e2e.location.${Date.now()}${Math.floor(Math.random() * 1000)}@example.com`;
  const registered = await request.post(`${API}/auth/register`, {
    data: { firstName: 'Loc', lastName: 'Tester', email, password: PASSWORD },
  });
  expect(registered.status()).toBe(201);
  return email;
}

async function signInAs(page, email) {
  await page.goto('/login');
  const emailField = page.getByLabel(/email/i);
  await expect(emailField).toBeVisible({ timeout: 30_000 });
  await emailField.fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

/** Count every request the page makes for a position, without changing it. */
async function countLocationRequests(page) {
  await page.addInitScript(() => {
    window.__locationRequests = 0;
    const original = Geolocation.prototype.getCurrentPosition;
    Geolocation.prototype.getCurrentPosition = function counted(...args) {
      window.__locationRequests += 1;
      return original.apply(this, args);
    };
  });
}

/** Make the browser answer every position request with this error code (1 denied, 3 timeout). */
async function failLocation(page, code) {
  await page.addInitScript((errorCode) => {
    window.__locationRequests = 0;
    Geolocation.prototype.getCurrentPosition = function failing(_success, error) {
      window.__locationRequests += 1;
      setTimeout(() => error({ code: errorCode, message: 'simulated' }), 50);
    };
  }, code);
}

async function openAddresses(page, request) {
  const email = await freshCustomer(request);
  await signInAs(page, email);
  await page.goto('/account/addresses');
  await expect(page.getByRole('heading', { level: 1, name: /delivery addresses/i })).toBeVisible();
}

async function fillRecipient(dialog) {
  await dialog.getByLabel(/recipient name/i).fill('Loc Tester');
  await dialog.getByLabel(/phone number/i).fill('+91 98400 22222');
}

/** Press "Save address" and return the JSON body it sent. */
async function saveAddress(page, dialog) {
  const [request] = await Promise.all([
    page.waitForRequest(
      (req) => new URL(req.url()).pathname === '/api/v1/customer/addresses' && req.method() === 'POST',
    ),
    dialog.getByRole('button', { name: /^save address$/i }).click(),
  ]);
  const response = await request.response();
  expect(response.status()).toBe(201);
  await expect(dialog).toBeHidden();
  return request.postDataJSON();
}

const locationRequests = (page) => page.evaluate(() => window.__locationRequests);

test('1. "Add address" works as before and never asks for a location', async ({ page, request }) => {
  await countLocationRequests(page);
  await openAddresses(page, request);

  await expect(page.getByRole('button', { name: /^add address$/i })).toBeVisible();
  await expect(page.getByTestId('use-current-location')).toBeVisible();

  await page.getByRole('button', { name: /^add address$/i }).click();
  const dialog = page.getByRole('dialog', { name: /add a delivery address/i });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('location-panel')).toHaveAttribute('data-status', 'idle');

  await fillRecipient(dialog);
  await dialog.getByLabel(/address line 1/i).fill('7 Manual Street');
  await dialog.getByLabel(/^city/i).fill('Bengaluru');
  await dialog.getByLabel(/^state/i).selectOption('Karnataka');
  await dialog.getByLabel(/pin code/i).fill('560001');
  const sent = await saveAddress(page, dialog);

  expect(sent).not.toHaveProperty('location');
  expect(sent.line1).toBe('7 Manual Street');
  expect(await locationRequests(page)).toBe(0);
  await expect(page.getByText('7 Manual Street', { exact: false })).toBeVisible();
  await expect(page.getByText('Default', { exact: true })).toBeVisible();
});

test('2–5. allowed: asked only on the click, prefilled, edited, then saved by the customer', async ({ page, request, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation(CHENNAI);
  await countLocationRequests(page);
  // The API on this stack has no geocoding provider; answer as one would.
  await page.route('**/api/v1/customer/addresses/reverse-geocode**', async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({
      json: {
        success: true,
        message: 'Address found for this location',
        data: {
          resolved: true,
          reason: null,
          address: {
            line1: '12 Anna Salai',
            line2: 'Teynampet',
            city: 'Chennai',
            state: 'Tamil Nadu',
            pincode: '600018',
            country: 'India',
          },
          location: { latitude: Number(url.searchParams.get('lat')), longitude: Number(url.searchParams.get('lng')) },
        },
      },
    });
  });

  let saves = 0;
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/v1/customer/addresses' && req.method() === 'POST') saves += 1;
  });

  await openAddresses(page, request);
  expect(await locationRequests(page), 'asked before the button was pressed').toBe(0);

  await page.getByTestId('use-current-location').click();
  const dialog = page.getByRole('dialog', { name: /add a delivery address/i });
  await expect(dialog.getByTestId('location-panel')).toHaveAttribute('data-status', 'resolved');
  expect(await locationRequests(page)).toBeGreaterThanOrEqual(1);
  await expect(dialog.getByText(/address filled in from your location/i)).toBeVisible();

  // Prefilled…
  await expect(dialog.getByLabel(/address line 1/i)).toHaveValue('12 Anna Salai');
  await expect(dialog.getByLabel(/address line 2/i)).toHaveValue('Teynampet');
  await expect(dialog.getByLabel(/^city/i)).toHaveValue('Chennai');
  await expect(dialog.getByLabel(/^state/i)).toHaveValue('Tamil Nadu');
  await expect(dialog.getByLabel(/pin code/i)).toHaveValue('600018');
  await expect(dialog.getByTestId('location-coordinates')).toContainText('13.08270, 80.27070');

  // …and still the customer's to edit; nothing saved yet.
  await dialog.getByLabel(/address line 1/i).fill('Flat 4B, 12 Anna Salai');
  await dialog.getByLabel(/landmark/i).fill('Opposite the park');
  await fillRecipient(dialog);
  expect(saves, 'an address was saved before "Save address"').toBe(0);

  const sent = await saveAddress(page, dialog);
  expect(sent.line1).toBe('Flat 4B, 12 Anna Salai');
  expect(sent.landmark).toBe('Opposite the park');
  expect(sent.city).toBe('Chennai');
  expect(sent.location).toEqual(CHENNAI);
  await expect(page.getByText('Flat 4B, 12 Anna Salai', { exact: false })).toBeVisible();
});

test('3. permission denied: says so, and the manual form still saves without a location', async ({ page, request }) => {
  await failLocation(page, 1);
  await openAddresses(page, request);

  await page.getByTestId('use-current-location').click();
  const dialog = page.getByRole('dialog', { name: /add a delivery address/i });
  await expect(dialog.getByTestId('location-panel')).toHaveAttribute('data-status', 'error');
  await expect(dialog.getByTestId('location-status')).toContainText(/permission was denied/i);
  await expect(dialog.getByTestId('location-coordinates')).toHaveCount(0);

  await fillRecipient(dialog);
  await dialog.getByLabel(/address line 1/i).fill('9 Typed Road');
  await dialog.getByLabel(/^city/i).fill('Madurai');
  await dialog.getByLabel(/^state/i).selectOption('Tamil Nadu');
  await dialog.getByLabel(/pin code/i).fill('625001');
  const sent = await saveAddress(page, dialog);
  expect(sent).not.toHaveProperty('location');
  await expect(page.getByText('9 Typed Road', { exact: false })).toBeVisible();
});

test('a timeout is reported as one, and can be retried from the form', async ({ page, request }) => {
  await failLocation(page, 3);
  await openAddresses(page, request);

  await page.getByRole('button', { name: /^add address$/i }).click();
  const dialog = page.getByRole('dialog', { name: /add a delivery address/i });
  expect(await locationRequests(page)).toBe(0);

  await dialog.getByTestId('form-use-current-location').click();
  await expect(dialog.getByTestId('location-status')).toContainText(/took too long/i);
  await dialog.getByTestId('form-use-current-location').click();
  await expect(dialog.getByTestId('location-status')).toContainText(/took too long/i);
  expect(await locationRequests(page)).toBe(2);
  await expect(dialog.getByLabel(/address line 1/i)).toBeEditable();
});

test('6. no address found (real API, geocoding off): coordinates kept, address typed by hand', async ({ page, request, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation(CHENNAI);
  await openAddresses(page, request);

  await page.getByTestId('use-current-location').click();
  const dialog = page.getByRole('dialog', { name: /add a delivery address/i });
  await expect(dialog.getByTestId('location-panel')).toHaveAttribute('data-status', 'partial');
  await expect(dialog.getByTestId('location-status')).toContainText(/not the full address/i);
  await expect(dialog.getByTestId('location-coordinates')).toContainText('13.08270, 80.27070');
  await expect(dialog.getByLabel(/address line 1/i)).toHaveValue('');

  await fillRecipient(dialog);
  await dialog.getByLabel(/address line 1/i).fill('3 Harbour Lane');
  await dialog.getByLabel(/^city/i).fill('Chennai');
  await dialog.getByLabel(/^state/i).selectOption('Tamil Nadu');
  await dialog.getByLabel(/pin code/i).fill('600001');
  const sent = await saveAddress(page, dialog);
  expect(sent.location).toEqual(CHENNAI);
  expect(sent.line1).toBe('3 Harbour Lane');
});

test('"Don\'t save my location" drops the coordinates before saving', async ({ page, request, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation(CHENNAI);
  await openAddresses(page, request);

  await page.getByTestId('use-current-location').click();
  const dialog = page.getByRole('dialog', { name: /add a delivery address/i });
  await expect(dialog.getByTestId('location-coordinates')).toBeVisible();
  await dialog.getByRole('button', { name: /don.t save my location/i }).click();
  await expect(dialog.getByTestId('location-coordinates')).toHaveCount(0);

  await fillRecipient(dialog);
  await dialog.getByLabel(/address line 1/i).fill('5 Private Road');
  await dialog.getByLabel(/^city/i).fill('Chennai');
  await dialog.getByLabel(/^state/i).selectOption('Tamil Nadu');
  await dialog.getByLabel(/pin code/i).fill('600002');
  const sent = await saveAddress(page, dialog);
  expect(sent).not.toHaveProperty('location');
});
