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
 * paths, so an outside address cannot be written at all. Collection and page
 * links arrive with collection and policy pages (S6c).
 */
export const STORE_LINK_KINDS = Object.freeze(['storeHome', 'product', 'storeSearch']);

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

/** S6b. A store's own hand-picked collections (category collections and pages: S6c). */
export const STORE_COLLECTION_LIMITS = Object.freeze({
  titleMin: 2,
  titleMax: 60,
  descriptionMax: 300,
  productsMax: 50,
  perStore: 20,
});

/** Pictures a store may upload for its sections. */
export const STORE_SECTION_IMAGES_MAX = 100;
