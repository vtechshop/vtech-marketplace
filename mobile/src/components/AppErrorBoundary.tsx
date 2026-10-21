import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, type ErrorBoundaryProps } from 'expo-router';
import { env } from '../config/env';
import { colors, radius, spacing, touchTarget } from '../ui/theme';

/**
 * ==========================================================================
 *  WHEN A SCREEN FAILS TO DRAW — `components/feedback/ErrorBoundary.jsx`
 * ==========================================================================
 *
 * A screen that throws while rendering would otherwise take the whole app down
 * to a blank or a developer's red box. This is what is shown instead: what
 * happened in plain words, "Try again" (draw the screen again), and a way back
 * to Home.
 *
 * WHAT IT IS NOT FOR. A request the server refused, a lost connection, a
 * validation error — none of those is a render error and none reaches here.
 * They are shown where they happen, by the screen that made the request, in
 * the server's own words. This only catches a screen that could not be drawn.
 *
 * SELF-CONTAINED ON PURPOSE. It is drawn in place of the layout that failed,
 * so it cannot count on that layout's providers or on the typefaces having
 * loaded: plain text, plain buttons, the theme's colours.
 *
 * The error's own message is shown in every build that is NOT production —
 * development and staging, as on the website (`!env.isProduction`) — and kept
 * out of a production build, where it is noise at best and a leak at worst.
 * The screen itself, with its two ways out, is shown in every build.
 */
export function AppErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const message = error instanceof Error && error.message ? error.message : 'No error message was provided.';

  return (
    <ScrollView contentContainerStyle={styles.page} testID="app-error-boundary">
      <Text style={styles.title} accessibilityRole="header">
        Something went wrong
      </Text>
      <Text style={styles.body}>
        An unexpected error stopped this screen from showing. Try again, and if it keeps happening,
        close the app and open it again.
      </Text>

      {!env.isProduction ? (
        <View style={styles.detail}>
          <Text style={styles.detailText} selectable>
            {message}
          </Text>
        </View>
      ) : null}

      <View style={styles.actions}>
        <Pressable
          onPress={() => void retry()}
          accessibilityRole="button"
          style={({ pressed }) => [styles.button, styles.primary, pressed && { opacity: 0.85 }]}
          testID="app-error-retry"
        >
          <Text style={[styles.buttonText, { color: colors.onPrimary }]}>Try again</Text>
        </Pressable>
        <Pressable
          onPress={() => {
            // Leave the screen that cannot be drawn, then draw again from Home.
            router.replace('/(tabs)');
            void retry();
          }}
          accessibilityRole="button"
          style={({ pressed }) => [styles.button, styles.secondary, pressed && { opacity: 0.85 }]}
          testID="app-error-home"
        >
          <Text style={[styles.buttonText, { color: colors.ink }]}>Go to Home</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.xl,
    backgroundColor: colors.background,
  },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '600', color: colors.ink, textAlign: 'center' },
  body: { fontSize: 14, lineHeight: 20, color: colors.muted, textAlign: 'center', maxWidth: 360 },
  detail: {
    alignSelf: 'stretch',
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  detailText: { fontSize: 12, lineHeight: 18, color: colors.danger },
  actions: { alignSelf: 'stretch', gap: spacing.sm, marginTop: spacing.sm },
  button: {
    minHeight: touchTarget,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  primary: { backgroundColor: colors.primary },
  secondary: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderStrong },
  buttonText: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
});

export default AppErrorBoundary;
