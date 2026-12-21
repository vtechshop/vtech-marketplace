import { test, expect, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  CHANGING YOUR OWN PASSWORD
 * ==========================================================================
 *
 * `PATCH /auth/change-password` existed and no screen called it. This covers
 * the screen that now does.
 *
 * NO SEEDED ACCOUNT IS TOUCHED. Every other spec signs in with the seeded
 * accounts and their shared password, so each test here registers an account
 * of its own through the real endpoint and changes only that one.
 */

const API = `${API_URL}/api/v1`;
const CHANGE = '/api/v1/auth/change-password';
const NEW_PASSWORD = 'Changed-Passw0rd-e2e';

async function freshAccount(request) {
  const email = `e2e.password.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@example.test`;
  const response = await request.post(`${API}/auth/register`, {
    data: { firstName: 'Pass', lastName: 'Word', email, password: PASSWORD, role: 'CUSTOMER' },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return email;
}

async function signInAs(page, email, password = PASSWORD) {
  await page.goto('/login');
  await expect(page.getByLabel(/email/i)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel(/email/i).fill(email);
  await page.locator('input[name="password"]').fill(password);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

const loginOverApi = (request, email, password) =>
  request.post(`${API}/auth/login`, { data: { email, password } });

/** Every change-password request the page sends. */
function watchChanges(page) {
  const sent = [];
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === CHANGE) sent.push(req.postDataJSON());
  });
  return sent;
}

const field = (page, name) => page.locator(`input[name="${name}"]`);
const submit = (page) => page.getByRole('button', { name: /^change password$/i });

async function openSecurity(page) {
  await page.goto('/account/security');
  await expect(page.getByRole('heading', { level: 1, name: 'Password and security' })).toBeVisible();
}

async function fill(page, { current, next, confirm }) {
  await field(page, 'currentPassword').fill(current);
  await field(page, 'newPassword').fill(next);
  await field(page, 'confirmPassword').fill(confirm);
}

test.describe('the password screen is part of the account', () => {
  test('is reached from the profile, beside the links that were already there', async ({ page, request }) => {
    const email = await freshAccount(request);
    await signInAs(page, email);

    await page.goto('/account/profile');
    const shortcuts = page.getByRole('navigation', { name: 'Account shortcuts' });
    await expect(shortcuts.getByRole('link')).toHaveText([
      // Retail 7-day replacement requests (an account that can read its orders).
      'Replacement requests',
      'Password and security',
      'Delivery addresses',
      // Phase 3: apply for business buying on this account.
      'Business buyer',
      'Saved items',
      'Your cart',
    ]);
    await expect(shortcuts.getByRole('link', { name: 'Replacement requests' })).toHaveAttribute('href', '/account/replacements');
    await expect(shortcuts.getByRole('link', { name: 'Business buyer' })).toHaveAttribute('href', '/account/business-buyer');
    await expect(shortcuts.getByRole('link', { name: 'Delivery addresses' })).toHaveAttribute('href', '/account/addresses');
    await expect(shortcuts.getByRole('link', { name: 'Saved items' })).toHaveAttribute('href', '/wishlist');
    await expect(shortcuts.getByRole('link', { name: 'Your cart' })).toHaveAttribute('href', '/cart');

    await shortcuts.getByRole('link', { name: 'Password and security' }).click();
    await expect(page).toHaveURL(/\/account\/security$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Password and security' })).toBeVisible();
    await expect(page.getByText(email)).toBeVisible();

    // Three fields, all masked, none prefilled.
    for (const name of ['currentPassword', 'newPassword', 'confirmPassword']) {
      await expect(field(page, name)).toHaveAttribute('type', 'password');
      await expect(field(page, name)).toHaveValue('');
    }
    await page.getByRole('link', { name: 'Back to your profile' }).click();
    await expect(page).toHaveURL(/\/account\/profile$/);
    page.expectClean();
  });

  test('a signed-out visitor is sent to sign in', async ({ page }) => {
    await page.goto('/account/security');
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe('a slip is caught before anything is sent', () => {
  test('a confirmation that does not match, a weak password, and a reused one each say so and send nothing', async ({
    page,
    request,
  }) => {
    const email = await freshAccount(request);
    await signInAs(page, email);
    await openSecurity(page);
    const sent = watchChanges(page);

    // Nothing filled in.
    await submit(page).click();
    await expect(page.getByText('Current password is required')).toBeVisible();

    // The two new-password fields disagree.
    await fill(page, { current: PASSWORD, next: NEW_PASSWORD, confirm: `${NEW_PASSWORD}x` });
    await submit(page).click();
    await expect(page.getByText('The passwords do not match')).toBeVisible();

    // The shared password rules (Phase 1), in the same words as the server's.
    for (const [weak, message] of [
      ['Ab1', 'Password must be at least 8 characters'],
      ['12345678', 'Password must contain a lowercase letter'],
      ['abcdefgh', 'Password must contain an uppercase letter'],
      ['Abcdefgh', 'Password must contain a number'],
    ]) {
      await fill(page, { current: PASSWORD, next: weak, confirm: weak });
      await submit(page).click();
      await expect(page.getByText(message)).toBeVisible();
    }

    // The same password again is not a change.
    await fill(page, { current: PASSWORD, next: PASSWORD, confirm: PASSWORD });
    await submit(page).click();
    await expect(page.getByText('New password must be different from the current password')).toBeVisible();

    expect(sent, 'a request was sent for a form the page knew was wrong').toEqual([]);
    await expect(page).toHaveURL(/\/account\/security$/);

    // And the password is unchanged.
    expect((await loginOverApi(request, email, PASSWORD)).status()).toBe(200);
    page.expectClean();
  });
});

test.describe('the server decides', () => {
  test('a wrong current password is refused, shown, and changes nothing', async ({ page, request }) => {
    const email = await freshAccount(request);
    await signInAs(page, email);
    await openSecurity(page);

    await fill(page, { current: 'Not-My-Passw0rd', next: NEW_PASSWORD, confirm: NEW_PASSWORD });
    const refused = page.waitForResponse((r) => new URL(r.url()).pathname === CHANGE);
    await submit(page).click();
    expect((await refused).status()).toBe(401);

    // The server's message, on the field it is about.
    await expect(page.getByRole('alert').filter({ hasText: 'Current password is incorrect' })).toBeVisible();
    await expect(field(page, 'currentPassword')).toHaveAttribute('aria-invalid', 'true');

    // Still on the page, still signed in, and not told it worked.
    await expect(page).toHaveURL(/\/account\/security$/);
    await expect(submit(page)).toBeEnabled();
    await page.goto('/account/profile');
    await expect(page.getByRole('heading', { level: 1, name: 'Your profile' })).toBeVisible();

    // Nothing changed: the old password works and the new one does not.
    expect((await loginOverApi(request, email, PASSWORD)).status()).toBe(200);
    expect((await loginOverApi(request, email, NEW_PASSWORD)).status()).toBe(401);
  });

  test('a valid change signs you out everywhere, and only the new password signs you back in', async ({
    page,
    request,
  }) => {
    const email = await freshAccount(request);
    await signInAs(page, email);
    await openSecurity(page);
    const sent = watchChanges(page);

    await fill(page, { current: PASSWORD, next: NEW_PASSWORD, confirm: NEW_PASSWORD });
    const changed = page.waitForResponse((r) => new URL(r.url()).pathname === CHANGE);
    await submit(page).click();
    expect((await changed).status()).toBe(200);

    // Exactly the endpoint's contract: the confirmation is never sent.
    expect(sent).toEqual([{ currentPassword: PASSWORD, newPassword: NEW_PASSWORD }]);

    // The server ended the session; the page says so and hands over to sign-in.
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByText('Your password has been changed. Please sign in with your new password.')).toBeVisible();

    // No password is in the address bar or in anything the browser keeps.
    expect(page.url()).not.toContain(NEW_PASSWORD);
    expect(page.url()).not.toContain(PASSWORD);
    const kept = await page.evaluate(() =>
      JSON.stringify({ local: { ...window.localStorage }, session: { ...window.sessionStorage }, state: window.history.state }),
    );
    expect(kept).not.toContain(NEW_PASSWORD);
    expect(kept).not.toContain(PASSWORD);

    // Signed out for real: an account page sends the visitor back to sign in.
    await page.goto('/account/profile');
    await expect(page).toHaveURL(/\/login/);

    // The old password is dead and the new one is live — at the API…
    expect((await loginOverApi(request, email, PASSWORD)).status()).toBe(401);
    expect((await loginOverApi(request, email, NEW_PASSWORD)).status()).toBe(200);

    // …and through the sign-in page.
    await signInAs(page, email, NEW_PASSWORD);
    await page.goto('/account/profile');
    await expect(page.getByRole('heading', { level: 1, name: 'Your profile' })).toBeVisible();
  });
});
