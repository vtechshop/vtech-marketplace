import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { SizedImage } from '../../src/components/SizedImage';
import { Stack, useRouter } from 'expo-router';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  ListStatus,
  Pager,
} from '../../src/components/admin';
import { usePendingProducts } from '../../src/features/admin/core/useAdminCore';
import { PERMISSIONS } from '../../src/features/admin/permissions';
import { AppText, Card, Row, colors, radius, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  PRODUCT REVIEW — `pages/admin/AdminProductReview.jsx`, the queue
 * ==========================================================================
 *
 * Listings awaiting review, oldest first, as the server orders them. The
 * website shows the queue beside the listing; a phone shows one, then the
 * other (`product/[id]`).
 *
 * Approving a product publishes it — said here, before anybody opens one.
 */

function Queue() {
  const router = useRouter();
  const [page, setPage] = useState(1);
  const query = usePendingProducts({ page, limit: 20 });

  const waiting = query.data?.pagination?.total ?? query.data?.items.length ?? 0;

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-products">
      <AdminIntro
        title="Product review"
        description={
          query.data
            ? `${waiting} ${waiting === 1 ? 'listing' : 'listings'} awaiting review, oldest first. Approving a product publishes it.`
            : 'Approving a product publishes it.'
        }
      />

      <ListStatus
        query={query}
        label="the queue"
        emptyTitle="Nothing to review"
        emptyDescription="The queue is empty."
        testID="admin-products"
      />

      {query.data?.items.map((product) => {
        const image = product.media?.[0]?.url;
        const detail = [product.seller?.businessName, (product.channels ?? []).join(', ')]
          .filter(Boolean)
          .join(' · ');

        return (
          <Card
            key={product.id}
            onPress={() => router.push(`/admin/product/${product.id}` as never)}
            accessibilityLabel={`${product.name ?? 'Product'}, ${detail}`}
            testID={`admin-product-${product.id}`}
          >
            <Row gap={spacing.md}>
              <View style={styles.thumbnail}>
                {image ? (
                  <SizedImage
                    uri={image}
                    displayWidth={48}
                    style={{ width: '100%', height: '100%' }}
                    contentFit="contain"
                    transition={150}
                    cachePolicy="memory-disk"
                    accessibilityIgnoresInvertColors
                  />
                ) : null}
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText variant="smallStrong" numberOfLines={2}>
                  {product.name ?? 'Product'}
                </AppText>
                <AppText variant="caption" color={colors.muted} numberOfLines={1}>
                  {detail}
                </AppText>
              </View>
            </Row>
          </Card>
        );
      })}

      <Pager pagination={query.data?.pagination} onPage={setPage} noun="listings" testID="admin-products-pager" />
    </AdminScroll>
  );
}

export default function AdminProductsScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Product review' }} />
      <AdminGate permission={PERMISSIONS.PRODUCT_APPROVE}>
        <Queue />
      </AdminGate>
    </>
  );
}

const styles = StyleSheet.create({
  thumbnail: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceSunken,
    overflow: 'hidden',
  },
});
