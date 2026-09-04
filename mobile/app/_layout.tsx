import React, { useEffect } from 'react';
import { Stack, useRouter, useSegments } from 'expo-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { AuthProvider, useAuth } from '../src/auth/AuthProvider';
import { ApiError } from '../src/api/client';
import { useNotificationRouting } from '../src/features/notifications/usePush';
import { Loading } from '../src/ui';
import { colors } from '../src/ui/theme';

/**
 * ==========================================================================
 *  ROOT LAYOUT  (Phase P2, P4, P16, P20)
 * ==========================================================================
 *
 * Providers, session restoration and the one navigation rule the whole app
 * depends on: nothing renders until we know whether there is a session.
 */

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      /**
       * RETRY ONLY WHAT RETRYING CAN FIX.
       *
       * A 401 is handled by the api client's refresh-and-replay, so retrying
       * here would just repeat a request that is already being recovered. A
       * 403, 404 or 422 will answer identically for ever. That leaves network
       * failures and 5xx, which are worth one more attempt.
       */
      retry: (failureCount, error) => {
        if (failureCount >= 2) return false;
        if (error instanceof ApiError) return error.isRetryable;
        return false;
      },
      staleTime: 30_000,
      // A phone loses and regains connectivity constantly. Refetching on
      // reconnect is what makes the app feel correct after a tunnel.
      refetchOnReconnect: true,
      refetchOnWindowFocus: false,
    },
    mutations: {
      /**
       * NEVER, globally.
       *
       * A retried mutation is a second order, a second payment, a second
       * refund. The few mutations where a repeat is provably safe opt in
       * individually; see features/commerce/useCommerce.ts.
       */
      retry: 0,
    },
  },
});

/**
 * The navigation gate.
 *
 * Two failure modes it exists to prevent:
 *
 *   - redirecting to /login during restoration, which logs out anyone who
 *     opens the app on a slow connection
 *   - rendering a protected screen for a frame before the redirect lands,
 *     which briefly shows the previous account's data
 *
 * So it waits for `isRestoring` to finish, and only then decides.
 */
function NavigationGate({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isRestoring } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  /**
   * Phase P. A notification tap becomes navigation.
   *
   * Mounted here rather than on a screen because it must also handle the tap
   * that COLD-STARTED the app — by the time any screen mounts, that response
   * has already been delivered.
   */
  useNotificationRouting();

  useEffect(() => {
    if (isRestoring) return;

    const inAuthGroup = segments[0] === '(auth)';
    const inProtectedGroup = segments[0] === 'account' || segments[0] === 'checkout';

    if (!isAuthenticated && inProtectedGroup) {
      // The destination is preserved so the user lands where they were going
      // after signing in — see the `next` handling in (auth)/login.
      router.replace({ pathname: '/(auth)/login', params: { next: `/${segments.join('/')}` } });
      return;
    }

    if (isAuthenticated && inAuthGroup) {
      router.replace('/(tabs)');
    }
  }, [isAuthenticated, isRestoring, segments, router]);

  if (isRestoring) return <Loading label="Restoring your session…" />;

  return <>{children}</>;
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <StatusBar style="dark" />
            <NavigationGate>
              <Stack
                screenOptions={{
                  headerStyle: { backgroundColor: colors.background },
                  headerTintColor: colors.ink,
                  headerTitleStyle: { fontWeight: '600' },
                  // Android's hardware back button is handled by expo-router
                  // through the native stack; nothing custom is needed.
                  headerBackButtonDisplayMode: 'minimal',
                  contentStyle: { backgroundColor: colors.background },
                }}
              >
                <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                <Stack.Screen name="(auth)" options={{ headerShown: false }} />
                <Stack.Screen name="product/[id]" options={{ title: 'Product' }} />
                <Stack.Screen name="order/[id]" options={{ title: 'Order' }} />
                <Stack.Screen name="checkout/index" options={{ title: 'Checkout' }} />
                <Stack.Screen
                  name="checkout/payment"
                  options={{ title: 'Payment', gestureEnabled: false }}
                />
              </Stack>
            </NavigationGate>
          </AuthProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
