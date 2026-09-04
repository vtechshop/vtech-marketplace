import React, { useState } from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { useProduct, useRelatedProducts } from '../../src/features/catalog/useCatalog';
import { useAddToCart } from '../../src/features/commerce/useCommerce';
import { useAuth } from '../../src/auth/AuthProvider';
import { ProductCard } from '../../src/components/ProductCard';
import { discountPercent, effectivePrice, formatMoney, hasDiscount } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Button,
  Divider,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
  radius,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  PRODUCT DETAIL  (Phase P7, P13)
 * ==========================================================================
 *
 * Also a DEEP LINK target: `marketplace://product/<id>` and
 * `https://<domain>/product/<id>` both land here.
 *
 * The id in the URL is not a capability. This screen asks the server for the
 * product, and the server applies the same visibility rules it applies to
 * everyone — an unpublished product, a B2B-only listing, or one whose seller is
 * suspended answers 404 whether the link was typed, shared or guessed. Nothing
 * is decided here (Phase P13).
 */
export default function ProductScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const { isAuthenticated } = useAuth();

  const product = useProduct(id);
  const related = useRelatedProducts(id);
  const addToCart = useAddToCart();

  const [added, setAdded] = useState(false);

  if (product.isPending) return <Loading label="Loading product…" />;

  if (product.isError) {
    const error = product.error as ApiError;
    return (
      <ErrorState
        title={error.status === 404 ? 'Product not available' : 'Could not load this product'}
        message={
          error.status === 404
            ? 'It may have been removed, or it is not on sale here.'
            : error.message
        }
        onRetry={error.isRetryable ? () => void product.refetch() : undefined}
      />
    );
  }

  const item = product.data?.product;
  if (!item) return <ErrorState title="Product not available" />;

  const price = effectivePrice(item.b2c);
  const discount = discountPercent(item.b2c);
  const images = item.media?.filter((m) => m.visibility === 'PUBLIC') ?? [];

  const onAdd = () => {
    if (!isAuthenticated) {
      router.push({ pathname: '/(auth)/login', params: { next: `/product/${id}` } });
      return;
    }

    addToCart.mutate(
      { productId: item.id, quantity: 1 },
      { onSuccess: () => setAdded(true) },
    );
  };

  return (
    <>
      <Stack.Screen options={{ title: item.brand ?? 'Product' }} />

      <ScrollView contentContainerStyle={{ paddingBottom: spacing.xxxl }}>
        {images.length > 0 ? (
          <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false}>
            {images.map((media, index) => (
              <Image
                key={media.publicId ?? `${media.url}-${index}`}
                source={{ uri: media.url }}
                style={{ width, height: width, backgroundColor: colors.surfaceMuted }}
                contentFit="cover"
                transition={150}
                cachePolicy="memory-disk"
                accessibilityLabel={media.alt ?? `${item.name} image ${index + 1}`}
              />
            ))}
          </ScrollView>
        ) : (
          <View
            style={{ width, height: width * 0.6, backgroundColor: colors.surfaceMuted }}
            accessibilityLabel="No image available"
          />
        )}

        <View style={{ padding: spacing.lg, gap: spacing.sm }}>
          {item.brand ? (
            <AppText variant="caption" color={colors.muted}>
              {item.brand}
            </AppText>
          ) : null}

          <AppText variant="title">{item.name}</AppText>

          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            <AppText variant="display">{formatMoney(price)}</AppText>
            {hasDiscount(item.b2c) ? (
              <>
                <AppText
                  variant="body"
                  color={colors.muted}
                  style={{ textDecorationLine: 'line-through' }}
                >
                  {formatMoney(item.b2c?.mrp ?? null)}
                </AppText>
                {discount ? <Badge label={`${discount}% off`} tone="success" /> : null}
              </>
            ) : null}
          </Row>

          {item.b2c?.taxRateBasisPoints ? (
            <AppText variant="caption" color={colors.muted}>
              Inclusive of taxes. Final amount confirmed at checkout.
            </AppText>
          ) : null}

          {item.shortDescription ? (
            <AppText variant="body" color={colors.onMuted} style={{ marginTop: spacing.sm }}>
              {item.shortDescription}
            </AppText>
          ) : null}

          <Divider />

          {item.features?.length ? (
            <View style={{ gap: spacing.xs }}>
              <AppText variant="heading">Highlights</AppText>
              {item.features.map((feature) => (
                <AppText key={feature} variant="body" color={colors.onMuted}>
                  •  {feature}
                </AppText>
              ))}
            </View>
          ) : null}

          {item.specifications?.length ? (
            <View style={{ gap: spacing.xs, marginTop: spacing.md }}>
              <AppText variant="heading">Specifications</AppText>
              {item.specifications.map((spec) => (
                <Row key={`${spec.key}-${spec.value}`} justify="space-between">
                  <AppText variant="caption" color={colors.muted}>
                    {spec.key}
                  </AppText>
                  <AppText variant="caption">{spec.value}</AppText>
                </Row>
              ))}
            </View>
          ) : null}

          {related.data?.products?.length ? (
            <View style={{ gap: spacing.sm, marginTop: spacing.xl }}>
              <AppText variant="heading">Related products</AppText>
              {related.data.products.slice(0, 4).map((candidate) => (
                <ProductCard key={candidate.id} product={candidate} />
              ))}
            </View>
          ) : null}
        </View>
      </ScrollView>

      <View
        style={{
          padding: spacing.lg,
          borderTopWidth: 1,
          borderTopColor: colors.border,
          backgroundColor: colors.surface,
          borderTopLeftRadius: radius.lg,
          borderTopRightRadius: radius.lg,
        }}
      >
        {addToCart.isError ? (
          <AppText
            variant="caption"
            color={colors.danger}
            style={{ marginBottom: spacing.sm }}
            accessibilityLiveRegion="polite"
          >
            {(addToCart.error as ApiError).message}
          </AppText>
        ) : null}

        <Row gap={spacing.sm}>
          <View style={{ flex: 1 }}>
            <Button
              title={added ? 'Added to cart' : 'Add to cart'}
              onPress={onAdd}
              loading={addToCart.isPending}
              testID="add-to-cart"
              accessibilityHint={`Add ${item.name} to your cart`}
            />
          </View>
          {added ? (
            <View style={{ flex: 1 }}>
              <Button
                title="View cart"
                variant="secondary"
                onPress={() => router.push('/(tabs)/cart')}
              />
            </View>
          ) : null}
        </Row>
      </View>
    </>
  );
}
