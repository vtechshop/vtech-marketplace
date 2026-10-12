import React from 'react';
import { Pressable, View, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { Image } from 'expo-image';
import { AppText, colors, fonts, radius, spacing } from '../ui';
import { useAuth } from '../auth/AuthProvider';
import { useUnreadCount } from '../features/notifications/useNotifications';

/**
 * ==========================================================================
 *  THE HEADER — the brand's colour, as on the website
 * ==========================================================================
 *
 * The website's header is a band of the brand's teal with the marketplace's
 * name in white, and the bell and the saved list in it on every page. This is
 * that band on a phone: the same colour, the same name, the same two ways out.
 *
 * `headerColors` is what every navigator uses for its bar, so a screen deep in
 * a stack has the same header as the tabs.
 */

export const headerColors = {
  headerStyle: { backgroundColor: colors.primary },
  headerTintColor: colors.onPrimary,
  headerTitleStyle: { fontFamily: fonts.display, fontWeight: '600' as const, color: colors.onPrimary },
  headerShadowVisible: false,
};

/**
 * The marketplace's name, with its mark.
 *
 * The mark is the website's own (`components/layout/BrandMark.jsx`): the same
 * drawing, kept as `assets/brand-mark.svg` — the teal tile, the white "V", the
 * amber dot, and the hairline that keeps a teal mark from sinking into a teal
 * bar. The name is set as the website sets it: the heading typeface, bold.
 */
const BRAND_MARK = require('../../assets/brand-mark.svg');

export function BrandLockup() {
  return (
    <View style={styles.lockup} accessibilityRole="header" accessibilityLabel="Marketplace">
      <Image
        source={BRAND_MARK}
        style={styles.mark}
        contentFit="contain"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
      <AppText variant="heading" color={colors.onPrimary} style={styles.name}>
        Marketplace
      </AppText>
    </View>
  );
}

function HeaderButton({
  label,
  icon,
  count = 0,
  onPress,
  testID,
}: {
  label: string;
  icon: { ios: string; android: string };
  count?: number;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      // The count is said in words; the glyph itself is hidden from a screen reader.
      accessibilityLabel={count > 0 ? `${label}, ${count} unread` : label}
      style={styles.button}
    >
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <SymbolView
          name={{ ios: icon.ios, android: icon.android, web: icon.android } as never}
          size={24}
          tintColor={colors.onPrimary}
          fallback={<View style={{ width: 24, height: 24 }} />}
        />
      </View>
      {count > 0 ? (
        <View style={styles.count}>
          <AppText variant="overline" color={colors.onAccent} style={styles.countText}>
            {count > 99 ? '99+' : String(count)}
          </AppText>
        </View>
      ) : null}
    </Pressable>
  );
}

/**
 * Saved items and notifications, in the header of every tab.
 *
 * Both belong to an account, so somebody signed out is taken to sign in — and
 * brought back to where they were going.
 */
export function HeaderActions() {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  const unread = useUnreadCount();

  const go = (path: string) => {
    if (!isAuthenticated) {
      router.push({ pathname: '/(auth)/login', params: { next: path } });
      return;
    }
    router.push(path as never);
  };

  return (
    <View style={styles.actions}>
      <HeaderButton
        label="Saved items"
        icon={{ ios: 'heart', android: 'favorite' }}
        onPress={() => go('/account/saved')}
        testID="header-saved"
      />
      <HeaderButton
        label="Notifications"
        icon={{ ios: 'bell', android: 'notifications' }}
        count={unread}
        onPress={() => go('/notifications')}
        testID="header-notifications"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  lockup: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  mark: { width: 30, height: 30 },
  name: { fontSize: 19, lineHeight: 24, letterSpacing: -0.2, fontWeight: '700' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, marginRight: spacing.sm },
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  count: {
    position: 'absolute',
    top: 4,
    right: 2,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countText: { fontSize: 10, lineHeight: 12, letterSpacing: 0 },
});

/**
 * The way back out of a workspace.
 *
 * Each workspace (seller, wholesale, affiliate, admin, legal) is a stack of its
 * own, and the first screen of a stack has nothing behind it in THAT stack — so
 * the platform draws no back arrow there, although the app the person came from
 * is right behind it. This is that arrow.
 */
export function WorkspaceBack() {
  const router = useRouter();

  return (
    <HeaderButton
      label="Back"
      icon={{ ios: 'chevron.left', android: 'arrow_back' }}
      onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)'))}
      testID="workspace-back"
    />
  );
}

/** What every workspace's stack uses, so their bars are the app's bar. */
export const workspaceScreenOptions = {
  ...headerColors,
  contentStyle: { backgroundColor: colors.background },
  // One arrow on every screen of a workspace, the first included — and a
  // screen opened straight from a notification, which is also first in its stack.
  headerBackVisible: false,
  headerLeft: () => <WorkspaceBack />,
};
