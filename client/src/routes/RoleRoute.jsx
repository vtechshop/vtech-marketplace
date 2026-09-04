import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import PageLoader from '@/components/feedback/PageLoader';

/**
 * Authorisation gate. Runs after authentication has been established.
 *
 * Accepts either shape:
 *   <RoleRoute roles={[ROLES.ADMIN]} />
 *   <RoleRoute permissions={[PERMISSIONS.CATALOG_MANAGE]} />
 *
 * Prefer `permissions` — it matches how the backend guards the matching
 * endpoint, so the UI and the API cannot drift apart.
 *
 * This decides what is RENDERED, nothing more. The user can edit their own
 * JavaScript; the server authorises every request independently. Never rely on
 * this component to keep data safe.
 */
export function RoleRoute({ roles = [], permissions = [], requireAll = false, children }) {
  const { isLoading, isAuthenticated, hasRole, hasPermission, hasAnyPermission } = useAuth();
  const location = useLocation();

  if (isLoading) return <PageLoader label="Checking your access…" />;

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  const roleOk = roles.length === 0 || hasRole(roles);
  const permissionOk =
    permissions.length === 0 ||
    (requireAll ? hasPermission(permissions) : hasAnyPermission(permissions));

  if (!roleOk || !permissionOk) {
    return <Navigate to="/forbidden" replace state={{ from: location }} />;
  }

  return children ?? <Outlet />;
}

export default RoleRoute;
