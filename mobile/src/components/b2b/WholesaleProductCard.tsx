import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { AppText, Badge, Button, Card, Row, colors, radius, spacing } from '../../ui';
import { useAuth } from '../../auth/AuthProvider';
import { formatMoney } from '../../lib/money';
import {
  B2B_PERMISSIONS,
  hasPermission,
  listingImage,
  lowestWholesalePrice,
  unitLabel,
} from '../../features/b2b/display';
import type { WholesaleProduct, WholesaleTerms } from '../../features/b2b/types';
import { Fact, FactGrid, Overline } from './bits';

/**
 * One wholesale listing in the catalogue — the retail card, carrying wholesale
 * terms.
 *
 * The picture, the brand, the name, the supplier's published unit price, and
 * the terms a buyer sourcing in bulk compares: the minimum order, the lead time
 * and whether volume tiers exist. Every value is the listing's own; a term the
 * supplier did not publish reads "Not stated", never a guess.
 *
 * On the catalogue (`quoteAction`) its action is "Request a quote", where
 * retail has Add to cart — wholesale buying goes through a quotation, and there
 * is no cart for it. The card itself opens the listing.
 *
 * With `onQuickView` the picture carries "Quick view" — the website's catalogue
 * card. It is a third thing to press, apart from the card (opens the listing)
 * and the button (starts a request): it opens the caller's sheet and goes
 * nowhere.
 */
export function WholesaleProductCard({
  product,
  quoteAction = false,
  onQuickView,
}: {
  product: WholesaleProduct;
  quoteAction?: boolean;
  onQuickView?: (product: WholesaleProduct) => void;
}) {
  const router = useRouter();
  const { user } = useAuth();

  const b2b = product.b2b;
  const image = listingImage(product);
  const from = lowestWholesalePrice(b2b);
  const tiers = b2b?.tierPrices ?? [];
  const lowestTier =
    tiers.length > 0 ? tiers.reduce((low, tier) => (tier.unitPrice < low.unitPrice ? tier : low)) : null;

  // The card never offers a link that would be refused: see `RequestQuoteAction`.
  const canRequestQuote = hasPermission(user, B2B_PERMISSIONS.quoteRequest);

  return (
    <Card
      onPress={() => router.push(`/b2b/product/${product.id}` as never)}
      testID={`wholesale-product-${product.id}`}
      accessibilityLabel={
        `${product.name ?? 'Product'}` +
        (b2b?.wholesalePrice != null ? `, wholesale ${formatMoney(b2b.wholesalePrice)}` : ', price on request')
      }
      style={styles.card}
    >
      <View style={styles.imageWrap}>
        {image ? (
          <Image
            source={{ uri: image }}
            style={styles.image}
            contentFit="contain"
            transition={150}
            cachePolicy="memory-disk"
            accessibilityIgnoresInvertColors
          />
        ) : (
          <View style={styles.image} />
        )}
        <View style={styles.badges} pointerEvents="none">
          <WholesaleBadges b2b={b2b} />
        </View>
        {onQuickView ? (
          <Pressable
            onPress={() => onQuickView(product)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`Quick view of ${product.name ?? 'this product'}`}
            testID={`wholesale-quick-view-open-${product.id}`}
            style={({ pressed }) => [styles.quickView, pressed && { backgroundColor: colors.surfaceMuted }]}
          >
            <AppText variant="caption" color={colors.ink} style={{ fontWeight: '600' }}>
              Quick view
            </AppText>
          </Pressable>
        ) : null}
      </View>

      <View style={styles.body}>
        <AppText variant="overline" color={colors.muted} numberOfLines={1} style={styles.brand}>
          {product.brand ?? ''}
        </AppText>
        <AppText variant="smallStrong" numberOfLines={2}>
          {product.name ?? 'Unnamed product'}
        </AppText>

        <Row gap={spacing.xs} align="baseline" style={{ flexWrap: 'wrap', marginTop: spacing.xs }}>
          <Overline color={colors.trade}>Wholesale</Overline>
          {b2b?.wholesalePrice != null ? (
            <>
              <AppText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
                {formatMoney(b2b.wholesalePrice)}
              </AppText>
              <AppText variant="caption" color={colors.muted}>
                / {unitLabel(b2b)}
              </AppText>
            </>
          ) : (
            <AppText variant="small" color={colors.muted}>
              Price on request
            </AppText>
          )}
        </Row>

        <FactGrid style={{ marginTop: spacing.xs }}>
          <Fact label="MOQ" value={b2b?.moq != null ? `${b2b.moq} ${unitLabel(b2b, b2b.moq)}` : null} />
          <Fact label="Lead time" value={b2b?.leadTimeDays != null ? `${b2b.leadTimeDays} days` : null} />
        </FactGrid>

        <AppText variant="caption" color={colors.muted} style={{ minHeight: 18 }}>
          {lowestTier
            ? `${tiers.length} price ${tiers.length === 1 ? 'band' : 'bands'} · ${formatMoney(lowestTier.unitPrice)} at ${lowestTier.minQuantity}+`
            : from != null
              ? 'Single price'
              : ''}
        </AppText>

        {(quoteAction ? canRequestQuote && !b2b?.rfqEnabled : b2b && !b2b.rfqEnabled) ? (
          <AppText variant="caption" color={colors.muted}>
            Not taking quote requests
          </AppText>
        ) : quoteAction && canRequestQuote ? (
          <Button
            title="Request a quote"
            size="sm"
            onPress={() => router.push({ pathname: '/b2b/rfq/new', params: { productId: product.id } } as never)}
            testID={`request-quote-${product.id}`}
            accessibilityHint={`Starts a request for quotation for ${product.name ?? 'this product'}`}
          />
        ) : null}
      </View>
    </Card>
  );
}

/** Ready stock and made to order — the wholesale listing's own availability. */
export function WholesaleBadges({ b2b }: { b2b: WholesaleTerms | null | undefined }) {
  if (!b2b?.readyStock && !b2b?.madeToOrder) return null;
  return (
    <Row gap={spacing.xs} style={{ flexWrap: 'wrap' }}>
      {b2b.readyStock ? <Badge label="Ready stock" tone="success" /> : null}
      {b2b.madeToOrder ? <Badge label="Made to order" tone="info" /> : null}
    </Row>
  );
}

const styles = StyleSheet.create({
  card: { padding: spacing.sm, gap: spacing.sm },
  imageWrap: { borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.surfaceMuted },
  image: { width: '100%', aspectRatio: 16 / 9, backgroundColor: colors.surfaceMuted },
  badges: { position: 'absolute', left: spacing.sm, top: spacing.sm, right: spacing.sm },
  // On the picture's foot, clear of the availability badges at its head.
  quickView: {
    position: 'absolute',
    right: spacing.sm,
    bottom: spacing.sm,
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  body: { paddingHorizontal: spacing.xs, paddingBottom: spacing.xs, gap: 4 },
  brand: { minHeight: 16, textTransform: 'uppercase' },
});

export default WholesaleProductCard;
