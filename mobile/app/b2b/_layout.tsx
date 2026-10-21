import { Stack } from 'expo-router';
import { workspaceScreenOptions } from '../../src/components/AppHeader';
import { ShoppingModeSwitch } from '../../src/components/ShoppingModeSwitch';

/**
 * Wholesale buying. Reached from Profile, same reasoning as the vendor stack.
 *
 * The titles here are what a screen shows before it has anything better — a
 * request, an order and a dispute replace theirs with their own number.
 */
export default function B2BLayout() {
  return (
    <Stack
      screenOptions={{
        ...workspaceScreenOptions,
        // "Shopping: Wholesale ▾" — the website's way back to Retail, on every
        // wholesale screen, as its header has it.
        headerRight: () => <ShoppingModeSwitch />,
      }}
    >
      <Stack.Screen name="index" options={{ title: 'Wholesale' }} />
      <Stack.Screen name="products" options={{ title: 'Wholesale catalogue' }} />
      <Stack.Screen name="product/[id]" options={{ title: 'Wholesale product' }} />
      <Stack.Screen name="rfqs" options={{ title: 'RFQs & quotations' }} />
      <Stack.Screen name="rfq/new" options={{ title: 'Request a quotation' }} />
      <Stack.Screen name="rfq/[id]" options={{ title: 'RFQ' }} />
      <Stack.Screen name="rfq/compare/[id]" options={{ title: 'Compare quotations' }} />
      <Stack.Screen name="compare" options={{ title: 'Compare' }} />
      <Stack.Screen name="quotations" options={{ title: 'Quotations' }} />
      <Stack.Screen name="quotation/[id]" options={{ title: 'Quotation' }} />
      <Stack.Screen name="orders" options={{ title: 'Wholesale orders' }} />
      <Stack.Screen name="order/[id]" options={{ title: 'Wholesale order' }} />
      <Stack.Screen name="conversations" options={{ title: 'Messages' }} />
      <Stack.Screen name="disputes" options={{ title: 'Disputes' }} />
      <Stack.Screen name="dispute/[id]" options={{ title: 'Dispute' }} />
    </Stack>
  );
}
