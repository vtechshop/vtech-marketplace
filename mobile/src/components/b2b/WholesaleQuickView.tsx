import React from 'react';
import { StyleSheet, View } from 'react-native';
import { SizedImage } from '../SizedImage';
import { useRouter } from 'expo-router';
import { Alert, AppText, Button, Row, Sheet, colors, radius, spacing } from '../../ui';
import { useAuth } from '../../auth/AuthProvider';
import { formatMoney } from '../../lib/money';
import {
  B2B_PERMISSIONS,
  formatRate,
  hasPermission,
  listingImage,
  tierRange,
  unitLabel,
} from '../../features/b2b/display';
import type { WholesaleProduct } from '../../features/b2b/types';
import { BecomeBusinessBuyer } from './BecomeBusinessBuyer';
import { Fact, FactGrid, Overline } from './bits';
import { WholesaleBadges } from './WholesaleProductCard';

/**
 * ==========================================================================
 *  WHOLESALE QUICK VIEW — `features/b2b/WholesaleQuickView.jsx`, as a sheet
 * ==========================================================================
 *
 * A wholesale listing's terms without leaving the catalogue: the supplier's
 * published unit price, tax, whether it is ready stock or made to order, the
 * minimum order, the lead time and the volume tiers — then "Request a quote"
 * and "View details". The website's dialog, in the same order.
 *
 * NOTHING IS ASKED FOR. Everything shown is the listing's own product object —
 * the one its card was drawn from — exactly as on the website. So opening this
 * costs no request, cannot disagree with the card, and has no loading or error
 * of its own: a listing that could not be loaded has no card to open it from.
 *
 * NOTHING HERE IS A PRICE ANYONE IS CHARGED, and nothing is decided. What a
 * buyer pays is agreed on the quotation. Whether this account may ask for one
 * is the website's `RequestQuoteAction`, in its three states:
 *
 *   no `b2b:quote:request`   the terms can be compared; the way to become a
 *                            business buyer is offered, the request is not
 *   supplier not taking RFQs "Not taking quote requests"
 *   otherwise                "Request a quote" → the request form, for this product
 *
 * That is what is SHOWN. The request form and every wholesale endpoint decide
 * for themselves what this account may do, as they did before this existed.
 */
function QuickViewBody({ product, onClose }: { product: WholesaleProduct; onClose: () => void }) {
  const router = useRouter();
  const { user } = useAuth();

  const b2b = product.b2b;
  const tiers = b2b?.tierPrices ?? [];
  const image = listingImage(product);
  const summary = product.shortDescription || product.description;
  const canRequestQuote = hasPermission(user, B2B_PERMISSIONS.quoteRequest);

  /** Somewhere else: the sheet does not stay over it. */
  const go = (href: unknown) => {
    onClose();
    router.push(href as never);
  };

  return (
    <View style={{ gap: spacing.md }}>
      <View style={styles.imageWrap}>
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
      </View>

      <View style={{ gap: spacing.xs }}>
        {product.brand ? (
          <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
            {product.brand}
          </AppText>
        ) : null}
        <AppText variant="heading" testID="wholesale-quick-view-name">
          {product.name ?? 'Unnamed product'}
        </AppText>
      </View>

      {/* ----------------------------------------------------------- the price */}
      <View style={{ gap: spacing.xs }}>
        <Overline color={colors.trade}>Wholesale price</Overline>
        {b2b?.wholesalePrice != null ? (
          <Row gap={spacing.xs} align="baseline" style={{ flexWrap: 'wrap' }}>
            <AppText variant="title" style={{ fontVariant: ['tabular-nums'] }} testID="wholesale-quick-view-price">
              {formatMoney(b2b.wholesalePrice)}
            </AppText>
            <AppText variant="small" color={colors.muted}>
              / {unitLabel(b2b)}
            </AppText>
          </Row>
        ) : (
          <AppText variant="small" color={colors.muted} testID="wholesale-quick-view-price">
            Price on request
          </AppText>
        )}
        {(b2b?.taxRateBasisPoints ?? 0) > 0 ? (
          <AppText variant="caption" color={colors.muted} testID="wholesale-quick-view-tax">
            Plus {formatRate(b2b?.taxRateBasisPoints)} tax
          </AppText>
        ) : null}
        <WholesaleBadges b2b={b2b} />
      </View>

      {/* ----------------------------------------------------------- the terms */}
      <FactGrid>
        <Fact label="Minimum order" value={b2b?.moq != null ? `${b2b.moq} ${unitLabel(b2b, b2b.moq)}` : null} />
        <Fact label="Lead time" value={b2b?.leadTimeDays != null ? `${b2b.leadTimeDays} days` : null} />
      </FactGrid>

      {tiers.length > 0 ? (
        <View style={{ gap: spacing.xs }} testID="wholesale-quick-view-tiers">
          <Overline>Volume pricing</Overline>
          {tiers.map((tier, index) => (
            <View
              key={`${tier.minQuantity}-${tier.maxQuantity ?? 'up'}`}
              style={[styles.tier, index > 0 && styles.tierRule]}
              accessibilityLabel={`${tierRange(tier)} ${unitLabel(b2b, 2)}, ${formatMoney(tier.unitPrice)}`}
            >
              <AppText variant="small" color={colors.inkSoft} style={{ fontVariant: ['tabular-nums'] }}>
                {tierRange(tier)} {unitLabel(b2b, 2)}
              </AppText>
              <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
                {formatMoney(tier.unitPrice)}
              </AppText>
            </View>
          ))}
        </View>
      ) : null}

      {product.sku ? (
        <AppText variant="caption" color={colors.muted}>
          SKU {product.sku}
        </AppText>
      ) : null}

      {summary ? (
        <AppText variant="small" color={colors.inkSoft} numberOfLines={4} testID="wholesale-quick-view-summary">
          {summary}
        </AppText>
      ) : null}

      {/* ---------------------------------------------- the website's RequestQuoteAction */}
      {!canRequestQuote ? (
        // Browse-only. The terms above are all readable; the request is not this account's.
        <View style={{ gap: spacing.sm }} testID="wholesale-quick-view-browse-only">
          <Alert tone="info">
            You can compare wholesale terms with this account. Requesting a quote needs a business buyer
            account.
          </Alert>
          <BecomeBusinessBuyer />
        </View>
      ) : !b2b?.rfqEnabled ? (
        <AppText variant="small" color={colors.muted} testID="wholesale-quick-view-not-taking">
          Not taking quote requests
        </AppText>
      ) : (
        <Button
          title="Request a quote"
          onPress={() => go({ pathname: '/b2b/rfq/new', params: { productId: product.id } })}
          testID="wholesale-quick-view-request"
          accessibilityHint={`Starts a request for quotation for ${product.name ?? 'this product'}`}
        />
      )}

      <Button
        title="View details  →"
        variant="secondary"
        onPress={() => go(`/b2b/product/${product.id}`)}
        testID="wholesale-quick-view-details"
      />
    </View>
  );
}

/** The sheet. `product` is the listing to show; `null` is closed. */
export function WholesaleQuickView({
  product,
  onClose,
}: {
  product: WholesaleProduct | null;
  onClose: () => void;
}) {
  return (
    <Sheet open={product !== null} onClose={onClose} title="Quick view" testID="wholesale-quick-view">
      {product ? <QuickViewBody key={product.id} product={product} onClose={onClose} /> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  imageWrap: { borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.surfaceMuted },
  image: { width: '100%', aspectRatio: 1.4 },
  tier: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: spacing.xs },
  tierRule: { borderTopWidth: 1, borderTopColor: colors.border },
});

export default WholesaleQuickView;
