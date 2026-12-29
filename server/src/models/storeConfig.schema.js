import mongoose from 'mongoose';
import {
  DEFAULT_STORE_THEME_PRESET,
  HEX_COLOR_PATTERN,
  STORE_HEADING_FONTS,
  STORE_RADIUS_NAMES,
  STORE_THEME_PRESET_NAMES,
} from '../constants/storeThemes.js';
import {
  STORE_NAVIGATION_LIMITS,
  STORE_SECTIONS_MAX,
  STORE_SECTION_TYPES,
} from '../constants/storeSections.js';

/**
 * SaaS S6a. A store page's design, as stored: the draft a seller edits, the
 * copy shoppers see, and every published revision use this one shape.
 *
 * S6a: the theme. S6b: the home page's sections. S6c: the header and footer
 * menus, and the About page. Never HTML, never a URL.
 *
 * A section's `settings` and a menu item's `link` differ by type, so they are
 * stored as given: they are ALWAYS the output of the server's own validation
 * (services/storeSections.js), on every save, publish and restore.
 */

const { Schema } = mongoose;

const hex = {
  type: String,
  trim: true,
  lowercase: true,
  match: HEX_COLOR_PATTERN,
  default: null,
};

export const storeThemeSchema = new Schema(
  {
    preset: {
      type: String,
      enum: STORE_THEME_PRESET_NAMES,
      required: true,
      default: DEFAULT_STORE_THEME_PRESET,
    },
    /** null = the preset's own. */
    brand: hex,
    accent: hex,
    headingFont: { type: String, enum: [...STORE_HEADING_FONTS, null], default: null },
    radius: { type: String, enum: [...STORE_RADIUS_NAMES, null], default: null },
  },
  { _id: false, strict: 'throw' },
);

export const storeSectionSchema = new Schema(
  {
    id: { type: String, required: true },
    type: { type: String, enum: STORE_SECTION_TYPES, required: true },
    settings: { type: Schema.Types.Mixed, required: true },
  },
  { _id: false, strict: 'throw', minimize: false },
);

export const storeHomepageSchema = new Schema(
  {
    sections: {
      type: [storeSectionSchema],
      default: [],
      validate: {
        validator: (value) => value.length <= STORE_SECTIONS_MAX,
        message: `A home page has at most ${STORE_SECTIONS_MAX} sections`,
      },
    },
  },
  { _id: false, strict: 'throw' },
);

/** S6c. One menu item: its words and a typed link (services/storeSections.js). */
export const storeNavItemSchema = new Schema(
  {
    label: { type: String, required: true, maxlength: STORE_NAVIGATION_LIMITS.labelMax },
    link: { type: Schema.Types.Mixed, required: true },
  },
  { _id: false, strict: 'throw', minimize: false },
);

const capped = (max, what) => ({
  type: [storeNavItemSchema],
  default: [],
  validate: { validator: (value) => value.length <= max, message: `At most ${max} ${what}` },
});

export const storeNavigationSchema = new Schema(
  {
    header: capped(STORE_NAVIGATION_LIMITS.headerMax, 'header links'),
    footer: capped(STORE_NAVIGATION_LIMITS.footerMax, 'footer links'),
  },
  { _id: false, strict: 'throw' },
);

/** S6c. The About page. Plain text with the same small formatting as a Rich text section. */
export const storeAboutSchema = new Schema(
  {
    heading: { type: String, maxlength: STORE_NAVIGATION_LIMITS.aboutHeadingMax, default: null },
    body: { type: String, required: true, maxlength: STORE_NAVIGATION_LIMITS.aboutBodyMax },
  },
  { _id: false, strict: 'throw' },
);

export const storePagesSchema = new Schema(
  { about: { type: storeAboutSchema, default: null } },
  { _id: false, strict: 'throw' },
);

export const storeConfigSchema = new Schema(
  {
    theme: { type: storeThemeSchema, default: () => ({}) },
    homepage: { type: storeHomepageSchema, default: () => ({}) },
    navigation: { type: storeNavigationSchema, default: () => ({}) },
    pages: { type: storePagesSchema, default: () => ({}) },
  },
  { _id: false, strict: 'throw' },
);
