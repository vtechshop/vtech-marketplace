import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { SizedImage } from './SizedImage';
import { useRouter } from 'expo-router';
import { AppText, Badge, Button, Row, Sheet, colors, radius, spacing } from '../ui';
import { useAuth } from '../auth/AuthProvider';
import { useAddProductToCart } from '../features/commerce/useAddProductToCart';
import { discountPercent, effectivePrice, formatMoney, hasDiscount } from '../lib/money';
import type { ProductDTO } from '../api/types';
import { QuantityStepper } from './customer/QuantityStepper';
import { SaveToggle, SoldOutHelp } from './customer/SaveToggle';
import { StockBadge } from './customer/LineBits';
import { accentChip, brandButton, useStoreLook } from '../features/stores/storeTheme';

/**
 * ==========================================================================
 *  QUICK VIEW — `features/catalog/QuickView.jsx`, as a sheet
 * ==========================================================================
 *
 * A look at one product without leaving the list: its picture, whose it is,
 * what it costs, a few lines about it, and the same two things the product
 * page lets a shopper do — add it to the cart, save it for later.
 *
 * NOTHING NEW IS ASKED FOR. Everything shown is in the product the list
 * already holds; the website's quick view is given the same object. The saved
 * state is the product page's own read.
 *
 * AND NOTHING NEW IS DECIDED. Adding to the cart is `useAddProductToCart` — the
 * card's and the product page's rule: never when sold out, never below the
 * product's minimum, sign in first, one request at a time, and the server's
 * refusal shown as it was given. The price is the server's; no total is worked
 * out here.
 *
 * INSIDE A STORE IT WEARS THE STORE'S THEME (SaaS S6b). Opened from a store
 * screen (under its `StoreThemeProvider`), Add to cart is the store's brand
 * colour, the discount chip its accent, the heading its typeface, and "View
 * details" goes to the product inside the store (`detailsHref`). The sheet
 * is drawn in a modal, but context reaches it there, so the theme holds.
 */
const MAX_QUANTITY = 99;

function QuickViewBody({ product, onClose, detailsHref }: { product: ProductDTO; onClose: () => void; detailsHref?: string }) {
  const router = useRouter();
  const look = useStoreLook();
  const { isAuthenticated } = useAuth();
  const { add, canAdd, soldOut, minimum, mutation } = useAddProductToCart(product);
  // Starts at the product's minimum, and cannot be taken below it.
  const [quantity, setQuantity] = useState(minimum);

  const price = effectivePrice(product.b2c);
  const discount = discountPercent(product.b2c);
  // The first picture, as on the website — a listing's documents are not pictures.
  const image = product.media?.find((media) => media.kind === 'IMAGE' && media.url)?.url ?? null;
  const summary = product.shortDescription || product.description;
  const added = mutation.isSuccess;
  const addError = mutation.error as { message?: string } | null;

  const go = (href: string) => {
    onClose();
    router.push(href as never);
  };

  return (
    <View style={{ gap: spacing.md }} testID="quick-view-body" accessibilityHint={look.themed ? `${look.preset} theme` : undefined}>
      <View style={[styles.imageWrap, look.themed && { borderRadius: look.radius.card }]}>
        {image ? (
          <SizedImage
            uri={image}
            screenFraction={1}
            style={styles.image}
            contentFit="contain"
            cachePolicy="memory-disk"
            accessibilityLabel={product.name ?? 'Product'}
            accessibilityIgnoresInvertColors
          />
        ) : (
          <View style={styles.image} accessibilityLabel="No image available" />
        )}
        <View style={styles.stock} pointerEvents="none">
          <StockBadge availability={product.availability} />
        </View>
      </View>

      <View style={{ gap: spacing.xs }}>
        {product.brand ? (
          <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
            {product.brand}
          </AppText>
        ) : null}
        <AppText variant="heading" testID="quick-view-name" style={look.themed ? { fontFamily: look.headingFont } : undefined}>
          {product.name ?? 'Unnamed product'}
        </AppText>

        <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
          <AppText variant="title" testID="quick-view-price">
            {formatMoney(price)}
          </AppText>
          {hasDiscount(product.b2c) ? (
            <>
              <AppText variant="small" color={colors.muted} style={{ textDecorationLine: 'line-through' }}>
                MRP {formatMoney(product.b2c?.mrp ?? null)}
              </AppText>
              {discount ? <Badge label={`${discount}% off`} tone="accent" tint={accentChip(look)} /> : null}
            </>
          ) : null}
        </Row>

        {product.sku ? (
          <AppText variant="caption" color={colors.muted}>
            SKU {product.sku}
          </AppText>
        ) : null}
      </View>

      {summary ? (
        <AppText variant="small" color={colors.inkSoft} numberOfLines={4} testID="quick-view-summary">
          {summary}
        </AppText>
      ) : null}

      {/* Retail only: a product sold by quotation has no cart to go into. */}
      {canAdd ? (
        <View style={{ gap: spacing.sm }}>
          <Row justify="space-between">
            <AppText variant="smallStrong">Quantity</AppText>
            <QuantityStepper
              quantity={quantity}
              minimum={minimum}
              maximum={MAX_QUANTITY}
              disabled={soldOut || mutation.isPending}
              onChange={setQuantity}
              name={product.name ?? 'this product'}
              testID="quick-view-quantity"
            />
          </Row>
          {minimum > 1 && !soldOut ? (
            <AppText variant="caption" color={colors.muted}>
              This product sells in minimums of {minimum}.
            </AppText>
          ) : null}

          <Button
            title={soldOut ? 'Out of stock' : added ? 'Added to cart' : 'Add to cart'}
            onPress={() => {
              // Signed out, adding goes to sign-in: the sheet must not stay over it.
              if (!isAuthenticated) onClose();
              add(quantity);
            }}
            loading={mutation.isPending}
            disabled={soldOut || mutation.isPending}
            testID="quick-view-add"
            {...brandButton(look)}
            accessibilityHint={
              soldOut
                ? `${product.name ?? 'This product'} is out of stock`
                : `Adds ${product.name ?? 'this product'} to your cart`
            }
          />
          {addError ? (
            <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite" testID="quick-view-error">
              {addError.message ?? 'Could not add this to your cart.'}
            </AppText>
          ) : null}
          {added ? (
            <Button
              title="View cart"
              variant="secondary"
              onPress={() => go('/(tabs)/cart')}
              testID="quick-view-cart"
            />
          ) : null}
          <SoldOutHelp soldOut={soldOut} testID="quick-view-sold-out-help" />
        </View>
      ) : null}

      <SaveToggle productId={product.id} testID="quick-view-save" onSignIn={onClose} />

      <Button
        title="View details  →"
        variant="ghost"
        onPress={() => go(detailsHref ?? `/product/${product.id}`)}
        testID="quick-view-details"
      />
    </View>
  );
}

/**
 * The sheet. `product` is the one to show; `null` is closed. `detailsHref`
 * (S6b): where "View details" goes, when not the marketplace's product page.
 */
export function ProductQuickView({
  product,
  onClose,
  detailsHref,
}: {
  product: ProductDTO | null;
  onClose: () => void;
  detailsHref?: string;
}) {
  return (
    <Sheet open={product !== null} onClose={onClose} title="Quick view" testID="quick-view">
      {/* Keyed by product, so one product's quantity and outcome are never another's. */}
      {product ? <QuickViewBody key={product.id} product={product} onClose={onClose} detailsHref={detailsHref} /> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  imageWrap: { borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.surfaceMuted },
  image: { width: '100%', aspectRatio: 1.4 },
  stock: { position: 'absolute', left: spacing.sm, bottom: spacing.sm, right: spacing.sm },
});

export default ProductQuickView;
