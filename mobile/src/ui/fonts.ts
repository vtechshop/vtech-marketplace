/**
 * The website's two typefaces, as files a phone can load.
 *
 *   Bricolage Grotesque   headings  (`--font-display`)
 *   Figtree               text      (`--font-sans`)
 *
 * The website ships them as variable `woff2`, which a native app cannot read,
 * so these are the same families' static cuts (SIL Open Font License — the
 * licences sit beside the files in `assets/fonts`). Only the weights the
 * design uses are here.
 *
 * Kept apart from `theme.ts` so the tokens can be imported without pulling the
 * font files in with them. The root layout loads this map once, before the
 * first screen is drawn.
 */
export const fontFiles = {
  Figtree_400Regular: require('../../assets/fonts/Figtree_400Regular.ttf'),
  Figtree_500Medium: require('../../assets/fonts/Figtree_500Medium.ttf'),
  Figtree_600SemiBold: require('../../assets/fonts/Figtree_600SemiBold.ttf'),
  Figtree_700Bold: require('../../assets/fonts/Figtree_700Bold.ttf'),
  BricolageGrotesque_600SemiBold: require('../../assets/fonts/BricolageGrotesque_600SemiBold.ttf'),
  BricolageGrotesque_700Bold: require('../../assets/fonts/BricolageGrotesque_700Bold.ttf'),
} as const;
