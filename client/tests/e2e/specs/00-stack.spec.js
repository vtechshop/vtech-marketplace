import { test, expect, expectRendered, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * Does the stack this suite depends on actually work?
 *
 * Runs first and deliberately shallow. If the API is not answering, or the Vite
 * proxy is pointed somewhere else, or the seed did not run, every other spec
 * fails for the same reason and none of those failures mean anything. This one
 * says so plainly, once.
 */

test.describe('the ephemeral stack', () => {
  test('the API is up and connected to its own database', async ({ request }) => {
    const response = await request.get(`${API_URL}/health`);
    expect(response.status()).toBe(200);

    const body = await response.json();
    expect(body.data.database.status).toBe('connected');
    expect(body.data.environment).toBe('development');
  });

  test('the browser reaches the API through the Vite proxy', async ({ page }) => {
    const response = await page.request.get('/api/v1/health');
    expect(response.status()).toBe(200);
    expect((await response.json()).data.status).toBe('ok');
  });

  test('the seed produced a catalogue to browse', async ({ page }) => {
    const response = await page.request.get('/api/v1/catalog/products?limit=50');
    expect(response.status()).toBe(200);

    const body = await response.json();
    expect(body.meta.pagination.total, 'seeded published products').toBeGreaterThan(0);
  });

  test('the home page renders', async ({ page }) => {
    await page.goto('/');
    await settled(page);

    await expectRendered(page);
    page.expectClean();
  });

  /**
   * Asserted through the UI, not through `page.request`.
   *
   * The access token lives in memory inside the React app — that is the design,
   * and it is why a reload restores from the httpOnly refresh cookie instead.
   * `page.request` is a separate context that shares cookies but not that
   * token, so calling /users/me from it proves nothing about whether the person
   * is signed in. What proves it is what the person can see.
   */
  for (const role of Object.keys(ACCOUNTS)) {
    /**
     * A fresh context per role, rather than clearing storage between them.
     * Clearing is fiddly and the failure mode is indistinguishable from a real
     * login bug; a new context is unambiguous, and it also proves the sessions
     * are independent of each other.
     */
    test(`${role} can sign in through the real form`, async ({ browser }) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await page.goto('/login');
        const email = page.getByLabel(/email/i);
        await expect(email, 'the login form never rendered').toBeVisible({ timeout: 30_000 });

        await email.fill(ACCOUNTS[role]);
        await page.locator('input[name="password"]').fill(PASSWORD);
        await page.locator('form').getByRole('button', { name: /sign in/i }).click();

        await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });

        // Signed in: the shell no longer offers the way in.
        await expect(
          page.getByRole('navigation').getByRole('button', { name: /sign in/i }),
          `${role} still sees a Sign in button`,
        ).toHaveCount(0);
      } finally {
        await context.close();
      }
    });
  }
});
