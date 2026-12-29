import React from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SizedImage } from '../../components/SizedImage';
import { AppText, colors, radius, spacing } from '../../ui';
import { useStoreLook } from './storeTheme';
import type { PublicStore } from './usePublicStore';

/**
 * A store's header: banner, logo, name, description and the contact details
 * the seller chose to show, in the store's theme. Shared by the store screen
 * (app/store/[slug].tsx) and the owner's draft preview (S6b), so the preview
 * is drawn exactly as the live page is.
 *
 * S6c. `compact` (the store's inner screens: a collection, About, Contact,
 * every product): just the logo and name, leading back to the store's home.
 */
export function StoreHeader({ store, compact = false }: { store: PublicStore; compact?: boolean }) {
  const look = useStoreLook();
  const router = useRouter();
  const { contact, branding } = store;
  if (compact) {
    return (
      <Pressable
        onPress={() => router.push(`/store/${encodeURIComponent(store.slug)}` as never)}
        accessibilityRole="link"
        accessibilityLabel={`${store.name}, store home`}
        style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}
        testID="store-public"
      >
        {branding.logo ? (
          <SizedImage
            uri={branding.logo.url}
            displayWidth={44}
            style={[styles.logo, { width: 44, height: 44, borderRadius: look.radius.control }]}
            contentFit="contain"
            testID="store-public-logo"
          />
        ) : null}
        <AppText variant="heading" style={{ fontFamily: look.headingFont, flex: 1 }} testID="store-public-name">
          {store.name}
        </AppText>
      </Pressable>
    );
  }
  const address = contact.address
    ? [contact.address.line, contact.address.city, contact.address.state, contact.address.pincode].filter(Boolean).join(', ')
    : null;

  return (
    <View
      style={[
        { gap: spacing.md },
        look.themed ? { backgroundColor: look.brandSurface, borderRadius: look.radius.panel, padding: spacing.md } : null,
      ]}
      testID="store-public"
      accessibilityHint={look.themed ? `${look.preset} theme` : undefined}
    >
      {branding.banner ? (
        <SizedImage
          uri={branding.banner.url}
          screenFraction={1}
          style={[styles.banner, { borderRadius: look.radius.card }]}
          contentFit="cover"
          accessibilityLabel={branding.banner.alt ?? undefined}
          testID="store-public-banner"
        />
      ) : null}
      <View style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' }}>
        {branding.logo ? (
          <SizedImage
            uri={branding.logo.url}
            displayWidth={64}
            style={[styles.logo, { borderRadius: look.radius.control }]}
            contentFit="contain"
            testID="store-public-logo"
          />
        ) : null}
        <View style={{ flex: 1, gap: spacing.xs }}>
          <AppText variant="title" accessibilityRole="header" style={{ fontFamily: look.headingFont }} testID="store-public-name">
            {store.name}
          </AppText>
          {store.description ? (
            <AppText variant="small" color={colors.muted} testID="store-public-description">
              {store.description}
            </AppText>
          ) : null}
        </View>
      </View>
      {contact.phone || contact.email || address ? (
        <View style={{ gap: spacing.xs }} testID="store-public-contact">
          {contact.phone ? (
            <AppText
              variant="smallStrong"
              color={look.brand}
              accessibilityRole="link"
              onPress={() => void Linking.openURL(`tel:${contact.phone}`)}
              testID="store-public-phone"
            >
              {contact.phone}
            </AppText>
          ) : null}
          {contact.email ? (
            <AppText
              variant="smallStrong"
              color={look.brand}
              accessibilityRole="link"
              onPress={() => void Linking.openURL(`mailto:${contact.email}`)}
              testID="store-public-email"
            >
              {contact.email}
            </AppText>
          ) : null}
          {address ? (
            <AppText variant="small" color={colors.inkSoft}>
              {address}
            </AppText>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { width: '100%', aspectRatio: 3, borderRadius: radius.lg, backgroundColor: colors.surfaceSunken },
  logo: {
    width: 64,
    height: 64,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
});
