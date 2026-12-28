import {
  DEFAULT_STORE_THEME_PRESET,
  HEX_COLOR_PATTERN,
  PLATFORM_INK,
  PLATFORM_SURFACE,
  STORE_HEADING_FONTS,
  STORE_RADII,
  STORE_THEME_CONTRAST,
  STORE_THEME_PRESETS,
} from '../constants/storeThemes.js';
import { contrastRatio, hexToOklch, oklchToHex } from '../utils/color.js';

/**
 * ==========================================================================
 *  STORE THEMES (SaaS S6a): from a seller's choices to exact colours
 * ==========================================================================
 *
 * Pure functions, no database. `resolveTheme` is what the website and the app
 * draw with: the brand colour becomes a full 50–950 scale shaped like the
 * marketplace's own (so every `bg-brand-50` and `text-brand-700` on a store
 * page has a sensible value), the accent the same, and every pairing a page
 * uses is measured against WCAG AA.
 */

/** The marketplace's own scales: OKLCH lightness and chroma per stop (client/src/styles/index.css). */
const BRAND_STOPS = Object.freeze({
  50: [0.975, 0.017],
  100: [0.945, 0.036],
  200: [0.885, 0.066],
  300: [0.8, 0.095],
  400: [0.69, 0.11],
  500: [0.585, 0.108],
  600: [0.49, 0.094],
  700: [0.425, 0.08],
  800: [0.36, 0.066],
  900: [0.295, 0.052],
  950: [0.225, 0.038],
});
/** The seller's brand colour IS stop 600 (buttons, links). */
const BRAND_ANCHOR = 600;

const ACCENT_STOPS = Object.freeze({
  50: [0.975, 0.028],
  100: [0.94, 0.065],
  300: [0.86, 0.13],
  400: [0.8, 0.155],
  600: [0.64, 0.15],
  800: [0.44, 0.1],
});
/** The seller's accent IS stop 400 (the discount chip). */
const ACCENT_ANCHOR = 400;

/**
 * A scale through `seed`, shaped like `stops`. Lighter stops are spread between
 * the seed and white in the platform's proportions, darker ones between the
 * seed and black, so the scale is always light-to-dark whatever the seed.
 */
function scaleFrom(seed, stops, anchor) {
  const base = hexToOklch(seed);
  const [anchorL, anchorC] = stops[anchor];
  const scale = {};
  for (const [stop, [l, c]] of Object.entries(stops)) {
    if (Number(stop) === anchor) {
      scale[stop] = seed.toLowerCase();
      continue;
    }
    const lightness =
      l > anchorL
        ? base.l + ((l - anchorL) * (1 - base.l)) / (1 - anchorL)
        : (l * base.l) / anchorL;
    scale[stop] = oklchToHex({ l: lightness, c: base.c * (c / anchorC), h: base.h });
  }
  return scale;
}

const isHex = (value) => typeof value === 'string' && HEX_COLOR_PATTERN.test(value);

/**
 * A theme as stored: the preset, and each override or null. Anything not
 * allowed becomes null (the preset's value), so a stored theme always reads.
 */
export function normalizeTheme(input = {}) {
  const preset = Object.hasOwn(STORE_THEME_PRESETS, input?.preset)
    ? input.preset
    : DEFAULT_STORE_THEME_PRESET;
  return {
    preset,
    brand: isHex(input?.brand) ? input.brand.toLowerCase() : null,
    accent: isHex(input?.accent) ? input.accent.toLowerCase() : null,
    headingFont: STORE_HEADING_FONTS.includes(input?.headingFont) ? input.headingFont : null,
    radius: Object.hasOwn(STORE_RADII, input?.radius) ? input.radius : null,
  };
}

/** Every colour, typeface and radius a store page draws with. */
export function resolveTheme(input = {}) {
  const theme = normalizeTheme(input);
  const preset = STORE_THEME_PRESETS[theme.preset];
  const brand = theme.brand ?? preset.brand;
  const accent = theme.accent ?? preset.accent;
  const radiusName = theme.radius ?? preset.radius;

  const brandScale = scaleFrom(brand, BRAND_STOPS, BRAND_ANCHOR);
  const accentScale = scaleFrom(accent, ACCENT_STOPS, ACCENT_ANCHOR);
  const colors = {
    brand,
    onBrand: PLATFORM_SURFACE,
    accent,
    onAccent: PLATFORM_INK,
    surface: PLATFORM_SURFACE,
    ink: PLATFORM_INK,
  };

  const tokens = {
    ...colors,
    brand700: brandScale[700],
    brand50: brandScale[50],
    accent800: accentScale[800],
    accent50: accentScale[50],
  };
  const contrast = STORE_THEME_CONTRAST.map((check) => {
    const ratio = contrastRatio(tokens[check.fg], tokens[check.bg]);
    return {
      key: check.key,
      field: check.field,
      label: check.label,
      ratio: Math.floor(ratio * 100) / 100,
      min: check.min,
      ok: ratio >= check.min,
    };
  });

  return {
    preset: theme.preset,
    headingFont: theme.headingFont ?? preset.headingFont,
    radius: { name: radiusName, ...STORE_RADII[radiusName] },
    colors,
    scale: { brand: brandScale, accent: accentScale },
    contrast,
    readable: contrast.every((check) => check.ok),
  };
}

/** The checks a theme fails, for a 422 the editor can show beside each colour. */
export function themeProblems(input) {
  return resolveTheme(input)
    .contrast.filter((check) => !check.ok)
    .map((check) => ({
      field: `theme.${check.field}`,
      message: `Not readable enough: ${check.label} is ${check.ratio.toFixed(2)}:1, and needs at least ${check.min}:1.`,
    }));
}

/** The presets as the editor offers them, each fully resolved. */
export function presetCatalogue() {
  return Object.entries(STORE_THEME_PRESETS).map(([name, preset]) => ({
    name,
    label: preset.label,
    description: preset.description,
    defaults: {
      brand: preset.brand,
      accent: preset.accent,
      headingFont: preset.headingFont,
      radius: preset.radius,
    },
    tokens: resolveTheme({ preset: name }),
  }));
}

export default { normalizeTheme, resolveTheme, themeProblems, presetCatalogue };
