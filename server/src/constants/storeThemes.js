/**
 * ==========================================================================
 *  STORE THEMES (SaaS S6a): the four presets and what a seller may change
 * ==========================================================================
 *
 * A theme is a preset plus, optionally, the seller's own brand and accent
 * colours, heading typeface and corner style. Nothing else: no free CSS, no
 * fonts from the internet, no images. The server turns a theme into exact
 * colour values (services/storeTheme.js), so the website and the app draw the
 * same thing and neither has to know how the values are made.
 *
 * WHAT STAYS THE PLATFORM'S. The page background (white) and the text colour
 * (ink) are the marketplace's on every store, so a store can never be made
 * unreadable, and checkout, the account pages and admin never take a store's
 * look at all.
 *
 * READABLE OR REFUSED. Every colour a seller picks is checked against WCAG AA
 * (4.5:1 for text) where it is used; see `STORE_THEME_CONTRAST`.
 */

/** The marketplace's own page and text colours (the website's surface and ink). */
export const PLATFORM_SURFACE = '#ffffff';
export const PLATFORM_INK = '#121e1f';

/** Self-hosted typefaces the website and the app already ship. Headings only. */
export const STORE_HEADING_FONTS = Object.freeze(['bricolage', 'figtree']);

/** Corner styles, as pixel radii for a control, a card and a large panel. */
export const STORE_RADII = Object.freeze({
  sharp: Object.freeze({ control: 2, card: 4, panel: 6 }),
  soft: Object.freeze({ control: 8, card: 10, panel: 14 }),
  round: Object.freeze({ control: 12, card: 16, panel: 22 }),
});
export const STORE_RADIUS_NAMES = Object.freeze(Object.keys(STORE_RADII));

/**
 * The presets. `classic` is the marketplace's own look, so a store that never
 * chooses looks exactly as stores did before themes.
 *
 *   brand   buttons, links, the selected state (white text sits on it)
 *   accent  deals and highlights (ink text sits on it)
 */
export const STORE_THEME_PRESETS = Object.freeze({
  classic: Object.freeze({
    label: 'Classic',
    description: 'The marketplace teal with a warm marigold.',
    brand: '#00716c',
    accent: '#f6ae2f',
    headingFont: 'bricolage',
    radius: 'soft',
  }),
  fresh: Object.freeze({
    label: 'Fresh',
    description: 'Leaf green and sunny yellow, with rounder corners.',
    brand: '#2e7d32',
    accent: '#ffd54f',
    headingFont: 'figtree',
    radius: 'round',
  }),
  bold: Object.freeze({
    label: 'Bold',
    description: 'Deep violet and orange, with crisp corners.',
    brand: '#6d28d9',
    accent: '#fb923c',
    headingFont: 'bricolage',
    radius: 'sharp',
  }),
  minimal: Object.freeze({
    label: 'Minimal',
    description: 'Charcoal and soft grey, so your pictures lead.',
    brand: '#262626',
    accent: '#d4d4d4',
    headingFont: 'figtree',
    radius: 'sharp',
  }),
});
export const STORE_THEME_PRESET_NAMES = Object.freeze(Object.keys(STORE_THEME_PRESETS));
export const DEFAULT_STORE_THEME_PRESET = 'classic';

/** `#rrggbb`, nothing else (no names, no shorthand, no transparency). */
export const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

/** WCAG 2.x AA for normal-size text. */
export const WCAG_AA_TEXT = 4.5;

/**
 * Where each chosen colour is used, and what it must be readable against.
 * `fg`/`bg` name resolved tokens (services/storeTheme.js). `field` is the
 * setting a failure is reported against.
 */
export const STORE_THEME_CONTRAST = Object.freeze([
  Object.freeze({
    key: 'brandText',
    field: 'brand',
    fg: 'onBrand',
    bg: 'brand',
    min: WCAG_AA_TEXT,
    label:
      'White text on your brand colour (buttons), and your brand colour as text on white (links)',
  }),
  Object.freeze({
    key: 'brandTint',
    field: 'brand',
    fg: 'brand700',
    bg: 'brand50',
    min: WCAG_AA_TEXT,
    label: 'Dark brand text on a light brand tint (selected filters, badges)',
  }),
  Object.freeze({
    key: 'accentText',
    field: 'accent',
    fg: 'onAccent',
    bg: 'accent',
    min: WCAG_AA_TEXT,
    label: 'Dark text on your accent colour (deal and discount labels)',
  }),
  Object.freeze({
    key: 'accentTint',
    field: 'accent',
    fg: 'accent800',
    bg: 'accent50',
    min: WCAG_AA_TEXT,
    label: 'Dark accent text on a light accent tint',
  }),
]);

/** How many published versions a store keeps for rolling back. */
export const STORE_REVISIONS_KEPT = 20;
