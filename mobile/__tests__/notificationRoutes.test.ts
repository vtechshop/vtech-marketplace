import { toAppRoute } from '../src/features/notifications/notificationRoutes';

/**
 * ==========================================================================
 *  A NOTIFICATION'S LINK, TRANSLATED TO THIS APP
 * ==========================================================================
 *
 * The server writes the WEBSITE's path into every notification. The app's
 * screens are elsewhere, so a tap followed as written opened nothing. These pin
 * down the translation — and that it is a closed list: a path it does not know
 * goes nowhere, however harmless it looks.
 */

const ID = '507f1f77bcf86cd799439011';

describe('the paths the server actually sends', () => {
  it.each([
    [`/orders/${ID}`, `/order/${ID}`],
    [`/b2b/orders/${ID}`, `/b2b/order/${ID}`],
    [`/b2b/rfqs/${ID}`, `/b2b/rfq/${ID}`],
    [`/vendor/b2b/orders/${ID}`, `/vendor/order/${ID}`],
    [`/vendor/b2b/rfqs/${ID}`, `/vendor/rfq/${ID}`],
    ['/vendor/dashboard', '/vendor'],
    ['/vendor', '/vendor'],
    ['/vendor/settlements', '/vendor/settlements'],
    ['/affiliate', '/affiliate'],
    ['/affiliate/commissions', '/affiliate/commissions'],
    ['/affiliate/payouts', '/affiliate/payouts'],
  ])('%s opens %s', (link, route) => {
    expect(toAppRoute(link)).toBe(route);
  });

  // Pages that used to fall back to a list, and now have a screen of their own.
  it.each([
    [`/b2b/disputes/${ID}`, `/b2b/dispute/${ID}`],
    ['/b2b/disputes', '/b2b/disputes'],
    [`/b2b/rfqs/${ID}/compare`, `/b2b/rfq/compare/${ID}`],
    [`/b2b/products/${ID}`, `/b2b/product/${ID}`],
    [`/vendor/products/${ID}`, `/vendor/product/${ID}`],
    ['/vendor/products', '/vendor/products'],
    [`/vendor/ads/${ID}`, `/vendor/campaign/${ID}`],
    ['/vendor/ads', '/vendor/campaigns'],
    [`/vendor/b2b/disputes/${ID}`, `/vendor/dispute/${ID}`],
    ['/vendor/b2b/disputes', '/vendor/disputes'],
    [`/vendor/ad-auctions/${ID}`, `/vendor/ad-auction/${ID}`],
    ['/vendor/ad-bookings', '/vendor/ad-bookings'],
    ['/vendor/payouts', '/vendor/payouts'],
    [`/affiliate/commissions/${ID}`, `/affiliate/commission/${ID}`],
    ['/account/notifications', '/notifications'],
  ])('%s opens %s', (link, route) => {
    expect(toAppRoute(link)).toBe(route);
  });

  // The administrator's console is part of this app now. Opening a screen in
  // it grants nothing: the server refuses an account that is not an admin's.
  it.each([
    ['/admin', '/admin'],
    ['/admin/dashboard', '/admin'],
    ['/admin/payouts', '/admin/payouts'],
    ['/admin/disputes', '/admin/disputes'],
    ['/admin/sellers', '/admin/sellers'],
  ])('%s opens %s', (link, route) => {
    expect(toAppRoute(link)).toBe(route);
  });
});

describe('a path that is already this app’s own', () => {
  it.each([`/order/${ID}`, `/product/${ID}`, `/b2b/quotation/${ID}`, `/vendor/order/${ID}`])(
    '%s is followed as it is',
    (link) => {
      expect(toAppRoute(link)).toBe(link);
    },
  );
});

describe('everything else goes nowhere', () => {
  it.each([
    // Not a section of the administrator's console.
    '/admin/secrets',
    '/admin/payouts/../users',
    `/admin/users/${ID}/impersonate`,
    // Not an id.
    '/orders/abc123',
    '/orders/../admin',
    `/orders/${ID}/pay`,
    // Carrying something extra.
    `/orders/${ID}?next=https://evil.example`,
    `/orders/${ID}#x`,
    // Not a path this app knows.
    '/checkout/payment',
    '/somewhere/else',
    '/',
    // Not an in-app path at all.
    'https://evil.example/orders',
    '//evil.example',
    'orders',
  ])('%s resolves to nothing', (link) => {
    expect(toAppRoute(link)).toBeNull();
  });

  it('a missing link resolves to nothing', () => {
    expect(toAppRoute(null)).toBeNull();
    expect(toAppRoute(undefined)).toBeNull();
  });
});
