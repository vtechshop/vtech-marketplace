import { test, expect, settled } from '../fixtures.mjs';

/**
 * The theme follows the system — `prefers-color-scheme` — and nothing else.
 *
 * There is no toggle and nothing stored: the dark theme is a media query that
 * re-values the design tokens (styles/index.css). So these tests ask the
 * BROWSER what it painted, in each emulated scheme, rather than looking for a
 * class or an attribute that the implementation does not use.
 */

/** Any CSS colour, as the sRGB the browser actually paints — whatever space it was written in. */
const paint = () => {
  window.__rgba = (colour) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    context.fillStyle = colour;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  window.__luminance = ([r, g, b]) => {
    const channel = (value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
};

/** How light the page and its text are, 0 (black) to 1 (white). */
async function measure(page) {
  await page.evaluate(paint);
  return page.evaluate(() => {
    const body = getComputedStyle(document.body);
    return {
      page: window.__luminance(window.__rgba(body.backgroundColor)),
      text: window.__luminance(window.__rgba(body.color)),
    };
  });
}

/** WCAG contrast of an element's text against the first opaque background behind it. */
async function contrast(locator) {
  await locator.page().evaluate(paint);
  return locator.evaluate((element) => {
    const over = (top, bottom) => [0, 1, 2].map((i) => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1);
    const layers = [];
    for (let node = element; node; node = node.parentElement) {
      const colour = window.__rgba(getComputedStyle(node).backgroundColor);
      if (colour[3] > 0) layers.push(colour);
      if (colour[3] >= 0.999) break;
    }
    let background = window.__rgba(getComputedStyle(document.body).backgroundColor);
    for (const layer of layers.reverse()) background = over(layer, background);
    const foreground = over(window.__rgba(getComputedStyle(element).color), background);
    const [lighter, darker] = [window.__luminance(foreground), window.__luminance(background)].sort((a, b) => b - a);
    return (lighter + 0.05) / (darker + 0.05);
  });
}

const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe('the theme follows the system', () => {
  test('a light system gets the light theme', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    await settled(page);

    const { page: background, text } = await measure(page);
    expect(background, 'the page is not light').toBeGreaterThan(0.85);
    expect(text, 'the text is not dark').toBeLessThan(0.1);
    page.expectClean();
  });

  test('a dark system gets the dark theme — on the first paint, with no script', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');
    await settled(page);

    const { page: background, text } = await measure(page);
    expect(background, 'the page is not dark').toBeLessThan(0.06);
    expect(text, 'the text is not light').toBeGreaterThan(0.7);
    // Near-black, not black: the page is a deep neutral, never #000.
    expect(background).toBeGreaterThan(0.001);

    // It is the stylesheet doing this — nothing was written to the document.
    const marks = await page.evaluate(() => ({
      classes: document.documentElement.className + document.body.className,
      attribute: document.documentElement.getAttribute('data-theme'),
      stored: Object.keys(localStorage).filter((key) => /theme|scheme|dark/i.test(key)),
    }));
    expect(marks.classes).not.toMatch(/dark|light/i);
    expect(marks.attribute).toBeNull();
    expect(marks.stored).toEqual([]);
    page.expectClean();
  });

  test('changing the system setting changes the page, with no reload', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    await settled(page);
    // Something that would be lost by a reload.
    await page.evaluate(() => {
      window.__sameDocument = true;
    });
    expect((await measure(page)).page).toBeGreaterThan(0.85);

    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(async () => (await measure(page)).page).toBeLessThan(0.06);
    expect((await measure(page)).text).toBeGreaterThan(0.7);

    await page.emulateMedia({ colorScheme: 'light' });
    await expect.poll(async () => (await measure(page)).page).toBeGreaterThan(0.85);
    expect((await measure(page)).text).toBeLessThan(0.1);

    expect(await page.evaluate(() => window.__sameDocument), 'the page reloaded').toBe(true);
    page.expectClean();
  });

  test('nothing stored or set by hand overrides the system', async ({ page }) => {
    // Whatever a previous build, an extension or a curious user left behind.
    await page.addInitScript(() => {
      for (const key of ['theme', 'color-scheme', 'colorScheme', 'darkMode', 'vite-ui-theme']) {
        localStorage.setItem(key, 'light');
      }
    });

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');
    await settled(page);
    expect((await measure(page)).page, 'a stored "light" beat a dark system').toBeLessThan(0.06);

    // And the reverse: a stored "dark" does not darken a light system.
    await page.evaluate(() => {
      for (const key of ['theme', 'color-scheme', 'colorScheme', 'darkMode', 'vite-ui-theme']) {
        localStorage.setItem(key, 'dark');
      }
      document.documentElement.classList.add('dark');
      document.documentElement.setAttribute('data-theme', 'dark');
    });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.reload();
    await settled(page);
    expect((await measure(page)).page, 'a stored "dark" beat a light system').toBeGreaterThan(0.85);

    // There is no switch to set one with.
    await expect(page.getByRole('button', { name: /theme|dark mode|light mode|appearance/i })).toHaveCount(0);
    await expect(page.getByRole('switch', { name: /theme|dark|light/i })).toHaveCount(0);
  });
});

test.describe('the dark theme is readable', () => {
  test.use({ colorScheme: 'dark' });

  test('the storefront: headings, quiet text, links, the main button and the search field', async ({ page }) => {
    await page.goto('/');
    await settled(page);

    expect(await contrast(page.getByRole('heading', { level: 1 }).first())).toBeGreaterThan(7);
    expect(await contrast(page.locator('header').getByRole('link', { name: 'Products' }).first())).toBeGreaterThan(4.5);
    expect(await contrast(page.locator('header').getByText('Create account', { exact: true }).first())).toBeGreaterThan(4.5);
    expect(await contrast(page.locator('footer p').first())).toBeGreaterThan(4.5);

    const search = page.getByPlaceholder(/search/i).first();
    await search.fill('helmet');
    expect(await contrast(search), 'typed text in the search field').toBeGreaterThan(7);

    // A card sits one step up from the page behind it — not white, not the same.
    await page.evaluate(paint);
    const card = await page.evaluate(() => {
      const element = document.querySelector('a[href^="/products/"]');
      for (let node = element; node; node = node.parentElement) {
        const colour = window.__rgba(getComputedStyle(node).backgroundColor);
        if (colour[3] >= 0.999 && node !== document.body) return window.__luminance(colour);
      }
      return null;
    });
    if (card !== null) expect(card, 'a card kept a light-only background').toBeLessThan(0.2);
    page.expectClean();
  });

  test('a form: labels, inputs, the error tone and the submit button', async ({ page }) => {
    await page.goto('/login');
    await settled(page);
    const form = page.locator('form');

    expect(await contrast(form.locator('label').first())).toBeGreaterThan(7);
    const email = page.getByLabel(/email/i);
    await email.fill('someone@example.test');
    expect(await contrast(email)).toBeGreaterThan(7);
    expect(await contrast(form.getByRole('button', { name: /sign in/i }))).toBeGreaterThan(4.5);
    expect(await contrast(page.getByRole('link', { name: /forgot/i }))).toBeGreaterThan(4.5);

    // The field is drawn: its border can be told from the surface it sits on.
    await page.evaluate(paint);
    const edge = await email.evaluate((element) => {
      const style = getComputedStyle(element);
      const border = window.__luminance(window.__rgba(style.borderTopColor));
      let surface = 0;
      for (let node = element; node; node = node.parentElement) {
        const colour = window.__rgba(getComputedStyle(node).backgroundColor);
        if (colour[3] >= 0.999) {
          surface = window.__luminance(colour);
          break;
        }
      }
      return (Math.max(border, surface) + 0.05) / (Math.min(border, surface) + 0.05);
    });
    expect(edge, 'the input border is invisible').toBeGreaterThan(1.5);

    // A wrong password: the error is said in a red that reads on dark.
    await page.locator('input[name="password"]').fill('not-the-password');
    await form.getByRole('button', { name: /sign in/i }).click();
    const alert = page.getByRole('alert').first();
    await expect(alert).toBeVisible();
    expect(await contrast(alert)).toBeGreaterThan(4.5);
  });

  test('keyboard focus is still drawn', async ({ page }) => {
    await page.goto('/login');
    await settled(page);
    await page.getByLabel(/email/i).focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');

    const outline = await page.getByLabel(/email/i).evaluate((element) => {
      const style = getComputedStyle(element);
      return { style: style.outlineStyle, width: parseFloat(style.outlineWidth), shadow: style.boxShadow };
    });
    expect(outline.style !== 'none' || outline.shadow !== 'none', 'no focus indicator').toBe(true);
  });

  for (const width of [390, 768, 1280]) {
    test(`the seller workspace and its notification panel at ${width}px`, async ({ page, signIn }) => {
      await page.setViewportSize({ width, height: 900 });
      await signIn('vendor');
      await page.goto('/vendor');
      await expect(page.locator('#recent-orders')).toBeVisible();

      expect((await measure(page)).page).toBeLessThan(0.06);
      expect(await sideways(page), 'the page is wider than the screen').toBe(0);

      const hero = page.locator('main header').first();
      expect(await contrast(hero.getByRole('heading', { level: 1 }))).toBeGreaterThan(7);
      // The status pill keeps its own colour, readable on its own background.
      expect(await contrast(hero.getByText('Approved seller', { exact: true }))).toBeGreaterThan(4.5);
      // The hero's primary action is the teal button, with white lettering that reads on it.
      expect(await contrast(hero.getByRole('link', { name: 'Add product' }))).toBeGreaterThan(4.5);
      expect(await contrast(page.locator('#recent-orders'))).toBeGreaterThan(7);

      await page.locator('header').getByRole('button', { name: /^notifications/i }).first().click();
      const panel = page.getByRole('dialog', { name: 'Notifications' });
      await expect(panel).toBeVisible();
      expect(await contrast(panel.getByText('Notifications', { exact: true }))).toBeGreaterThan(7);
      expect(await contrast(panel.getByRole('tab', { selected: true }))).toBeGreaterThan(4.5);
      expect(await contrast(panel.getByRole('link', { name: 'All notifications' }))).toBeGreaterThan(4.5);

      // The panel is a dark surface, lifted off a darker page — not a white sheet.
      await page.evaluate(paint);
      const surface = await panel.evaluate((element) => window.__luminance(window.__rgba(getComputedStyle(element).backgroundColor)));
      expect(surface).toBeLessThan(0.1);
      const box = await panel.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(await sideways(page)).toBe(0);
    });
  }

  test('the admin console and the wholesale desk', async ({ page, signIn }) => {
    await signIn('admin');
    await page.goto('/admin/dashboard');
    await settled(page);
    expect((await measure(page)).page).toBeLessThan(0.06);
    expect(await contrast(page.locator('main').getByRole('heading', { level: 1 }).first())).toBeGreaterThan(7);
    expect(await sideways(page)).toBe(0);

    await signIn('b2bBuyer');
    await page.goto('/b2b');
    await settled(page);
    expect((await measure(page)).page).toBeLessThan(0.06);
    expect(await contrast(page.locator('main').getByRole('heading', { level: 1 }).first())).toBeGreaterThan(7);
    expect(await sideways(page)).toBe(0);
  });
});
