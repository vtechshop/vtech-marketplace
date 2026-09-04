import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import PageLoader from '@/components/feedback/PageLoader';

/**
 * The inverse of ProtectedRoute: for /login and /register.
 *
 * Keeps a signed-in user from landing on the login form, and honours the
 * `from` location so a redirected deep link resumes after signing in.
 */
export function GuestRoute({ children, redirectTo = '/dashboard' }) {
  const { isLoading, isAuthenticated } = useAuth();
  const location = useLocation();

  if (isLoading) return <PageLoader />;

  if (isAuthenticated) {
    const target = location.state?.from?.pathname ?? redirectTo;
    return <Navigate to={target} replace />;
  }

  return children ?? <Outlet />;
}

export default GuestRoute;
