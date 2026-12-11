import React from 'react';
import { Pressable, View, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { Image } from 'expo-image';
import { AppText, colors, fonts, radius, spacing } from '../ui';
import { useAuth } from '../auth/AuthProvider';
import { APP_NAME } from '../features/legal/config';
import { useUnreadCount, type NotificationScope } from '../features/notifications/useNotifications';
import { ShoppingModeSwitch } from './ShoppingModeSwitch';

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
 * The mark is the website's own (`components/layout/BrandMark.jsx`): the
 * Khirana Mart shopfront scene, kept as `assets/brand-mark.png` — the same picture
 * as `client/public/brand/logo-mark.png`, on a transparent background. Its white
 * sticker outline keeps it off the teal bar. The scene is wide (about 1.6 : 1),
 * so it is sized by height and keeps that ratio. The name is set as the website
 * sets it: the heading typeface, bold.
 */
const BRAND_MARK = require('../../assets/brand-mark.png');

export function BrandLockup() {
  return (
    <View style={styles.lockup} accessibilityRole="header" accessibilityLabel={APP_NAME}>
      <Image
        source={BRAND_MARK}
        style={styles.mark}
        contentFit="contain"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
      <AppText variant="heading" color={colors.onPrimary} style={styles.name}>
        {APP_NAME}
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
 * Saved items and notifications, in the header of every tab — and, for a
 * signed-in account, the Retail / Wholesale switch the website's header has.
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
      <ShoppingModeSwitch />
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
  mark: { width: 51, height: 32 },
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

/**
 * The bar of every screen opened above the tabs — a product, an order,
 * checkout, payment, the account pages, notifications, contact. The
 * Retail / Wholesale switch is in it, as in the website's header on those
 * pages; it draws nothing for somebody signed out.
 */
export const buyerScreenOptions = {
  ...headerColors,
  // Android's hardware back button is handled by expo-router through the
  // native stack; nothing custom is needed.
  headerBackButtonDisplayMode: 'minimal' as const,
  contentStyle: { backgroundColor: colors.background },
  headerRight: () => <ShoppingModeSwitch />,
};

/** What every workspace's stack uses, so their bars are the app's bar. */
export const workspaceScreenOptions = {
  ...headerColors,
  contentStyle: { backgroundColor: colors.background },
  // One arrow on every screen of a workspace, the first included — and a
  // screen opened straight from a notification, which is also first in its stack.
  headerBackVisible: false,
  headerLeft: () => <WorkspaceBack />,
};

/**
 * The SELLER's bell — the website's header bell under `/vendor/*`.
 *
 * A seller's notifications are a different inbox from the same person's
 * shopping ones (`GET /vendor/notifications/unread-count`), so the seller
 * console has its own bell with its own count, opening that inbox.
 *
 * `enabled` is whether this account HAS a seller inbox: the server opens it to
 * a seller profile, and asking on behalf of an account without one would be a
 * refused request every minute for a number that is always nothing.
 */
export function SellerBell({ enabled }: { enabled: boolean }) {
  return (
    <WorkspaceBell
      scope="vendor"
      enabled={enabled}
      label="Seller notifications"
      testID="header-seller-notifications"
    />
  );
}

/**
 * A WORKSPACE's bell — the website's one header bell, which "picks its audience
 * from the ROUTE" (`NotificationBell.jsx`, `scopeForPath`): the seller's inbox
 * under `/vendor`, the affiliate's under `/affiliate`.
 *
 * It shows that inbox's own unread count and opens that inbox. The inbox is the
 * app's one notification screen at that scope — where the website's dropdown
 * has Unread / Read, the type chips, "Mark read" and "Mark all as read", the
 * screen has the same, and a tap on a notification goes where its link says.
 *
 * `enabled` is whether this account could HAVE that inbox (`canUseScope`).
 * Without it nothing is drawn AND nothing is asked: a count that is always
 * nothing is not worth a refused request every minute. It decides what is
 * asked for, never what is allowed — the server scopes every notification
 * request to the signed-in account, whatever the phone drew.
 */
export function WorkspaceBell({
  scope,
  enabled,
  label,
  testID,
}: {
  scope: NotificationScope;
  enabled: boolean;
  label: string;
  testID?: string;
}) {
  const router = useRouter();
  const unread = useUnreadCount(scope, enabled);

  if (!enabled) return null;

  return (
    <HeaderButton
      label={label}
      icon={{ ios: 'bell', android: 'notifications' }}
      count={unread}
      onPress={() => router.push(`/notifications?scope=${scope}` as never)}
      testID={testID}
    />
  );
}

/**
 * The AFFILIATE's bell — the website's header bell under `/affiliate/*`.
 *
 * For an account that holds the affiliate role, as on the website
 * (`canUseScope('affiliate')`: `roles.includes(AFFILIATE)`). Somebody who has
 * only opened the programme to apply has no affiliate inbox yet, and is shown
 * no bell and asks for no count.
 */
export function AffiliateBell() {
  const { isAuthenticated, user } = useAuth();
  const enabled = isAuthenticated && Boolean(user?.roles?.includes('AFFILIATE'));

  return (
    <WorkspaceBell
      scope="affiliate"
      enabled={enabled}
      label="Affiliate notifications"
      testID="header-affiliate-notifications"
    />
  );
}

/**
 * The ADMINISTRATOR's bell — the website's header bell under `/admin/*`.
 *
 * The platform's own inbox ("Platform" in the notification screen): seller
 * applications, payout failures, disputes — what the people who run the
 * marketplace are told. For an account that holds the administrator role, as on
 * the website (`canUseScope('admin')`: `roles.includes(ADMIN)`).
 *
 * It is drawn inside the console, which an account without console access
 * never reaches; and for anyone who is not an administrator it draws nothing
 * and asks for nothing. Neither is what protects the inbox: the server answers
 * `/admin/notifications` only to an administrator, whatever the phone drew.
 */
export function AdminBell() {
  const { isAuthenticated, user } = useAuth();
  const enabled = isAuthenticated && Boolean(user?.roles?.includes('ADMIN'));

  return (
    <WorkspaceBell
      scope="admin"
      enabled={enabled}
      label="Platform notifications"
      testID="header-admin-notifications"
    />
  );
}
