import React, { useEffect } from 'react';
import { Linking, ScrollView, StyleSheet, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { StoreThemeProvider, useStoreLook } from '../../../../src/features/stores/storeTheme';
import { StoreHeader } from '../../../../src/features/stores/StoreHeader';
import { StoreFooter, StoreMenu } from '../../../../src/features/stores/StoreNav';
import { StoreNotFound } from '../../../../src/features/stores/StoreFront';
import { RichText } from '../../../../src/features/stores/StoreSections';
import type { StorePageKey } from '../../../../src/features/stores/sectionCatalog';
import {
  usePublicStorePage,
  type PublicStore,
  type PublicStorePage,
} from '../../../../src/features/stores/usePublicStore';
import { Alert, AppText, Button, Skeleton, colors, radius, spacing } from '../../../../src/ui';

/**
 * ==========================================================================
 *  A STORE'S ABOUT AND CONTACT PAGES (SaaS S6c) — the website's /store/:slug/pages/:page
 * ==========================================================================
 *
 * About is what the seller wrote and PUBLISHED, drawn as text (the website's
 * few marks: bold, italic, lists). Contact is the store's own contact
 * details. Returns, shipping and refunds are not store pages: the footer links
 * to the platform's policies, which govern every order.
 */

const TITLES: Record<StorePageKey, string> = { about: 'About us', contact: 'Contact' };
const isPage = (value: string | undefined): value is StorePageKey => value === 'about' || value === 'contact';

export default function StoreInfoScreen() {
  const { slug, page } = useLocalSearchParams<{ slug: string; page: string }>();
  const router = useRouter();
  const known = isPage(page);
  const found = usePublicStorePage(slug, known ? page : undefined);
  const error = found.error as { status?: number; code?: string; message: string } | null;
  const store = found.data?.store;

  const current = store?.slug;
  useEffect(() => {
    if (current && current !== slug && known) router.replace(`/store/${encodeURIComponent(current)}/pages/${page}` as never);
  }, [current, slug, page, known, router]);

  const title = known ? (store ? `${TITLES[page]} · ${store.name}` : TITLES[page]) : 'Page not found';
  if (!known || (found.isError && error?.status === 404 && error?.code !== 'STORE_NOT_FOUND')) {
    return (
      <View style={[styles.content, styles.centered]} testID="store-page-not-found">
        <Stack.Screen options={{ title: 'Page not found' }} />
        <AppText variant="title" accessibilityRole="header">
          Page not found
        </AppText>
        <AppText variant="small" color={colors.muted} style={{ textAlign: 'center' }}>
          This store has no such page right now.
        </AppText>
        <Button
          title="Back to the store"
          variant="secondary"
          fullWidth={false}
          onPress={() => router.replace(`/store/${encodeURIComponent(slug ?? '')}` as never)}
          testID="store-page-back"
        />
      </View>
    );
  }
  if (found.isError && error?.code === 'STORE_NOT_FOUND') return <StoreNotFound />;
  if (found.isPending) {
    return (
      <View style={styles.content} accessibilityLabel="Loading the page">
        <Stack.Screen options={{ title }} />
        <Skeleton height={28} rounded={radius.md} />
        <Skeleton height={160} rounded={radius.lg} />
      </View>
    );
  }
  if (found.isError || !found.data) {
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <Alert tone="danger" title="Could not load this page" testID="store-page-error">
          <AppText variant="small">{error?.message}</AppText>
          <View style={{ marginTop: spacing.sm }}>
            <Button title="Try again" variant="secondary" fullWidth={false} onPress={() => void found.refetch()} />
          </View>
        </Alert>
      </ScrollView>
    );
  }

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title }} />
      <StoreThemeProvider theme={found.data.store.theme}>
        <InfoBody store={found.data.store} content={found.data.page} />
      </StoreThemeProvider>
    </View>
  );
}

function InfoBody({ store, content }: { store: PublicStore; content: PublicStorePage }) {
  const look = useStoreLook();
  return (
    <ScrollView contentContainerStyle={[styles.content, { paddingBottom: spacing.xxl }]}>
      <StoreHeader store={store} compact />
      <StoreMenu navigation={store.navigation} />
      <View style={{ gap: spacing.md }} testID={`store-page-${content.key}`}>
        <AppText variant="title" accessibilityRole="header" style={{ fontFamily: look.headingFont }} testID="store-page-title">
          {content.key === 'about' ? (content.heading ?? TITLES.about) : TITLES.contact}
        </AppText>
        {content.key === 'about' ? (
          <View testID="store-page-body">
            <RichText text={content.body} />
          </View>
        ) : (
          <View style={{ gap: spacing.sm }} testID="store-page-contact-details">
            {content.phone ? (
              <AppText
                variant="bodyStrong"
                color={look.brand}
                accessibilityRole="link"
                onPress={() => void Linking.openURL(`tel:${content.phone}`)}
                testID="store-page-phone"
              >
                {content.phone}
              </AppText>
            ) : null}
            {content.email ? (
              <AppText
                variant="bodyStrong"
                color={look.brand}
                accessibilityRole="link"
                onPress={() => void Linking.openURL(`mailto:${content.email}`)}
                testID="store-page-email"
              >
                {content.email}
              </AppText>
            ) : null}
            {content.address ? (
              <AppText variant="body" color={colors.inkSoft} testID="store-page-address">
                {content.address}
              </AppText>
            ) : null}
          </View>
        )}
      </View>
      <StoreFooter navigation={store.navigation} storeName={store.name} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md },
  centered: { alignItems: 'center', paddingTop: spacing.xxl },
});
