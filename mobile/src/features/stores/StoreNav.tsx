import React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { AppText, colors, spacing } from '../../ui';
import { webPathToAppPath } from '../../lib/webLinks';
import { useStoreLook } from './storeTheme';
import type { StoreNavigation } from './usePublicStore';

/**
 * ==========================================================================
 *  A STORE'S MENUS (SaaS S6c) — the website's StoreNav.jsx
 * ==========================================================================
 *
 * `store.navigation` arrives already drawn by the server: the seller's header
 * and footer links resolved to the store's own paths, and the platform's
 * policy pages. Null while the store builder is off: nothing is drawn.
 *
 * Every address is an internal path, opened through the app's own screens
 * (`webPathToAppPath`: /refund-policy is the Legal screen here). One that is
 * not internal is drawn as plain text. In the owner's preview links do nothing.
 */

const isInternal = (href: string | undefined): href is string =>
  typeof href === 'string' && href.startsWith('/') && !href.startsWith('//');

function MenuLink({
  href,
  preview,
  children,
  testID,
  kind,
}: {
  href: string;
  preview: boolean;
  children: React.ReactNode;
  testID: string;
  kind?: string;
}) {
  const router = useRouter();
  if (preview || !isInternal(href)) {
    return (
      <View testID={testID} accessibilityHint={kind}>
        {children}
      </View>
    );
  }
  return (
    <Pressable
      onPress={() => router.push(webPathToAppPath(href) as never)}
      accessibilityRole="link"
      accessibilityHint={kind}
      hitSlop={6}
      testID={testID}
    >
      {children}
    </Pressable>
  );
}

/** The header menu, under the store's name: a row of links that scrolls sideways. */
export function StoreMenu({ navigation, preview = false }: { navigation?: StoreNavigation | null; preview?: boolean }) {
  const look = useStoreLook();
  const items = navigation?.header ?? [];
  if (items.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: spacing.sm }}
      accessibilityLabel="Store menu"
      testID="store-menu"
    >
      {items.map((item, index) => (
        <MenuLink key={`${item.link.href}-${index}`} href={item.link.href} preview={preview} kind={item.link.kind} testID={`store-menu-link-${index}`}>
          <View
            style={{
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.xs + 2,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: look.themed ? look.brand : colors.border,
              backgroundColor: colors.surface,
            }}
          >
            <AppText variant="smallStrong" color={look.themed ? look.brand : colors.inkSoft}>
              {item.label}
            </AppText>
          </View>
        </MenuLink>
      ))}
    </ScrollView>
  );
}

/** The footer: the seller's links, then the platform's policy pages. */
export function StoreFooter({
  navigation,
  storeName,
  preview = false,
}: {
  navigation?: StoreNavigation | null;
  storeName?: string;
  preview?: boolean;
}) {
  const look = useStoreLook();
  if (!navigation) return null;
  const links = navigation.footer ?? [];
  const policies = navigation.policies ?? [];
  return (
    <View
      style={{ gap: spacing.md, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.lg, marginTop: spacing.md }}
      testID="store-footer"
    >
      {links.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md }}>
          {links.map((item, index) => (
            <MenuLink key={`${item.link.href}-${index}`} href={item.link.href} preview={preview} kind={item.link.kind} testID={`store-footer-link-${index}`}>
              <AppText variant="smallStrong" color={look.themed ? look.brand : colors.ink}>
                {item.label}
              </AppText>
            </MenuLink>
          ))}
        </View>
      ) : null}
      {policies.length > 0 ? (
        <View style={{ gap: spacing.sm }} testID="store-footer-policies">
          <AppText variant="caption" color={colors.muted}>
            Orders from {storeName ?? 'this store'} follow Khirana Mart’s policies:
          </AppText>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md }}>
            {policies.map((policy) => (
              <MenuLink key={policy.key} href={policy.href} preview={false} testID={`store-policy-${policy.key}`}>
                <AppText variant="caption" color={colors.inkSoft} style={{ textDecorationLine: 'underline' }}>
                  {policy.label}
                </AppText>
              </MenuLink>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}
