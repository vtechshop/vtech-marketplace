/**
 * ==========================================================================
 *  WHERE A NOTIFICATION'S LINK LEADS, IN THIS APP
 * ==========================================================================
 *
 * The server writes ONE link per notification, and it writes the WEBSITE's
 * path: `/orders/:id`, `/b2b/rfqs/:id`, `/vendor/b2b/orders/:id`
 * (`server/src/constants/notifications.js`). The app's screens live at
 * different paths — `/order/:id`, `/b2b/rfq/:id`, `/vendor/order/:id` — so
 * following the link as written opened nothing: tapping "Your order has
 * shipped" went to a route that does not exist.
 *
 * This is the translation, and it is a CLOSED LIST.
 *
 * `resolveNotificationLink` (in `push.ts`) has already refused anything that is
 * not a plain in-app path — no scheme, no host, no `//`. This goes one step
 * further: a path is followed only if it is one this file knows, and an id in
 * it is carried over only if it looks like an id. Anything else resolves to
 * `null` and the tap goes nowhere, which is the safe thing for a payload that
 * arrived from outside the app. Nothing here grants access to anything: the
 * screen a tap opens asks the server for its data like any other visit, and
 * somebody else's order still answers "not found".
 *
 * Every page the website links a notification to has a screen here, the
 * administrator's console included. Opening one of those grants nothing either:
 * the console asks the server for every figure it shows, and the server refuses
 * an account that is not an administrator's.
 */

/** A MongoDB ObjectId, which is what every id in a notification link is. */
const ID = '([0-9a-fA-F]{24})';

/** `[the website's path, the app's]`. `$1` is the id, where there is one. */
const WEB_TO_APP: [RegExp, string][] = [
  // Shopping
  [new RegExp(`^/orders/${ID}$`), '/order/$1'],
  [/^\/orders$/, '/(tabs)/orders'],

  // Wholesale buying
  [new RegExp(`^/b2b/orders/${ID}$`), '/b2b/order/$1'],
  [/^\/b2b\/orders$/, '/b2b/orders'],
  [new RegExp(`^/b2b/rfqs/${ID}$`), '/b2b/rfq/$1'],
  [new RegExp(`^/b2b/quotations/${ID}$`), '/b2b/quotation/$1'],
  [new RegExp(`^/b2b/rfqs/${ID}/compare$`), '/b2b/rfq/compare/$1'],
  [/^\/b2b\/rfqs\/new$/, '/b2b/rfq/new'],
  [new RegExp(`^/b2b/disputes/${ID}$`), '/b2b/dispute/$1'],
  [/^\/b2b\/disputes$/, '/b2b/disputes'],
  [new RegExp(`^/b2b/products/${ID}$`), '/b2b/product/$1'],
  [/^\/b2b\/products$/, '/b2b/products'],
  [/^\/b2b$/, '/b2b'],

  // Selling
  [new RegExp(`^/vendor/b2b/orders/${ID}$`), '/vendor/order/$1'],
  [new RegExp(`^/vendor/b2b/rfqs/${ID}$`), '/vendor/rfq/$1'],
  [/^\/vendor\/(dashboard)?$/, '/vendor'],
  [/^\/vendor$/, '/vendor'],
  [/^\/vendor\/settlements$/, '/vendor/settlements'],
  [/^\/vendor\/payouts$/, '/vendor/payouts'],
  [/^\/vendor\/inventory$/, '/vendor/inventory'],
  [/^\/vendor\/b2b\/orders$/, '/vendor/orders'],
  [/^\/vendor\/b2b\/rfqs$/, '/vendor/rfqs'],
  [new RegExp(`^/vendor/products/${ID}$`), '/vendor/product/$1'],
  [/^\/vendor\/products$/, '/vendor/products'],
  [new RegExp(`^/vendor/ads/${ID}$`), '/vendor/campaign/$1'],
  [/^\/vendor\/ads$/, '/vendor/campaigns'],
  [new RegExp(`^/vendor/b2b/disputes/${ID}$`), '/vendor/dispute/$1'],
  [/^\/vendor\/b2b\/disputes$/, '/vendor/disputes'],
  [new RegExp(`^/vendor/ad-auctions/${ID}$`), '/vendor/ad-auction/$1'],
  // Retail replacement requests (docs/REPLACEMENTS_API.md section 8).
  [new RegExp(`^/vendor/replacements/${ID}$`), '/vendor/replacement/$1'],
  [/^\/vendor\/replacements$/, '/vendor/replacements'],
  [/^\/vendor\/ad-auctions$/, '/vendor/ad-auctions'],
  [/^\/vendor\/ad-bookings$/, '/vendor/ad-bookings'],
  // SaaS S6d. An administrator removed the store's published design.
  [/^\/vendor\/store\/design$/, '/vendor/store-design'],

  // Affiliate
  [/^\/affiliate$/, '/affiliate'],
  [/^\/affiliate\/commissions$/, '/affiliate/commissions'],
  [new RegExp(`^/affiliate/commissions/${ID}$`), '/affiliate/commission/$1'],
  [/^\/affiliate\/payouts$/, '/affiliate/payouts'],

  // Account
  [/^\/account\/notifications$/, '/notifications'],
  [/^\/account\/(profile|addresses|security)$/, '/account/$1'],
  [/^\/wishlist$/, '/account/saved'],

  // The administrator's console: the same section names as the website's.
  [/^\/admin(\/dashboard)?$/, '/admin'],
  [new RegExp(`^/admin/replacements/${ID}$`), '/admin/replacement/$1'],
  [
    /^\/admin\/(sellers|products|categories|payments|ads|sponsored-spaces|ad-auctions|ad-content|users|affiliates|orders|inventory|b2b|disputes|replacements|audit|settings|settlements|payouts|reconciliation|notification-delivery|notification-templates)$/,
    '/admin/$1',
  ],
];

/** Paths that are ALREADY this app's own, and may be followed as they are. */
const APP_ROUTES: RegExp[] = [
  new RegExp(`^/order/${ID}$`),
  new RegExp(`^/product/${ID}$`),
  new RegExp(`^/b2b/(order|rfq|quotation|dispute|product)/${ID}$`),
  new RegExp(`^/vendor/(order|rfq|dispute|product|campaign|ad-auction|replacement)/${ID}$`),
  new RegExp(`^/admin/replacement/${ID}$`),
  new RegExp(`^/account/replacement/${ID}$`),
  new RegExp(`^/affiliate/commission/${ID}$`),
  /^\/notifications$/,
];

/**
 * The app route for a notification link, or `null` if there is none.
 *
 * Takes a link that `resolveNotificationLink` has already accepted. The list
 * is closed: a path that is not on it goes nowhere, however harmless it looks.
 */
export function toAppRoute(link: string | null | undefined): string | null {
  if (typeof link !== 'string' || !link.startsWith('/')) return null;

  // A query string or fragment is never part of a notification link.
  if (/[?#]/.test(link)) return null;

  for (const [pattern, route] of WEB_TO_APP) {
    if (pattern.test(link)) return link.replace(pattern, route);
  }

  return APP_ROUTES.some((pattern) => pattern.test(link)) ? link : null;
}

export default toAppRoute;
