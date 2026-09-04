import { Stack } from 'expo-router';
import { colors } from '../../src/ui/theme';

/** The affiliate's own figures. Read-only throughout — see useAffiliate.ts. */
export default function AffiliateLayout() {
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.ink,
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <Stack.Screen name="index" options={{ title: 'Affiliate' }} />
      <Stack.Screen name="commissions" options={{ title: 'Commissions' }} />
      <Stack.Screen name="payouts" options={{ title: 'Payouts' }} />
    </Stack>
  );
}
