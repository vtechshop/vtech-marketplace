import { toAppRoute } from '../features/notifications/notificationRoutes';

/**
 * ==========================================================================
 *  A WEBSITE LINK, OPENED IN THE APP
 * ==========================================================================
 *
 * The website and the app have the same screens at different addresses:
 * `/products/66f…` there is `/product/66f…` here, `/wishlist` is
 * `/account/saved`, `/terms` is `/legal/terms`. When the phone hands the app a
 * link written for the website — a universal / App Link, where the build is
 * registered for the storefront's domain — this is where it is translated.
 * Without it such a link lands on "page not found".
 *
 * THE WHOLE ADDRESS IS CARRIED, not only the path. A website link holds state
 * after the `?` (the catalogue's `q`, `category`, `brand`, `sort`, `minPrice`,
 * `maxPrice`, `inStockOnly`, `page`; a referral's `ref`; a reset `token`) and
 * sometimes after the `#`. All of it is kept, in the same names, and the
 * screens read those names.
 *
 * THREE ADDRESSES WHOSE STATE IS A DIFFERENT SCREEN HERE. On the website they
 * are one page showing a different part of itself; in the app that part is a
 * screen of its own:
 *   /account/notifications#preferences   ->  /notifications/preferences
 *   /b2b?tab=rfqs[&view=…]               ->  /b2b/rfqs[?view=…]
 *   /b2b?tab=compare                     ->  /b2b/compare
 * (and the website's older `tab=` values, redirected as `Procurement.jsx` does).
 *
 * IT IS A CLOSED LIST. A path that is not on it is returned exactly as it
 * came: the app's own routes pass through untouched, and anything else reaches
 * the not-found screen. Translating grants nothing — the screen that opens asks
 * the server for its data like any other visit, and the navigation gate still
 * sends a signed-out visitor to sign in first.
 *
 * WHAT THIS DOES NOT DO: make the phone hand the link to the app in the first
 * place. That needs the build to be made with `EXPO_PUBLIC_WEB_DOMAIN` and the
 * domain to serve its association files (`app.config.ts`).
 */

const ID = '([0-9a-fA-F]{24})';

/** Website paths with no account behind them, and their screens here. */
const PUBLIC: [RegExp, string][] = [
  [/^\/products$/, '/search'],
  [new RegExp(`^/products/${ID}$`), '/product/$1'],
  [/^\/terms$/, '/legal/terms'],
  [/^\/privacy$/, '/legal/privacy'],
  [/^\/return-replacement-policy$/, '/legal/return-replacement-policy'],
  [/^\/refund-policy$/, '/legal/refund-policy'],
  [/^\/cancellation-policy$/, '/legal/cancellation-policy'],
  [/^\/shipping-policy$/, '/legal/shipping-policy'],
  [/^\/seller-terms$/, '/legal/seller-terms'],
  [/^\/about$/, '/legal/about'],
  [/^\/account-deletion$/, '/legal/account-deletion'],
  [/^\/dashboard$/, '/profile'],
  [new RegExp(`^/orders/${ID}/pay$`), '/checkout/payment?orderId=$1'],
  [/^\/account$/, '/account/profile'],
  [/^\/vendor\/products\/new$/, '/vendor/product/new'],
];

/** `pages/b2b/Procurement.jsx` `LEGACY_TABS`: an old `tab=` and the request view it meant. */
const LEGACY_B2B_TABS: Record<string, string | null> = {
  quotations: null,
  counter: 'negotiating',
  accepted: 'accepted',
};

interface Parts {
  pathname: string;
  /** Without the `?`. */
  query: string;
  /** Without the `#`. */
  fragment: string;
}

function split(path: string): Parts {
  const hash = path.indexOf('#');
  const fragment = hash >= 0 ? path.slice(hash + 1) : '';
  const withoutHash = hash >= 0 ? path.slice(0, hash) : path;
  const mark = withoutHash.indexOf('?');
  return {
    pathname: (mark >= 0 ? withoutHash.slice(0, mark) : withoutHash).replace(/\/+$/, '') || '/',
    query: mark >= 0 ? withoutHash.slice(mark + 1) : '',
    fragment,
  };
}

/** `a=1&b=2` as ordered pairs, exactly as written (no decoding, nothing dropped). */
function pairs(query: string): [string, string][] {
  return query
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const equals = pair.indexOf('=');
      return equals >= 0 ? [pair.slice(0, equals), pair.slice(equals + 1)] : [pair, ''];
    });
}

function join(target: string, query: string, fragment: string): string {
  const withQuery = query ? `${target}${target.includes('?') ? '&' : '?'}${query}` : target;
  return fragment ? `${withQuery}#${fragment}` : withQuery;
}

/** The three addresses whose state is a screen of its own here. Null for any other. */
function stateAsScreen({ pathname, query, fragment }: Parts): string | null {
  if (pathname === '/account/notifications' && fragment === 'preferences') {
    // The fragment has become the screen; whatever else was asked for stays.
    return join('/notifications/preferences', query, '');
  }

  if (pathname === '/b2b') {
    const all = pairs(query);
    const tab = all.find(([key]) => key === 'tab')?.[1];
    if (!tab) return null;
    const rest = all.filter(([key]) => key !== 'tab');
    const restQuery = rest.map(([key, value]) => `${key}=${value}`).join('&');

    if (tab === 'compare') return join('/b2b/compare', restQuery, fragment);
    if (tab === 'rfqs') return join('/b2b/rfqs', restQuery, fragment);
    if (Object.hasOwn(LEGACY_B2B_TABS, tab)) {
      const view = LEGACY_B2B_TABS[tab];
      const withView = view
        ? [...rest.filter(([key]) => key !== 'view'), ['view', view]].map(([key, value]) => `${key}=${value}`).join('&')
        : restQuery;
      return join('/b2b/rfqs', withView, fragment);
    }
  }

  return null;
}

/**
 * The app's address for a website address, or the same address if it has none.
 *
 * `path` is a path with an optional query string and fragment
 * (`/products?category=<id>&minPrice=50000#top`). Both are carried over as
 * they are: a referral code or a reset token must arrive with the screen it
 * was sent to, and a filtered catalogue link must open filtered.
 */
export function webPathToAppPath(path: string): string {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return path;

  const parts = split(path);

  const screen = stateAsScreen(parts);
  if (screen !== null) return screen;

  let target: string | null = null;
  for (const [pattern, route] of PUBLIC) {
    if (pattern.test(parts.pathname)) {
      target = parts.pathname.replace(pattern, route);
      break;
    }
  }
  // Everything a notification can link to is already mapped; reuse that table.
  if (target === null) target = toAppRoute(parts.pathname);

  if (target === null || target === parts.pathname) return path;
  return join(target, parts.query, parts.fragment);
}

/**
 * The path inside whatever the system handed the app.
 *
 *   https://shop.example/orders/<id>        ->  /orders/<id>
 *   exp://192.168.1.34:8081/--/admin/users   ->  /admin/users      (Expo Go)
 *   marketplace://orders/<id>                ->  /orders/<id>
 *   /orders/<id>                             ->  /orders/<id>
 *
 * Null when there is nothing recognisable to translate.
 */
export function pathOfSystemLink(link: string): string | null {
  if (typeof link !== 'string' || link.length === 0) return null;
  if (link.startsWith('/')) return link;

  const expoGo = link.indexOf('/--/');
  if (expoGo >= 0) return link.slice(expoGo + 3);

  const scheme = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(link);
  if (!scheme) return null;

  if (/^https?$/i.test(scheme[1])) {
    const slash = scheme[2].search(/[/?#]/);
    if (slash < 0) return '/';
    const rest = scheme[2].slice(slash);
    return rest.startsWith('/') ? rest : `/${rest}`;
  }
  // A custom scheme has no host: everything after `://` is the path.
  return `/${scheme[2].replace(/^\/+/, '')}`;
}
