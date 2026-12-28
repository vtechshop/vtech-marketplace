import { describe, it, expect } from 'vitest';
import { contrastRatio, hexToOklch, oklchToHex, parseHex } from '../../src/utils/color.js';
import {
  normalizeTheme,
  presetCatalogue,
  resolveTheme,
  themeProblems,
} from '../../src/services/storeTheme.js';
import { STORE_THEME_PRESETS, WCAG_AA_TEXT } from '../../src/constants/storeThemes.js';

/**
 * SaaS S6a. The colour arithmetic behind store themes, with no database.
 */

describe('colour arithmetic', () => {
  it('measures WCAG contrast', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    // The platform's own: white on brand-600, muted text on white.
    expect(contrastRatio('#ffffff', '#00716c')).toBeGreaterThan(WCAG_AA_TEXT);
    expect(contrastRatio('#5a6667', '#ffffff')).toBeCloseTo(5.9, 1);
    expect(contrastRatio('nope', '#ffffff')).toBeNull();
  });

  it('round-trips hex through OKLCH', () => {
    for (const hex of ['#00716c', '#f6ae2f', '#6d28d9', '#262626', '#ffffff', '#000000']) {
      expect(oklchToHex(hexToOklch(hex))).toBe(hex);
    }
  });

  it('maps a colour outside sRGB back inside, keeping lightness and hue', () => {
    const out = oklchToHex({ l: 0.7, c: 0.5, h: 150 });
    expect(parseHex(out)).not.toBeNull();
    const back = hexToOklch(out);
    expect(back.l).toBeCloseTo(0.7, 1);
    expect(Math.abs(back.h - 150)).toBeLessThan(4);
  });
});

describe('themes', () => {
  it('every preset is readable', () => {
    for (const name of Object.keys(STORE_THEME_PRESETS)) {
      const theme = resolveTheme({ preset: name });
      expect(theme.readable, name).toBe(true);
      expect(themeProblems({ preset: name }), name).toEqual([]);
    }
  });

  it('the seller’s colours anchor the scales, which run light to dark', () => {
    const theme = resolveTheme({ preset: 'classic', brand: '#1d4ed8', accent: '#fcd34d' });
    expect(theme.scale.brand['600']).toBe('#1d4ed8');
    expect(theme.scale.accent['400']).toBe('#fcd34d');
    for (const scale of [theme.scale.brand, theme.scale.accent]) {
      const lightness = Object.keys(scale)
        .map(Number)
        .sort((a, b) => a - b)
        .map((stop) => hexToOklch(scale[stop]).l);
      for (let i = 1; i < lightness.length; i += 1) {
        expect(lightness[i]).toBeLessThan(lightness[i - 1]);
      }
    }
  });

  it('keeps the platform surface and ink whatever the preset', () => {
    for (const name of Object.keys(STORE_THEME_PRESETS)) {
      const { colors } = resolveTheme({ preset: name, brand: '#123456' });
      expect(colors.surface).toBe('#ffffff');
      expect(colors.ink).toBe('#121e1f');
      expect(colors.onBrand).toBe('#ffffff');
    }
  });

  it('names each unreadable pairing against the setting to change', () => {
    const problems = themeProblems({ preset: 'classic', brand: '#ffff00', accent: '#000080' });
    expect(new Set(problems.map((problem) => problem.field))).toEqual(
      new Set(['theme.brand', 'theme.accent']),
    );
    expect(problems[0].message).toMatch(/:1, and needs at least 4\.5:1\./);
  });

  it('reads junk as the preset’s own values', () => {
    expect(
      normalizeTheme({ preset: 'x', brand: 'red', accent: '#ABCDEF', headingFont: 'z', radius: 9 }),
    ).toEqual({
      preset: 'classic',
      brand: null,
      accent: '#abcdef',
      headingFont: null,
      radius: null,
    });
    expect(normalizeTheme(undefined).preset).toBe('classic');
  });

  it('offers the four presets, each resolved', () => {
    const catalogue = presetCatalogue();
    expect(catalogue.map((entry) => entry.name)).toEqual(['classic', 'fresh', 'bold', 'minimal']);
    for (const entry of catalogue) {
      expect(entry.tokens.colors.brand).toBe(entry.defaults.brand);
      expect(entry.tokens.radius.name).toBe(entry.defaults.radius);
    }
  });
});
