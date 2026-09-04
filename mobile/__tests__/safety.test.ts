import { discountPercent, effectivePrice, formatMoney, hasDiscount } from '../src/lib/money';
import { resolveNotificationLink } from '../src/features/notifications/push';
import { ENDPOINTS } from '../src/api/endpoints';

/**
 * ==========================================================================
 *  DISPLAY, DEEP-LINK AND CONTRACT SAFETY  (Phase P11, P13, P19, P21)
 * ==========================================================================
 */

describe('money is formatted, never calculated', () => {
  it('renders paise as rupees with Indian grouping', () => {
    // 12,345,678 paise = ₹1,23,456.78 — the Indian convention, not ₹123,456.78.
    expect(formatMoney(12_345_678)).toMatch(/1,23,456\.78/);
    expect(formatMoney(0)).toMatch(/0\.00/);
  });

  it('shows a dash rather than NaN or zero for a missing amount', () => {
    // "₹0.00" for an unknown price is a lie; "—" is honest.
    expect(formatMoney(null)).toBe('—');
    expect(formatMoney(undefined)).toBe('—');
    expect(formatMoney(Number.NaN)).toBe('—');
  });

  it('selects the effective price rather than computing one', () => {
    // The storefront sorts by `offerPrice ?? retailPrice`; the card must show
    // the same field or the list order looks wrong.
    expect(effectivePrice({ offerPrice: 22_900, retailPrice: 24_900 })).toBe(22_900);
    expect(effectivePrice({ offerPrice: null, retailPrice: 24_900 })).toBe(24_900);
    expect(effectivePrice(null)).toBeNull();
  });

  it('calls a discount a discount only when there is one', () => {
    expect(hasDiscount({ offerPrice: 22_900, mrp: 29_900 })).toBe(true);
    // Listed at MRP. A "discount" badge here is a small dishonesty.
    expect(hasDiscount({ offerPrice: 29_900, mrp: 29_900 })).toBe(false);
    expect(hasDiscount({ offerPrice: null, mrp: 29_900 })).toBe(false);
    expect(discountPercent({ offerPrice: 29_900, mrp: 29_900 })).toBeNull();
  });

  it('rounds a display percentage to a whole number', () => {
    expect(discountPercent({ offerPrice: 22_900, mrp: 29_900 })).toBe(23);
  });
});

describe('a notification link cannot leave the app', () => {
  /**
   * The server already builds a safe relative link for every notification type
   * and validates it against an allowlist of shapes. This is the client-side
   * half of the same rule, because a tap handler is the sink and rows written
   * before that validation existed are only ever seen here.
   */
  it.each([
    ['javascript:alert(1)', 'script execution'],
    ['//evil.example/steal', 'protocol-relative, leaves the app'],
    ['https://evil.example', 'absolute external URL'],
    ['marketplace://order/1', 'a scheme, even our own'],
    ['orders/1', 'not rooted — ambiguous'],
    ['', 'empty'],
  ])('refuses %s (%s)', (link) => {
    expect(resolveNotificationLink(link)).toBeNull();
  });

  it.each(['/orders/abc123', '/product/xyz', '/(tabs)/cart'])('allows the in-app path %s', (link) => {
    expect(resolveNotificationLink(link)).toBe(link);
  });

  it('refuses a non-string', () => {
    expect(resolveNotificationLink(null)).toBeNull();
    expect(resolveNotificationLink(undefined)).toBeNull();
  });
});

describe('the endpoint map stays inside the mobile audience', () => {
  /**
   * Admin routes are deliberately absent. Shipping the paths would invite a
   * screen that calls them, and the console is not a phone surface — the
   * server would refuse anyway, but the app should not be asking.
   */
  it('contains no admin path', () => {
    const flat = JSON.stringify(ENDPOINTS, (_key, value) =>
      typeof value === 'function' ? String(value) : value,
    );

    expect(flat).not.toContain('/admin/');
    expect(flat).not.toContain('/admin"');
  });

  it('keeps sponsored placements on their own endpoint', () => {
    // A separate call from the catalogue, so no screen can concatenate the two
    // result sets by accident (Phase P11).
    expect(ENDPOINTS.ads.sponsored).toBe('/ads/sponsored');
    expect(ENDPOINTS.catalog.search).toBe('/catalog/search');
    expect(ENDPOINTS.ads.sponsored).not.toBe(ENDPOINTS.catalog.search);
  });

  it('points every path at the versioned API, never at an absolute host', () => {
    const paths: string[] = [];
    const walk = (node: unknown) => {
      if (typeof node === 'string') paths.push(node);
      else if (typeof node === 'object' && node) Object.values(node).forEach(walk);
    };
    walk(ENDPOINTS);

    for (const path of paths) {
      expect(path.startsWith('/')).toBe(true);
      // An absolute URL here would bypass config/env.ts and could point a
      // production build at somebody else's API.
      expect(path).not.toMatch(/^https?:/);
    }
  });
});
