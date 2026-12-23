import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { SizedImage } from '../SizedImage';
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
 *
 * `layout="grid"` is the same card for HALF a row — the retail grid's shape:
 * the retail card's square picture with the availability badge on it, its
 * brand line, name and price sizes — then the wholesale terms. Two lines of
 * name, and at the card's foot (so two cards side by side line up) the price
 * with its unit, MOQ and lead time side by side, and the tier line. The same
 * values, worked out the same way; only the arrangement differs.
 */
export function WholesaleProductCard({
  product,
  quoteAction = false,
  onQuickView,
  layout = 'list',
}: {
  product: WholesaleProduct;
  quoteAction?: boolean;
  onQuickView?: (product: WholesaleProduct) => void;
  /** A full-width row (the catalogue), or half of a two-column grid. */
  layout?: 'list' | 'grid';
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

  // What every layout says, worked out once.
  const moq = b2b?.moq != null ? `${b2b.moq} ${unitLabel(b2b, b2b.moq)}` : null;
  const leadTime = b2b?.leadTimeDays != null ? `${b2b.leadTimeDays} days` : null;
  const tierLine = lowestTier
    ? `${tiers.length} price ${tiers.length === 1 ? 'band' : 'bands'} · ${formatMoney(lowestTier.unitPrice)} at ${lowestTier.minQuantity}+`
    : from != null
      ? 'Single price'
      : '';
  const notTakingQuotes = quoteAction ? canRequestQuote && !b2b?.rfqEnabled : Boolean(b2b && !b2b.rfqEnabled);
  const grid = layout === 'grid';

  const quickView = onQuickView ? (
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
  ) : null;

  const quoteButton =
    !notTakingQuotes && quoteAction && canRequestQuote ? (
      <Button
        title="Request a quote"
        size="sm"
        onPress={() => router.push({ pathname: '/b2b/rfq/new', params: { productId: product.id } } as never)}
        testID={`request-quote-${product.id}`}
        accessibilityHint={`Starts a request for quotation for ${product.name ?? 'this product'}`}
      />
    ) : null;

  if (grid) {
    return (
      <Card
        onPress={() => router.push(`/b2b/product/${product.id}` as never)}
        testID={`wholesale-product-${product.id}`}
        accessibilityLabel={
          `${product.name ?? 'Product'}` +
          (b2b?.wholesalePrice != null ? `, wholesale ${formatMoney(b2b.wholesalePrice)}` : ', price on request')
        }
        style={styles.gridCard}
      >
        <View style={styles.imageWrap}>
          {image ? (
            <SizedImage
              uri={image}
              screenFraction={0.5}
              style={styles.gridImage}
              contentFit="contain"
              transition={150}
              cachePolicy="memory-disk"
              accessibilityIgnoresInvertColors
            />
          ) : (
            <View style={styles.gridImage} />
          )}
          <View style={styles.badges} pointerEvents="none">
            <WholesaleBadges b2b={b2b} />
          </View>
          {quickView}
        </View>

        <View style={styles.gridBody} testID={`wholesale-product-${product.id}-grid`}>
          <AppText variant="overline" color={colors.muted} numberOfLines={1} style={styles.gridBrand}>
            {product.brand ?? ''}
          </AppText>
          <AppText numberOfLines={2} style={styles.gridName}>
            {product.name ?? 'Unnamed product'}
          </AppText>

          {/* The foot: pushed down, so a row of two lines up its prices and terms. */}
          <View style={styles.gridFoot}>
            <Overline color={colors.trade}>Wholesale</Overline>
            {b2b?.wholesalePrice != null ? (
              <Row gap={4} align="baseline" style={{ flexWrap: 'wrap' }}>
                <AppText style={styles.gridPrice}>{formatMoney(b2b.wholesalePrice)}</AppText>
                <AppText variant="caption" color={colors.muted}>
                  / {unitLabel(b2b)}
                </AppText>
              </Row>
            ) : (
              <AppText variant="smallStrong" color={colors.muted} style={styles.gridNoPrice}>
                Price on request
              </AppText>
            )}

            <View style={styles.terms}>
              <View style={styles.term}>
                <Overline>MOQ</Overline>
                <AppText
                  variant={moq ? 'smallStrong' : 'small'}
                  color={moq ? colors.ink : colors.muted}
                  numberOfLines={1}
                >
                  {moq ?? 'Not stated'}
                </AppText>
              </View>
              <View style={styles.term}>
                <Overline>Lead time</Overline>
                <AppText
                  variant={leadTime ? 'smallStrong' : 'small'}
                  color={leadTime ? colors.ink : colors.muted}
                  numberOfLines={1}
                >
                  {leadTime ?? 'Not stated'}
                </AppText>
              </View>
            </View>

            <AppText variant="caption" color={colors.muted} numberOfLines={2} style={styles.gridTiers}>
              {tierLine}
            </AppText>

            {notTakingQuotes ? (
              <AppText variant="caption" color={colors.muted}>
                Not taking quote requests
              </AppText>
            ) : quoteButton}
          </View>
        </View>
      </Card>
    );
  }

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
          <SizedImage
            uri={image}
            screenFraction={1}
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
        {quickView}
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
          <Fact label="MOQ" value={moq} />
          <Fact label="Lead time" value={leadTime} />
        </FactGrid>

        <AppText variant="caption" color={colors.muted} style={{ minHeight: 18 }}>
          {tierLine}
        </AppText>

        {notTakingQuotes ? (
          <AppText variant="caption" color={colors.muted}>
            Not taking quote requests
          </AppText>
        ) : quoteButton}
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

  // ---- half of a two-column grid
  // Fills the cell, so the two cards of a row are the same height.
  gridCard: { flexGrow: 1, padding: spacing.sm, gap: spacing.sm },
  // The retail card's square picture, so the two sides' grids look alike.
  gridImage: { width: '100%', aspectRatio: 1, backgroundColor: colors.surfaceMuted },
  // The retail card's brand line.
  gridBrand: { minHeight: 14, textTransform: 'uppercase', fontWeight: '600', letterSpacing: 0.9 },
  gridBody: { flexGrow: 1, paddingHorizontal: 2, gap: 2 },
  gridName: { fontSize: 14, lineHeight: 20, fontWeight: '500', minHeight: 40 },
  gridFoot: { marginTop: 'auto', paddingTop: spacing.xs, gap: 4 },
  // The retail card's price size.
  gridPrice: { fontSize: 18, lineHeight: 24, fontWeight: '700', fontVariant: ['tabular-nums'] },
  gridNoPrice: { lineHeight: 24 },
  // MOQ and lead time, side by side, ruled off above — the website's term grid, small.
  terms: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  term: { flex: 1, minWidth: 0, gap: 1 },
  gridTiers: { minHeight: 36 },
});

export default WholesaleProductCard;
