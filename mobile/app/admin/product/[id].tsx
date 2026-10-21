import React, { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import {
  AdminGate,
  AdminScroll,
  Field,
  FieldGrid,
  QueryError,
  errorMessage,
  fieldError,
} from '../../../src/components/admin';
import { formatRate } from '../../../src/features/admin/core/money';
import { useReviewProduct, useReviewableProduct } from '../../../src/features/admin/core/useAdminCore';
import type { ReviewDecision } from '../../../src/features/admin/core/types';
import { PERMISSIONS } from '../../../src/features/admin/permissions';
import { formatMoney } from '../../../src/lib/money';
import {
  Alert,
  AppText,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Input,
  Loading,
  Row,
  colors,
  radius,
  spacing,
} from '../../../src/ui';

/**
 * ==========================================================================
 *  ONE LISTING UNDER REVIEW — `AdminProductReview.jsx` `ReviewPanel`
 * ==========================================================================
 *
 * A REVIEWER SEES BOTH CHANNEL CONFIGURATIONS — including wholesale terms a
 * retail shopper is never sent. That is the server's doing: the same product
 * projection the storefront uses, called without a channel.
 *
 * APPROVING PUBLISHES IN THE SAME DECISION. An approved-but-unpublished product
 * is a state with no meaning to anyone.
 *
 * The readiness list is the server's own check of the listing
 * (`validateForSubmission`). This screen shows it; it does not re-derive it.
 */

const DECISIONS: Record<
  ReviewDecision,
  { title: string; message: string; confirmLabel: string; destructive: boolean }
> = {
  APPROVED: {
    title: 'Approve and publish?',
    message: 'The listing goes on sale as soon as it is approved.',
    confirmLabel: 'Approve and publish',
    destructive: false,
  },
  CHANGES_REQUIRED: {
    title: 'Request changes?',
    message: 'The seller is sent your note and can submit the listing again.',
    confirmLabel: 'Request changes',
    destructive: false,
  },
  REJECTED: {
    title: 'Reject this listing?',
    message: 'The seller is told the listing was rejected, with your note shown to them verbatim.',
    confirmLabel: 'Reject',
    destructive: true,
  },
};

const onOff = (enabled: boolean | undefined) => (enabled ? 'Enabled' : 'Off');

function Listing({ productId }: { productId: string }) {
  const router = useRouter();
  const query = useReviewableProduct(productId);
  const review = useReviewProduct();

  const [reviewNote, setReviewNote] = useState('');
  const [deciding, setDeciding] = useState<ReviewDecision | null>(null);

  if (query.isPending) return <Loading label="Loading listing…" />;

  if (query.isError) {
    return (
      <QueryError
        title="Could not load the listing"
        error={query.error}
        onRetry={() => query.refetch()}
        testID="admin-product-error"
      />
    );
  }

  const { product, seller, readiness = [] } = query.data;

  // The server answers 200 with no product for an id that names none.
  if (!product) {
    return (
      <EmptyState
        title="Product not found"
        description="It may have been removed since the queue was loaded."
        actionLabel="Back to the queue"
        onAction={() => router.back()}
      />
    );
  }

  const decide = (decision: ReviewDecision) =>
    review.mutate(
      { productId, decision, reviewNote: reviewNote.trim() || undefined },
      { onSuccess: () => router.back(), onSettled: () => setDeciding(null) },
    );

  const pending = deciding ? DECISIONS[deciding] : null;
  const media = product.media ?? [];
  const tiers = product.b2b?.tierPrices ?? [];

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-product">
      {review.isError ? (
        <Alert tone="danger" testID="admin-product-review-error">
          {errorMessage(review.error)}
        </Alert>
      ) : null}

      {readiness.length > 0 ? (
        <Alert tone="warning" title="This listing is incomplete" testID="admin-product-readiness">
          <View style={{ gap: 2 }}>
            {readiness.map((issue) => (
              <AppText key={issue.field} variant="small" color={colors.inkSoft}>
                • {issue.message}
              </AppText>
            ))}
          </View>
        </Alert>
      ) : null}

      <Card style={{ gap: spacing.md }}>
        <View>
          <AppText variant="heading" accessibilityRole="header" testID="admin-product-name">
            {product.name ?? 'Product'}
          </AppText>
          {seller?.businessName ? (
            <AppText variant="small" color={colors.muted}>
              {seller.businessName}
            </AppText>
          ) : null}
        </View>

        {media.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
            {media.map((asset, index) => (
              <View key={asset.publicId ?? `${asset.url}-${index}`} style={styles.media}>
                <Image
                  source={{ uri: asset.url }}
                  style={{ width: '100%', height: '100%' }}
                  contentFit="contain"
                  transition={150}
                  cachePolicy="memory-disk"
                  accessibilityLabel={asset.alt ?? product.name ?? 'Product image'}
                  accessibilityIgnoresInvertColors
                />
              </View>
            ))}
          </ScrollView>
        ) : null}

        <FieldGrid>
          <Field label="SKU" value={product.sku || '—'} />
          <Field label="Brand" value={product.brand || '—'} />
          <Field label="Channels" value={(product.channels ?? []).join(', ') || '—'} />
          <Field label="Inventory mode" value={product.inventoryMode || '—'} />
        </FieldGrid>

        {product.description ? (
          <AppText variant="small" color={colors.muted}>
            {product.description}
          </AppText>
        ) : null}
      </Card>

      {product.b2c ? (
        <Card style={{ gap: spacing.md }} testID="admin-product-retail">
          <AppText variant="heading" accessibilityRole="header">
            Retail pricing
          </AppText>
          <FieldGrid>
            <Field label="MRP" value={formatMoney(product.b2c.mrp)} />
            <Field label="Selling price" value={formatMoney(product.b2c.retailPrice)} />
            <Field label="Offer price" value={product.b2c.offerPrice ? formatMoney(product.b2c.offerPrice) : '—'} />
            <Field label="Tax" value={formatRate(product.b2c.taxRateBasisPoints)} />
            <Field label="Min quantity" value={String(product.b2c.minimumOrderQuantity ?? '—')} />
            <Field
              label="Returns"
              value={product.b2c.returnAvailable ? `${product.b2c.returnWindowDays} days` : 'No'}
            />
          </FieldGrid>
        </Card>
      ) : null}

      {product.b2b ? (
        <Card style={{ gap: spacing.md }} testID="admin-product-wholesale">
          <View>
            <AppText variant="heading" accessibilityRole="header">
              Wholesale pricing
            </AppText>
            <AppText variant="small" color={colors.muted}>
              Visible to reviewers and business buyers only — never to retail shoppers.
            </AppText>
          </View>
          <FieldGrid>
            <Field label="Wholesale price" value={formatMoney(product.b2b.wholesalePrice)} />
            <Field label="MOQ" value={`${product.b2b.moq ?? '—'} ${product.b2b.moqUnit ?? ''}`.trim()} />
            <Field label="Lead time" value={product.b2b.leadTimeDays ? `${product.b2b.leadTimeDays} days` : '—'} />
            <Field label="RFQ" value={onOff(product.b2b.rfqEnabled)} />
            <Field label="Negotiation" value={onOff(product.b2b.negotiationEnabled)} />
            <Field label="Chat" value={onOff(product.b2b.chatEnabled)} />
          </FieldGrid>

          {tiers.length > 0 ? (
            <View>
              <Row justify="space-between" style={styles.tierRow}>
                <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
                  Quantity
                </AppText>
                <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
                  Unit price
                </AppText>
              </Row>
              {tiers.map((tier) => (
                <Row key={tier.minQuantity} justify="space-between" style={styles.tierRow}>
                  <AppText variant="small">
                    {tier.minQuantity}
                    {tier.maxQuantity ? `–${tier.maxQuantity}` : '+'}
                  </AppText>
                  <AppText variant="small" style={{ fontVariant: ['tabular-nums'] }}>
                    {formatMoney(tier.unitPrice)}
                  </AppText>
                </Row>
              ))}
            </View>
          ) : null}

          {product.b2b.paymentTerms ? (
            <AppText variant="small" color={colors.muted}>
              Payment terms: {product.b2b.paymentTerms}
            </AppText>
          ) : null}
        </Card>
      ) : null}

      <Card style={{ gap: spacing.sm }} testID="admin-product-decision">
        <AppText variant="heading" accessibilityRole="header">
          Decision
        </AppText>
        <Input
          label="Note to the seller"
          value={reviewNote}
          onChangeText={setReviewNote}
          maxLength={2000}
          multiline
          hint="Shown to them verbatim. Required in practice for a rejection."
          error={fieldError(review.error, 'reviewNote')}
          testID="admin-product-note"
        />
        <Button
          title="Approve and publish"
          onPress={() => setDeciding('APPROVED')}
          disabled={review.isPending}
          testID="admin-product-approve"
        />
        <Button
          title="Request changes"
          variant="secondary"
          onPress={() => setDeciding('CHANGES_REQUIRED')}
          disabled={review.isPending}
          testID="admin-product-request-changes"
        />
        <Button
          title="Reject"
          variant="danger"
          onPress={() => setDeciding('REJECTED')}
          disabled={review.isPending}
          testID="admin-product-reject"
        />
      </Card>

      <ConfirmDialog
        open={Boolean(pending)}
        title={pending?.title ?? ''}
        message={pending?.message}
        confirmLabel={pending?.confirmLabel}
        destructive={pending?.destructive}
        loading={review.isPending}
        onCancel={() => setDeciding(null)}
        onConfirm={() => deciding && decide(deciding)}
        testID="admin-product-confirm"
      />
    </AdminScroll>
  );
}

export default function AdminProductReviewScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();

  return (
    <>
      <Stack.Screen options={{ title: 'Listing' }} />
      <AdminGate permission={PERMISSIONS.PRODUCT_APPROVE}>
        <Listing productId={String(id)} />
      </AdminGate>
    </>
  );
}

const styles = StyleSheet.create({
  media: {
    width: 96,
    height: 96,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  tierRow: { paddingVertical: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border },
});
