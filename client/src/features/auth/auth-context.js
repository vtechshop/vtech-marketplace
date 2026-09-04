import { createContext } from 'react';

/**
 * Lives in its own module, separate from the provider component.
 *
 * A file that exports both a component and a non-component breaks React Fast
 * Refresh: editing the provider would remount the whole tree and drop the
 * session during development. Splitting them keeps hot reload working.
 *
 * Consume it through `useAuth()` rather than importing this directly.
 */
export const AuthContext = createContext(null);

export default AuthContext;
