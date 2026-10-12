import React, { useState } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { useProduct, useRelatedProducts } from '../../src/features/catalog/useCatalog';
import { useAddProductToCart } from '../../src/features/commerce/useAddProductToCart';
import {
  useRemoveSavedItem,
  useSavedStatus,
  useSaveItem,
} from '../../src/features/wishlist/useWishlist';
import { useAuth } from '../../src/auth/AuthProvider';
import { ProductCard } from '../../src/components/ProductCard';
import { ProductReviews } from '../../src/components/ProductReviews';
import { discountPercent, effectivePrice, formatMoney, hasDiscount } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  ErrorState,
  Loading,
  Row,
  colors,
  radius,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import type { ProductDTO } from '../../src/api/types';

/**
 * ==========================================================================
 *  A PRODUCT — everything the website's page says about it
 * ==========================================================================
 *
 * The phone's version of `pages/ProductDetail.jsx`, from the same reads
 * (`/catalog/products/:id`, its `/related`, its `/reviews`, and the saved-item
 * routes):
 *
 *   the pictures       every image the listing has, whole, to swipe through
 *   what it is         brand, name, price, what it used to cost, the tax in it
 *   whether it can be had   the server's own answer, in the website's words
 *   how many           from the product's minimum up — never below it
 *   save for later     the same saved list as the website's
 *   the facts          SKU, unit, delivery, returns, replacement, warranty
 *   about it           description, key features, specifications
 *   what buyers said   ratings and reviews, and writing one
 *   more like it       related products
 *
 * NOTHING ABOUT WHETHER IT CAN BE BOUGHT IS DECIDED HERE. "Out of stock" is the
 * server's `availability`; the minimum is the product's own; the price is the
 * one the server sent. The server checks all of it again when the cart is
 * priced.
 *
 * ADAPTED FOR A PHONE: the website's two columns are one, and Add to cart sits
 * in a bar at the foot of the screen where a thumb is.
 */

/** `features/catalog/warranty.js`. */
function warrantyText(warranty: ProductDTO['warranty']): string {
  if (!warranty?.months) return 'Not specified';
  const { months } = warranty;
  const period =
    months % 12 === 0
      ? `${months / 12} year${months / 12 === 1 ? '' : 's'}`
      : `${months} month${months === 1 ? '' : 's'}`;
  const provider = { MANUFACTURER: 'Manufacturer', SELLER: 'Seller' }[warranty.provider ?? ''] ?? null;
  return [`${period} warranty`, provider].filter(Boolean).join(' · ');
}

/** `features/catalog/availability.js` — the three things the website says about stock. */
function stock(availability: ProductDTO['availability']): { label: string; tone: 'success' | 'warning' | 'danger' } | null {
  if (!availability) return null;
  if (availability.inStock === false) return { label: 'Out of stock', tone: 'danger' };
  if (availability.availabilityBand === 'LOW') return { label: 'Only a few left', tone: 'warning' };
  return { label: 'In stock', tone: 'success' };
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.fact}>
      <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
        {label}
      </AppText>
      <AppText variant="smallStrong">{value}</AppText>
    </View>
  );
}

/** Save for later / Saved — the same list as the website's `/wishlist`. */
function SaveToggle({ productId }: { productId: string }) {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  const status = useSavedStatus(productId);
  const save = useSaveItem();
  const remove = useRemoveSavedItem();

  const saved = status.data?.saved ?? false;
  const busy = save.isPending || remove.isPending;
  const error = (save.error ?? remove.error) as ApiError | null;

  const onPress = () => {
    if (!isAuthenticated) {
      router.push({ pathname: '/(auth)/login', params: { next: `/product/${productId}` } });
      return;
    }
    if (saved) remove.mutate(productId);
    else save.mutate(productId);
  };

  return (
    <View style={{ gap: spacing.xs }}>
      <Button
        title={saved ? 'Saved — remove from saved items' : 'Save for later'}
        variant="secondary"
        onPress={onPress}
        loading={busy}
        testID="save-for-later"
        accessibilityHint={saved ? 'Removes this from your saved items' : 'Adds this to your saved items'}
      />
      {error ? (
        <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
          {error.message}
        </AppText>
      ) : null}
    </View>
  );
}

function ProductBody({ item }: { item: ProductDTO }) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const related = useRelatedProducts(item.id);
  const { isAuthenticated } = useAuth();
  // `features/catalog/crossMode.js`: listed for B2B, and somebody is signed in.
  const showWholesale = Boolean(item.channels?.includes('B2B')) && isAuthenticated;

  const { add, canAdd, soldOut, minimum, mutation } = useAddProductToCart(item);
  // Starts at the product's minimum, and cannot be taken below it.
  const [quantity, setQuantity] = useState(minimum);

  const b2c = item.b2c;
  const price = effectivePrice(b2c);
  const discount = discountPercent(b2c);
  // Pictures only. A listing can also carry documents; they are not for the gallery.
  const images = item.media?.filter((media) => media.kind === 'IMAGE') ?? [];
  const availability = stock(item.availability);
  const cardWidth = Math.floor((width - spacing.lg * 2 - spacing.md) / 2);
  const added = mutation.isSuccess;
  const addError = mutation.error as ApiError | null;

  return (
    <>
      <Stack.Screen options={{ title: item.brand ?? 'Product' }} />

      <ScrollView style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={{ paddingBottom: spacing.xxl }}>
        {images.length > 0 ? (
          <View style={{ backgroundColor: colors.surface }}>
            <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false}>
              {images.map((media, index) => (
                <Image
                  key={media.publicId ?? `${media.url}-${index}`}
                  source={{ uri: media.url }}
                  style={{ width, height: width, backgroundColor: colors.surface }}
                  // The whole product, as the website shows it — not a crop of it.
                  contentFit="contain"
                  transition={150}
                  cachePolicy="memory-disk"
                  accessibilityLabel={media.alt ?? `${item.name} image ${index + 1}`}
                />
              ))}
            </ScrollView>
            {images.length > 1 ? (
              <AppText variant="caption" color={colors.muted} style={styles.imageCount}>
                {images.length} photos — swipe to see them
              </AppText>
            ) : null}
          </View>
        ) : (
          <View
            style={{ width, height: width * 0.6, backgroundColor: colors.surfaceSunken }}
            accessibilityLabel="No image available"
          />
        )}

        <View style={styles.summary}>
          {item.brand ? (
            <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
              {item.brand}
            </AppText>
          ) : null}

          <AppText variant="title" accessibilityRole="header">
            {item.name}
          </AppText>

          {item.shortDescription ? (
            <AppText variant="small" color={colors.inkSoft}>
              {item.shortDescription}
            </AppText>
          ) : null}

          <Row gap={spacing.sm} style={{ flexWrap: 'wrap', marginTop: spacing.xs }}>
            <AppText variant="display" style={{ fontVariant: ['tabular-nums'] }}>
              {formatMoney(price)}
            </AppText>
            {hasDiscount(b2c) ? (
              <>
                <AppText variant="body" color={colors.muted} style={{ textDecorationLine: 'line-through' }}>
                  {formatMoney(b2c?.mrp ?? null)}
                </AppText>
                {discount ? <Badge label={`${discount}% off`} tone="accent" /> : null}
              </>
            ) : null}
          </Row>

          {b2c?.taxRateBasisPoints ? (
            <AppText variant="caption" color={colors.muted}>
              Inclusive of {b2c.taxRateBasisPoints / 100}% tax
            </AppText>
          ) : null}

          {availability ? (
            <View style={{ marginTop: spacing.xs }}>
              <Badge label={availability.label} tone={availability.tone} testID="stock-status" />
            </View>
          ) : null}

          {/* ---------------------------------------------------------- how many */}
          {canAdd ? (
            <View style={{ marginTop: spacing.sm, gap: spacing.xs }}>
              <AppText variant="smallStrong">Quantity</AppText>
              <Row gap={spacing.md}>
                <Button
                  title="−"
                  variant="secondary"
                  fullWidth={false}
                  disabled={quantity <= minimum || soldOut}
                  onPress={() => setQuantity((current) => Math.max(minimum, current - 1))}
                  accessibilityHint="One fewer"
                  testID="quantity-minus"
                />
                <AppText variant="bodyStrong" testID="quantity-value" style={{ minWidth: 28, textAlign: 'center' }}>
                  {quantity}
                </AppText>
                <Button
                  title="+"
                  variant="secondary"
                  fullWidth={false}
                  disabled={quantity >= 99 || soldOut}
                  onPress={() => setQuantity((current) => Math.min(99, current + 1))}
                  accessibilityHint="One more"
                  testID="quantity-plus"
                />
              </Row>
              {minimum > 1 ? (
                <AppText variant="caption" color={colors.muted}>
                  Sold in minimums of {minimum}.
                </AppText>
              ) : null}
            </View>
          ) : (
            <Alert tone="info" title="Sold wholesale">
              This product is sold to business buyers by quotation, not through the cart.
            </Alert>
          )}

          <View style={{ marginTop: spacing.sm }}>
            <SaveToggle productId={item.id} />
          </View>

          {/*
            The way across to the same product's wholesale page — the website's
            "Also available for wholesale". Offered only when `channels` says
            the product is listed for B2B, and only to somebody signed in: this
            page is public and the wholesale one is not.
          */}
          {showWholesale ? (
            <Card style={{ gap: spacing.sm, marginTop: spacing.sm }} testID="wholesale-link">
              <View>
                <AppText variant="smallStrong">Also available for wholesale</AppText>
                <AppText variant="caption" color={colors.muted}>
                  Minimum order quantities, volume tiers and lead time for buying in bulk.
                </AppText>
              </View>
              <Button
                title="View wholesale pricing"
                variant="secondary"
                size="sm"
                onPress={() => router.push(`/b2b/product/${item.id}` as never)}
                testID="view-wholesale"
              />
            </Card>
          ) : null}
        </View>

        <View style={styles.sections}>
          {/* -------------------------------------------------------------- facts */}
          <View style={styles.facts}>
            <Fact label="SKU" value={item.sku ?? '—'} />
            <Fact label="Sold in" value={b2c?.unit ?? '—'} />
            {b2c?.estimatedDeliveryDays != null ? (
              <Fact label="Delivery" value={`About ${b2c.estimatedDeliveryDays} days`} />
            ) : null}
            {b2c?.deliveryChargeMinor != null ? (
              <Fact
                label="Delivery charge"
                value={b2c.deliveryChargeMinor === 0 ? 'Free' : formatMoney(b2c.deliveryChargeMinor)}
              />
            ) : null}
            <Fact
              label="Returns"
              value={b2c?.returnAvailable ? `${b2c.returnWindowDays}-day return window` : 'Not returnable'}
            />
            <Fact label="Replacement" value={b2c?.replacementAvailable ? 'Available' : 'Not available'} />
            {/* The seller's own warranty, or plainly none — never assumed. */}
            <Fact label="Warranty" value={warrantyText(item.warranty)} />
          </View>

          {item.warranty?.coverage ? (
            <AppText variant="small" color={colors.inkSoft}>
              <AppText variant="smallStrong">Warranty coverage: </AppText>
              {item.warranty.coverage}
            </AppText>
          ) : null}

          {b2c?.freeDeliveryThresholdMinor != null ? (
            <AppText variant="small" color={colors.inkSoft}>
              Free delivery on orders over {formatMoney(b2c.freeDeliveryThresholdMinor)}.
            </AppText>
          ) : null}

          {/* ----------------------------------------------------------- about it */}
          {item.description ? (
            <View style={{ gap: spacing.xs }}>
              <AppText variant="heading">About this product</AppText>
              <AppText variant="small" color={colors.inkSoft}>
                {item.description}
              </AppText>
            </View>
          ) : null}

          {item.features?.length ? (
            <View style={{ gap: spacing.xs }}>
              <AppText variant="heading">Key features</AppText>
              {item.features.map((feature) => (
                <AppText key={feature} variant="small" color={colors.inkSoft}>
                  •  {feature}
                </AppText>
              ))}
            </View>
          ) : null}

          {item.specifications?.length ? (
            <Card style={{ gap: spacing.xs }}>
              <AppText variant="heading">Specifications</AppText>
              <Divider />
              {item.specifications.map((spec) => (
                <Row key={`${spec.key}-${spec.value}`} justify="space-between" align="flex-start">
                  <AppText variant="small" color={colors.muted} style={{ flex: 1 }}>
                    {spec.key}
                  </AppText>
                  <AppText variant="small" style={{ flex: 1, textAlign: 'right' }}>
                    {spec.value}
                  </AppText>
                </Row>
              ))}
            </Card>
          ) : null}

          {/* ------------------------------------------------------------ reviews */}
          <ProductReviews productId={item.id} />

          {/* ------------------------------------------------------------ related */}
          {related.data?.products?.length ? (
            <View style={{ gap: spacing.md }}>
              <AppText variant="title" accessibilityRole="header">
                Related products
              </AppText>
              <View style={styles.grid}>
                {related.data.products.slice(0, 6).map((candidate) => (
                  <View key={candidate.id} style={{ width: cardWidth }}>
                    <ProductCard product={candidate} />
                  </View>
                ))}
              </View>
            </View>
          ) : null}
        </View>
      </ScrollView>

      {/* ------------------------------------------------------------- the action */}
      {canAdd ? (
        <View style={styles.bar}>
          {addError ? (
            <AppText
              variant="caption"
              color={colors.danger}
              style={{ marginBottom: spacing.sm }}
              accessibilityLiveRegion="polite"
            >
              {addError.message}
            </AppText>
          ) : null}

          <Row gap={spacing.sm}>
            <View style={{ flex: 1 }}>
              <Button
                title={soldOut ? 'Out of stock' : added ? 'Added to cart' : 'Add to cart'}
                onPress={() => add(quantity)}
                loading={mutation.isPending}
                disabled={soldOut}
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
                  testID="view-cart"
                />
              </View>
            ) : null}
          </Row>
        </View>
      ) : null}
    </>
  );
}

export default function ProductScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const product = useProduct(id);

  if (product.isPending) return <Loading label="Loading product…" />;

  if (product.isError) {
    const error = product.error as ApiError;
    const missing = error.status === 404;
    return (
      <View style={{ flex: 1 }}>
        <ErrorState
          title={missing ? 'Product not available' : 'Could not load this product'}
          message={
            missing ? 'It may have been withdrawn, or is not sold on this channel.' : error.message
          }
          onRetry={error.isRetryable ? () => void product.refetch() : undefined}
        />
        {missing ? (
          <View style={{ padding: spacing.lg }}>
            <Button title="Browse all products" variant="secondary" onPress={() => router.replace('/(tabs)/search')} />
          </View>
        ) : null}
      </View>
    );
  }

  const item = product.data?.product;
  if (!item) return <ErrorState title="Product not available" />;

  // Keyed by the product, so a quantity chosen for one never carries to the next.
  return <ProductBody key={item.id} item={item} />;
}

const styles = StyleSheet.create({
  imageCount: { textAlign: 'center', paddingVertical: spacing.sm },
  summary: {
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  sections: { padding: spacing.lg, gap: spacing.xl },
  facts: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    rowGap: spacing.md,
  },
  fact: { width: '50%', paddingRight: spacing.sm, gap: 2 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.md, rowGap: spacing.lg },
  bar: {
    padding: spacing.lg,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
  },
});
