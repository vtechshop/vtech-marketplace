import { Stack } from 'expo-router';
import { colors } from '../../src/ui/theme';

/**
 * The seller console.
 *
 * A stack rather than tabs: a vendor arrives from Profile with a task in mind,
 * and a second tab bar under the customer one would be two rows of navigation
 * competing for the bottom of a phone.
 */
export default function VendorLayout() {
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.ink,
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <Stack.Screen name="index" options={{ title: 'Seller console' }} />
      <Stack.Screen name="products" options={{ title: 'Products' }} />
      <Stack.Screen name="inventory" options={{ title: 'Inventory' }} />
      <Stack.Screen name="orders" options={{ title: 'Orders' }} />
      <Stack.Screen name="order/[id]" options={{ title: 'Order' }} />
      <Stack.Screen name="rfqs" options={{ title: 'RFQ inbox' }} />
      <Stack.Screen name="campaigns" options={{ title: 'Campaigns' }} />
      <Stack.Screen name="settlements" options={{ title: 'Settlement' }} />
    </Stack>
  );
}
