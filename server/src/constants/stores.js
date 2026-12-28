/**
 * ==========================================================================
 *  STORES (SaaS S3): statuses, limits and the rules for a store's address
 * ==========================================================================
 *
 * A store's address is its slug: khirana.in/store/<slug>. The rules live here,
 * in one file, so the server, the website and the app check the same thing.
 */

export const STORE_STATUS = Object.freeze({
  /** Being set up. Only the seller sees it; the slug may still change freely. */
  DRAFT: 'DRAFT',
  /** Public (S4). */
  PUBLISHED: 'PUBLISHED',
  /** Taken offline by the seller (S4). */
  PAUSED: 'PAUSED',
  /** Taken offline by an administrator (S5). */
  SUSPENDED: 'SUSPENDED',
});

export const STORE_STATUS_VALUES = Object.freeze(Object.values(STORE_STATUS));

export const STORE_LIMITS = Object.freeze({
  nameMin: 2,
  nameMax: 60,
  descriptionMax: 500,
  slugMin: 3,
  slugMax: 40,
  emailMax: 254,
  phoneMax: 20,
  addressLineMax: 200,
  cityMax: 100,
  stateMax: 100,
  pincodeMax: 10,
  bannerAltMax: 120,
  /** S5. A seller's note with an address request, and an administrator's reason. */
  slugRequestNoteMax: 300,
  moderationReasonMin: 5,
  moderationReasonMax: 500,
});

/**
 * 3 to 40 characters: lowercase letters, digits and single hyphens, starting
 * and ending with a letter or digit.
 */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

/**
 * Words that are platform paths or could be mistaken for one. Refused as the
 * WHOLE address (compared after look-alike folding, so "adm1n" is refused too).
 */
export const RESERVED_SLUGS = Object.freeze([
  'admin',
  'api',
  'store',
  'stores',
  'checkout',
  'cart',
  'login',
  'logout',
  'register',
  'signup',
  'vendor',
  'vendors',
  'seller',
  'sellers',
  'affiliate',
  'b2b',
  'account',
  'orders',
  'support',
  'help',
  'terms',
  'privacy',
  'legal',
  'static',
  'assets',
  'sitemap',
  'robots',
  'www',
  'mail',
  'dashboard',
  'settings',
  'products',
  'categories',
  'search',
  'contact',
  'about',
]);

/**
 * Words that would let a store pass itself off as the platform. Refused
 * ANYWHERE in the address ("khirana-deals", "official-store").
 */
export const BRAND_WORDS = Object.freeze([
  'khirana',
  'khiranamart',
  'vtech',
  'official',
  'verified',
]);

/** The reasons an address is refused, as the API reports them. */
export const SLUG_PROBLEMS = Object.freeze({
  FORMAT: 'SLUG_FORMAT',
  RESERVED: 'SLUG_RESERVED',
  TAKEN: 'SLUG_TAKEN',
  LOCKED: 'SLUG_LOCKED',
});

/**
 * S5. A request to change a live store's address. PENDING until an
 * administrator decides; REJECTED stays (with the reason) until the seller
 * asks again or dismisses it. An approved request is cleared: the address
 * itself changes.
 */
export const SLUG_REQUEST_STATUS = Object.freeze({
  PENDING: 'PENDING',
  REJECTED: 'REJECTED',
});

export const SLUG_REQUEST_STATUS_VALUES = Object.freeze(Object.values(SLUG_REQUEST_STATUS));

/** The two pictures a store has in S3. */
export const STORE_MEDIA_KINDS = Object.freeze(['logo', 'banner']);
