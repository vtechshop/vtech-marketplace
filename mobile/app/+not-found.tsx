import React from 'react';
import { View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { AppText, Button, colors, spacing } from '../src/ui';

/**
 * ==========================================================================
 *  PAGE NOT FOUND — `client/src/pages/NotFound.jsx`
 * ==========================================================================
 *
 * Where a link lands when the app has no screen for it: an old notification, a
 * mistyped deep link, a path the website has and the app does not.
 *
 * It says so and offers the way home. It does not guess at what was meant, and
 * it echoes nothing from the link back onto the screen.
 *
 * (The website's "403 — Access denied" page has no screen of its own here. The
 * app has no client-side route guard to redirect from: a screen the account may
 * not use asks the server, is refused, and says so in place — with the server's
 * own message.)
 */
export default function NotFoundScreen() {
  const router = useRouter();

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.background,
        alignItems: 'center',
        justifyContent: 'center',
        padding: spacing.xl,
        gap: spacing.md,
      }}
      testID="not-found"
    >
      <Stack.Screen options={{ title: 'Page not found' }} />
      <AppText
        variant="display"
        color={colors.primary}
        style={{ fontSize: 64, lineHeight: 72, fontWeight: '700' }}
        accessibilityElementsHidden
        importantForAccessibility="no"
      >
        404
      </AppText>
      <AppText variant="title" accessibilityRole="header" style={{ textAlign: 'center' }}>
        Page not found
      </AppText>
      <AppText variant="small" color={colors.muted} style={{ textAlign: 'center' }}>
        The page you are looking for does not exist or has been moved.
      </AppText>
      <View style={{ marginTop: spacing.md }}>
        <Button
          title="Go home"
          variant="secondary"
          fullWidth={false}
          onPress={() => router.replace('/(tabs)')}
          testID="not-found-home"
        />
      </View>
    </View>
  );
}
