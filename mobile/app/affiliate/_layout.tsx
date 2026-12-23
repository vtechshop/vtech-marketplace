import { Stack } from 'expo-router';
import { AffiliateBell, workspaceScreenOptions } from '../../src/components/AppHeader';
import { WorkspaceGuardLoading, WorkspaceGuardNotice, useWorkspaceAccess } from '../../src/components/WorkspaceGuard';

/**
 * The affiliate programme — the website's `/affiliate` pages.
 *
 * OPEN TO ANY SIGNED-IN ACCOUNT, as on the website: applying to join is how
 * somebody BECOMES an affiliate, so a gate on the affiliate role would make the
 * programme unreachable. What each screen may read is the server's decision,
 * made on the permission its route checks.
 *
 * EXCEPT FOR A SELLER ACCOUNT (`src/components/WorkspaceGuard.tsx`, the
 * website's `WorkspaceGuard`): a Vendor sees "This is a seller account…" in
 * place of every affiliate screen, and a legacy Vendor + Affiliate account the
 * administrator-review notice — no affiliate figures, no actions. Their records
 * and roles are left exactly as they are.
 */
export default function AffiliateLayout() {
  const guard = useWorkspaceAccess();

  if (!guard.ready) return <WorkspaceGuardLoading />;
  if (guard.access.affiliateBlocked) return <WorkspaceGuardNotice reason={guard.access.affiliateBlocked} />;

  return (
    <Stack
      screenOptions={{
        ...workspaceScreenOptions,
        // The affiliate's own unread notifications, on every affiliate screen —
        // the website's header bell under `/affiliate`. Nothing for an account
        // that is not (yet) an affiliate.
        headerRight: () => <AffiliateBell />,
      }}
    >
      <Stack.Screen name="index" options={{ title: 'Affiliate' }} />
      <Stack.Screen name="commissions" options={{ title: 'Commissions' }} />
      <Stack.Screen name="commission/[id]" options={{ title: 'Commission' }} />
      <Stack.Screen name="payouts" options={{ title: 'Payouts' }} />
    </Stack>
  );
}
