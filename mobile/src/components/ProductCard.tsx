import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { AppText, Badge, Card, Row, colors, spacing, radius } from '../ui';
import { discountPercent, effectivePrice, formatMoney, hasDiscount } from '../lib/money';
import type { ProductDTO } from '../api/types';

/**
 * One product, in a list.
 *
 * ---------------------------------------------------------------------------
 * THE SPONSORED BADGE IS NOT DECORATION
 * ---------------------------------------------------------------------------
 * `sponsored` is a required visual distinction, not a style choice. A paid
 * placement that looks identical to an organic result is the thing advertising
 * disclosure rules exist to prevent, and the badge uses a deliberately
 * different colour from the brand so it reads as a label rather than a flourish
 * (Phase P11).
 *
 * The caller decides which products are sponsored, from `meta.sponsored` — this
 * component cannot work it out and never guesses.
 *
 * ---------------------------------------------------------------------------
 * PRICES ARE RENDERED, NEVER COMPUTED
 * ---------------------------------------------------------------------------
 * `effectivePrice` and `discountPercent` are field selections and a display
 * percentage. No total, tax or line amount is calculated here — the server
 * prices the cart and the order (Phase P3).
 */
export function ProductCard({
  product,
  sponsored = false,
  onPress,
}: {
  product: ProductDTO;
  sponsored?: boolean;
  onPress?: () => void;
}) {
  const router = useRouter();

  const price = effectivePrice(product.b2c);
  const discount = discountPercent(product.b2c);
  const image = product.media?.find((m) => m.visibility === 'PUBLIC')?.url ?? null;

  const open = onPress ?? (() => router.push(`/product/${product.id}`));

  return (
    <Card
      onPress={open}
      testID={`product-card-${product.id}`}
      accessibilityLabel={
        `${product.name ?? 'Product'}${price ? `, ${formatMoney(price)}` : ''}` +
        (sponsored ? ', sponsored' : '')
      }
      style={styles.card}
    >
      <View style={styles.imageWrap}>
        {image ? (
          <Image
            source={{ uri: image }}
            style={styles.image}
            // expo-image caches to disk and decodes off the JS thread, which
            // is what keeps a long product list scrolling at 60fps.
            contentFit="cover"
            transition={150}
            cachePolicy="memory-disk"
            accessibilityIgnoresInvertColors
          />
        ) : (
          <View style={[styles.image, styles.imageFallback]} />
        )}
      </View>

      <View style={styles.body}>
        {sponsored ? (
          <View style={{ marginBottom: spacing.xs }}>
            <Badge label="Sponsored" tone="sponsored" testID="sponsored-badge" />
          </View>
        ) : null}

        {product.brand ? (
          <AppText variant="caption" color={colors.muted} numberOfLines={1}>
            {product.brand}
          </AppText>
        ) : null}

        <AppText variant="bodyStrong" numberOfLines={2}>
          {product.name ?? 'Unnamed product'}
        </AppText>

        <Row gap={spacing.sm} style={{ marginTop: spacing.xs, flexWrap: 'wrap' }}>
          <AppText variant="bodyStrong">{formatMoney(price)}</AppText>

          {hasDiscount(product.b2c) ? (
            <>
              <AppText
                variant="caption"
                color={colors.muted}
                style={{ textDecorationLine: 'line-through' }}
              >
                {formatMoney(product.b2c?.mrp ?? null)}
              </AppText>
              {discount ? <Badge label={`${discount}% off`} tone="success" /> : null}
            </>
          ) : null}
        </Row>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { padding: spacing.sm, gap: spacing.sm },
  imageWrap: {
    borderRadius: radius.md,
    overflow: 'hidden',
    backgroundColor: colors.surfaceMuted,
  },
  image: { width: '100%', aspectRatio: 1 },
  imageFallback: { backgroundColor: colors.surfaceMuted },
  body: { paddingHorizontal: spacing.xs, paddingBottom: spacing.xs },
});

export default ProductCard;
