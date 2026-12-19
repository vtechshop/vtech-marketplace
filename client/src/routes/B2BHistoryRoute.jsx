import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import PageLoader from '@/components/feedback/PageLoader';
import { useB2BHistoryAccess } from '@/features/b2b/useBusinessBuyerApplication';

/**
 * Phase 3 — the wholesale HISTORY pages (requests, quotations, orders,
 * disputes, conversations).
 *
 * Open to an account that may request quotes, and to one under business buyer
 * review (or refused, or withdrawn) — that is, holding `B2B_HISTORY_READ_OWN`
 * WITH an application on file. A shopper, seller or affiliate who never applied
 * is sent to /forbidden, as before Phase 3. The same rule as the server's
 * (middleware/b2bHistoryAccess.js), which decides regardless of this.
 *
 * `alsoAllow`: permissions that open the page on their own (conversations:
 * CHAT_READ, as before Phase 3).
 */
export function B2BHistoryRoute({ alsoAllow = [], children }) {
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const location = useLocation();
  const access = useB2BHistoryAccess({ alsoAllow });

  if (authLoading) return <PageLoader label="Checking your access…" />;
  if (!isAuthenticated) return <Navigate to="/login" replace state={{ from: location }} />;
  if (access.isLoading) return <PageLoader label="Checking your access…" />;
  if (!access.allowed) return <Navigate to="/forbidden" replace state={{ from: location }} />;

  return children ?? <Outlet />;
}

export default B2BHistoryRoute;
