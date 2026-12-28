import React, { createContext, useContext } from 'react';
import { colors, fonts, radius } from '../../ui/theme';

/**
 * ==========================================================================
 *  STORE THEMES (SaaS S6a) — the website's storeTheme.js, on a phone
 * ==========================================================================
 *
 * The server resolves every theme into exact values (brand and accent scales,
 * heading typeface, corner radii); the website sets them as CSS variables on
 * the store page's wrapper, and this app hands them to the store screen's own
 * components through `StoreThemeContext`. Screens outside a store (checkout,
 * account, admin) never read it, so they keep the marketplace's look.
 *
 * With no theme (none published, or the store builder switched off) every
 * value below is the platform's own.
 */

export type HeadingFont = 'bricolage' | 'figtree';
export type RadiusName = 'sharp' | 'soft' | 'round';
export type ThemePreset = 'classic' | 'fresh' | 'bold' | 'minimal';

/** A resolved theme, as `GET /stores/:slug` sends it (`store.theme`). */
export interface StoreTheme {
  preset: ThemePreset;
  headingFont: HeadingFont;
  radius: { name: RadiusName; control: number; card: number; panel: number };
  colors: { brand: string; onBrand: string; accent: string; onAccent: string; surface: string; ink: string };
  scale: { brand: Record<string, string>; accent: Record<string, string> };
}

/** The editor's resolved theme also carries the readability checks. */
export interface ContrastCheck {
  key: string;
  field: 'brand' | 'accent';
  label: string;
  ratio: number;
  min: number;
  ok: boolean;
}
export interface ResolvedTheme extends StoreTheme {
  contrast: ContrastCheck[];
  readable: boolean;
}

export const HEADING_FONT_LABELS: Record<HeadingFont, string> = { bricolage: 'Bricolage Grotesque', figtree: 'Figtree' };
export const RADIUS_LABELS: Record<RadiusName, string> = { sharp: 'Sharp', soft: 'Soft', round: 'Round' };

/** What the store screen draws with: the theme's values, or the platform's. */
export interface StoreLook {
  themed: boolean;
  preset: ThemePreset | null;
  brand: string;
  onBrand: string;
  brandDeep: string;
  brandSurface: string;
  brandBorder: string;
  accent: string;
  onAccent: string;
  headingFont: string;
  radius: { control: number; card: number; panel: number };
}

const PLATFORM_LOOK: StoreLook = {
  themed: false,
  preset: null,
  brand: colors.primary,
  onBrand: colors.onPrimary,
  brandDeep: colors.primaryDeep,
  brandSurface: colors.brandSurface,
  brandBorder: colors.brandBorder,
  accent: colors.accent,
  onAccent: colors.onAccent,
  headingFont: fonts.display,
  radius: { control: radius.md, card: radius.lg, panel: radius.xl },
};

/** The heading typeface's file (both ship with the app; see ui/fonts.ts). */
export const headingFontFamily = (font: HeadingFont | undefined) =>
  font === 'figtree' ? fonts.sansSemibold : fonts.display;

export function lookFor(theme: StoreTheme | null | undefined): StoreLook {
  if (!theme?.scale) return PLATFORM_LOOK;
  return {
    themed: true,
    preset: theme.preset,
    brand: theme.colors.brand,
    onBrand: theme.colors.onBrand,
    brandDeep: theme.scale.brand['800'] ?? theme.colors.brand,
    brandSurface: theme.scale.brand['50'] ?? PLATFORM_LOOK.brandSurface,
    brandBorder: theme.scale.brand['200'] ?? PLATFORM_LOOK.brandBorder,
    accent: theme.colors.accent,
    onAccent: theme.colors.onAccent,
    headingFont: headingFontFamily(theme.headingFont),
    radius: { control: theme.radius.control, card: theme.radius.card, panel: theme.radius.panel },
  };
}

const StoreThemeContext = createContext<StoreLook>(PLATFORM_LOOK);

/** Draws its children in a store's theme (or the platform look, with none). */
export function StoreThemeProvider({ theme, children }: { theme: StoreTheme | null | undefined; children: React.ReactNode }) {
  return React.createElement(StoreThemeContext.Provider, { value: lookFor(theme) }, children);
}

export const useStoreLook = () => useContext(StoreThemeContext);

/**
 * SaaS S6b. A main button in the store's colours: its brand, the deeper shade
 * when pressed, the text the server checked is readable on it, and its
 * corners. Nothing outside a themed store, so the button keeps the
 * marketplace's look. The website gets the same from the CSS variables its
 * StoreThemeProvider sets, which its Add to cart and quick view inherit.
 */
export function brandButton(look: StoreLook): { tint?: { bg: string; pressed: string; fg: string }; rounded?: number } {
  if (!look.themed) return {};
  return { tint: { bg: look.brand, pressed: look.brandDeep, fg: look.onBrand }, rounded: look.radius.control };
}

/** The store's accent for a chip (the discount), or nothing outside a themed store. */
export const accentChip = (look: StoreLook) => (look.themed ? { bg: look.accent, fg: look.onAccent } : undefined);
