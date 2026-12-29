import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { ProductQuickView } from '../../src/components/ProductQuickView';
import type { ProductDTO } from '../../src/api/types';
import { StoreHeader } from '../../src/features/stores/StoreHeader';
import { StoreFooter, StoreMenu } from '../../src/features/stores/StoreNav';
import { RichText, StoreSections } from '../../src/features/stores/StoreSections';
import { StoreThemeProvider } from '../../src/features/stores/storeTheme';
import { useStoreDraftPreview } from '../../src/features/stores/useStoreDesign';
import { Alert, AppText, Button, Skeleton, colors, radius, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  STORE PREVIEW (SaaS S6b) — the website's /vendor/store/preview
 * ==========================================================================
 *
 * The seller's DRAFT (theme and home page sections), drawn by the same
 * components as the live store screen. Only the signed-in owner can see it:
 * the data comes from the owner's own preview route (by their sign-in, never
 * cached), so there is no link that could show a draft to anyone else.
 *
 * Works before the store is open. Links are inert here; product cards open
 * the marketplace's product page.
 */
const PADDING = spacing.md;

export default function StorePreviewScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const preview = useStoreDraftPreview();
  const error = preview.error as { code?: string; message: string } | null;
  const disabled = preview.isError && error?.code === 'FEATURE_DISABLED';
  const [quickView, setQuickView] = useState<ProductDTO | null>(null);

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: 'Store preview' }} />
      <View style={styles.banner} testID="store-preview-banner">
        <AppText variant="smallStrong">Preview — only you can see this. Shoppers see your published design.</AppText>
        {preview.data?.hasUnpublishedChanges ? (
          <AppText variant="caption" color={colors.inkSoft} testID="store-preview-unpublished">
            This draft has changes that are not published.
          </AppText>
        ) : null}
        <Button
          title="Edit sections"
          size="sm"
          variant="secondary"
          fullWidth={false}
          onPress={() => router.push('/vendor/store-sections' as never)}
          testID="store-preview-edit"
        />
        <Button
          title="Edit menus"
          size="sm"
          variant="ghost"
          fullWidth={false}
          onPress={() => router.push('/vendor/store-navigation' as never)}
          testID="store-preview-edit-menus"
        />
      </View>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={preview.isRefetching} onRefresh={() => void preview.refetch()} />}
        testID="store-preview-page"
      >
        {preview.isPending ? <Skeleton height={240} rounded={radius.lg} /> : null}
        {disabled ? (
          <Alert tone="info" title="Store design is not switched on yet" testID="store-preview-disabled">
            Your store keeps the marketplace’s look for now.
          </Alert>
        ) : null}
        {preview.isError && !disabled ? (
          <Alert tone="danger" title="Could not load your preview" testID="store-preview-error">
            {error?.message}
          </Alert>
        ) : null}
        {preview.isSuccess ? (
          <StoreThemeProvider theme={preview.data.store.theme}>
            <View style={{ gap: spacing.lg }}>
              <StoreHeader store={preview.data.store} />
              <StoreMenu navigation={preview.data.store.navigation} preview />
              {preview.data.sections.length ? (
                <StoreSections
                  sections={preview.data.sections}
                  slug={preview.data.store.slug}
                  onQuickView={(product) => setQuickView(product)}
                  width={width - PADDING * 2}
                  preview
                />
              ) : (
                <AppText variant="small" color={colors.muted} testID="store-preview-empty">
                  No sections in your draft yet. Shoppers see your products under your store’s name.
                </AppText>
              )}
              <AppText variant="caption" color={colors.muted}>
                On your live page, all your products on sale are listed below these sections.
              </AppText>
              {preview.data.about ? (
                <View style={styles.about} testID="store-preview-about">
                  <AppText variant="caption" color={colors.muted}>
                    Your About page
                  </AppText>
                  <AppText variant="heading">{preview.data.about.heading ?? 'About us'}</AppText>
                  <RichText text={preview.data.about.body} />
                </View>
              ) : null}
              <StoreFooter navigation={preview.data.store.navigation} storeName={preview.data.store.name} preview />
            </View>
            <ProductQuickView product={quickView} onClose={() => setQuickView(null)} />
          </StoreThemeProvider>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  banner: {
    gap: spacing.xs,
    padding: spacing.md,
    backgroundColor: colors.warningSurface,
    borderBottomWidth: 1,
    borderBottomColor: colors.warningBorder,
  },
  content: { padding: PADDING, gap: spacing.md, paddingBottom: spacing.xxl },
  about: { gap: spacing.sm, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border, borderRadius: radius.md, padding: spacing.md },
});
