import { Stack } from 'expo-router';
import { AffiliateBell, workspaceScreenOptions } from '../../src/components/AppHeader';

/**
 * The affiliate programme — the website's `/affiliate` pages.
 *
 * OPEN TO ANY SIGNED-IN ACCOUNT, as on the website: applying to join is how
 * somebody BECOMES an affiliate, so a gate on the affiliate role would make the
 * programme unreachable. What each screen may read is the server's decision,
 * made on the permission its route checks.
 */
export default function AffiliateLayout() {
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
