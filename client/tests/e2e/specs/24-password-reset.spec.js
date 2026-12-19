import { test, expect, settled, ACCOUNTS } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  PASSWORD RECOVERY, FROM THE BROWSER
 * ==========================================================================
 *
 * The API specs prove the token rules. What only a browser can prove is that
 * the flow is REACHABLE and that the UI does not undo the server's enumeration
 * protection by being more helpful than the API was.
 *
 * That last one is the reason this file exists. The server answers a registered
 * and an unregistered address identically — but a screen that rendered "we sent
 * it to you" for one and "no account found" for the other would hand back the
 * oracle the API just refused to be, and every server-side spec would still
 * pass. So the confirmation text is compared BETWEEN the two cases here, not
 * merely matched against a pattern.
 *
 * Redeeming a real link is not driven from here: the token exists only in an
 * email, the test stack sends through the in-process mock transport, and there
 * is deliberately no HTTP endpoint that reads it back — adding one so a test
 * could fetch a live reset token would be a worse idea than anything it
 * verified. Redemption is covered end to end, through the real emailed URL, in
 * `server/tests/integration/passwordResetFlow.api.test.js`.
 */

const CONFIRMATION = /reset link is on its way/i;

test('the sign-in page offers a way out of a forgotten password', async ({ page }) => {
  await page.goto('/login');
  await settled(page);

  const link = page.getByRole('link', { name: /forgot your password/i });
  await expect(link).toBeVisible();

  await link.click();
  await settled(page);

  await expect(page).toHaveURL(/\/forgot-password$/);
  await expect(page.getByRole('heading', { name: /reset your password/i })).toBeVisible();

  page.expectClean();
});

test('a registered and an unregistered address get the same answer', async ({ page }) => {
  /**
   * The whole point of the spec. Both confirmations are captured as text and
   * compared to each other — a UI that distinguished the two cases would pass
   * any assertion written against one of them alone.
   */
  const confirmationFor = async (email) => {
    await page.goto('/forgot-password');
    await settled(page);

    await page.locator('input[name="email"]').fill(email);
    await page.getByRole('button', { name: /send reset link/i }).click();

    const alert = page.getByText(CONFIRMATION);
    await expect(alert).toBeVisible();
    return (await alert.innerText()).trim();
  };

  const registered = await confirmationFor(ACCOUNTS.customer);
  const unregistered = await confirmationFor('definitely.not.a.user@example.test');

  expect(unregistered).toBe(registered);

  page.expectClean();
});

test('the page never claims an email was sent to a specific person', async ({ page }) => {
  await page.goto('/forgot-password');
  await settled(page);

  await page.locator('input[name="email"]').fill(ACCOUNTS.customer);
  await page.getByRole('button', { name: /send reset link/i }).click();
  await expect(page.getByText(CONFIRMATION)).toBeVisible();

  /**
   * A confirmation that echoed the address back — "sent to alice@…" — reads as
   * reassurance and is the same leak by another route: it only reads true for
   * an address that has an account.
   */
  const body = await page.locator('body').innerText();
  expect(body).not.toContain(ACCOUNTS.customer);

  page.expectClean();
});

test('a reset link with no token explains itself instead of showing a dead form', async ({
  page,
}) => {
  await page.goto('/reset-password');
  await settled(page);

  await expect(page.getByText(/link is missing its token/i)).toBeVisible();

  // No form that could not possibly succeed.
  await expect(page.locator('input[name="newPassword"]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /request a new reset link/i })).toBeVisible();

  page.expectClean();
});

test('a token that is not real is refused, and signs nobody in', async ({ page }) => {
  await page.goto(`/reset-password?token=${'a'.repeat(96)}`);
  await settled(page);

  await page.locator('input[name="newPassword"]').fill('BrandNewPass123');
  await page.locator('input[name="confirmPassword"]').fill('BrandNewPass123');
  await page.getByRole('button', { name: /update password/i }).click();

  await expect(page.getByText(/invalid or has expired/i)).toBeVisible();

  // Still on the reset page, not redirected into a session.
  await expect(page).toHaveURL(/\/reset-password/);

  /**
   * `expectClean()` is not used here, because this spec DELIBERATELY provokes
   * the 400 that its recorder treats as a fault. Opting out of the check
   * entirely would also stop it noticing a second, unintended failure — so the
   * failures are asserted exactly instead: the refusal we asked for, and
   * nothing else. The console must still be silent.
   */
  expect(page.consoleErrors).toEqual([]);
  expect(page.networkFailures).toEqual([
    expect.stringMatching(/POST .*\/auth\/reset-password — HTTP 400$/),
  ]);
});

test('mismatched passwords are caught before anything is sent', async ({ page }) => {
  await page.goto(`/reset-password?token=${'b'.repeat(96)}`);
  await settled(page);

  await page.locator('input[name="newPassword"]').fill('BrandNewPass123');
  await page.locator('input[name="confirmPassword"]').fill('DifferentPass123');
  await page.getByRole('button', { name: /update password/i }).click();

  await expect(page.getByText(/the passwords do not match/i)).toBeVisible();

  /**
   * The typo guard is local, so the server was never asked — and the token, if
   * it had been a real one, was not spent on a mistake the browser could see.
   */
  await expect(page.getByText(/invalid or has expired/i)).toHaveCount(0);

  page.expectClean();
});
