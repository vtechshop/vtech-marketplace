import { useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';

/**
 * Where each mode opens: that mode's HOME, not its catalogue.
 *
 * Choosing a mode is entering a side of the marketplace, so it lands where
 * that side starts — the storefront home, or the wholesale sourcing home —
 * and the buyer goes on to the catalogue from there. Sending them straight to
 * a listing made the control read as a filter over the page they were on.
 * Both routes already exist.
 */
export const SHOPPING_DESTINATION = Object.freeze({ retail: '/', b2b: '/b2b' });

/** Workspaces that are not shopping: the switch stays out of them. */
const WORKSPACES = ['/admin', '/vendor', '/affiliate'];

/**
 * Whether the Retail / B2B switch applies here, and which mode this page is in.
 *
 * The mode is read from the URL — `/b2b…` is B2B, every other buyer page is
 * Retail — so a pasted link, a refresh and the back button all agree with it
 * and nothing needs storing.
 *
 * WHO SEES IT: every signed-in account, whatever its roles.
 *
 * It used to be gated on `B2B_QUOTE_REQUEST` as well, which is the permission
 * the `/b2b` ROUTES require. That conflated two different questions — "may this
 * account use the wholesale side?" with "may this account see that the
 * wholesale side exists?" — and the marketplace has one answer to the first and
 * a different answer to the second. The effect was that only B2B_BUYER and
 * ADMIN, the two roles holding that permission, were shown the marketplace has
 * two sides at all.
 *
 * Dropping it changes NOTHING about access. `/b2b` is guarded by
 * `<RoleRoute permissions={[B2B_QUOTE_REQUEST]}>` (app/router.jsx), which sends
 * an account without it to `/forbidden`, and every B2B endpoint authorises
 * independently on the server. This hook decides what is drawn; it has never
 * been what keeps anyone out, and it still is not.
 *
 * No role is named here. An account is shown the switch because it is signed
 * in, not because of which role it holds — so there is no list to keep in step
 * with the roles the platform grows.
 */
export function useShoppingMode() {
  const { pathname } = useLocation();
  const { isAuthenticated } = useAuth();

  const inWorkspace = WORKSPACES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
  const visible = isAuthenticated && !inWorkspace;
  const mode = pathname === '/b2b' || pathname.startsWith('/b2b/') ? 'b2b' : 'retail';

  return { visible, mode, pathname };
}

export default useShoppingMode;
