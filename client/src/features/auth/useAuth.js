import { useContext } from 'react';
import { AuthContext } from './auth-context';

/**
 * Access the auth session.
 *
 * Throws when used outside AuthProvider so a missing provider surfaces as a
 * clear message instead of `cannot read property 'user' of null`.
 */
export function useAuth() {
  const context = useContext(AuthContext);

  if (context === null) {
    throw new Error('useAuth must be used inside an <AuthProvider>');
  }

  return context;
}

export default useAuth;
