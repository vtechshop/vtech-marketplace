import React, { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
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
import type { AdminAiReview, ReviewDecision } from '../../../src/features/admin/core/types';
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
 *
 * WHEN IT WAS APPROVED — as on the website: "Approved" and "Approved at", from
 * the admin endpoint's `approvedAt` (the latest PRODUCT_APPROVED audit row),
 * shown only while the listing is approved or published. Never who or how.
 * The decision buttons are for a listing awaiting review only; an approval
 * stays on the listing to show it approved, while a rejection or a request
 * for changes goes back to the queue — the website's panel does the same.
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

/** What each auto-approval check that failed means, for the person deciding instead — the website's words. */
const BLOCKER_LABELS: Record<string, string> = {
  AUTO_APPROVE_NOT_ALLOWED: 'Auto-approval is not allowed in this deployment',
  AUTO_APPROVE_DISABLED: 'Auto-approval is turned off',
  COMPLETED_BEFORE_ENABLED: 'The review finished before auto-approval was turned on',
  PROVIDER_NOT_GEMINI: 'Not reviewed by Gemini',
  REVIEW_NOT_COMPLETED: 'The AI review did not complete',
  NOT_RECOMMENDED: 'The AI did not recommend approval',
  LOW_CONFIDENCE: 'Overall confidence was 90% or less',
  PROMPT_VERSION: 'Images were not part of the review',
  IMAGES_NOT_CHECKED: 'Not every image was checked',
  IMAGE_COUNT_MISMATCH: 'Not every image was checked',
  IMAGE_NOT_CHECKED_REASON: 'Some images could not be checked',
  LOW_IMAGE_CONFIDENCE: 'Image-review confidence was 90% or less',
  LOW_PER_IMAGE_CONFIDENCE: 'An image was checked with under 80% confidence',
  IMAGE_FINDING: 'An image has a finding',
  FLAGS_PRESENT: 'The review raised flags',
  LAST_ERROR: 'The review ended with an error',
  PRODUCT_NOT_PENDING: 'The product was no longer awaiting review',
  NOT_CURRENT_SUBMISSION: 'The listing changed after it was reviewed',
  NOT_NEWEST_REVIEW: 'A newer review exists',
  SELLER_NOT_APPROVED: 'The seller is not approved',
  PREVIOUSLY_SUSPENDED: 'The listing was suspended before — a person must approve it',
  SUBMISSION_INVALID: 'The listing is incomplete',
  ALREADY_DECIDED: 'Already decided',
  TRANSITION_REFUSED: 'The approval could not be applied',
};
const blockerLabel = (code: string) => (code.startsWith('FLAG:') ? `Flag: ${code.slice(5)}` : (BLOCKER_LABELS[code] ?? code));
const percent = (value: number | null | undefined) => (typeof value === 'number' ? `${Math.round(value * 100)}%` : '—');
const IMAGE_CHECKS = ['wrongItem', 'textMismatch', 'lowQuality', 'contactDetails'] as const;

/**
 * The AI review as evidence for the person deciding — never a decision — the
 * website's `AiReviewCard`, from the same admin response. Everything here is
 * the server's: nothing is worked out on the phone. Images are named by their
 * position in the listing, never by a storage id or URL.
 */
function AiReviewCard({ review }: { review: AdminAiReview | null | undefined }) {
  // Reviews run by themselves: on submission, and for any listing awaiting
  // review without a review of its current content. Nothing to start here.
  if (!review) {
    return (
      <Card style={{ gap: spacing.xs }} testID="admin-product-ai">
        <AppText variant="heading" accessibilityRole="header">
          AI review
        </AppText>
        <AppText variant="small" color={colors.muted} testID="admin-product-ai-none">
          No AI review yet. One is queued automatically while AI review is on.
        </AppText>
      </Card>
    );
  }

  const open = ['QUEUED', 'PROCESSING'].includes(review.status);
  const images = review.imageReview;
  const auto = review.autoApproval;
  const blockers = [...new Set((auto?.blockers ?? []).map(blockerLabel))];
  const flags = review.flags ?? [];
  const reasons = review.reasons ?? [];
  const results = images?.images ?? [];

  return (
    <Card style={{ gap: spacing.md }} testID="admin-product-ai">
      <View>
        <AppText variant="heading" accessibilityRole="header">
          AI review
        </AppText>
        <AppText variant="small" color={colors.muted}>
          Advice from the AI review. The decision is yours unless every auto-approval check passed.
        </AppText>
      </View>

      {open ? (
        <View testID="admin-product-ai-open">
          <Row gap={spacing.sm}>
            <ActivityIndicator size="small" color={colors.muted} />
            <AppText variant="small" color={colors.muted}>
              {review.status === 'QUEUED' ? 'AI review queued…' : 'AI review running…'}
            </AppText>
          </Row>
        </View>
      ) : null}

      {auto?.outcome === 'APPROVED' ? (
        <Alert tone="success" title="Approved automatically" testID="admin-product-ai-auto-approved">
          The server approved and published this listing because its AI review passed every auto-approval check.
        </Alert>
      ) : null}
      {auto?.outcome === 'BLOCKED' && blockers.length > 0 ? (
        <Alert tone="info" title="Not approved automatically" testID="admin-product-ai-blocked">
          <View style={{ gap: 2 }}>
            {blockers.map((label) => (
              <AppText key={label} variant="small" color={colors.inkSoft}>
                • {label}
              </AppText>
            ))}
          </View>
        </Alert>
      ) : null}

      <FieldGrid>
        <Field label="Status" value={review.status} testID="admin-product-ai-status" />
        <Field label="Recommendation" value={review.recommendation ?? '—'} testID="admin-product-ai-recommendation" />
        <Field label="Confidence" value={percent(review.confidence)} testID="admin-product-ai-confidence" />
        <Field
          label="Images"
          value={images ? `${images.checked} of ${images.eligible ?? '—'} checked (${images.status})` : '—'}
          testID="admin-product-ai-images"
        />
        <Field label="Image confidence" value={percent(images?.confidence)} testID="admin-product-ai-image-confidence" />
        <Field label="Model" value={review.model ?? '—'} testID="admin-product-ai-model" />
      </FieldGrid>

      {flags.length > 0 ? (
        <AppText variant="small" testID="admin-product-ai-flags">
          <AppText variant="smallStrong">Flags: </AppText>
          <AppText variant="small" color={colors.muted}>
            {flags.join(', ')}
          </AppText>
        </AppText>
      ) : null}

      {reasons.length > 0 ? (
        <View style={{ gap: 2 }} testID="admin-product-ai-reasons">
          {reasons.map((reason) => (
            <AppText key={`${reason.code}-${reason.message}`} variant="small" color={colors.muted}>
              • {reason.message}
            </AppText>
          ))}
        </View>
      ) : null}

      {results.length > 0 ? (
        <View style={{ gap: spacing.xs }} testID="admin-product-ai-image-results">
          {results.map((image) => {
            const findings = IMAGE_CHECKS.filter((check) => image[check] === true);
            const parts = [
              image.outcome,
              image.confidence !== null ? percent(image.confidence) : null,
              findings.length > 0 ? findings.join(', ') : null,
              image.note || null,
            ].filter(Boolean);
            return (
              <AppText key={image.position} variant="small" color={colors.muted} testID={`admin-product-ai-image-${image.position}`}>
                <AppText variant="smallStrong">Image {image.position + 1}:</AppText> {parts.join(' · ')}
              </AppText>
            );
          })}
        </View>
      ) : null}
    </Card>
  );
}

/** A listing is "approved" in these states — approved, and approved then published. */
const APPROVED_STATES = ['APPROVED', 'PUBLISHED'];

/**
 * "26 Oct 2026, 5:49 pm", in the phone's own time zone — the website's
 * `formatApprovedAt`, same locale and fields. Null for a value that is not a
 * real time, so nothing invalid is ever shown.
 */
function formatApprovedAt(value: string | null | undefined): string | null {
  if (!value) return null;
  const when = new Date(value);
  if (Number.isNaN(when.getTime())) return null;
  return when.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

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

  const { product, seller, readiness = [], approvedAt, aiReview } = query.data;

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
      {
        // An approval stays here: the listing reloads (every admin query is refreshed) and shows when.
        onSuccess: () => (decision === 'APPROVED' ? setReviewNote('') : router.back()),
        onSettled: () => setDeciding(null),
      },
    );

  // Only while the listing is approved now, and only with the server's own time.
  const approvedText = APPROVED_STATES.includes(product.status ?? '') ? formatApprovedAt(approvedAt) : null;
  const awaitingReview = product.status === 'PENDING_REVIEW';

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
          {approvedText ? <Field label="Status" value="Approved" testID="admin-product-approved-status" /> : null}
          {approvedText ? <Field label="Approved at" value={approvedText} testID="admin-product-approved-at" /> : null}
        </FieldGrid>

        {product.description ? (
          <AppText variant="small" color={colors.muted}>
            {product.description}
          </AppText>
        ) : null}
      </Card>

      <AiReviewCard review={aiReview} />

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

      {awaitingReview ? (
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
      ) : (
        <Alert tone="info" title="No longer awaiting review" testID="admin-product-decided">
          {`This listing is now ${(product.status ?? '').replace('_', ' ').toLowerCase()}, so there is nothing to decide here.`}
        </Alert>
      )}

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
