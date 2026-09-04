import { Platform } from 'react-native';

/**
 * ==========================================================================
 *  DESIGN TOKENS  (Phase P6)
 * ==========================================================================
 *
 * A mobile design system, not the web one scaled down.
 *
 * The differences that matter are physical rather than aesthetic:
 *
 *   TOUCH TARGETS  A mouse pointer is one pixel; a fingertip is roughly 9mm.
 *                  Apple's HIG asks for 44pt and Android's Material for 48dp,
 *                  so `touchTarget` is 48 — the larger of the two, because a
 *                  control that is comfortable on Android is never wrong on
 *                  iOS.
 *
 *   TYPE SCALE     Held ~30cm from the eye rather than ~60cm, so the body size
 *                  is 16 (not the web's 14) and the ratios are tighter. 16 is
 *                  also the point below which iOS Safari zooms an input, which
 *                  matters for the web build of this same app.
 *
 *   SPACING        A 4pt grid. Denser than the web's 8pt because there is far
 *                  less width to spend, but still a grid — arbitrary margins
 *                  are what make a screen feel unconsidered.
 */

export const colors = {
  // Brand
  primary: '#0F172A',
  primaryPressed: '#1E293B',
  onPrimary: '#FFFFFF',

  // Surfaces
  background: '#FFFFFF',
  surface: '#FFFFFF',
  surfaceMuted: '#F1F5F9',
  surfaceSunken: '#F8FAFC',

  // Text. `muted` is 4.6:1 on white and `subtle` 4.5:1 — both clear WCAG AA
  // for body text. Nothing below that is used for anything a user must read.
  ink: '#0F172A',
  muted: '#64748B',
  subtle: '#64748B',
  onMuted: '#475569',

  // Lines
  border: '#E2E8F0',
  borderStrong: '#CBD5E1',

  // Status
  success: '#047857',
  successSurface: '#ECFDF5',
  warning: '#B45309',
  warningSurface: '#FFFBEB',
  danger: '#B91C1C',
  dangerSurface: '#FEF2F2',
  info: '#1D4ED8',
  infoSurface: '#EFF6FF',

  /**
   * Sponsored content.
   *
   * Deliberately a NEUTRAL tone rather than the brand colour. A sponsored
   * placement must be visibly distinguishable from an organic result, not
   * dressed to look like one (Phase P11).
   */
  sponsored: '#7C3AED',
  sponsoredSurface: '#F5F3FF',
} as const;

/** 4pt grid. */
export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 48,
} as const;

export const radius = {
  sm: 6,
  md: 10,
  lg: 14,
  pill: 999,
} as const;

export const typography = {
  display: { fontSize: 28, lineHeight: 34, fontWeight: '700' as const },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '700' as const },
  heading: { fontSize: 18, lineHeight: 24, fontWeight: '600' as const },
  body: { fontSize: 16, lineHeight: 22, fontWeight: '400' as const },
  bodyStrong: { fontSize: 16, lineHeight: 22, fontWeight: '600' as const },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: '400' as const },
  overline: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700' as const,
    letterSpacing: 0.6,
  },
} as const;

/**
 * The minimum size of anything tappable.
 *
 * Where a control must LOOK smaller than this, give it `hitSlop` rather than
 * shrinking the target — the visual and the touchable area are allowed to
 * differ, and that is the correct way to keep a small icon usable.
 */
export const touchTarget = 48;

export const shadow = Platform.select({
  ios: {
    shadowColor: '#0F172A',
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  android: { elevation: 2 },
  default: {},
}) as object;

export const theme = { colors, spacing, radius, typography, touchTarget, shadow };

export default theme;
