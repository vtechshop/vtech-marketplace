import { Stack } from 'expo-router';
import { colors } from '../../src/ui/theme';

/** Wholesale buying. Reached from Profile, same reasoning as the vendor stack. */
export default function B2BLayout() {
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.ink,
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <Stack.Screen name="index" options={{ title: 'Wholesale' }} />
      <Stack.Screen name="rfqs" options={{ title: 'Requests for quote' }} />
      <Stack.Screen name="rfq/[id]" options={{ title: 'RFQ' }} />
      <Stack.Screen name="quotations" options={{ title: 'Quotations' }} />
      <Stack.Screen name="quotation/[id]" options={{ title: 'Quotation' }} />
      <Stack.Screen name="orders" options={{ title: 'Wholesale orders' }} />
      <Stack.Screen name="conversations" options={{ title: 'Messages' }} />
      <Stack.Screen name="disputes" options={{ title: 'Disputes' }} />
    </Stack>
  );
}
