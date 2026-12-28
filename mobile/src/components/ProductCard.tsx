import React from 'react';
import { Pressable, View, StyleSheet } from 'react-native';
import { SizedImage } from './SizedImage';
import { useRouter } from 'expo-router';
import { AppText, Badge, Button, Card, Row, colors, spacing, radius } from '../ui';
import { useAddProductToCart } from '../features/commerce/useAddProductToCart';
import { discountPercent, effectivePrice, formatMoney, hasDiscount } from '../lib/money';
import type { ProductDTO } from '../api/types';
import { StockBadge } from './customer/LineBits';
import { STOCK_LABELS, stockState } from '../features/orders/orderDisplay';
import { accentChip, brandButton, useStoreLook } from '../features/stores/storeTheme';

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
 * IT CAN BE ADDED TO THE CART FROM HERE
 * ---------------------------------------------------------------------------
 * As on the website's card. The button and the card are two different things
 * to press: the card opens the product, the button adds it and stays put. What
 * it sends, and when it sends nothing, is `useAddProductToCart`'s — the
 * product's own minimum quantity, never when sold out, sign-in first.
 *
 * The outcome is said under the button, where the tap was: "View cart" once it
 * is in, or the server's own words when it was refused.
 *
 * ---------------------------------------------------------------------------
 * PRICES ARE RENDERED, NEVER COMPUTED
 * ---------------------------------------------------------------------------
 * `effectivePrice` and `discountPercent` are field selections and a display
 * percentage. No total, tax or line amount is calculated here — the server
 * prices the cart and the order (Phase P3).
 *
 * ---------------------------------------------------------------------------
 * INSIDE A STORE IT WEARS THE STORE'S THEME (SaaS S6b)
 * ---------------------------------------------------------------------------
 * Under a `StoreThemeProvider` with a published theme, Add to cart is the
 * store's brand colour with its corners, "View cart" its brand, the discount
 * chip its accent, and the card and picture its corner radii — as the
 * website's card does inside a store page. Everywhere else (no provider, or
 * no theme) the look is the marketplace's, unchanged. The sponsored badge is
 * never themed: it must always read as a label.
 */
export function ProductCard({
  product,
  sponsored = false,
  onPress,
  onQuickView,
}: {
  product: ProductDTO;
  sponsored?: boolean;
  onPress?: () => void;
  /**
   * Offers "Quick view" on the picture — the website's catalogue card. It is a
   * third thing to press, apart from the card (opens the product) and the
   * button (adds it): it opens the caller's sheet and goes nowhere.
   */
  onQuickView?: (product: ProductDTO) => void;
}) {
  const router = useRouter();
  const look = useStoreLook();

  const price = effectivePrice(product.b2c);
  const discount = discountPercent(product.b2c);
  // The product's own first picture: the first IMAGE in its media, as the
  // website's card takes it (`features/catalog/ProductCard.jsx`) — not the first
  // public entry of any kind, which could be a video or a document. The URL is
  // the server's; `SizedImage` only asks Cloudinary for it at the card's size.
  const image = product.media?.find((m) => m.kind === 'IMAGE' && m.url)?.url ?? null;

  const open = onPress ?? (() => router.push(`/product/${product.id}`));

  const { add, canAdd, soldOut, mutation } = useAddProductToCart(product);
  const stock = stockState(product.availability);
  const added = mutation.isSuccess;
  const addError = mutation.error as { message?: string } | null;

  return (
    <Card
      onPress={open}
      testID={`product-card-${product.id}`}
      accessibilityLabel={
        `${product.name ?? 'Product'}${price ? `, ${formatMoney(price)}` : ''}` +
        (sponsored ? ', sponsored' : '')
      }
      // The stock cue is on the picture; it is said here too, after the name.
      accessibilityHint={stock === 'OUT_OF_STOCK' || stock === 'LOW' ? STOCK_LABELS[stock] : undefined}
      style={look.themed ? { ...styles.card, borderRadius: look.radius.card } : styles.card}
    >
      <View style={[styles.imageWrap, look.themed && { borderRadius: look.radius.control }]} testID={`product-card-image-${product.id}`}>
        {image ? (
          <SizedImage
            uri={image}
            screenFraction={0.5}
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
        {/*
          The website's card: "Only a few left" or "Out of stock" on the
          picture's corner, and a sold-out picture dimmed. The same rule and the
          same words (`features/catalog/availability.js`) — the server's answer,
          never a threshold worked out here. "In stock" is the ordinary case and
          is not labelled.
        */}
        {stock === 'OUT_OF_STOCK' ? <View style={styles.dim} pointerEvents="none" /> : null}
        <View style={styles.stock} pointerEvents="none">
          <StockBadge availability={product.availability} />
        </View>
        {onQuickView ? (
          <Pressable
            onPress={() => onQuickView(product)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`Quick view of ${product.name ?? 'this product'}`}
            testID={`quick-view-open-${product.id}`}
            style={({ pressed }) => [styles.quickView, pressed && { backgroundColor: colors.surfaceMuted }]}
          >
            <AppText variant="caption" color={colors.ink} style={{ fontWeight: '600' }}>
              Quick view
            </AppText>
          </Pressable>
        ) : null}
      </View>

      <View style={styles.body}>
        {sponsored ? (
          <View style={{ marginBottom: spacing.xs }}>
            <Badge label="Sponsored" tone="sponsored" testID="sponsored-badge" />
          </View>
        ) : null}

        {/*
          The same order the storefront's card reads in: whose it is, what it is,
          what it costs. The brand line and the name keep their height even when
          short or absent, so two cards side by side put their prices on one line.
        */}
        <AppText variant="overline" color={colors.muted} numberOfLines={1} style={styles.brand}>
          {product.brand ?? ''}
        </AppText>

        <AppText numberOfLines={2} style={styles.name}>
          {product.name ?? 'Unnamed product'}
        </AppText>

        <View style={styles.pricing}>
          <AppText style={styles.price}>{formatMoney(price)}</AppText>

          <Row gap={spacing.xs} style={styles.was}>
            {hasDiscount(product.b2c) ? (
              <>
                <AppText
                  variant="caption"
                  color={colors.muted}
                  style={{ textDecorationLine: 'line-through' }}
                >
                  {formatMoney(product.b2c?.mrp ?? null)}
                </AppText>
                {/* The website's discount chip: amber, with ink on it. */}
                {discount ? (
                  <Badge label={`${discount}% off`} tone="accent" tint={accentChip(look)} testID={`discount-${product.id}`} />
                ) : null}
              </>
            ) : null}
          </Row>
        </View>

        {/* Retail only: a product sold by quotation has no cart to go into. */}
        {canAdd ? (
          <View style={styles.cart}>
            <Button
              title={soldOut ? 'Out of stock' : added ? 'Added to cart' : 'Add to cart'}
              onPress={() => add()}
              size="sm"
              loading={mutation.isPending}
              disabled={soldOut || mutation.isPending}
              testID={`add-to-cart-${product.id}`}
              {...brandButton(look)}
              accessibilityHint={
                soldOut
                  ? `${product.name ?? 'This product'} is out of stock`
                  : `Adds ${product.name ?? 'this product'} to your cart`
              }
            />
            {/* Where the tap was: what came of it. Its height is kept, so nothing jumps. */}
            <View style={styles.outcome} accessibilityLiveRegion="polite">
              {added ? (
                // A line of small text is a small thing to hit: the area that
                // takes the tap reaches well past the words.
                <Pressable
                  onPress={() => router.push('/(tabs)/cart')}
                  hitSlop={14}
                  accessibilityRole="link"
                  accessibilityLabel="View cart"
                  testID={`view-cart-${product.id}`}
                >
                  <AppText variant="caption" color={look.brand} style={styles.viewCart}>
                    View cart
                  </AppText>
                </Pressable>
              ) : addError ? (
                <AppText variant="caption" color={colors.danger} numberOfLines={3}>
                  {addError.message ?? 'Could not add this to your cart.'}
                </AppText>
              ) : null}
            </View>
          </View>
        ) : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  // Fills whatever it is given: half a row in a grid, a whole row in a list.
  card: { flexGrow: 1, padding: spacing.sm, gap: spacing.sm },
  imageWrap: {
    borderRadius: radius.md,
    overflow: 'hidden',
    backgroundColor: colors.surfaceMuted,
  },
  image: { width: '100%', aspectRatio: 1 },
  // Over the picture, bottom-left, as on the website's card.
  stock: { position: 'absolute', left: spacing.sm, bottom: spacing.sm, right: spacing.sm },
  // The website dims a sold-out picture; the page's own white, part-way.
  dim: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.surface, opacity: 0.55 },
  imageFallback: { backgroundColor: colors.surfaceMuted },
  // On the picture's top corner, clear of the stock label at its foot.
  quickView: {
    position: 'absolute',
    top: spacing.sm,
    right: spacing.sm,
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  body: { flexGrow: 1, paddingHorizontal: spacing.xs, paddingBottom: spacing.xs, gap: 2 },
  brand: { minHeight: 14, textTransform: 'uppercase', fontWeight: '600', letterSpacing: 0.9 },
  // Smaller than body text and lighter than the price, so the price leads.
  name: { fontSize: 14, lineHeight: 20, fontWeight: '500', minHeight: 40 },
  // Pushed to the foot of the card, so prices line up across a row.
  pricing: { marginTop: 'auto', paddingTop: spacing.xs, gap: 2 },
  price: { fontSize: 18, lineHeight: 24, fontWeight: '700', fontVariant: ['tabular-nums'] },
  was: { minHeight: 20, flexWrap: 'wrap' },
  cart: { marginTop: spacing.sm },
  outcome: { minHeight: 18, marginTop: spacing.xs, alignItems: 'center' },
  viewCart: { fontWeight: '600', textDecorationLine: 'underline' },
});

export default ProductCard;
