import { Platform } from 'react-native';

/**
 * ==========================================================================
 *  DESIGN TOKENS
 * ==========================================================================
 *
 * THE WEBSITE'S DESIGN SYSTEM, ON A PHONE.
 *
 * These are the same tokens as `client/src/styles/index.css` — the teal brand,
 * the amber accent, the teal-tinted neutrals, the ten-point card — because this
 * app and the website are one marketplace and have to look like it. The web
 * values are written in OKLCH, which React Native cannot read, so each is given
 * here as the sRGB hex it resolves to, with the web token it came from beside
 * it. A value that is not a web token does not belong in this file.
 *
 * What is ADAPTED rather than copied is what a hand needs and a mouse does not:
 *
 *   TOUCH TARGETS  A pointer is one pixel; a fingertip is about 9mm. The web's
 *                  default button is 44px high and its large one 48; here the
 *                  default is the large one (`touchTarget`), and the web's 44
 *                  is the compact size, for a control inside something narrow.
 *
 *   TYPE SCALE     Held ~30cm from the eye rather than ~60cm, so body text is
 *                  16 where the web's is 14. The HIERARCHY is the web's: the
 *                  same weights, the same steps between heading and body, the
 *                  same small uppercase label.
 *
 *   SPACING        The web's 4px grid.
 *
 * ---------------------------------------------------------------------------
 * THE TYPEFACES
 * ---------------------------------------------------------------------------
 * The website sets headings in Bricolage Grotesque and text in Figtree, and so
 * does this app. A native app ships a typeface as one FILE PER WEIGHT, so a
 * weight is chosen by NAME — `fontFamilyFor` below is the one place that maps
 * "semibold text" to the file that is semibold Figtree. The files are in
 * `assets/fonts` and are loaded by the root layout (`ui/fonts.ts`). If they
 * ever fail to load, the platform's own typeface is used at the same sizes and
 * weights, so the hierarchy survives and only the letterforms differ.
 */

export const colors = {
  // Brand — `--color-brand-*`
  primary: '#00716c', // brand-600: buttons, links, the selected state
  primaryPressed: '#005c59', // brand-700
  primaryDeep: '#004846', // brand-800: text on a brand tint
  onPrimary: '#FFFFFF',
  brandSurface: '#ebfbf9', // brand-50
  brandSurfaceStrong: '#d3f5f2', // brand-100
  brandBorder: '#a6e8e3', // brand-200

  // Accent — `--color-accent-*`. The discount chip, and little else.
  accent: '#f6ae2f', // accent-400
  accentSurface: '#ffe9ba', // accent-100
  onAccent: '#121e1f', // ink: the web sets accent chips in ink, not white

  // Wholesale — `--color-trade-*`. Marks the trade side of the marketplace.
  trade: '#2a4765', // trade-700
  tradeSurface: '#f1f6fb', // trade-50
  tradeBorder: '#c5d7e7', // trade-200
  // The workspace cards on Profile: a raised row and a hairline on a dark ground.
  primaryDeepRaised: '#0b5653', // on primaryDeep
  primaryDeepLine: '#1d6763', // on primaryDeep
  tradeRaised: '#3b5a7b', // on trade
  tradeLine: '#4d6a88', // on trade

  // Surfaces — `--color-surface*`
  background: '#f5f8f8', // surface-muted: the page behind the cards
  surface: '#FFFFFF',
  surfaceMuted: '#f5f8f8',
  surfaceSunken: '#ecf1f1',

  // Text — `--color-ink`, `--color-ink-soft`, `--color-muted`.
  // `muted` on white is 5.9:1, clear of WCAG AA for body text.
  ink: '#121e1f',
  inkSoft: '#364244',
  muted: '#5a6667',
  subtle: '#5a6667',
  onMuted: '#364244',

  // Lines — `--color-border-*`
  border: '#dee4e4',
  borderStrong: '#c1cbca',

  // Status — `--color-success|warning|danger`, with the web badge's tints:
  // the colour at 10% for the fill and about 20% for the border.
  success: '#1c7d43',
  successSurface: '#e8f2ec',
  successBorder: '#cde2d6',
  warning: '#a86012',
  warningSurface: '#f6efe7',
  warningBorder: '#ecdccb',
  danger: '#c92a28',
  dangerSurface: '#faeaea',
  dangerBorder: '#f3d0d0',

  // Informational. The web has no separate "info" hue: it uses the brand tint.
  info: '#004846',
  infoSurface: '#ebfbf9',
  infoBorder: '#a6e8e3',

  // A paid placement. Deliberately NOT the brand colour, so that an
  // advertisement can never be mistaken for the marketplace's own voice.
  sponsored: '#7c4014', // accent-800
  sponsoredSurface: '#ffe9ba', // accent-100
  sponsoredBorder: '#f6ae2f',

  // Behind a dialog.
  scrim: 'rgba(18, 30, 31, 0.45)',
} as const;

/** The web's 4px grid. */
export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 48,
} as const;

/**
 * `--radius-*`. The web rounds a control by 8, a card by 10 and a badge by 6.
 */
export const radius = {
  sm: 6, // badge, chip
  md: 8, // button, input
  lg: 10, // card
  xl: 14, // sheet, dialog
  pill: 999,
} as const;

/**
 * The typefaces. See the note at the top.
 *
 *   display  Bricolage Grotesque — headings
 *   sans     Figtree — everything else
 */
export const fonts = {
  display: 'BricolageGrotesque_600SemiBold',
  displayBold: 'BricolageGrotesque_700Bold',
  sans: 'Figtree_400Regular',
  sansMedium: 'Figtree_500Medium',
  sansSemibold: 'Figtree_600SemiBold',
  sansBold: 'Figtree_700Bold',
} as const;

type Weight = string | number | undefined;

/**
 * The file for a weight.
 *
 * Headings have two cuts (semibold, bold); text has four. A weight between two
 * cuts takes the lighter one, as a browser would.
 */
export function fontFamilyFor(kind: 'display' | 'sans', weight: Weight): string {
  const n = weight === 'bold' ? 700 : weight === 'normal' || weight == null ? 400 : Number(weight) || 400;
  if (kind === 'display') return n >= 700 ? fonts.displayBold : fonts.display;
  if (n >= 700) return fonts.sansBold;
  if (n >= 600) return fonts.sansSemibold;
  if (n >= 500) return fonts.sansMedium;
  return fonts.sans;
}

const display = { fontFamily: fonts.display };
const sans = { fontFamily: fonts.sans };
const sansSemibold = { fontFamily: fonts.sansSemibold };

/**
 * The web's hierarchy: a semibold display face for headings, a regular text
 * face for reading, and a small, wide, uppercase label for the line above a
 * name.
 */
export const typography = {
  display: { ...display, fontSize: 28, lineHeight: 34, fontWeight: '600' as const, letterSpacing: -0.4 },
  title: { ...display, fontSize: 22, lineHeight: 28, fontWeight: '600' as const, letterSpacing: -0.2 },
  heading: { ...display, fontSize: 17, lineHeight: 24, fontWeight: '600' as const },
  body: { ...sans, fontSize: 16, lineHeight: 22, fontWeight: '400' as const },
  bodyStrong: { ...sansSemibold, fontSize: 16, lineHeight: 22, fontWeight: '600' as const },
  small: { ...sans, fontSize: 14, lineHeight: 20, fontWeight: '400' as const },
  smallStrong: { ...sansSemibold, fontSize: 14, lineHeight: 20, fontWeight: '600' as const },
  caption: { ...sans, fontSize: 13, lineHeight: 18, fontWeight: '400' as const },
  overline: {
    ...sansSemibold,
    fontSize: 11,
    lineHeight: 16,
    fontWeight: '600' as const,
    letterSpacing: 0.9,
  },
} as const;

/** The default control height: the web's large button. */
export const touchTarget = 48;
/** The compact control height: the web's default button and input. */
export const controlCompact = 44;

/**
 * `--shadow-soft`: barely there. A card is separated from the page by its
 * border; the shadow only lifts it a little.
 */
export const shadow = Platform.select({
  ios: {
    shadowColor: '#121e1f',
    shadowOpacity: 0.05,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 1 },
  },
  android: { elevation: 1 },
  default: {},
}) as object;

export const theme = { colors, spacing, radius, typography, fonts, touchTarget, controlCompact, shadow };

export default theme;
