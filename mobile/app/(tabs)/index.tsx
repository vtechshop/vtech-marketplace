import React, { useCallback } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useHome, useSponsored, useCategories } from '../../src/features/catalog/useCatalog';
import { ProductCard } from '../../src/components/ProductCard';
import {
  AppText,
  Badge,
  Card,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import type { ProductDTO, SponsoredPlacement } from '../../src/api/types';

/**
 * ==========================================================================
 *  HOME  (Phase P7, P11)
 * ==========================================================================
 *
 * Sponsored placements are rendered in their OWN section, above the organic
 * ones, labelled, and never concatenated into `newArrivals` or `deals`. That
 * separation is structural here — the two come from different queries and are
 * held in different variables, so there is no expression in this file that
 * could merge them by accident.
 */

type Section =
  | { kind: 'sponsored'; items: SponsoredPlacement[] }
  | { kind: 'categories'; items: { id: string; name: string }[] }
  | { kind: 'products'; title: string; items: ProductDTO[] };

export default function HomeScreen() {
  const router = useRouter();
  const home = useHome();
  const sponsored = useSponsored();
  const categories = useCategories();

  const onRefresh = useCallback(() => {
    void home.refetch();
    void sponsored.refetch();
  }, [home, sponsored]);

  if (home.isPending) return <Loading label="Loading the storefront…" />;

  if (home.isError) {
    const error = home.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void home.refetch() : undefined}
        testID="home-error"
      />
    );
  }

  const sections: Section[] = [];

  const categoryList = categories.data?.categories ?? [];
  if (categoryList.length > 0) {
    sections.push({
      kind: 'categories',
      items: categoryList.slice(0, 8).map((c) => ({ id: c.id, name: c.name })),
    });
  }

  // Its own section. Never merged with the two below.
  const placements = sponsored.data?.sponsored ?? [];
  if (placements.length > 0) sections.push({ kind: 'sponsored', items: placements });

  if (home.data?.newArrivals?.length) {
    sections.push({ kind: 'products', title: 'New arrivals', items: home.data.newArrivals });
  }
  if (home.data?.deals?.length) {
    sections.push({ kind: 'products', title: 'Deals', items: home.data.deals });
  }

  return (
    <FlatList
      data={sections}
      keyExtractor={(section, index) => `${section.kind}-${index}`}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.xl }}
      refreshControl={
        <RefreshControl refreshing={home.isRefetching} onRefresh={onRefresh} />
      }
      ListEmptyComponent={
        <ErrorState title="Nothing to show yet" message="The catalogue is empty right now." />
      }
      renderItem={({ item: section }) => {
        if (section.kind === 'categories') {
          return (
            <View style={{ gap: spacing.sm }}>
              <AppText variant="heading">Browse</AppText>
              <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                {section.items.map((category) => (
                  <Card
                    key={category.id}
                    onPress={() =>
                      router.push({ pathname: '/(tabs)/search', params: { category: category.id } })
                    }
                    accessibilityLabel={`Browse ${category.name}`}
                    style={{ paddingVertical: spacing.sm, paddingHorizontal: spacing.md }}
                  >
                    <AppText variant="caption">{category.name}</AppText>
                  </Card>
                ))}
              </Row>
            </View>
          );
        }

        if (section.kind === 'sponsored') {
          return (
            <View style={{ gap: spacing.sm }}>
              <Row justify="space-between">
                <AppText variant="heading">Sponsored</AppText>
                <Badge label="Ad" tone="sponsored" />
              </Row>
              <AppText variant="caption" color={colors.muted}>
                Paid placements from sellers on this marketplace.
              </AppText>
              {section.items.map((placement) => (
                <ProductCard
                  key={placement.placementToken}
                  product={placement.product}
                  sponsored
                />
              ))}
            </View>
          );
        }

        return (
          <View style={{ gap: spacing.sm }}>
            <AppText variant="heading">{section.title}</AppText>
            {section.items.map((product) => (
              <ProductCard key={product.id} product={product} />
            ))}
          </View>
        );
      }}
    />
  );
}
