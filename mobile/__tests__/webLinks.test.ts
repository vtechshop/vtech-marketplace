import { pathOfSystemLink, webPathToAppPath } from '../src/lib/webLinks';
import { redirectSystemPath } from '../app/+native-intent';

/**
 * ==========================================================================
 *  WEBSITE LINKS OPENED IN THE APP
 * ==========================================================================
 *
 * The translation that decides where a website link LANDS. It grants
 * nothing — the screen that opens still asks the server — but a wrong answer
 * is a "page not found" where an order should be, so they are pinned down.
 */

const ID = '507f1f77bcf86cd799439011';

describe('a website path becomes this app’s path for the same screen', () => {
  it.each([
    ['/products', '/search'],
    [`/products/${ID}`, `/product/${ID}`],
    [`/orders/${ID}`, `/order/${ID}`],
    [`/orders/${ID}/pay`, `/checkout/payment?orderId=${ID}`],
    ['/wishlist', '/account/saved'],
    ['/terms', '/legal/terms'],
    ['/privacy', '/legal/privacy'],
    ['/return-replacement-policy', '/legal/return-replacement-policy'],
    ['/refund-policy', '/legal/refund-policy'],
    ['/cancellation-policy', '/legal/cancellation-policy'],
    ['/shipping-policy', '/legal/shipping-policy'],
    ['/seller-terms', '/legal/seller-terms'],
    ['/about', '/legal/about'],
    ['/account-deletion', '/legal/account-deletion'],
    ['/dashboard', '/profile'],
    ['/account/notifications', '/notifications'],
    [`/b2b/rfqs/${ID}`, `/b2b/rfq/${ID}`],
    [`/vendor/b2b/orders/${ID}`, `/vendor/order/${ID}`],
    ['/admin/dashboard', '/admin'],
  ])('%s opens %s', (web, app) => {
    expect(webPathToAppPath(web)).toBe(app);
  });

  it('carries the WHOLE address: every catalogue filter the website puts in a link', () => {
    // pages/ProductList.jsx: q, category, brand, sort, minPrice, maxPrice (paise), inStockOnly, page.
    const state = `q=drill&category=${ID}&brand=ProLine&sort=price_asc&minPrice=50000&maxPrice=900000&inStockOnly=true&page=3`;
    expect(webPathToAppPath(`/products?${state}`)).toBe(`/search?${state}`);
  });

  it('keeps a fragment', () => {
    expect(webPathToAppPath('/terms#payments')).toBe('/legal/terms#payments');
    expect(webPathToAppPath(`/products/${ID}?ref=ABCD1234#reviews`)).toBe(
      `/product/${ID}?ref=ABCD1234#reviews`,
    );
    expect(webPathToAppPath(`/orders/${ID}/pay#methods`)).toBe(
      `/checkout/payment?orderId=${ID}#methods`,
    );
  });

  it('opens the screen that a part of a website page is here', () => {
    // NotificationBell.jsx links to the preferences card by fragment.
    expect(webPathToAppPath('/account/notifications#preferences')).toBe('/notifications/preferences');
    expect(webPathToAppPath('/account/notifications?scope=vendor#preferences')).toBe(
      '/notifications/preferences?scope=vendor',
    );
    // ...and the inbox itself keeps its scope.
    expect(webPathToAppPath('/account/notifications?scope=vendor')).toBe('/notifications?scope=vendor');

    // pages/b2b/Procurement.jsx: the workspace tabs, and its older tab names.
    expect(webPathToAppPath('/b2b?tab=rfqs')).toBe('/b2b/rfqs');
    expect(webPathToAppPath('/b2b?tab=rfqs&view=action')).toBe('/b2b/rfqs?view=action');
    expect(webPathToAppPath('/b2b?tab=compare')).toBe('/b2b/compare');
    expect(webPathToAppPath('/b2b?tab=counter')).toBe('/b2b/rfqs?view=negotiating');
    expect(webPathToAppPath('/b2b?tab=accepted')).toBe('/b2b/rfqs?view=accepted');
    expect(webPathToAppPath('/b2b?tab=quotations')).toBe('/b2b/rfqs');
    // No tab, or one the website does not know: the wholesale home, untouched.
    expect(webPathToAppPath('/b2b')).toBe('/b2b');
    expect(webPathToAppPath('/b2b?tab=nonsense')).toBe('/b2b?tab=nonsense');
  });

  it('carries the query string across — a referral code arrives with its screen', () => {
    expect(webPathToAppPath(`/products/${ID}?ref=ABCD1234`)).toBe(`/product/${ID}?ref=ABCD1234`);
    expect(webPathToAppPath(`/orders/${ID}/pay?from=email`)).toBe(
      `/checkout/payment?orderId=${ID}&from=email`,
    );
  });

  it.each([
    // Already this app's own.
    `/product/${ID}`,
    '/cart',
    '/login',
    '/reset-password?token=abc',
    '/search?q=drill&minPrice=50000#x',
    '/notifications/preferences',
    '/b2b/rfqs?view=action',
    `/checkout/payment?orderId=${ID}`,
    `/order/${ID}#tracking`,
    '/admin/users',
    '/vendor/products',
    // Not anything either side knows: left for the not-found screen.
    '/somewhere/else',
    '/orders/not-an-id',
    // Not an in-app path at all.
    '//evil.example/products',
    'https://evil.example/products',
  ])('%s is left exactly as it came', (path) => {
    expect(webPathToAppPath(path)).toBe(path);
  });
});

describe('the path inside what the system hands over', () => {
  it.each([
    [`https://shop.example/orders/${ID}`, `/orders/${ID}`],
    ['https://shop.example', '/'],
    ['exp://192.168.1.34:8081/--/admin/users', '/admin/users'],
    [`marketplace://orders/${ID}`, `/orders/${ID}`],
    ['/wishlist', '/wishlist'],
  ])('%s -> %s', (link, path) => {
    expect(pathOfSystemLink(link)).toBe(path);
  });

  it('a website link is redirected; the app’s own links are returned untouched', () => {
    expect(redirectSystemPath({ path: `https://shop.example/orders/${ID}`, initial: true })).toBe(
      `/order/${ID}`,
    );
    const own = 'exp://192.168.1.34:8081/--/admin/users';
    expect(redirectSystemPath({ path: own, initial: false })).toBe(own);
    expect(redirectSystemPath({ path: 'not a link', initial: false })).toBe('not a link');
  });
});
