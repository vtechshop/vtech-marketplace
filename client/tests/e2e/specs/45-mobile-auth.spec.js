import { test, expect, settled, ACCOUNTS, PASSWORD } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  SIGNING IN AND OUT, BY TOUCH
 * ==========================================================================
 *
 * 15-auth holds what the sign-in form must do; this holds that a person on a
 * phone can do it with a finger, and that signing out from the phone's header
 * really closes the account again. Nothing else in the suite signs out on a
 * phone and then checks the door is shut.
 *
 * NOTHING IS BYPASSED. The session is made by typing into the real form and
 * tapping its button, and ended by tapping the header's own Sign out. No token
 * or cookie is set by the test.
 *
 * PHONE ONLY, AND WHICHEVER PHONE THE RUN IS. Like 44-mobile-storefront, this
 * file sets no device of its own: it is skipped under a project that is not a
 * phone, and under one that is, it first checks that the page really is
 * running as that project's device.
 */

test.skip(({ isMobile }) => !isMobile, 'a phone journey: runs only under a mobile device project');

/** The page really is running as the device this project asks for. */
async function expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch }) {
  expect(hasTouch, 'this project has no touch').toBe(true);
  expect(page.viewportSize()).toEqual(viewport);

  const seen = await page.evaluate(() => ({
    width: window.innerWidth,
    scale: window.devicePixelRatio,
    agent: navigator.userAgent,
    vendor: navigator.vendor,
    touchEvents: 'ontouchstart' in window,
    chrome: typeof window.chrome,
  }));

  // A fractional scale can round a visible window's width by a pixel.
  expect(Math.abs(seen.width - viewport.width), `the page is ${seen.width}px wide`).toBeLessThanOrEqual(1);
  expect(seen.scale).toBeCloseTo(deviceScaleFactor, 3);
  expect(seen.agent).toBe(userAgent);
  expect(seen.agent).toMatch(/Mobile/);
  expect(seen.touchEvents, 'the page has no touch events').toBe(true);
  if (browserName === 'webkit') {
    expect(seen.vendor).toBe('Apple Computer, Inc.');
    expect(seen.chrome, 'a Chromium page is answering as WebKit').toBe('undefined');
  }
  if (browserName === 'chromium') expect(seen.vendor).toBe('Google Inc.');
}

const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** A control the person must press is fully inside the screen's width. */
async function expectInsideTheScreen(page, locator, what) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  expect(box, `${what} has no box`).not.toBeNull();
  const { width } = page.viewportSize();
  expect(box.x, `${what} starts off the left edge`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${what} runs off the right edge`).toBeLessThanOrEqual(width + 1);
}

const AUTH = '/api/v1/auth';
const authCall = (page, path) =>
  page.waitForResponse((r) => new URL(r.url()).pathname === `${AUTH}${path}` && r.request().method() === 'POST');

test.describe('an account on a phone', () => {
  test('signs in by tapping, reaches its own pages, signs out from the header, and is shut out again', async ({
    page,
    browserName,
    viewport,
    deviceScaleFactor,
    userAgent,
    hasTouch,
  }) => {
    // SIGNED OUT: an account page is not open. The visitor is sent to sign in.
    await page.goto('/orders');
    await expect(page).toHaveURL(/\/login/);
    await settled(page);
    await expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch });

    // The form fits a phone: every field and its button is on the screen.
    const email = page.getByLabel(/email/i);
    const password = page.locator('input[name="password"]');
    const submit = page.locator('form').getByRole('button', { name: /^sign in$/i });
    await expect(page.getByRole('heading', { level: 1, name: /^sign in$/i })).toBeVisible();
    await expectInsideTheScreen(page, email, 'the email field');
    await expectInsideTheScreen(page, password, 'the password field');
    await expectInsideTheScreen(page, page.getByRole('button', { name: /show password/i }), 'the show-password control');
    await expectInsideTheScreen(page, submit, 'the Sign in button');
    expect(await sideways(page), 'the sign-in page scrolls sideways').toBeLessThanOrEqual(1);

    // SIGN IN, by touch: tap a field, type, tap the button.
    await email.tap();
    await email.fill(ACCOUNTS.customer);
    await password.tap();
    await password.fill(PASSWORD);
    await expect(password).toHaveAttribute('type', 'password');
    const signedIn = authCall(page, '/login');
    await submit.tap();
    expect((await signedIn).status()).toBe(200);

    // SIGNED IN: taken straight to the page that was asked for before signing in.
    await expect(page).toHaveURL(/\/orders$/);
    await settled(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Your orders' })).toBeVisible();
    // The password is not in the address bar.
    expect(page.url()).not.toContain(PASSWORD);
    expect(await sideways(page), 'the orders page scrolls sideways').toBeLessThanOrEqual(1);

    // The session outlives the page: a reload restores it and stays put.
    const restored = authCall(page, '/refresh');
    await page.reload();
    expect((await restored).status(), 'a signed-in browser could not restore its session').toBe(200);
    await settled(page);
    await expect(page).toHaveURL(/\/orders$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Your orders' })).toBeVisible();

    // SIGN OUT, from the phone's header.
    const signOut = page.locator('header').getByRole('button', { name: /^sign out$/i });
    await expectInsideTheScreen(page, signOut, 'Sign out');
    const signedOut = authCall(page, '/logout');
    await signOut.tap();
    expect((await signedOut).status()).toBe(200);
    await expect(signOut).toHaveCount(0);
    await expect(page.locator('header').getByRole('button', { name: /^sign in$/i })).toBeVisible();

    // SHUT OUT AGAIN: the same page sends the visitor back to sign in, and the
    // server has no session left to restore — the browser asks, and is refused.
    const restore = authCall(page, '/refresh');
    await page.goto('/orders');
    expect((await restore).status(), 'a signed-out browser was given a session back').toBe(401);
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByLabel(/email/i)).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Your orders' })).toHaveCount(0);

    page.expectClean();
  });
});
