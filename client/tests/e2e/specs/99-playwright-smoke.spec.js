import { test, expect } from '@playwright/test';

/**
 * ==========================================================================
 *  EXTERNAL SMOKE TEST — Playwright itself, not the marketplace
 * ==========================================================================
 *
 * This answers one question: can the installed Playwright browser start and
 * load a page from the internet? It opens https://playwright.dev/ and checks
 * that it is the page it claims to be.
 *
 * IT IS NOT A MARKETPLACE REGRESSION TEST. It says nothing about this
 * application, and it depends on two things this repository does not control:
 * the internet, and the content of somebody else's website. A failure here is
 * an external or network failure, never a defect in the marketplace.
 *
 * SO IT IS OPT-IN. It runs only when asked for by name:
 *
 *     E2E_EXTERNAL_SMOKE=1 npx playwright test 99-playwright-smoke
 *
 * and is skipped everywhere else — including `npm run test:e2e` — so that the
 * marketplace suite never fails because a third-party site was slow, changed
 * its wording, or the machine was offline.
 *
 * It deliberately imports from `@playwright/test`, not from `../fixtures.mjs`:
 * no marketplace sign-in, API, database or clean-page assertion is involved,
 * and none of those is loosened to make room for it. No retries are added
 * either; a network failure should be seen, not retried away.
 */

const EXTERNAL_SITE = 'https://playwright.dev/';

test.describe('EXTERNAL SMOKE: the Playwright browser can open playwright.dev', () => {
  test.skip(
    process.env.E2E_EXTERNAL_SMOKE !== '1',
    'External smoke test: needs the internet and playwright.dev. Set E2E_EXTERNAL_SMOKE=1 to run it.',
  );

  test('opens the Playwright home page and finds its heading and docs navigation', async ({ page }) => {
    // 1–2. Open the site and wait for it to load.
    const response = await page.goto(EXTERNAL_SITE, { waitUntil: 'load' });
    expect(response, 'no response from playwright.dev — an external or network failure').not.toBeNull();
    expect(response.ok(), `playwright.dev answered ${response.status()}`).toBe(true);

    // 3. It is the Playwright site.
    await expect(page).toHaveTitle(/Playwright/);

    // 4. The home page's own headline.
    await expect(page.getByText('Playwright enables reliable web automation').first()).toBeVisible();

    // 5. The navigation leads to the documentation.
    const docs = page.getByRole('navigation').getByRole('link', { name: 'Docs', exact: true }).first();
    await expect(docs).toBeVisible();
    await expect(docs).toHaveAttribute('href', /\/docs\//);
    await expect(page.getByRole('link', { name: 'Get started' }).first()).toBeVisible();
  });
});
