import { createContext, useContext } from 'react';

/**
 * SaaS S6b. The store theme in force below a StoreThemeProvider, or null (the
 * marketplace's look). Parts of a store page that draw themselves elsewhere in
 * the document (the quick view) put the same theme on their own root.
 */
export const StoreThemeContext = createContext(null);

export const useStoreTheme = () => useContext(StoreThemeContext);
