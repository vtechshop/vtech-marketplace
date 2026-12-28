/**
 * SaaS S6a. A store's theme, as CSS custom properties.
 *
 * The server resolves every theme into exact values (brand and accent scales,
 * heading typeface, corner radii). Tailwind v4 utilities read the same custom
 * properties the platform's own tokens define (`bg-brand-600` is
 * `var(--color-brand-600)`), so setting them on the store page's wrapper
 * re-colours everything inside it, and nothing outside: checkout, the account
 * pages and admin keep the marketplace's look.
 */

/** The self-hosted typefaces a store may use for headings (server: STORE_HEADING_FONTS). */
export const HEADING_FONT_STACKS = {
  bricolage:
    "'Bricolage Grotesque Variable', 'Figtree Variable', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
  figtree: "'Figtree Variable', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
};

export const HEADING_FONT_LABELS = { bricolage: 'Bricolage Grotesque', figtree: 'Figtree' };
export const RADIUS_LABELS = { sharp: 'Sharp', soft: 'Soft', round: 'Round' };

/** The style object for a resolved theme, or undefined for none (the marketplace look). */
export function themeStyle(theme) {
  if (!theme?.scale) return undefined;
  const style = {};
  for (const [stop, value] of Object.entries(theme.scale.brand ?? {})) style[`--color-brand-${stop}`] = value;
  for (const [stop, value] of Object.entries(theme.scale.accent ?? {})) style[`--color-accent-${stop}`] = value;
  const stack = HEADING_FONT_STACKS[theme.headingFont];
  if (stack) style['--font-display'] = stack;
  if (theme.radius) {
    style['--radius-xl'] = `${theme.radius.control}px`;
    style['--radius-2xl'] = `${theme.radius.card}px`;
    style['--radius-card'] = `${theme.radius.card}px`;
    style['--radius-3xl'] = `${theme.radius.panel}px`;
  }
  return style;
}
