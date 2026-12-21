import { Stack } from 'expo-router';
import { workspaceScreenOptions } from '../../src/components/AppHeader';
import { ShoppingModeSwitch } from '../../src/components/ShoppingModeSwitch';
import { APP_NAME } from '../../src/features/legal/config';

/**
 * The legal and help pages — the website's `/terms`, `/privacy`,
 * `/return-replacement-policy`, `/refund-policy`, `/cancellation-policy`,
 * `/shipping-policy`, `/seller-terms`, `/about` and `/account-deletion`.
 *
 * PUBLIC. They are read before an account exists, so they are never behind
 * one: nothing in this stack asks who is signed in.
 */
export default function LegalLayout() {
  return (
    <Stack
      screenOptions={{
        ...workspaceScreenOptions,
        // For a signed-in reader, the website's header switch is here too.
        headerRight: () => <ShoppingModeSwitch />,
      }}
    >
      <Stack.Screen name="terms" options={{ title: 'Terms & Conditions' }} />
      <Stack.Screen name="privacy" options={{ title: 'Privacy Policy' }} />
      <Stack.Screen name="return-replacement-policy" options={{ title: 'Return & Replacement Policy' }} />
      <Stack.Screen name="refund-policy" options={{ title: 'Refund Policy' }} />
      <Stack.Screen name="cancellation-policy" options={{ title: 'Cancellation Policy' }} />
      <Stack.Screen name="shipping-policy" options={{ title: 'Shipping & Delivery Policy' }} />
      <Stack.Screen name="seller-terms" options={{ title: 'Seller Terms' }} />
      <Stack.Screen name="about" options={{ title: `About ${APP_NAME}` }} />
      <Stack.Screen name="account-deletion" options={{ title: 'Delete your account' }} />
    </Stack>
  );
}
