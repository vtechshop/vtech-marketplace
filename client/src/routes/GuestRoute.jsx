import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import PageLoader from '@/components/feedback/PageLoader';
import { returnPath } from '@/features/auth/returnPath';

/**
 * The inverse of ProtectedRoute: for /login and /register.
 *
 * Keeps a signed-in user from landing on the login form, and honours the
 * `from` location so a redirected deep link resumes after signing in.
 */
export function GuestRoute({ children, redirectTo = '/dashboard' }) {
  const { isLoading, isAuthenticated, user } = useAuth();
  const location = useLocation();

  if (isLoading) return <PageLoader />;

  if (isAuthenticated) {
    // Back to the deep link only for the account it belonged to (see returnPath).
    return <Navigate to={returnPath(location.state, user, redirectTo)} replace />;
  }

  return children ?? <Outlet />;
}

export default GuestRoute;
