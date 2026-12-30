/**
 * ==========================================================================
 *  STORE SECTIONS (SaaS S6b): what a store's home page is built from
 * ==========================================================================
 *
 * A seller builds their store's home page from a FIXED library of sections,
 * each with typed settings the server validates (services/storeSections.js).
 * Never HTML, never a script, never an outside link: text is drawn as text,
 * links are typed and resolve to the store's own pages, pictures are the
 * store's own uploads.
 *
 * The website and the app mirror the type names and limits below.
 */

export const STORE_SECTION_TYPES = Object.freeze([
  'hero',
  'featuredCollection',
  'productGrid',
  'imageWithText',
  'richText',
  'banner',
  'testimonials',
  'faq',
  'contact',
  'trustBadges',
]);

/** Sections on one home page. */
export const STORE_SECTIONS_MAX = 20;

/** A section's id: made by the server, kept across edits so the editor can follow it. */
export const STORE_SECTION_ID_PATTERN = /^sec_[a-z0-9]{8,24}$/;

export const STORE_SECTION_LIMITS = Object.freeze({
  titleMax: 60,
  headingMax: 80,
  subheadingMax: 160,
  ctaLabelMax: 24,
  imageAltMax: 120,
  imageWithTextBodyMax: 600,
  richTextBodyMax: 2000,
  searchTermMax: 80,
  gridItemsMin: 4,
  gridItemsMax: 24,
  gridItemsDefault: 8,
  featuredItemsMin: 4,
  featuredItemsMax: 12,
  featuredItemsDefault: 8,
  manualProductsMax: 24,
  testimonialsMax: 6,
  testimonialQuoteMax: 240,
  testimonialNameMax: 40,
  faqMax: 12,
  faqQuestionMax: 120,
  faqAnswerMax: 600,
});

/**
 * Where a link may go. Typed, and resolved by the server to the store's own
 * paths, so an outside address cannot be written at all.
 *
 *   storeHome    /store/<slug>
 *   catalog      /store/<slug>/products            (S6c: every product)
 *   product      /store/<slug>/products/<handle>
 *   storeSearch  /store/<slug>?q=<words>
 *   collection   /store/<slug>/collections/<handle> (S6c)
 *   page         /store/<slug>/pages/<about|contact> (S6c)
 */
export const STORE_LINK_KINDS = Object.freeze([
  'storeHome',
  'catalog',
  'product',
  'storeSearch',
  'collection',
  'page',
]);

/**
 * S6c. A store's own pages. The seller writes About; Contact shows the
 * store's contact details. Returns, shipping and refunds are NOT store pages:
 * the platform's policies govern every order (owner decision, 28 Dec 2026),
 * so the store footer links to them instead (STORE_PLATFORM_POLICIES).
 */
export const STORE_PAGE_KEYS = Object.freeze(['about', 'contact']);

/** S6c. The platform's own policy pages, linked from every store's footer. Never editable. */
export const STORE_PLATFORM_POLICIES = Object.freeze([
  Object.freeze({
    key: 'returns',
    label: 'Returns and replacement',
    href: '/return-replacement-policy',
  }),
  Object.freeze({ key: 'refunds', label: 'Refund policy', href: '/refund-policy' }),
  Object.freeze({ key: 'shipping', label: 'Shipping policy', href: '/shipping-policy' }),
  Object.freeze({
    key: 'cancellation',
    label: 'Cancellation policy',
    href: '/cancellation-policy',
  }),
  Object.freeze({ key: 'terms', label: 'Terms of use', href: '/terms' }),
  Object.freeze({ key: 'privacy', label: 'Privacy policy', href: '/privacy' }),
]);

/** S6c. A store's header and footer menus, and its About page. */
export const STORE_NAVIGATION_LIMITS = Object.freeze({
  headerMax: 8,
  footerMax: 12,
  labelMax: 30,
  aboutHeadingMax: 80,
  aboutBodyMax: 5000,
});

/** Which products a product grid shows. Best-selling waits for sales data. */
export const PRODUCT_GRID_SOURCES = Object.freeze(['newest', 'category', 'manual']);

export const HERO_ALIGNMENTS = Object.freeze(['left', 'center']);
export const IMAGE_SIDES = Object.freeze(['left', 'right']);
export const COLLECTION_LAYOUTS = Object.freeze(['grid', 'carousel']);

/**
 * Trust badges: chosen from this fixed list, never typed. Each badge's words
 * come from real data when the page is drawn, and a badge whose fact is not
 * true right now is left out:
 *
 *   freeDelivery    every product of the store that charges for delivery
 *                   has a free-delivery threshold (the order rule in
 *                   order.service.js); the badge names the highest one
 *   replacement     the platform's replacement window for retail orders
 *                   (domain/replacementWindow.js)
 *   cashOnDelivery  cash on delivery is switched on in platform settings,
 *                   with its order limit when there is one
 */
export const STORE_TRUST_BADGES = Object.freeze(['freeDelivery', 'replacement', 'cashOnDelivery']);

/**
 * S6b. A store's own collections. S6c adds the handle (the collection's web
 * address), category collections and hiding.
 *
 *   MANUAL    up to `productsMax` products the seller picks, in their order
 *   CATEGORY  every product of the seller in one platform category, its
 *             subcategories included (owner decision, 28 Dec 2026); no cap,
 *             shown a page at a time
 */
export const STORE_COLLECTION_LIMITS = Object.freeze({
  titleMin: 2,
  titleMax: 60,
  descriptionMax: 300,
  productsMax: 50,
  perStore: 20,
  handleMax: 60,
});

export const STORE_COLLECTION_KINDS = Object.freeze({ MANUAL: 'MANUAL', CATEGORY: 'CATEGORY' });
export const STORE_COLLECTION_KIND_VALUES = Object.freeze(Object.values(STORE_COLLECTION_KINDS));

/**
 * A collection's handle: lowercase letters, digits and single hyphens, 1-60
 * characters. Never 24 hex characters, so it cannot be mistaken for an id
 * (a collection address also accepts its id).
 */
export const STORE_COLLECTION_HANDLE_PATTERN =
  /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,58}[a-z0-9]$|^[a-z0-9]$/;

/** How a collection page may be sorted. `featured` is the seller's own order (hand-picked only). */
export const STORE_COLLECTION_SORTS = Object.freeze([
  'featured',
  'newest',
  'price_asc',
  'price_desc',
]);

/** Pictures a store may upload for its sections. */
export const STORE_SECTION_IMAGES_MAX = 100;
