import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useWholesaleProduct } from '../../../src/features/b2b/useB2B';
import {
  B2B_PERMISSIONS,
  formatRate,
  hasPermission,
  hasRetailListing,
  parseQuantity,
  publishedPriceFor,
  tierRange,
  unitLabel,
  warrantyLabel,
  warrantyProvider,
} from '../../../src/features/b2b/display';
import { useAuth } from '../../../src/auth/AuthProvider';
import { BecomeBusinessBuyer } from '../../../src/components/b2b/BecomeBusinessBuyer';
import { Fact, FactGrid, Field, Overline } from '../../../src/components/b2b/bits';
import { ProductReviews } from '../../../src/components/ProductReviews';
import { formatMoney } from '../../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  ErrorState,
  Input,
  Loading,
  Row,
  SummaryRow,
  colors,
  radius,
  spacing,
} from '../../../src/ui';

/**
 * ==========================================================================
 *  ONE WHOLESALE LISTING
 * ==========================================================================
 *
 * As a B2B buyer sees it, and the way into an RFQ — the phone's
 * `/b2b/products/:id`.
 *
 * The terms here are the supplier's PUBLISHED position: a starting point for a
 * quotation, not a price anyone is charged. The minimum order quantity is shown
 * and not enforced — a request may ask below it, and the minimum holds when an
 * agreed quotation becomes an order.
 *
 * There is no "buy now" here, on purpose: wholesale buying on this marketplace
 * goes through a request for quotation, and this screen leads into exactly
 * that. The quantity box only works out which published tier a quantity falls
 * in and what that would come to at the published price — an INDICATION,
 * labelled as one (the "≈"), and carried into the RFQ form if the buyer changed
 * it. It is the one multiplication in the wholesale screens, it is the
 * website's, and nothing is ever charged from it.
 *
 * "Contact supplier": the platform's supplier messaging lives INSIDE an RFQ.
 * So this shows whatever contact details the supplier chose to publish, and
 * otherwise says plainly that the way to talk to them is to request a quote.
 *
 * A retail-only or unpublished listing never reaches this screen: the API
 * answers 404 for it, indistinguishable from a missing one.
 */
export default function WholesaleProductDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const { user } = useAuth();

  const query = useWholesaleProduct(id);
  const [quantityText, setQuantityText] = useState<string | null>(null);

  if (query.isPending) return <Loading label="Loading product…" />;

  if (query.isError) {
    const error = query.error;
    const notFound = error.status === 404;
    return (
      <View style={{ flex: 1 }}>
        <ErrorState
          title={notFound ? 'Product not available for wholesale' : 'Could not load this product'}
          message={notFound ? 'It is no longer offered to wholesale buyers, or the link is wrong.' : error.message}
          onRetry={error.isRetryable ? () => void query.refetch() : undefined}
        />
        <View style={{ padding: spacing.lg }}>
          <Button
            title="Back to the wholesale catalogue"
            variant="secondary"
            onPress={() => router.replace('/b2b/products' as never)}
            testID="wholesale-back-to-catalogue"
          />
        </View>
      </View>
    );
  }

  const product = query.data;
  const b2b = product.b2b;
  const tiers = b2b?.tierPrices ?? [];
  const images = product.media?.filter((asset) => asset.kind === 'IMAGE') ?? [];
  const moq = b2b?.moq ?? 1;

  // The box starts at the MOQ; what the buyer typed wins once they type.
  const typed = quantityText ?? String(moq);
  const quantity = parseQuantity(typed);
  const { unitPrice, tier } = quantity ? publishedPriceFor(b2b, quantity) : { unitPrice: null, tier: null };
  const belowMoq = quantity != null && b2b?.moq != null && quantity < b2b.moq;

  /**
   * WHO MAY ACT ON WHAT THEY ARE READING. This screen is open to every
   * signed-in account, but raising an RFQ answers only to `b2b:quote:request`.
   * So the action follows the permission while the reading does not.
   */
  const canRequestQuote = hasPermission(user, B2B_PERMISSIONS.quoteRequest);

  const requestQuote = () =>
    router.push({
      pathname: '/b2b/rfq/new',
      params:
        quantity != null && quantity !== moq
          ? { productId: product.id, quantity: String(quantity) }
          : { productId: product.id },
    } as never);

  const contact = (
    [
      ['Contact person', b2b?.contact?.personName],
      ['Designation', b2b?.contact?.designation],
      ['Sales manager', b2b?.contact?.salesManager],
      ['Procurement contact', b2b?.contact?.procurementContact],
      ['Email', b2b?.contact?.email],
      ['Phone', b2b?.contact?.phone],
      ['WhatsApp', b2b?.contact?.whatsapp],
      ['Business hours', b2b?.contact?.businessHours],
    ] as [string, string | null | undefined][]
  ).filter((entry): entry is [string, string] => Boolean(entry[1]));

  const terms = (
    [
      ['Quality', b2b?.terms?.quality],
      ['Delivery', b2b?.terms?.delivery],
      ['Payment', b2b?.terms?.payment],
      ['Packaging', b2b?.terms?.packaging],
      ['Cancellation', b2b?.terms?.cancellation],
      ['Notes', b2b?.terms?.notes],
    ] as [string, string | null | undefined][]
  ).filter((entry): entry is [string, string] => Boolean(entry[1]));

  const warranty = warrantyLabel(product.warranty);

  const supply = (
    [
      ['Lead time', b2b?.leadTimeDays != null ? `${b2b.leadTimeDays} days` : 'Not stated'],
      ['Ready stock', b2b?.readyStock ? 'Yes' : 'No'],
      ['Warranty', warranty ? [warranty, warrantyProvider(product.warranty)].filter(Boolean).join(' · ') : 'Not specified'],
      ['Delivery time', b2b?.deliveryTimeDays != null ? `${b2b.deliveryTimeDays} days` : null],
      [
        'Largest order',
        b2b?.maxOrderQuantity != null ? `${b2b.maxOrderQuantity} ${unitLabel(b2b, b2b.maxOrderQuantity)}` : null,
      ],
      ['Delivers to', b2b?.deliveryLocations?.length ? b2b.deliveryLocations.join(', ') : null],
      ['Shipping terms', b2b?.shippingTerms],
      ['Minimum shipment', b2b?.minimumShippingQuantity != null ? String(b2b.minimumShippingQuantity) : null],
      ['Payment terms', b2b?.paymentTerms],
      [
        'Advance payment',
        b2b?.advancePaymentRequired
          ? b2b.advancePercentBasisPoints > 0
            ? `${formatRate(b2b.advancePercentBasisPoints)} up front`
            : 'Required'
          : null,
      ],
      ['Credit', b2b?.creditAvailable ? b2b.creditTerms || 'Available' : null],
      ['Packaging', b2b?.wholesalePackaging],
      ['Pack size', b2b?.packSize],
      ['Units per carton', b2b?.unitsPerCarton != null ? String(b2b.unitsPerCarton) : null],
      ['Production capacity', b2b?.productionCapacity],
      [
        'Samples',
        b2b?.sampleAvailable
          ? b2b.samplePriceMinor != null
            ? `Available · ${formatMoney(b2b.samplePriceMinor)}`
            : 'Available'
          : null,
      ],
    ] as [string, string | null | undefined][]
  ).filter((entry): entry is [string, string] => Boolean(entry[1]));

  return (
    <ScrollView
      contentContainerStyle={{ paddingBottom: spacing.xxxl }}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} tintColor={colors.primary} />
      }
      testID="wholesale-product"
    >
      <Stack.Screen options={{ title: product.name ?? 'Wholesale product' }} />

      {images.length > 0 ? (
        <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false}>
          {images.map((media, index) => (
            <Image
              key={media.publicId ?? `${media.url}-${index}`}
              source={{ uri: media.url }}
              style={{ width, height: width, backgroundColor: colors.surface }}
              contentFit="contain"
              transition={150}
              cachePolicy="memory-disk"
              accessibilityLabel={media.alt ?? `${product.name} image ${index + 1}`}
            />
          ))}
        </ScrollView>
      ) : (
        <View style={[styles.noImage, { width, height: width * 0.6 }]}>
          <AppText variant="small" color={colors.muted}>
            No image available
          </AppText>
        </View>
      )}

      <View style={{ padding: spacing.lg, gap: spacing.lg }}>
        <View style={{ gap: spacing.xs }}>
          <Row gap={spacing.md} style={{ flexWrap: 'wrap' }}>
            <Overline color={colors.trade}>Wholesale listing</Overline>
            {product.brand ? <Overline>{product.brand}</Overline> : null}
          </Row>
          <AppText variant="display" accessibilityRole="header">
            {product.name}
          </AppText>
          {product.sku ? (
            <AppText variant="caption" color={colors.muted}>
              SKU {product.sku}
            </AppText>
          ) : null}
          {product.shortDescription ? (
            <AppText variant="body" color={colors.inkSoft} style={{ marginTop: spacing.xs }}>
              {product.shortDescription}
            </AppText>
          ) : null}
        </View>

        {/* ------------------------------------------------------------ price and the way in */}
        <Card>
          <Overline color={colors.trade}>Wholesale price</Overline>
          {b2b?.wholesalePrice != null ? (
            <AppText variant="display" style={{ fontVariant: ['tabular-nums'] }} testID="wholesale-price">
              {formatMoney(b2b.wholesalePrice)}
              <AppText variant="body" color={colors.muted}>
                {' '}
                / {unitLabel(b2b)}
              </AppText>
            </AppText>
          ) : (
            <AppText variant="small" color={colors.muted}>
              Price on request
            </AppText>
          )}
          {(b2b?.taxRateBasisPoints ?? 0) > 0 ? (
            <AppText variant="caption" color={colors.muted}>
              Plus {formatRate(b2b?.taxRateBasisPoints)} tax
            </AppText>
          ) : null}

          <Row gap={spacing.xs} style={{ flexWrap: 'wrap', marginTop: spacing.sm }}>
            {b2b?.readyStock ? <Badge label="Ready stock" tone="success" /> : null}
            {b2b?.madeToOrder ? <Badge label="Made to order" tone="info" /> : null}
            {b2b?.sampleAvailable ? <Badge label="Samples available" tone="info" /> : null}
          </Row>

          <FactGrid style={{ marginTop: spacing.md }}>
            <Fact label="Minimum order" value={b2b?.moq != null ? `${b2b.moq} ${unitLabel(b2b, b2b.moq)}` : null} />
            <Fact label="Lead time" value={b2b?.leadTimeDays != null ? `${b2b.leadTimeDays} days` : null} />
            <Fact
              label="Availability"
              value={b2b?.readyStock ? 'Ships from stock' : b2b?.madeToOrder ? 'Made to order' : null}
              wide
            />
          </FactGrid>

          <View style={{ marginTop: spacing.md }}>
            <Input
              label="Quantity"
              value={typed}
              onChangeText={setQuantityText}
              keyboardType="number-pad"
              maxLength={7}
              testID="wholesale-quantity"
            />
            {quantity != null && unitPrice != null ? (
              <View style={{ marginBottom: spacing.xs }}>
                <AppText variant="caption" color={colors.muted}>
                  {tier ? `Tier ${tierRange(tier)}` : 'Base price'} · {formatMoney(unitPrice)} each
                </AppText>
                <AppText variant="heading" style={{ fontVariant: ['tabular-nums'] }} testID="wholesale-indication">
                  ≈ {formatMoney(unitPrice * quantity)}
                </AppText>
              </View>
            ) : null}
            <AppText
              variant="caption"
              color={quantity == null || belowMoq ? colors.warning : colors.muted}
              accessibilityLiveRegion="polite"
            >
              {quantity == null
                ? 'Enter a whole number of units.'
                : belowMoq
                  ? `Below the supplier’s ${b2b?.moq}-${unitLabel(b2b)} minimum. You can still ask, but an order needs at least ${b2b?.moq}.`
                  : 'An indication at the published price. The price you pay is agreed on the quotation.'}
            </AppText>
          </View>

          <View style={{ gap: spacing.sm, marginTop: spacing.md }}>
            {!canRequestQuote ? (
              // Browse-only. The terms above are all readable; the action is not this account's.
              <>
                <Alert tone="info">
                  You can compare wholesale terms with this account. Requesting a quote needs a business
                  buyer account.
                </Alert>
                <BecomeBusinessBuyer />
              </>
            ) : b2b?.rfqEnabled ? (
              <Button title="Request a quote" onPress={requestQuote} testID="wholesale-request-quote" />
            ) : (
              <Alert tone="info">This supplier is not taking quotation requests for this product.</Alert>
            )}
          </View>
        </Card>

        {/* The same product, on the storefront — offered only when it is actually sold retail. */}
        {hasRetailListing(product) ? (
          <Card>
            <AppText variant="smallStrong">Also available for retail</AppText>
            <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.sm }}>
              Buy single units at the storefront price, without a quotation.
            </AppText>
            <Button
              title="View retail pricing"
              variant="secondary"
              size="sm"
              onPress={() => router.push(`/product/${product.id}`)}
              testID="wholesale-view-retail"
            />
          </Card>
        ) : null}

        <View style={{ gap: spacing.xs }} accessibilityLabel="How wholesale buying works">
          {['Request a quote', 'Supplier quotes', 'Review & counter', 'Accept', 'B2B order'].map((step, index) => (
            <Row key={step} gap={spacing.sm} style={styles.step}>
              <View style={styles.stepNumber}>
                <AppText variant="caption" color={colors.onPrimary} style={{ fontWeight: '700' }}>
                  {index + 1}
                </AppText>
              </View>
              <AppText variant="smallStrong">{step}</AppText>
            </Row>
          ))}
        </View>

        {/* ------------------------------------------------------------ tiers */}
        {tiers.length > 0 ? (
          <Card testID="wholesale-tiers">
            <AppText variant="heading" accessibilityRole="header">
              Tier pricing
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              Published per-unit prices by quantity. A quotation may differ.
            </AppText>
            <Divider />
            {tiers.map((band) => {
              const current = tier?.minQuantity === band.minQuantity;
              // A whole percentage for display, as the website shows it. Not money.
              const saving =
                b2b?.wholesalePrice != null && band.unitPrice < b2b.wholesalePrice
                  ? Math.round(((b2b.wholesalePrice - band.unitPrice) / b2b.wholesalePrice) * 100)
                  : 0;
              return (
                <View
                  key={band.minQuantity}
                  style={[styles.tier, current && { backgroundColor: colors.tradeSurface }]}
                  accessibilityLabel={
                    `${tierRange(band)} ${unitLabel(b2b, 2)}, ${formatMoney(band.unitPrice)}` +
                    (saving > 0 ? `, saving ${saving}%` : '') +
                    (current ? ', your quantity' : '')
                  }
                >
                  <View style={{ flex: 1 }}>
                    <AppText variant={current ? 'smallStrong' : 'small'} style={{ fontVariant: ['tabular-nums'] }}>
                      {tierRange(band)} {unitLabel(b2b, 2)}
                    </AppText>
                    {current ? <Overline color={colors.trade}>Your quantity</Overline> : null}
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
                      {formatMoney(band.unitPrice)}
                    </AppText>
                    <AppText variant="caption" color={colors.muted}>
                      {saving > 0 ? `Saving vs base ${saving}%` : '—'}
                    </AppText>
                  </View>
                </View>
              );
            })}
          </Card>
        ) : null}

        {/* ------------------------------------------------------------ supply */}
        <Card>
          <AppText variant="heading" accessibilityRole="header">
            Supply and delivery terms
          </AppText>
          <Divider />
          <View style={{ gap: spacing.md }}>
            {supply.map(([label, value]) => (
              <Field key={label} label={label} value={value} />
            ))}
          </View>
          {product.warranty?.coverage ? (
            <AppText variant="small" color={colors.inkSoft} style={{ marginTop: spacing.md }}>
              <AppText variant="smallStrong">Warranty coverage: </AppText>
              {product.warranty.coverage}
            </AppText>
          ) : null}
        </Card>

        {/* ------------------------------------------------------------ supplier */}
        <Card testID="wholesale-supplier">
          <AppText variant="heading" accessibilityRole="header">
            Supplier
          </AppText>
          <Divider />
          {contact.length > 0 ? (
            <View style={{ gap: spacing.md }}>
              {contact.map(([label, value]) => (
                <Field key={label} label={label} value={value} />
              ))}
            </View>
          ) : (
            <AppText variant="small" color={colors.inkSoft}>
              This supplier has not published contact details on this listing. Requesting a quote opens a
              conversation with them — you can message the supplier from your RFQ.
            </AppText>
          )}
          {product.seller ? (
            <View style={{ marginTop: spacing.md }}>
              <Button
                title="More from this supplier"
                variant="secondary"
                size="sm"
                onPress={() =>
                  router.push({ pathname: '/b2b/products', params: { seller: product.seller as string } } as never)
                }
                testID="wholesale-more-from-supplier"
              />
            </View>
          ) : null}
        </Card>

        {terms.length > 0 ? (
          <Card>
            <AppText variant="heading" accessibilityRole="header">
              Supplier’s terms
            </AppText>
            <Divider />
            <View style={{ gap: spacing.md }}>
              {terms.map(([label, value]) => (
                <Field key={label} label={label} value={value} />
              ))}
            </View>
          </Card>
        ) : null}

        {product.specifications?.length > 0 ? (
          <Card>
            <AppText variant="heading" accessibilityRole="header">
              Specifications
            </AppText>
            <Divider />
            {product.specifications.map((spec) => (
              <SummaryRow key={spec.key} label={spec.key} value={spec.value} />
            ))}
          </Card>
        ) : null}

        {product.features?.length > 0 ? (
          <Card>
            <AppText variant="heading" accessibilityRole="header">
              Key features
            </AppText>
            <Divider />
            <View style={{ gap: spacing.sm }}>
              {product.features.map((feature) => (
                <AppText key={feature} variant="small">
                  • {feature}
                </AppText>
              ))}
            </View>
          </Card>
        ) : null}

        {product.description ? (
          <Card>
            <AppText variant="heading" accessibilityRole="header">
              About this product
            </AppText>
            <Divider />
            <AppText variant="small">{product.description}</AppText>
          </Card>
        ) : null}

        {/* The product's reviews — the same ones the retail page shows. */}
        <ProductReviews productId={product.id} />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  noImage: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceSunken },
  step: {
    borderWidth: 1,
    borderColor: colors.tradeBorder,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  stepNumber: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.trade,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tier: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
});
