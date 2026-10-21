import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '../auth/AuthProvider';
import { AppText, colors, radius, spacing } from '../ui';

/**
 * ==========================================================================
 *  RETAIL OR WHOLESALE — `components/layout/ShoppingMode.jsx`
 * ==========================================================================
 *
 * The marketplace has two sides, and the website says so under its header:
 * "Shopping: Retail | Wholesale". This is that, on Home — which is the retail
 * side, so Retail is the one marked as current and Wholesale is the way across.
 *
 * WHO SEES IT: every signed-in account, whatever its roles — the website's
 * rule (`useShoppingMode`: `visible = isAuthenticated`). A signed-out visitor
 * is not shown it, as there.
 *
 * IT IS NAVIGATION. It goes to the wholesale side's existing home (`/b2b`) and
 * grants nothing: that screen and every wholesale endpoint decide for
 * themselves what this account may see and do, exactly as they did before this
 * was drawn. The words are the website's.
 */
export const WHOLESALE_HOME = '/b2b';
export const WHOLESALE_TAGLINE = 'Bulk pricing • RFQ • Negotiation';

export function ShoppingModeEntry() {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  if (!isAuthenticated) return null;

  return (
    <View style={styles.wrap} testID="home-shopping-mode" accessibilityLabel="Shopping mode">
      <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
        Shopping
      </AppText>
      <View style={styles.track}>
        {/* Where you are. It goes nowhere, so it is not a button. */}
        <View
          style={[styles.segment, styles.current]}
          accessibilityRole="text"
          accessibilityLabel="Retail, current"
          accessibilityState={{ selected: true }}
          testID="home-mode-retail"
        >
          <AppText variant="smallStrong" color={colors.primaryDeep}>
            Retail
          </AppText>
        </View>
        <Pressable
          onPress={() => router.push(WHOLESALE_HOME as never)}
          accessibilityRole="link"
          accessibilityLabel="Wholesale"
          accessibilityHint={`${WHOLESALE_TAGLINE}. Opens the wholesale side`}
          accessibilityState={{ selected: false }}
          testID="home-mode-wholesale"
          style={({ pressed }) => [styles.segment, pressed && { backgroundColor: colors.tradeSurface }]}
        >
          {/* The tagline is said to a screen reader (the hint above), not drawn. */}
          <AppText variant="smallStrong" color={colors.trade}>
            Wholesale
          </AppText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // One compact row: the label, then the two segments.
  wrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
  },
  track: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 2,
    padding: 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
  },
  // Compact, still a comfortable tap: 40 high inside the track's border and inset.
  segment: {
    minHeight: 40,
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  current: { backgroundColor: colors.surface, flexShrink: 0 },
});

export default ShoppingModeEntry;
