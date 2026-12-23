import React from 'react';
import { StyleSheet, View } from 'react-native';
import { SizedImage } from './SizedImage';
import { useRouter } from 'expo-router';
import { useSpacePlacements } from '../features/spaces/useSpacePlacements';
import { formatMoney } from '../lib/money';
import { AppText, Badge, Button, Card, colors, radius, spacing } from '../ui';

/**
 * ==========================================================================
 *  A SPONSORED SPACE — `features/spaces/SponsoredSpaceArea.jsx`
 * ==========================================================================
 *
 * The banner a seller bought for the month: their artwork (or, without any,
 * the product's own picture), a headline, a line under it, the product and its
 * price, and the way to that product.
 *
 * NO SKELETON AND NO ERROR STATE, as on the website: an advertisement is
 * decoration. A shopper who sees nothing has lost nothing, and a spinner in a
 * reserved banner slot is worse than an empty one. So while it loads, when it
 * fails, and when the month did not sell, this draws nothing at all.
 *
 * LABELLED, ALWAYS. Every card says "Sponsored".
 *
 * It only ever renders the pairing the server sent: a space is never filled
 * with another space's booking. And it reports nothing — the placement is paid
 * for by the month, not by the view or the tap.
 */
export function SponsoredSpaceArea({
  placement,
  categoryId,
}: {
  placement: 'HOME' | 'CATEGORY';
  categoryId?: string;
}) {
  const router = useRouter();
  const { data, isPending, isError } = useSpacePlacements({ placement, categoryId });

  if (isPending || isError) return null;

  const filled = (data?.spaces ?? []).filter((entry) => entry.sponsored);
  if (filled.length === 0) return null;

  return (
    <View style={{ gap: spacing.md }} accessibilityLabel="Sponsored" testID="sponsored-space-area">
      {filled.map(({ space, sponsored }) => {
        if (!sponsored) return null;
        const product = sponsored.product ?? null;
        // The seller's artwork; without any, the product's own first picture.
        const picture =
          sponsored.imageUrl ?? product?.media?.find((item) => item.kind === 'IMAGE')?.url ?? null;
        const price = product?.b2c?.retailPrice;

        return (
          <Card key={space.id} style={{ gap: spacing.md }} testID={`sponsored-space-${space.id}`}>
            {picture ? (
              <SizedImage
                uri={picture}
                screenFraction={1}
                style={styles.picture}
                contentFit="cover"
                transition={150}
                cachePolicy="memory-disk"
                // Decoration: the words beside it say what it is.
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              />
            ) : null}

            <View style={{ gap: spacing.xs }}>
              <View style={styles.titleRow}>
                <Badge label="Sponsored" tone="neutral" testID="sponsored-space-label" />
                {sponsored.headline ? (
                  <AppText variant="bodyStrong" style={{ flexShrink: 1 }}>
                    {sponsored.headline}
                  </AppText>
                ) : null}
              </View>

              {sponsored.subtext ? (
                <AppText variant="small" color={colors.muted}>
                  {sponsored.subtext}
                </AppText>
              ) : null}

              {product ? (
                <AppText variant="small" numberOfLines={1}>
                  {product.name}
                  {price != null ? (
                    <AppText variant="small" color={colors.muted}>
                      {'  '}
                      {formatMoney(price)}
                    </AppText>
                  ) : null}
                </AppText>
              ) : null}
            </View>

            {product ? (
              <Button
                title="View product"
                variant="secondary"
                size="sm"
                onPress={() => router.push(`/product/${product.id}`)}
                testID={`sponsored-space-view-${space.id}`}
                accessibilityHint={`Opens ${product.name}`}
              />
            ) : null}
          </Card>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  picture: {
    width: '100%',
    height: 128,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
  },
  titleRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
});

export default SponsoredSpaceArea;
