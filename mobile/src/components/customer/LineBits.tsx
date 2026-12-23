import React from 'react';
import { StyleSheet, View } from 'react-native';
import { SizedImage } from '../SizedImage';
import { AppText, colors, radius, spacing } from '../../ui';
import { STOCK_LABELS, stockState, type StockState } from '../../features/orders/orderDisplay';

/**
 * The small pieces a purchased or about-to-be-purchased line is drawn from:
 * its picture, and the server's word on whether it can be had.
 *
 * Shared by the cart, checkout, the order list and an order's own page, so a
 * line looks the same wherever it turns up.
 */

/**
 * A line's picture.
 *
 * The whole product, not a crop of it — this is for recognising what was
 * bought. A line with no picture gets a plain tile: a stand-in photograph would
 * be a picture of something else.
 */
export function LineThumb({
  uri,
  size = 64,
  more,
}: {
  uri: string | null | undefined;
  size?: number;
  /** "+2" over the corner, when the tile stands for several lines. */
  more?: number;
}) {
  return (
    <View
      style={[styles.thumb, { width: size, height: size }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {uri ? (
        <SizedImage
          uri={uri}
          displayWidth={size}
          style={styles.image}
          contentFit="contain"
          transition={150}
          cachePolicy="memory-disk"
          accessibilityIgnoresInvertColors
        />
      ) : null}
      {more && more > 0 ? (
        <View style={styles.more}>
          <AppText variant="overline" color={colors.onPrimary}>
            {`+${more}`}
          </AppText>
        </View>
      ) : null}
    </View>
  );
}

const DOT: Record<StockState, string> = {
  OUT_OF_STOCK: colors.danger,
  LOW: colors.warning,
  IN_STOCK: colors.success,
};

/**
 * "Out of stock" / "Only a few left", from the server's band.
 *
 * Says nothing when the server said nothing, and nothing for plain "in stock"
 * unless asked — on a cart line that is the expected case and would be noise.
 * The dot carries the colour; the words carry the meaning.
 */
export function StockBadge({
  availability,
  showInStock = false,
}: {
  availability: { inStock: boolean; availabilityBand: string | null } | null | undefined;
  showInStock?: boolean;
}) {
  const state = stockState(availability);
  if (!state || (state === 'IN_STOCK' && !showInStock)) return null;

  return (
    <View style={styles.stock} accessibilityLabel={STOCK_LABELS[state]}>
      <View style={[styles.dot, { backgroundColor: DOT[state] }]} />
      <AppText variant="caption" style={{ fontWeight: '600' }}>
        {STOCK_LABELS[state]}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  thumb: {
    borderRadius: radius.md,
    overflow: 'hidden',
    backgroundColor: colors.surfaceSunken,
    borderWidth: 1,
    borderColor: colors.border,
  },
  image: { width: '100%', height: '100%' },
  more: {
    position: 'absolute',
    right: 2,
    bottom: 2,
    paddingHorizontal: spacing.xs,
    borderRadius: radius.sm,
    backgroundColor: colors.scrim,
  },
  stock: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
});
