import { Stack } from 'expo-router';
import { workspaceScreenOptions } from '../../src/components/AppHeader';

/**
 * The legal pages — the website's `/terms`, `/privacy` and `/refund-policy`.
 *
 * PUBLIC. They are read before an account exists, so they are never behind
 * one: nothing in this stack asks who is signed in.
 */
export default function LegalLayout() {
  return (
    <Stack
      screenOptions={workspaceScreenOptions}
    >
      <Stack.Screen name="terms" options={{ title: 'Terms & Conditions' }} />
      <Stack.Screen name="privacy" options={{ title: 'Privacy Policy' }} />
      <Stack.Screen name="refund-policy" options={{ title: 'Refund & Cancellation Policy' }} />
    </Stack>
  );
}
