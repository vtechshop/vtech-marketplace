import React from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { SizedImage } from '../../src/components/SizedImage';
import { Stack, useRouter } from 'expo-router';
import {
  useMoveToCart,
  useRemoveSavedItem,
  useWishlist,
  type SavedItem,
} from '../../src/features/wishlist/useWishlist';
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Loading,
  Row,
  colors,
  radius,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  SAVED ITEMS — `pages/Wishlist.jsx`
 * ==========================================================================
 *
 * The account's saved list: `/customer/wishlist`. The same list the website
 * shows — something saved there is here, and something moved to the cart here
 * is gone from there.
 *
 * THE PRICE IS TODAY'S, and a product that has been withdrawn since it was
 * saved says so ("No longer available") instead of showing a price nobody can
 * pay. It can still be removed; it cannot be moved to the cart, and the server
 * would refuse if it were asked.
 *
 * MOVING TO THE CART uses the product's own minimum quantity, which arrives
 * with the list. The server puts it in the cart and takes it off this list in
 * one step.
 */

function SavedRow({ entry }: { entry: SavedItem }) {
  const router = useRouter();
  const remove = useRemoveSavedItem();
  const move = useMoveToCart();

  const product = entry.product;
  const busy = remove.isPending || move.isPending;
  const error = (move.error ?? remove.error) as ApiError | null;

  return (
    <Card testID={`saved-${entry.productId}`} style={{ gap: spacing.md }}>
      <Row gap={spacing.md} align="flex-start">
        <View style={styles.thumbnail}>
          {product?.image ? (
            <SizedImage
              uri={product.image}
              displayWidth={72}
              style={{ width: '100%', height: '100%' }}
              contentFit="contain"
              transition={150}
              cachePolicy="memory-disk"
              accessibilityIgnoresInvertColors
            />
          ) : null}
        </View>

        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          {product?.brand ? (
            <AppText variant="overline" color={colors.muted} numberOfLines={1} style={{ textTransform: 'uppercase' }}>
              {product.brand}
            </AppText>
          ) : null}
          <AppText
            variant="smallStrong"
            numberOfLines={2}
            onPress={product ? () => router.push(`/product/${product.id}`) : undefined}
            accessibilityRole={product ? 'link' : undefined}
          >
            {product?.name ?? 'No longer available'}
          </AppText>
          {product ? (
            <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
              <AppText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
                {formatMoney(product.price)}
              </AppText>
              {product.mrp != null && product.price != null && product.mrp > product.price ? (
                <AppText variant="caption" color={colors.muted} style={{ textDecorationLine: 'line-through' }}>
                  {formatMoney(product.mrp)}
                </AppText>
              ) : null}
            </Row>
          ) : (
            <Badge label="Unavailable" tone="warning" />
          )}
          {entry.note ? (
            <AppText variant="caption" color={colors.muted}>
              {entry.note}
            </AppText>
          ) : null}
        </View>
      </Row>

      {error ? (
        <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
          {error.message}
        </AppText>
      ) : null}

      <Row gap={spacing.sm}>
        <View style={{ flex: 1 }}>
          <Button
            title="Move to cart"
            size="sm"
            // Withdrawn since it was saved: there is nothing to put in a cart.
            disabled={!entry.available || !product || busy}
            loading={move.isPending}
            onPress={() =>
              product && move.mutate({ productId: entry.productId, quantity: product.minimumQuantity })
            }
            testID={`saved-move-${entry.productId}`}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            title="Remove"
            size="sm"
            variant="secondary"
            disabled={busy}
            loading={remove.isPending}
            onPress={() => remove.mutate(entry.productId)}
            testID={`saved-remove-${entry.productId}`}
          />
        </View>
      </Row>
    </Card>
  );
}

export default function SavedItemsScreen() {
  const router = useRouter();
  const wishlist = useWishlist();

  if (wishlist.isPending) {
    return (
      <>
        <Stack.Screen options={{ title: 'Saved items' }} />
        <Loading label="Loading your saved items…" />
      </>
    );
  }

  if (wishlist.isError) {
    const error = wishlist.error as ApiError;
    return (
      <>
        <Stack.Screen options={{ title: 'Saved items' }} />
        <ErrorState
          error={error}
          title="Could not load your saved items"
          message={error.message}
          onRetry={error.isRetryable ? () => void wishlist.refetch() : undefined}
        />
      </>
    );
  }

  const items = wishlist.data?.items ?? [];
  const limit = wishlist.data?.limits?.maxItems;

  return (
    <>
      <Stack.Screen options={{ title: 'Saved items' }} />
      <FlatList
        data={items}
        keyExtractor={(entry) => entry.id}
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        refreshing={wishlist.isRefetching}
        onRefresh={() => void wishlist.refetch()}
        ListHeaderComponent={
          items.length > 0 ? (
            <View style={{ gap: spacing.sm, marginBottom: spacing.xs }}>
              <AppText variant="small" color={colors.muted} testID="saved-count">
                {items.length} saved {items.length === 1 ? 'item' : 'items'}
                {limit ? ` of ${limit}` : ''}
              </AppText>
              {items.some((entry) => !entry.available) ? (
                <Alert tone="warning">Some of what you saved is no longer on sale.</Alert>
              ) : null}
            </View>
          ) : null
        }
        ListEmptyComponent={
          <EmptyState
            title="Nothing saved yet"
            description="Save products while you browse and they will wait here."
            actionLabel="Browse products"
            onAction={() => router.push('/(tabs)/search')}
          />
        }
        renderItem={({ item }) => <SavedRow entry={item} />}
      />
    </>
  );
}

const styles = StyleSheet.create({
  thumbnail: {
    width: 72,
    height: 72,
    borderRadius: radius.md,
    overflow: 'hidden',
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
});
