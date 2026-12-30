import React, { useEffect } from 'react';
import { Stack, useGlobalSearchParams, usePathname, useRouter, useSegments } from 'expo-router';
import { decideGate } from '../src/auth/navigationGate';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import { fontFiles } from '../src/ui/fonts';
import { ToastProvider } from '../src/ui/Toast';
import { buyerScreenOptions } from '../src/components/AppHeader';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { AuthProvider, useAuth } from '../src/auth/AuthProvider';
import { ApiError } from '../src/api/client';
import { useNotificationRouting } from '../src/features/notifications/usePush';
import { ReferralCapture } from '../src/features/affiliate/ReferralCapture';
import { AssistantChatProvider } from '../src/features/assistant/AssistantChatProvider';
import { Loading, colors } from '../src/ui';
import { useAppFocusForQueries } from '../src/lib/appFocus';

// A screen that throws while it is being drawn is replaced by this, not by a
// blank app. expo-router picks it up by name from the layout that exports it.
export { AppErrorBoundary as ErrorBoundary } from '../src/components/AppErrorBoundary';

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
  // WHERE the visitor actually is — `/order/66f…`, `/checkout/payment?orderId=…`.
  // The segments above are the FILES (`order`, `[id]`): right for deciding which
  // group a screen belongs to, and useless as an address to come back to.
  const pathname = usePathname();
  const params = useGlobalSearchParams();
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
    // The decision is `decideGate`'s (src/auth/navigationGate.ts) — the
    // website's ProtectedRoute and GuestRoute in one place, and testable.
    const decision = decideGate({ isRestoring, isAuthenticated, segments, pathname, params });

    if (decision.kind === 'sign-in') {
      // The destination is preserved — the real address, query and all — so the
      // visitor lands where they were going after signing in.
      router.replace({ pathname: '/(auth)/login', params: { next: decision.next } });
      return;
    }

    if (decision.kind === 'leave-sign-in') {
      // Signed in, and still on a sign-in screen: on to where they were going.
      // The sign-in screen itself navigates to this SAME address after a
      // successful sign-in, so whichever of the two acts second changes nothing.
      router.replace(decision.to as never);
    }
  }, [isAuthenticated, isRestoring, segments, pathname, params, router]);

  if (isRestoring) return <Loading label="Restoring your session…" />;

  return <>{children}</>;
}

/** The tabs keep their full height: the tab bar already sits above the system's own bar. */
const TABS_CONTENT = { backgroundColor: colors.background, paddingBottom: 0 };

/**
 * Every screen over the tabs — the bar of each, with the Retail / Wholesale
 * switch in it.
 *
 * KEEPS CLEAR OF THE PHONE'S OWN BUTTONS. Android draws this app edge to edge
 * — behind the navigation bar (back, home and recents, or the gesture handle)
 * — and iOS behind its home indicator. With no room left for them, a screen's
 * last row and any button at its foot (Add to cart, Place order, Save) sat
 * underneath. The room is left here, once, at the foot of every screen this
 * stack shows — the workspaces' own stacks included — so no screen has to
 * remember it. The tabs are the exception: the tab bar already allows for it.
 */
export function RootStack() {
  const insets = useSafeAreaInsets();
  const screenOptions = {
    ...buyerScreenOptions,
    contentStyle: { backgroundColor: colors.background, paddingBottom: insets.bottom },
  };

  return (
    <Stack screenOptions={screenOptions}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false, contentStyle: TABS_CONTENT }} />
      <Stack.Screen name="(auth)" options={{ headerShown: false }} />
      {/* Each workspace is a stack with a bar of its own; this one must not draw a second above it. */}
      <Stack.Screen name="vendor" options={{ headerShown: false }} />
      <Stack.Screen name="b2b" options={{ headerShown: false }} />
      <Stack.Screen name="affiliate" options={{ headerShown: false }} />
      <Stack.Screen name="admin" options={{ headerShown: false }} />
      <Stack.Screen name="legal" options={{ headerShown: false }} />
      <Stack.Screen name="product/[id]" options={{ title: 'Product' }} />
      {/* SaaS S4a. A seller's published store; the screen sets its own title. */}
      <Stack.Screen name="store/[slug]" options={{ title: 'Store' }} />
      <Stack.Screen name="store/[slug]/products/[ref]" options={{ title: 'Product' }} />
      <Stack.Screen name="stores" options={{ title: 'Stores' }} />
      <Stack.Screen name="order/[id]" options={{ title: 'Order' }} />
      <Stack.Screen name="checkouts/[id]" options={{ title: 'Checkout' }} />
      <Stack.Screen name="checkout/index" options={{ title: 'Checkout' }} />
      <Stack.Screen
        name="checkout/payment"
        options={{ title: 'Payment', gestureEnabled: false }}
      />
      {/*
        Named HERE, not only from inside the screen: a screen that is
        still loading, or showing an error, has not drawn its own
        title yet, and the bar would read "account/saved". A screen
        may still set a more exact one once it knows it.
      */}
      <Stack.Screen name="account/profile" options={{ title: 'Personal information' }} />
      <Stack.Screen name="account/security" options={{ title: 'Password and security' }} />
      <Stack.Screen name="account/addresses" options={{ title: 'Addresses' }} />
      <Stack.Screen name="account/saved" options={{ title: 'Saved items' }} />
      <Stack.Screen name="notifications/index" options={{ title: 'Notifications' }} />
      <Stack.Screen name="notifications/preferences" options={{ title: 'Notification settings' }} />
      <Stack.Screen name="contact" options={{ title: 'Contact Us' }} />
      {/* "Ask AI": opened from Home and Contact, over whatever was showing. */}
      <Stack.Screen name="assistant" options={{ title: 'Ask AI', presentation: 'modal' }} />
      <Stack.Screen name="+not-found" options={{ title: 'Page not found' }} />
    </Stack>
  );
}

export default function RootLayout() {
  // The website's typefaces, before the first screen is drawn — so no screen
  // is ever seen in one typeface and then redrawn in another. If the files
  // cannot be loaded the app goes ahead in the platform's typeface.
  // The app coming back to the foreground is this app's "the tab regained
  // focus". Only queries that ask to be read again then are affected.
  useAppFocusForQueries();

  const [fontsLoaded, fontsError] = useFonts(fontFiles);
  if (!fontsLoaded && !fontsError) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <StatusBar style="light" />
            {/* A referral link that opened the app is claimed once somebody is signed in. */}
            <ReferralCapture />
            {/* Short confirmations ("Added to cart"), drawn over whichever screen is showing. */}
            <ToastProvider>
              {/* The "Ask AI" conversation, above every screen, so closing it keeps it. */}
              <AssistantChatProvider>
                <NavigationGate>
                  <RootStack />
                </NavigationGate>
              </AssistantChatProvider>
            </ToastProvider>
          </AuthProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
