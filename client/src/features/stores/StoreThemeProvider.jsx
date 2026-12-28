import { themeStyle } from '@/features/stores/storeTheme';

/**
 * SaaS S6a. Draws its children in a store's theme. With no theme (none
 * published, or the store builder switched off) it changes nothing.
 */
export function StoreThemeProvider({ theme, children, className, ...rest }) {
  return (
    <div
      className={className}
      style={themeStyle(theme)}
      data-store-theme={theme?.preset ?? undefined}
      {...rest}
    >
      {children}
    </div>
  );
}
