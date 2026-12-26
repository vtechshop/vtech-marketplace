import React, { useEffect } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { usePublicStoreProduct } from '../../../../src/features/stores/usePublicStore';
import { Alert, AppText, Button, Loading, colors, spacing } from '../../../../src/ui';

/**
 * ==========================================================================
 *  A STORE'S PRODUCT (SaaS S4b) — the website's /store/:slug/products/:ref
 * ==========================================================================
 *
 * `ref` is the product's store handle (or its id). The server finds it ONLY
 * among this store's products on sale; the app then opens its usual product
 * screen in this one's place. A khirana.in/store/<slug>/products/<handle>
 * link lands here: the app's links cover the whole web domain, and this route
 * has the website's own path.
 */
export default function StoreProductScreen() {
  const { slug, ref } = useLocalSearchParams<{ slug: string; ref: string }>();
  const router = useRouter();
  const found = usePublicStoreProduct(slug, ref);
  const error = found.error as { status?: number; code?: string; message: string } | null;
  const productId = found.data?.product?.id;

  useEffect(() => {
    if (productId) router.replace(`/product/${productId}` as never);
  }, [productId, router]);

  if (found.isError && error?.code === 'STORE_NOT_FOUND') {
    return (
      <View style={[styles.content, styles.centered]} testID="store-not-found">
        <AppText variant="title" accessibilityRole="header">
          Store not found
        </AppText>
        <AppText variant="small" color={colors.muted} style={styles.centerText}>
          This store does not exist, or is not open right now.
        </AppText>
        <Button
          title="Browse all products"
          variant="secondary"
          fullWidth={false}
          onPress={() => router.replace('/search' as never)}
        />
      </View>
    );
  }

  if (found.isError && error?.status === 404) {
    return (
      <View style={[styles.content, styles.centered]} testID="store-product-not-found">
        <AppText variant="title" accessibilityRole="header">
          Product not available
        </AppText>
        <AppText variant="small" color={colors.muted} style={styles.centerText}>
          This store does not sell this product right now, or the link is wrong.
        </AppText>
        <Button
          title="Back to the store"
          variant="secondary"
          fullWidth={false}
          onPress={() => router.replace(`/store/${encodeURIComponent(slug ?? '')}` as never)}
          testID="store-product-back"
        />
      </View>
    );
  }

  if (found.isError) {
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <Alert tone="danger" title="Could not load this product" testID="store-product-error">
          <AppText variant="small">{error?.message}</AppText>
          <View style={{ marginTop: spacing.sm }}>
            <Button title="Try again" variant="secondary" fullWidth={false} onPress={() => void found.refetch()} />
          </View>
        </Alert>
      </ScrollView>
    );
  }

  return <Loading label="Loading product…" />;
}

const styles = StyleSheet.create({
  content: { padding: spacing.md, gap: spacing.md },
  centered: { alignItems: 'center', paddingTop: spacing.xxl },
  centerText: { textAlign: 'center' },
});
