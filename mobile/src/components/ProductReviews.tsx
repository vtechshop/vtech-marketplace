import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '../auth/AuthProvider';
import {
  REVIEW_LIMITS,
  useCreateReview,
  useProductReviews,
  useReviewEligibility,
} from '../features/reviews/useReviews';
import { Alert, AppText, Badge, Button, Card, Divider, Input, Loading, Row, colors, spacing } from '../ui';
import type { ApiError } from '../api/client';

/**
 * Ratings and reviews for one product — `features/reviews/ProductReviews.jsx`.
 *
 * WHO MAY WRITE ONE IS THE SERVER'S ANSWER. A review is for somebody who has
 * received the product, once. The form is offered only when the server says so,
 * and the two refusals are said in the website's words rather than hidden — a
 * customer who cannot review yet is told when they will be able to.
 *
 * The stars are text ("★★★★☆"), read out as "4 out of 5", so the rating does
 * not depend on anybody seeing a colour.
 */

const stars = (rating: number) => '★'.repeat(rating) + '☆'.repeat(5 - rating);

function Stars({ rating, size = 16 }: { rating: number; size?: number }) {
  const rounded = Math.max(0, Math.min(5, Math.round(rating)));
  return (
    <AppText
      style={{ fontSize: size, lineHeight: size + 4, letterSpacing: 1 }}
      color={colors.accent}
      accessibilityLabel={`${rating} out of 5`}
    >
      {stars(rounded)}
    </AppText>
  );
}

function ReviewForm({ productId, onDone }: { productId: string; onDone: () => void }) {
  const create = useCreateReview(productId);
  const [rating, setRating] = useState(0);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');

  const error = create.error as ApiError | null;
  const fieldError = (field: string) =>
    error?.fieldErrors?.find((entry) => entry.field.replace('body.', '') === field)?.message;

  const tooShort = body.trim().length > 0 && body.trim().length < REVIEW_LIMITS.BODY_MIN;
  const ready = rating >= 1 && body.trim().length >= REVIEW_LIMITS.BODY_MIN;

  return (
    <Card style={{ gap: spacing.sm }} testID="review-form">
      <AppText variant="heading">Write a review</AppText>

      <View>
        <AppText variant="smallStrong">Your rating</AppText>
        <Row gap={spacing.xs} style={{ marginTop: spacing.xs }}>
          {[1, 2, 3, 4, 5].map((value) => (
            <Pressable
              key={value}
              onPress={() => setRating(value)}
              hitSlop={6}
              accessibilityRole="radio"
              accessibilityLabel={`${value} ${value === 1 ? 'star' : 'stars'}`}
              accessibilityState={{ selected: rating === value }}
              testID={`review-star-${value}`}
              style={{ minWidth: 40, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <AppText style={{ fontSize: 30, lineHeight: 36 }} color={value <= rating ? colors.accent : colors.borderStrong}>
                ★
              </AppText>
            </Pressable>
          ))}
        </Row>
        {fieldError('rating') ? (
          <AppText variant="caption" color={colors.danger}>
            {fieldError('rating')}
          </AppText>
        ) : null}
      </View>

      <Input
        label="Title (optional)"
        value={title}
        onChangeText={setTitle}
        maxLength={REVIEW_LIMITS.TITLE_MAX}
        error={fieldError('title')}
        testID="review-title"
      />
      <Input
        label="Your review"
        value={body}
        onChangeText={setBody}
        multiline
        maxLength={REVIEW_LIMITS.BODY_MAX}
        error={fieldError('body') ?? (tooShort ? `Write at least ${REVIEW_LIMITS.BODY_MIN} characters` : undefined)}
        hint="What you thought of it, for somebody deciding whether to buy."
        testID="review-body"
      />

      {error && !error.fieldErrors?.length ? <Alert tone="danger">{error.message}</Alert> : null}

      <Button
        title="Post review"
        disabled={!ready}
        loading={create.isPending}
        onPress={() =>
          create.mutate(
            { rating, body: body.trim(), ...(title.trim() ? { title: title.trim() } : {}) },
            { onSuccess: onDone },
          )
        }
        testID="review-submit"
      />
      <Button title="Cancel" variant="ghost" onPress={onDone} disabled={create.isPending} />
    </Card>
  );
}

/** Whether this account may write one, and the form when it may. */
function WriteReview({ productId }: { productId: string }) {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  const eligibility = useReviewEligibility(productId);
  const [writing, setWriting] = useState(false);

  if (!isAuthenticated) {
    return (
      <AppText variant="small" color={colors.muted}>
        <AppText
          variant="smallStrong"
          color={colors.primary}
          accessibilityRole="link"
          onPress={() => router.push({ pathname: '/(auth)/login', params: { next: `/product/${productId}` } })}
        >
          Sign in
        </AppText>{' '}
        to review a product you have received.
      </AppText>
    );
  }

  // Not allowed to ask (no order history on this account) or still asking: say nothing.
  if (eligibility.isPending || eligibility.isError || !eligibility.data) return null;

  const { canReview, reason } = eligibility.data;

  if (reason === 'ALREADY_REVIEWED') {
    return (
      <AppText variant="small" color={colors.muted}>
        You have reviewed this product. Thank you.
      </AppText>
    );
  }
  if (!canReview) {
    return (
      <AppText variant="small" color={colors.muted}>
        You can review this product once an order containing it has been delivered to you.
      </AppText>
    );
  }
  if (!writing) {
    return (
      <Button
        title="Write a review"
        variant="secondary"
        fullWidth={false}
        onPress={() => setWriting(true)}
        testID="write-review"
      />
    );
  }
  return <ReviewForm productId={productId} onDone={() => setWriting(false)} />;
}

export function ProductReviews({ productId }: { productId: string }) {
  const reviews = useProductReviews(productId);

  const summary = reviews.data?.pages[0]?.summary ?? null;
  const items = reviews.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <View style={{ gap: spacing.md }} testID="product-reviews">
      <AppText variant="title" accessibilityRole="header">
        Ratings and reviews
      </AppText>

      {reviews.isPending ? (
        <Loading label="Loading reviews…" />
      ) : reviews.isError ? (
        <Alert tone="warning" title="Could not load the reviews">
          <View style={{ marginTop: spacing.xs }}>
            <Button title="Try again" variant="secondary" fullWidth={false} onPress={() => void reviews.refetch()} />
          </View>
        </Alert>
      ) : (
        <>
          {summary && summary.count > 0 && summary.average != null ? (
            <Card style={{ gap: spacing.sm }}>
              <Row gap={spacing.md}>
                <AppText variant="display">{summary.average.toFixed(1)}</AppText>
                <View>
                  <Stars rating={summary.average} size={18} />
                  <AppText variant="caption" color={colors.muted}>
                    {summary.count} {summary.count === 1 ? 'review' : 'reviews'}
                  </AppText>
                </View>
              </Row>
              {/* How the ratings are spread, most stars first. */}
              {([5, 4, 3, 2, 1] as const).map((value) => {
                const count = summary.distribution[String(value) as '1'] ?? 0;
                const share = summary.count > 0 ? count / summary.count : 0;
                return (
                  <View
                    key={value}
                    accessible
                    accessibilityLabel={`${value} stars: ${count}`}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}
                  >
                    <AppText variant="caption" color={colors.muted} style={{ width: 28 }}>
                      {value} ★
                    </AppText>
                    <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.surfaceSunken }}>
                      <View
                        style={{
                          width: `${Math.round(share * 100)}%`,
                          height: 6,
                          borderRadius: 3,
                          backgroundColor: colors.accent,
                        }}
                      />
                    </View>
                    <AppText variant="caption" color={colors.muted} style={{ width: 28, textAlign: 'right' }}>
                      {count}
                    </AppText>
                  </View>
                );
              })}
            </Card>
          ) : (
            <Card>
              <AppText variant="bodyStrong">No reviews yet</AppText>
              <AppText variant="small" color={colors.muted}>
                Reviews come from customers who have received this product.
              </AppText>
            </Card>
          )}

          {items.map((review) => (
            <Card key={review.id} style={{ gap: spacing.xs }} testID={`review-${review.id}`}>
              <Row justify="space-between" align="flex-start">
                <Stars rating={review.rating} />
                {review.verifiedPurchase ? <Badge label="Verified purchase" tone="success" /> : null}
              </Row>
              {review.title ? <AppText variant="bodyStrong">{review.title}</AppText> : null}
              <AppText variant="small" color={colors.inkSoft}>
                {review.body}
              </AppText>
              <AppText variant="caption" color={colors.muted}>
                {review.authorName} · {new Date(review.createdAt).toLocaleDateString()}
              </AppText>
            </Card>
          ))}

          {reviews.hasNextPage ? (
            <Button
              title="Show more reviews"
              variant="secondary"
              loading={reviews.isFetchingNextPage}
              onPress={() => void reviews.fetchNextPage()}
              testID="reviews-more"
            />
          ) : null}
        </>
      )}

      <Divider />
      <WriteReview productId={productId} />
    </View>
  );
}

export default ProductReviews;
