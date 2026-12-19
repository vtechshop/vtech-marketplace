import { test, expect, settled, ACCOUNTS, PASSWORD } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  SIGNING IN AND SIGNING UP
 * ==========================================================================
 *
 * The auth pages were redesigned: a brand panel beside the form instead of a
 * small card adrift on a 1920px screen, and a password field that can be
 * revealed by the person typing it.
 *
 * What is asserted here is the behaviour that redesign must not have broken —
 * the fields still submit what they submitted, the roles on offer are still the
 * ones the server accepts, and sign-in still lands where it landed — plus the
 * reveal control itself, which has three ways to go wrong that are invisible
 * until a customer finds them: submitting the form, losing the typed value, or
 * being unreachable from the keyboard.
 */

const password = (page) => page.locator('input[name="password"]');
const typeAttr = (locator) => locator.evaluate((node) => node.type);

/**
 * The redesign, at the widths people actually use — measured, and photographed.
 *
 * The screenshots land in `test-results/auth-visual/` (gitignored) so the layout
 * can be LOOKED AT, which is the one check a visual redesign cannot skip. The
 * assertions cover what a picture cannot prove: that nothing scrolls sideways,
 * that the reveal button is inside the viewport rather than clipped off it, and
 * that on a desktop the panel actually uses the width instead of floating as a
 * small card in a large empty page — the complaint that started this work.
 */
for (const path of ['/login', '/register']) {
  test(`${path} fits and fills every screen size`, async ({ page }) => {
    const name = path.slice(1);

    for (const width of [390, 768, 1366, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      await settled(page);

      const m = await page.evaluate(() => {
        const toggle = document.querySelector('button[aria-label$="password"]');
        const panel = document.querySelector('h1')?.closest('.rounded-2xl');
        const box = (el) => el?.getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          toggleRight: box(toggle)?.right ?? null,
          toggleWidth: box(toggle)?.width ?? 0,
          panelWidth: box(panel)?.width ?? 0,
        };
      });

      expect(m.overflow, `${path} at ${width}px scrolls sideways`).toBeLessThanOrEqual(1);
      expect(m.toggleRight, `${path} at ${width}px has no reveal button`).not.toBeNull();
      expect(m.toggleRight, `${path} at ${width}px clips the reveal button`).toBeLessThanOrEqual(width);
      expect(m.toggleWidth, `${path} at ${width}px renders a reveal button too small to tap`).toBeGreaterThanOrEqual(28);

      if (width >= 1366) {
        // The panel spans a real share of a desktop, not a max-w-md strip.
        expect(m.panelWidth, `${path} at ${width}px is still a small floating card`).toBeGreaterThan(800);
      }

      await page.screenshot({
        path: `test-results/auth-visual/${name}-${width}.png`,
        fullPage: true,
      });
    }

    page.expectClean();
  });
}

test('the sign-in page presents the marketplace, not just a form', async ({ page }) => {
  await page.goto('/login');
  await settled(page);

  await expect(page.getByRole('heading', { level: 1, name: /^sign in$/i })).toBeVisible();
  // The brand half says what the account is for.
  await expect(page.getByText(/retail and wholesale, in one catalogue/i)).toBeVisible();
  await expect(page.getByLabel(/^email/i)).toBeVisible();
  // The FORM's submit — the navbar shows signed-out visitors its own Sign in.
  await expect(page.locator('form').getByRole('button', { name: /^sign in$/i })).toBeVisible();
  await expect(page.getByRole('link', { name: /create one/i })).toBeVisible();

  page.expectClean();
});

test('the password is hidden until it is asked to show, and showing it submits nothing', async ({
  page,
}) => {
  await page.goto('/login');
  await settled(page);

  const field = password(page);
  await field.fill('correct horse battery staple');

  // Hidden by default. This is the state that must survive every change here.
  expect(await typeAttr(field), 'the password was not hidden by default').toBe('password');

  const reveal = page.getByRole('button', { name: /show password/i });
  await expect(reveal).toBeVisible();
  await reveal.click();

  expect(await typeAttr(field), 'the password did not become visible').toBe('text');
  // The value is untouched — a toggle that re-renders the input can silently lose it.
  await expect(field).toHaveValue('correct horse battery staple');
  // And the form did NOT submit: a reveal button with no type would have.
  await expect(page).toHaveURL(/\/login/);

  const hide = page.getByRole('button', { name: /hide password/i });
  await expect(hide, 'the button did not change what it says it will do').toBeVisible();
  await hide.click();
  expect(await typeAttr(field), 'the password did not go back to hidden').toBe('password');
  await expect(field).toHaveValue('correct horse battery staple');

  page.expectClean();
});

test('the reveal control can be reached and used from the keyboard', async ({ page }) => {
  await page.goto('/login');
  await settled(page);

  const field = password(page);
  await field.fill('typed with the keyboard');
  await field.focus();

  // The very next stop after the password field is its own reveal button.
  await page.keyboard.press('Tab');
  const reveal = page.getByRole('button', { name: /show password/i });
  await expect(reveal, 'the reveal button is not in the tab order after the field').toBeFocused();

  await page.keyboard.press('Enter');
  expect(await typeAttr(field), 'Enter on the reveal button did not show the password').toBe('text');
  // Enter on a button inside a form is exactly where an accidental submit happens.
  await expect(page).toHaveURL(/\/login/);

  await page.keyboard.press('Space');
  expect(await typeAttr(field)).toBe('password');
  await expect(field).toHaveValue('typed with the keyboard');

  page.expectClean();
});

test('a wrong password is refused, and the reason is announced', async ({ page }) => {
  await page.goto('/login');
  await settled(page);

  await page.getByLabel(/^email/i).fill(ACCOUNTS.customer);
  await password(page).fill('definitely-not-the-password');
  await page.locator('form').getByRole('button', { name: /^sign in$/i }).click();

  const alert = page.getByRole('alert');
  await expect(alert, 'a refused sign-in said nothing').toBeVisible({ timeout: 15_000 });
  await expect(alert).toContainText(/invalid|incorrect|credential|email or password/i);
  await expect(page, 'a refused sign-in navigated anyway').toHaveURL(/\/login/);

  // The 401 here is the point of the test, not a fault.
  expect(page.consoleErrors, page.consoleErrors.join('\n')).toEqual([]);
});

test('a correct password still signs in and lands on the dashboard', async ({ page }) => {
  await page.goto('/login');
  await settled(page);

  await page.getByLabel(/^email/i).fill(ACCOUNTS.customer);
  await password(page).fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /^sign in$/i }).click();

  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20_000 });
  page.expectClean();
});

test('registration offers exactly the account types the server accepts', async ({ page }) => {
  await page.goto('/register');
  await settled(page);

  await expect(page.getByRole('heading', { level: 1, name: /create your account/i })).toBeVisible();

  const accountType = page.getByLabel(/account type/i);
  const options = await accountType.locator('option').allTextContents();

  /**
   * RETARGETED. Vendor is offered now, and it is NOT a dead end.
   *
   * This used to require exactly the roles `/auth/register` accepts, on the
   * reasoning that an account type the endpoint refuses is "a dead end wearing
   * a dropdown". Choosing Vendor no longer sends VENDOR to that endpoint: it
   * registers a CUSTOMER and then calls `POST /vendor/register`, the one path
   * that creates the SellerProfile and grants the role together. The dropdown
   * therefore leads somewhere, which is what the old rule was protecting.
   *
   * ADMIN is still absent, and that assertion has not moved - it is the one
   * that matters, and the backend schema refuses it regardless.
   *
   * Affiliate is always offered here — this page is the only place to apply —
   * and says plainly when a Super Admin has applications closed.
   */
  expect(options.map((text) => text.trim())).toEqual([
    'Customer',
    'Business buyer',
    'Vendor',
    'Affiliate',
  ]);
  await expect(page.getByRole('option', { name: /admin/i })).toHaveCount(0);

  // Choosing one changes the explanation under the control.
  await accountType.selectOption({ label: 'Business buyer' });
  await expect(accountType).toHaveValue('B2B_BUYER');

  /**
   * Vendor asks for the two fields `registerSellerSchema` requires, which is
   * how the second step can succeed. Their presence is the proof the option
   * goes somewhere rather than refusing at submit.
   */
  await accountType.selectOption({ label: 'Vendor' });
  await expect(accountType).toHaveValue('VENDOR');
  await expect(page.locator('input[name="businessName"]')).toBeVisible();
  await expect(page.locator('select[name="sellerType"]')).toBeVisible();

  /**
   * Affiliate, while applications are closed (the default): a clear message,
   * no application fields, and a submit that cannot be pressed.
   */
  await accountType.selectOption({ label: 'Affiliate' });
  await expect(accountType).toHaveValue('AFFILIATE');
  await expect(page.getByText(/affiliate registration is currently unavailable/i)).toBeVisible();
  await expect(page.locator('input[name="displayName"]')).toHaveCount(0);
  await expect(page.locator('form').getByRole('button', { name: /create account/i })).toBeDisabled();

  page.expectClean();
});

test('the registration password hides itself too, and the form still creates an account', async ({
  page,
}) => {
  await page.goto('/register');
  await settled(page);

  const field = password(page);
  await field.fill(PASSWORD);
  expect(await typeAttr(field)).toBe('password');

  // The first reveal control is the password's own; the second is the
  // confirmation's.
  await page.getByRole('button', { name: /show password/i }).first().click();
  expect(await typeAttr(field)).toBe('text');
  await expect(field).toHaveValue(PASSWORD);
  await expect(page, 'revealing the password submitted the registration form').toHaveURL(
    /\/register/,
  );
  await page.getByRole('button', { name: /hide password/i }).first().click();
  await page.locator('input[name="confirmPassword"]').fill(PASSWORD);

  // A real registration, with an address nothing else uses.
  const email = `polish.${Date.now()}@example.test`;
  await page.getByLabel(/first name/i).fill('Polish');
  await page.getByLabel(/last name/i).fill('Tester');
  await page.getByLabel(/^email/i).fill(email);

  const [created] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/auth/register'),
    // Scoped to the form: the navbar has a Create account button of its own.
    page.locator('form').getByRole('button', { name: /create account/i }).click(),
  ]);

  expect(created.status(), 'registration was refused').toBe(201);
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20_000 });

  page.expectClean();
});
