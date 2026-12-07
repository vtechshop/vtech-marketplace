import { test, expect, settled, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * The header at every width, for every kind of account.
 *
 * The navbar used to sit inside `max-w-6xl` (1152px) at every width, so on a
 * laptop or desktop it was a narrow strip in the middle of the screen with
 * empty margins either side — and because the brand and the account controls
 * never shrink, the links were squeezed into what was left and scrolled inside
 * the header behind a visible scrollbar (by 144px for the busiest account).
 *
 * What each width must do:
 *   - every width: the PAGE never scrolls sideways, the header is never wider
 *     than the screen, and no width hides a link
 *   - phones (below 640px): the layout already fixed for phones — the links get
 *     a row of their own under the brand
 *   - 640px and up: the links never scroll inside the header and none is cut
 *     off. Brand, links and account controls share ONE row whenever that row
 *     fits; only when it genuinely does not do the links take a row of their own
 *   - desktops (1280px and up): additionally, the header reaches out towards the
 *     edges of the screen, and the links never wrap past one line
 *
 * Whether one row fits depends on the account, not only on the screen: signed
 * out it needs a few hundred pixels, while a B2B buyer who also sells (ten links,
 * two role badges) needs about 1,330. That busiest account is created here
 * through the real endpoints, in this run's own throwaway database.
 */

const VIEWPORTS = [320, 360, 375, 390, 414, 639, 640, 768, 1024, 1280, 1366, 1440, 1600, 1920];
const DESKTOP_MIN = 1280;
const PHONE_MAX = 639;
/** How far in from the screen's edge the desktop header may start before it counts as boxed in. */
const DESKTOP_GUTTER = 48;
/** Rows this close to the limit are left unjudged, so a sub-pixel rounding cannot flip the verdict. */
const ROW_MARGIN = 16;

async function measure(page) {
  // Let layout, and the navbar's own measurement, settle after a viewport change.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  return page.evaluate(() => {
    const header = document.querySelector('header');
    const nav = header.querySelector('nav');
    const list = nav.querySelector('ul');
    const brand = nav.querySelector(':scope > a');
    const controls = nav.lastElementChild;
    const items = [...list.children];
    const links = [...list.querySelectorAll('a')];
    const box = (element) => element.getBoundingClientRect();
    const listBox = box(list);
    const navStyle = getComputedStyle(nav);
    const brandText = document.createRange();
    brandText.selectNodeContents(brand);

    /** Is this element's overflow contained by an ancestor that clips or scrolls within the screen? */
    const contained = (element) => {
      for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
        if (getComputedStyle(node).overflowX !== 'visible' && box(node).right <= window.innerWidth + 1) return true;
      }
      return false;
    };
    const pageOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;

    return {
      width: window.innerWidth,
      pageOverflow,
      headerRight: Math.round(box(header).right),
      navScroll: nav.scrollWidth - nav.clientWidth,
      headerHeight: Math.round(box(header).height),
      navClient: nav.clientWidth,
      brandLeft: Math.round(box(brand).left),
      controlsRight: Math.round(box(controls).right),
      linksScroll: list.scrollWidth - list.clientWidth,
      linksBelowBrand: listBox.top >= box(brand).bottom - 1,
      linkRows: new Set(links.map((link) => Math.round(box(link).top))).size,
      links: links.map((link) => link.textContent.trim()),
      clipped: links
        .filter((link) => {
          const r = box(link);
          return r.left < listBox.left - 1 || r.right > listBox.right + 1 || r.left < -1 || r.right > window.innerWidth + 1;
        })
        .map((link) => link.textContent.trim()),
      // The width brand, links and controls need side by side — each measured
      // at its own content size, which neither layout changes.
      oneRowNeeds: Math.ceil(
        brandText.getBoundingClientRect().width +
          items.reduce((sum, item) => sum + box(item).width, 0) +
          (parseFloat(getComputedStyle(list).columnGap) || 0) * Math.max(items.length - 1, 0) +
          box(controls).width +
          (parseFloat(navStyle.columnGap) || 0) * 2 +
          (parseFloat(navStyle.paddingLeft) || 0) +
          (parseFloat(navStyle.paddingRight) || 0),
      ),
      // Diagnostic only: what actually widens the page, when something does.
      overflowing:
        pageOverflow > 1
          ? [...document.querySelectorAll('body *')]
              .filter((element) => box(element).right > window.innerWidth + 1 && !contained(element))
              .slice(0, 8)
              .map((element) => ({
                tag: element.tagName.toLowerCase(),
                className: String(element.className).slice(0, 100),
                text: element.textContent.trim().slice(0, 40),
                left: Math.round(box(element).left),
                right: Math.round(box(element).right),
              }))
          : [],
    };
  });
}

async function checkHeader(page, label) {
  const results = [];
  for (const width of VIEWPORTS) {
    await page.setViewportSize({ width, height: 900 });
    const m = await measure(page);
    results.push(m);
    console.log(`header ${label} ${JSON.stringify(m)}`);
  }

  const widest = results.at(-1).links;

  for (const m of results) {
    const at = `${label} at ${m.width}px`;

    expect.soft(m.pageOverflow, `${at}: the page scrolls sideways by ${m.pageOverflow}px`).toBeLessThanOrEqual(1);
    expect.soft(m.headerRight, `${at}: the header is wider than the screen`).toBeLessThanOrEqual(m.width);
    expect.soft(m.navScroll, `${at}: the header row is wider than the header`).toBeLessThanOrEqual(1);
    expect.soft(m.links, `${at}: a navigation link is missing at this width`).toEqual(widest);

    if (m.width <= PHONE_MAX) {
      expect.soft(m.linksBelowBrand, `${at}: the links lost their own row on a phone`).toBe(true);
      continue;
    }

    expect.soft(m.linksScroll, `${at}: the links scroll inside the header`).toBeLessThanOrEqual(1);
    expect.soft(m.clipped, `${at}: links are cut off`).toEqual([]);

    if (m.oneRowNeeds + ROW_MARGIN <= m.navClient) {
      expect
        .soft(m.linksBelowBrand, `${at}: one row fits (${m.oneRowNeeds}px of ${m.navClient}px) but the links were given a row of their own`)
        .toBe(false);
      expect.soft(m.headerHeight, `${at}: a one-row header grew taller`).toBeLessThanOrEqual(57);
    } else if (m.oneRowNeeds > m.navClient) {
      expect
        .soft(m.linksBelowBrand, `${at}: one row cannot fit (${m.oneRowNeeds}px of ${m.navClient}px) but the links were squeezed beside the brand`)
        .toBe(true);
    }

    if (m.width >= DESKTOP_MIN) {
      expect.soft(m.linkRows, `${at}: the links wrap onto more than one line on a desktop`).toBe(1);
      expect.soft(m.brandLeft, `${at}: the header is boxed into the middle of the screen`).toBeLessThanOrEqual(DESKTOP_GUTTER);
      expect
        .soft(m.width - m.controlsRight, `${at}: the header is boxed into the middle of the screen`)
        .toBeLessThanOrEqual(DESKTOP_GUTTER);
    }
  }

  return widest;
}

async function openSignedIn(page, path) {
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto(path);
  await settled(page);
  await expect(page.locator('header').getByRole('button', { name: /sign out/i })).toBeVisible();
}

/** A B2B buyer who then registered to sell, through the real endpoints. */
async function createBuyerWhoSells(request) {
  const email = `e2e.buyer.seller.${Date.now()}@example.test`;

  const registered = await request.post(`${API_URL}/api/v1/auth/register`, {
    data: { firstName: 'Buyer', lastName: 'Seller', email, password: PASSWORD, role: 'B2B_BUYER' },
  });
  expect(registered.ok(), await registered.text()).toBe(true);

  const login = await request.post(`${API_URL}/api/v1/auth/login`, { data: { email, password: PASSWORD } });
  expect(login.ok(), await login.text()).toBe(true);
  const { accessToken } = (await login.json()).data;

  const seller = await request.post(`${API_URL}/api/v1/vendor/register`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: { businessName: 'Buyer Seller Traders', sellerType: 'MANUFACTURER' },
  });
  expect(seller.ok(), await seller.text()).toBe(true);

  return email;
}

test.describe('the header uses the width it is given', () => {
  test('signed out', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 900 });
    await page.goto('/');
    await settled(page);
    await expect(page.locator('header').getByRole('button', { name: /sign in/i })).toBeVisible();

    const links = await checkHeader(page, 'signed-out /');
    expect(links).toEqual(['Home', 'Products', 'Categories']);
  });

  for (const [role, paths] of [
    ['customer', ['/dashboard']],
    ['vendor', ['/dashboard', '/vendor']],
    ['b2bBuyer', ['/dashboard']],
    ['affiliate', ['/dashboard']],
    ['admin', ['/dashboard', '/admin/dashboard']],
  ]) {
    test(role, async ({ page, signIn }) => {
      await signIn(role);
      for (const path of paths) {
        await openSignedIn(page, path);
        await checkHeader(page, `${role} ${path}`);
      }
    });
  }

  test('a B2B buyer who also sells', async ({ page, request }) => {
    const email = await createBuyerWhoSells(request);

    await page.goto('/login');
    await expect(page.getByLabel(/email/i)).toBeVisible({ timeout: 30_000 });
    await page.getByLabel(/email/i).fill(email);
    await page.locator('input[name="password"]').fill(PASSWORD);
    await page.locator('form').getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });

    for (const path of ['/dashboard', '/vendor']) {
      await openSignedIn(page, path);
      const links = await checkHeader(page, `b2b-buyer+vendor ${path}`);
      // The shopping row, then every workspace this account holds behind the
      // "Workspaces" disclosure — all of them still offered, none of them lost.
      expect(links).toEqual(expect.arrayContaining(['Orders', 'Saved', 'Account']));
      await page.setViewportSize({ width: 1920, height: 900 });
      const button = page.locator('header').getByRole('button', { name: /^workspaces/i });
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'true');
      const menu = page.getByRole('navigation', { name: 'Workspaces' });
      for (const name of ['Procurement', 'Sell', 'Earnings']) {
        await expect(menu.getByRole('link', { name, exact: true })).toBeVisible();
      }
      await page.keyboard.press('Escape');
    }
  });
});
