import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useMySeller } from '@/features/vendor/useVendor';
import PageLoader from '@/components/feedback/PageLoader';

/**
 * Seller workspace gate. Composed INSIDE `RoleRoute`, never instead of it.
 *
 * `RoleRoute` asks what the token permits. That is the right question for an
 * endpoint, and the wrong one for a workspace, because the two answers came
 * apart: a VENDOR role carries every seller permission, and carrying them is
 * not the same as being a registered seller. An account that held the role with
 * no SellerProfile behind it was shown the whole seller portal and then refused
 * by every vendor API — told it was a vendor by one half of the system and that
 * it was not by the other.
 *
 * So identity comes from the ONE place that actually knows: `GET /vendor/me`,
 * which answers `isSeller` for any signed-in user. It is the same query the
 * Become-a-seller page already runs, so this gate is usually free — React Query
 * serves it from cache.
 *
 * `isSeller: false` is not an error and not a denial. It means "you have not
 * registered to sell yet", and the honest destination is the page that lets you
 * do that — not `/forbidden`, which would tell a would-be seller they are not
 * allowed rather than that they have not started.
 *
 * A LOADING or FAILED lookup is NOT treated as "not a seller". Only a definite
 * negative redirects; a network blip lets the page render and fail on its own
 * terms, which is honest about what went wrong. Nothing here protects data —
 * the server authorises every request independently, and a seller who is
 * PENDING or SUSPENDED is still refused there.
 */
export function SellerRoute({ children }) {
  const { data, isPending, isError } = useMySeller();
  const location = useLocation();

  if (isPending) return <PageLoader label="Checking your seller account…" />;

  // `isSeller` is authoritative; the fallback covers an older response shape
  // that carried only the profile.
  const isSeller = data?.isSeller ?? Boolean(data?.seller);

  if (!isError && !isSeller) {
    return <Navigate to="/vendor" replace state={{ from: location }} />;
  }

  return children ?? <Outlet />;
}

export default SellerRoute;
