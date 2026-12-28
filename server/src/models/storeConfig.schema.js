import mongoose from 'mongoose';
import {
  DEFAULT_STORE_THEME_PRESET,
  HEX_COLOR_PATTERN,
  STORE_HEADING_FONTS,
  STORE_RADIUS_NAMES,
  STORE_THEME_PRESET_NAMES,
} from '../constants/storeThemes.js';

/**
 * SaaS S6a. A store page's design, as stored: the draft a seller edits, the
 * copy shoppers see, and every published revision use this one shape.
 *
 * Only the theme in S6a. Sections, navigation and pages arrive in S6b and
 * S6c; `strict: 'throw'` refuses them until then. Never HTML, never a URL.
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

export const storeConfigSchema = new Schema(
  {
    theme: { type: storeThemeSchema, default: () => ({}) },
  },
  { _id: false, strict: 'throw' },
);
