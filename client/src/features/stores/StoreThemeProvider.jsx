import { themeStyle } from '@/features/stores/storeTheme';
import { StoreThemeContext } from '@/features/stores/storeThemeContext';

/**
 * SaaS S6a. Draws its children in a store's theme. With no theme (none
 * published, or the store builder switched off) it changes nothing.
 *
 * S6b. Also hands the theme down through `useStoreTheme`, so a part of the
 * store page that draws itself somewhere else in the page — the quick view,
 * a dialog — can put the same theme on its own root and never fall back to
 * the marketplace's look because of where it sits in the document
 * (storeThemeContext.js).
 */
export function StoreThemeProvider({ theme, children, className, ...rest }) {
  return (
    <StoreThemeContext.Provider value={theme?.scale ? theme : null}>
      <div
        className={className}
        style={themeStyle(theme)}
        data-store-theme={theme?.preset ?? undefined}
        {...rest}
      >
        {children}
      </div>
    </StoreThemeContext.Provider>
  );
}
