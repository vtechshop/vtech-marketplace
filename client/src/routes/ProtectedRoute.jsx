import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import PageLoader from '@/components/feedback/PageLoader';

/**
 * Gate for any route that needs a signed-in user.
 *
 * Waiting on `isLoading` is the important part: on a hard page load the access
 * token is gone and the session is still being restored from the refresh
 * cookie. Redirecting during that window would throw signed-in users out of
 * their own deep links on every refresh.
 *
 * The attempted location is stashed in navigation state so the login page can
 * send the user back where they were going.
 */
export function ProtectedRoute({ children }) {
  const { isLoading, isAuthenticated } = useAuth();
  const location = useLocation();

  if (isLoading) return <PageLoader label="Checking your session…" />;

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  return children ?? <Outlet />;
}

export default ProtectedRoute;
