import { useLocation } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';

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
 * and nothing needs storing. It is offered only to a signed-in account holding
 * `B2B_QUOTE_REQUEST`, the permission every `/b2b` route already requires; the
 * router's guard, not this, is what keeps anyone else out of `/b2b`.
 */
export function useShoppingMode() {
  const { pathname } = useLocation();
  const { isAuthenticated, hasPermission } = useAuth();

  const inWorkspace = WORKSPACES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
  const visible = isAuthenticated && hasPermission(PERMISSIONS.B2B_QUOTE_REQUEST) && !inWorkspace;
  const mode = pathname === '/b2b' || pathname.startsWith('/b2b/') ? 'b2b' : 'retail';

  return { visible, mode, pathname };
}

export default useShoppingMode;
