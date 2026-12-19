import { test, expect, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  DELIVERY ADDRESSES: PHONE, COUNTRY / STATE, PIN CODE AND REQUIRED FIELDS
 * ==========================================================================
 *
 *   1. Phone: digits only, never more than 10, typed or pasted ("+91 98765
 *      43210" is kept as its 10 digits); 9 digits is refused on save with
 *      "Phone number must be exactly 10 digits", and nothing is sent.
 *   2. Country and state are lists. India lists its 28 states and 8 union
 *      territories, and nothing typed by hand.
 *   3. PIN code: digits only, never more than 6.
 *   4. Save with everything empty: each required field is marked and named,
 *      nothing is sent, and a message goes as soon as its field is right.
 *   5. Label, address line 2 and landmark may stay empty.
 *
 * The server's own refusals (the same rules) are covered by
 * server/tests/integration/address.api.test.js.
 */

const API = `${API_URL}/api/v1`;

async function openNewAddress(page, request) {
  const email = `e2e.rules.${Date.now()}${Math.floor(Math.random() * 1000)}@example.com`;
  const registered = await request.post(`${API}/auth/register`, {
    data: { firstName: 'Rule', lastName: 'Tester', email, password: PASSWORD },
  });
  expect(registered.status()).toBe(201);

  await page.goto('/login');
  await expect(page.getByLabel(/email/i)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel(/email/i).fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });

  await page.goto('/account/addresses');
  await expect(page.getByRole('heading', { level: 1, name: /delivery addresses/i })).toBeVisible();
  await page.getByRole('button', { name: /^add address$/i }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Records every POST of an address while it runs. */
function countPosts(page) {
  const posts = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/v1/customer/addresses' && r.method() === 'POST') posts.push(r);
  });
  return posts;
}

const INDIA = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana',
  'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur',
  'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana',
  'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
  'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi',
  'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry',
];

test('the phone keeps 10 digits at most, and fewer is refused on save', async ({ page, request }) => {
  const dialog = await openNewAddress(page, request);
  const phone = dialog.getByLabel(/phone number/i);

  await phone.fill('98765abc!@');
  await expect(phone).toHaveValue('98765');
  await phone.fill('98765432101234');
  await expect(phone).toHaveValue('9876543210');

  // Pasted (inserted in one go, as a paste is), with the country code and spaces.
  await phone.fill('');
  await phone.focus();
  await page.keyboard.insertText('+91 98765 43210');
  await expect(phone).toHaveValue('9876543210');

  const posts = countPosts(page);
  await dialog.getByLabel(/recipient name/i).fill('Rule Tester');
  await phone.fill('987654321');
  await dialog.getByLabel(/address line 1/i).fill('12 Rule Street');
  await dialog.getByLabel(/^city/i).fill('Chennai');
  await dialog.getByLabel(/^state/i).selectOption('Tamil Nadu');
  await dialog.getByLabel(/pin code/i).fill('600001');
  await dialog.getByRole('button', { name: /^save address$/i }).click();

  await expect(dialog.getByText('Phone number must be exactly 10 digits')).toBeVisible();
  await expect(phone).toHaveAttribute('aria-invalid', 'true');
  await expect(phone).toBeFocused();
  expect(posts).toHaveLength(0);

  // Put right: the message goes as soon as the number is.
  await phone.fill('9876543210');
  await expect(dialog.getByText('Phone number must be exactly 10 digits')).toHaveCount(0);
});

test('country and state are lists; India offers its states and union territories', async ({ page, request }) => {
  const dialog = await openNewAddress(page, request);
  const country = dialog.getByLabel(/^country/i);
  const state = dialog.getByLabel(/^state/i);

  await expect(country).toHaveJSProperty('tagName', 'SELECT');
  await expect(country).toHaveValue('India');
  await expect(state).toHaveJSProperty('tagName', 'SELECT');
  const offered = (await state.locator('option').allTextContents()).slice(1);
  expect([...offered].sort()).toEqual([...INDIA].sort());

  const pin = dialog.getByLabel(/pin code/i);
  await pin.fill('60a0-0123');
  await expect(pin).toHaveValue('600012');
});

test('saving empty names every required field and sends nothing; optional ones may stay empty', async ({ page, request }) => {
  const dialog = await openNewAddress(page, request);
  const posts = countPosts(page);

  await dialog.getByRole('button', { name: /^save address$/i }).click();
  for (const message of [
    'Recipient name is required',
    'Phone number is required',
    'Address line 1 is required',
    'City is required',
    'State is required',
    'PIN code is required',
  ]) {
    await expect(dialog.getByText(message)).toBeVisible();
  }
  await expect(dialog.getByLabel(/recipient name/i)).toBeFocused();
  expect(posts).toHaveLength(0);

  // Typing a valid value clears that field's message.
  await dialog.getByLabel(/recipient name/i).fill('Rule Tester');
  await expect(dialog.getByText('Recipient name is required')).toHaveCount(0);

  await dialog.getByLabel(/phone number/i).fill('9876543210');
  await dialog.getByLabel(/address line 1/i).fill('12 Rule Street');
  await dialog.getByLabel(/^city/i).fill('Chennai');
  await dialog.getByLabel(/^state/i).selectOption('Puducherry');
  await dialog.getByLabel(/pin code/i).fill('605001');

  const [sent] = await Promise.all([
    page.waitForRequest((r) => new URL(r.url()).pathname === '/api/v1/customer/addresses' && r.method() === 'POST'),
    dialog.getByRole('button', { name: /^save address$/i }).click(),
  ]);
  expect((await sent.response()).status()).toBe(201);
  expect(sent.postDataJSON()).toMatchObject({
    recipientPhone: '9876543210',
    state: 'Puducherry',
    country: 'India',
    pincode: '605001',
  });
});
