import { Link, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { useMySeller } from '@/features/vendor/useVendor';
import { useAffiliateProfile } from '@/features/affiliate/useAffiliate';
import { WORKSPACE_GUARD_MESSAGES, accountTypeOf, workspaceAccess } from '@/lib/accountType';
import { Container } from '@/components/layout/Container';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import PageLoader from '@/components/feedback/PageLoader';

const within = (pathname, base) => pathname === base || pathname.startsWith(`${base}/`);

/**
 * ONE ACCOUNT, ONE ACCOUNT TYPE — at the address bar, not only in the menu.
 *
 * Wraps every signed-in route (router.jsx, inside `ProtectedRoute`) and looks
 * only at /vendor and /affiliate, so hiding a menu item is never the whole
 * story: typing the address of the other account type's pages shows the
 * server's own refusal in their place.
 *
 *   /vendor/*     an Affiliate account, or an affiliate applicant the server
 *                 would refuse a seller registration (PENDING, ACTIVE, SUSPENDED)
 *   /affiliate/*  a seller account; a legacy Vendor + Affiliate account sees the
 *                 review notice instead — no affiliate figures, no actions
 *
 * Who is turned away is `workspaceAccess` (lib/accountType.js), the same rule
 * the Workspaces menu and the app use. It grants nothing and protects no data:
 * the server authorises every request on these pages regardless.
 *
 * The account's type comes from the user alone for Admin, Vendor and Affiliate.
 * A Customer or Business buyer is decided by `GET /vendor/me` and
 * `GET /affiliate/me`, so for them the page waits for both; a FAILED lookup is
 * not treated as a refusal — the page renders and the server answers for itself.
 */
export function WorkspaceGuard({ children }) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const sellerQuery = useMySeller();
  const affiliateQuery = useAffiliateProfile();

  const inSeller = within(pathname, '/vendor');
  const inAffiliate = within(pathname, '/affiliate');
  const passThrough = children ?? <Outlet />;
  if (!inSeller && !inAffiliate) return passThrough;

  const type = accountTypeOf(user);
  const needsLookups = type === 'CUSTOMER' || type === 'B2B_BUYER';
  if (needsLookups && (sellerQuery.isPending || affiliateQuery.isPending)) {
    return <PageLoader label="Checking your account…" />;
  }

  const sellerData = sellerQuery.data;
  const affiliateData = affiliateQuery.data;
  const access = workspaceAccess(user, {
    isSeller: sellerData?.isSeller ?? Boolean(sellerData?.seller),
    affiliateRecord: affiliateData?.isRegistered ? affiliateData.affiliate : null,
  });

  if (inSeller && access.sellerBlocked) {
    return <WorkspaceNotice message={WORKSPACE_GUARD_MESSAGES.AFFILIATE_CANNOT_SELL} />;
  }
  if (inAffiliate && access.affiliateBlocked) {
    return <WorkspaceNotice message={WORKSPACE_GUARD_MESSAGES[access.affiliateBlocked]} />;
  }
  return passThrough;
}

function WorkspaceNotice({ message }) {
  return (
    <Container className="flex flex-col gap-4 py-8">
      <Alert tone="info" data-testid="workspace-guard">
        {message}
      </Alert>
      <div>
        <Link to="/dashboard">
          <Button variant="secondary">Back to dashboard</Button>
        </Link>
      </div>
    </Container>
  );
}

export default WorkspaceGuard;
