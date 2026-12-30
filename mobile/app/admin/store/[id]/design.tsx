import React from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { AdminGate, formatDate } from '../../../../src/components/admin';
import { PERMISSIONS } from '../../../../src/features/admin/permissions';
import {
  useAdminStoreDesign,
  useAdminStoreDesignPreview,
  type AdminDesignView,
} from '../../../../src/features/admin/stores/useAdminStores';
import { StoreHeader } from '../../../../src/features/stores/StoreHeader';
import { StoreFooter, StoreMenu } from '../../../../src/features/stores/StoreNav';
import { RichText, StoreSections } from '../../../../src/features/stores/StoreSections';
import { StoreThemeProvider } from '../../../../src/features/stores/storeTheme';
import { Alert, AppText, Chip, Skeleton, colors, radius, spacing } from '../../../../src/ui';

/**
 * ==========================================================================
 *  A STORE'S DESIGN AS SHOPPERS SEE IT (SaaS S6d)
 * ==========================================================================
 *
 * The website's /admin/stores/:id/design: the published design, the seller's
 * draft, or a kept revision (?view=published|draft|revision&version=N),
 * drawn by the same components as the store screen, with links inert.
 * Read-only; the server audits every read.
 */

const PADDING = spacing.md;

function Preview({ storeId }: { storeId: string }) {
  const params = useLocalSearchParams<{ view?: string; version?: string }>();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const view: AdminDesignView = params.view === 'draft' || params.view === 'revision' ? params.view : 'published';
  const version = view === 'revision' ? Number(params.version) || null : null;
  const design = useAdminStoreDesign(storeId);
  const preview = useAdminStoreDesignPreview(storeId, { view, version });
  const error = preview.error as { status?: number; message: string } | null;
  const name = design.data?.store.name ?? 'Store';

  const show = (next: AdminDesignView, nextVersion?: number) =>
    router.setParams(
      next === 'revision' ? { view: next, version: String(nextVersion) } : { view: next, version: undefined } as never,
    );

  return (
    <View style={styles.page}>
      <View style={styles.banner} testID="admin-design-preview-banner">
        <AppText variant="smallStrong">
          {name}: {view === 'draft' ? 'the seller’s draft' : view === 'revision' ? `version ${version}` : 'what shoppers see'}. Read-only.
        </AppText>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
          <Chip label="Published" selected={view === 'published'} onPress={() => show('published')} compact testID="admin-design-preview-tab-published" />
          <Chip label="Seller’s draft" selected={view === 'draft'} onPress={() => show('draft')} compact testID="admin-design-preview-tab-draft" />
          {(design.data?.revisions ?? []).map((revision) => (
            <Chip
              key={revision.version}
              label={`v${revision.version}${revision.live ? ' (live)' : ''}`}
              selected={view === 'revision' && version === revision.version}
              onPress={() => show('revision', revision.version)}
              compact
              testID={`admin-design-preview-revision-${revision.version}`}
            />
          ))}
        </ScrollView>
        {preview.data?.removal ? (
          <AppText variant="caption" color={colors.inkSoft} testID="admin-design-preview-removal">
            The published design was removed on {formatDate(preview.data.removal.at)}: {preview.data.removal.reason}
          </AppText>
        ) : null}
      </View>
      <ScrollView contentContainerStyle={styles.content} testID="admin-design-preview">
        {preview.isPending ? <Skeleton height={240} rounded={radius.lg} /> : null}
        {preview.isError && error?.status === 404 ? (
          <Alert tone="info" title="Nothing to show" testID="admin-design-preview-not-found">
            {error.message}
          </Alert>
        ) : null}
        {preview.isError && error?.status !== 404 ? (
          <Alert tone="danger" title="Could not load the design" testID="admin-design-preview-error">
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
                  width={width - PADDING * 2}
                  preview
                />
              ) : (
                <AppText variant="small" color={colors.muted} testID="admin-design-preview-empty">
                  No sections: shoppers see the store’s products under its name.
                </AppText>
              )}
              {preview.data.about ? (
                <View style={styles.about} testID="admin-design-preview-about">
                  <AppText variant="caption" color={colors.muted}>
                    About page
                  </AppText>
                  <AppText variant="heading">{preview.data.about.heading ?? 'About us'}</AppText>
                  <RichText text={preview.data.about.body} />
                </View>
              ) : null}
              <StoreFooter navigation={preview.data.store.navigation} storeName={preview.data.store.name} preview />
            </View>
          </StoreThemeProvider>
        ) : null}
      </ScrollView>
    </View>
  );
}

export default function AdminStoreDesignScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <>
      <Stack.Screen options={{ title: 'Store design' }} />
      <AdminGate permission={PERMISSIONS.STORE_READ_ANY}>{id ? <Preview storeId={id} /> : null}</AdminGate>
    </>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  banner: {
    gap: spacing.sm,
    padding: spacing.md,
    backgroundColor: colors.warningSurface,
    borderBottomWidth: 1,
    borderBottomColor: colors.warningBorder,
  },
  content: { padding: PADDING, gap: spacing.md, paddingBottom: spacing.xxl },
  about: { gap: spacing.sm, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border, borderRadius: radius.md, padding: spacing.md },
});
