import { useId, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Skeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { cn } from '@/lib/cn';
import { useProductReviews, useReviewEligibility, useCreateReview } from './useReviews';

/**
 * Ratings & reviews for one product.
 *
 * Product-level: the same section, the same reviews, on the retail page and the
 * wholesale one. Every number in it — the average, the bars, the count — is the
 * server's summary of the stored reviews; with none, there is no average and
 * the section says so rather than showing a zero.
 *
 * Writing one is offered to a customer the server says is eligible: signed in,
 * and holding a delivered order that contains this product. Anyone else is
 * told plainly why they cannot, never shown a form that will be refused.
 *
 * Desktop: the summary and the action on the left, the reviews on the right.
 * Phone: summary, then the reviews, then the action.
 */

/** Mirrors the server's limits, so the form explains before it sends. */
const LIMITS = { TITLE_MAX: 120, BODY_MIN: 10, BODY_MAX: 2000 };

const formatDate = (date) =>
  new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

export function ProductReviews({ productId }) {
  const headingId = useId();
  const reviews = useProductReviews(productId);
  const pages = reviews.data?.pages ?? [];
  const summary = pages[0]?.summary;
  const items = pages.flatMap((page) => page.items);
  const total = summary?.count ?? 0;

  return (
    <section
      aria-labelledby={headingId}
      className="grid gap-x-10 gap-y-8 rounded-card border border-border-subtle bg-surface p-5 shadow-soft sm:p-7 lg:grid-cols-[17rem_minmax(0,1fr)]"
    >
      <div className="flex flex-col gap-5 lg:col-start-1 lg:row-start-1">
        <h2 id={headingId} className="font-sans text-xl font-semibold tracking-tight text-ink">
          Ratings &amp; reviews
        </h2>
        {reviews.isPending ? (
          <div className="flex flex-col gap-3" aria-hidden="true">
            <Skeleton className="h-10 w-24" />
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : reviews.isError ? (
          <Alert tone="danger" title="Could not load reviews">
            <Button variant="secondary" size="sm" className="mt-2" onClick={() => reviews.refetch()}>
              Try again
            </Button>
          </Alert>
        ) : total > 0 ? (
          <RatingSummary summary={summary} />
        ) : (
          <div className="flex flex-col gap-1.5">
            <p className="font-semibold text-ink">No reviews yet</p>
            <p className="text-sm leading-relaxed text-muted">
              Reviews come from customers who have received this product.
            </p>
          </div>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-5 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        {items.length > 0 && (
          <>
            <ul className="flex flex-col divide-y divide-border-subtle">
              {items.map((review) => (
                <ReviewItem key={review.id} review={review} />
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4">
              <p className="text-sm text-muted tabular-nums">
                Showing {items.length} of {total} {total === 1 ? 'review' : 'reviews'}
              </p>
              {reviews.hasNextPage && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => reviews.fetchNextPage()}
                  isLoading={reviews.isFetchingNextPage}
                >
                  Load more reviews
                </Button>
              )}
            </div>
          </>
        )}
      </div>

      <div className="lg:col-start-1 lg:row-start-2">
        <ReviewAction productId={productId} />
      </div>
    </section>
  );
}

/** "4.3 ★★★★☆ · 12 ratings & reviews", then a bar for each star. */
function RatingSummary({ summary }) {
  const { average, count, distribution } = summary;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-4">
        <p className="font-display text-5xl font-semibold leading-none tabular-nums text-ink">
          {average.toFixed(1)}
        </p>
        <div className="flex flex-col gap-1">
          <Stars value={average} size="md" />
          <p className="text-sm text-muted tabular-nums">
            {count} {count === 1 ? 'rating & review' : 'ratings & reviews'}
          </p>
        </div>
      </div>
      <dl className="flex flex-col gap-1.5">
        {[5, 4, 3, 2, 1].map((star) => {
          const n = distribution[star] ?? 0;
          const share = count ? Math.round((n / count) * 100) : 0;
          return (
            <div key={star} className="grid grid-cols-[2.25rem_minmax(0,1fr)_2rem] items-center gap-2.5 text-sm">
              <dt className="flex items-center gap-1 text-ink-soft tabular-nums">
                {star}
                <StarGlyph className="size-3.5 text-accent-600" filled />
                <span className="sr-only">{star === 1 ? 'star' : 'stars'}</span>
              </dt>
              <dd className="contents">
                <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-surface-sunken">
                  <span className="block h-full rounded-full bg-accent-400" style={{ width: `${share}%` }} />
                </span>
                <span className="text-right text-muted tabular-nums">
                  {n}
                  <span className="sr-only"> {n === 1 ? 'review' : 'reviews'}</span>
                </span>
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

function ReviewItem({ review }) {
  return (
    <li className="flex flex-col gap-2 py-5 first:pt-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Stars value={review.rating} />
        {review.title && <p className="font-semibold text-ink">{review.title}</p>}
      </div>
      <p className="whitespace-pre-line break-words text-[0.9375rem] leading-relaxed text-ink-soft">{review.body}</p>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        {review.verifiedPurchase && (
          <span className="inline-flex items-center gap-1 font-semibold text-success">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="size-3.5">
              <path d="m5 12.5 4.5 4.5L19 7.5" />
            </svg>
            Verified purchase
          </span>
        )}
        <span className="font-medium text-ink-soft">{review.authorName}</span>
        <span aria-hidden="true">·</span>
        <time dateTime={review.createdAt}>{formatDate(review.createdAt)}</time>
      </p>
    </li>
  );
}

/** What this viewer can do: write one, or be told why not. */
function ReviewAction({ productId }) {
  const location = useLocation();
  const { isAuthenticated, hasPermission } = useAuth();
  const eligibility = useReviewEligibility(productId);
  const [writing, setWriting] = useState(false);

  if (!isAuthenticated) {
    return (
      <p className="text-sm text-muted">
        <Link to="/login" state={{ from: location }} className="font-semibold text-brand-700">
          Sign in
        </Link>{' '}
        to review a product you have received.
      </p>
    );
  }
  if (!hasPermission(PERMISSIONS.ORDER_READ_OWN) || eligibility.isPending || eligibility.isError) return null;

  const { canReview, reason } = eligibility.data;
  if (reason === 'ALREADY_REVIEWED') {
    return <p className="text-sm text-muted">You have reviewed this product. Thank you.</p>;
  }
  if (!canReview) {
    return (
      <p className="text-sm text-muted">
        You can review this product once an order containing it has been delivered to you.
      </p>
    );
  }
  if (!writing) {
    return (
      <Button variant="secondary" onClick={() => setWriting(true)}>
        Write a review
      </Button>
    );
  }
  return <ReviewForm productId={productId} onDone={() => setWriting(false)} />;
}

function ReviewForm({ productId, onDone }) {
  const create = useCreateReview(productId);
  const [rating, setRating] = useState(0);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [tried, setTried] = useState(false);
  const bodyId = useId();
  const titleId = useId();
  const ratingErrorId = useId();
  const bodyErrorId = useId();

  const ratingProblem = rating < 1 ? 'Choose a rating from 1 to 5 stars.' : null;
  const trimmed = body.trim();
  const bodyProblem =
    trimmed.length < LIMITS.BODY_MIN
      ? `Write at least ${LIMITS.BODY_MIN} characters.`
      : trimmed.length > LIMITS.BODY_MAX
        ? `Keep the review under ${LIMITS.BODY_MAX} characters.`
        : null;
  const server = create.error?.fieldErrors ?? {};
  const ratingError = (tried && ratingProblem) || server.rating;
  const bodyError = (tried && bodyProblem) || server.body;

  const submit = (event) => {
    event.preventDefault();
    setTried(true);
    if (ratingProblem || bodyProblem) return;
    create.mutate({ rating, title: title.trim() || undefined, body: trimmed }, { onSuccess: onDone });
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4 rounded-xl border border-border-subtle bg-surface-muted/50 p-4">
      {create.error && !server.rating && !server.body && <Alert tone="danger">{create.error.message}</Alert>}

      <fieldset aria-describedby={ratingError ? ratingErrorId : undefined}>
        <legend className="mb-1.5 text-sm font-semibold text-ink">Your rating</legend>
        <div className="flex gap-1">
          {[1, 2, 3, 4, 5].map((star) => (
            <label key={star} className="cursor-pointer rounded-md p-0.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand-600">
              <input
                type="radio"
                name="rating"
                value={star}
                checked={rating === star}
                onChange={() => setRating(star)}
                className="sr-only"
              />
              <span className="sr-only">{star === 1 ? '1 star' : `${star} stars`}</span>
              <StarGlyph filled={star <= rating} className={cn('size-7', star <= rating ? 'text-accent-600' : 'text-border-strong')} />
            </label>
          ))}
        </div>
        {ratingError && (
          <p id={ratingErrorId} role="alert" className="mt-1 text-xs text-danger">
            {ratingError}
          </p>
        )}
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={titleId} className="text-sm font-semibold text-ink">
          Title <span className="font-normal text-muted">(optional)</span>
        </label>
        <input
          id={titleId}
          value={title}
          maxLength={LIMITS.TITLE_MAX}
          onChange={(event) => setTitle(event.target.value)}
          className="h-11 rounded-xl border border-border-strong bg-surface px-3.5 text-sm text-ink focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={bodyId} className="text-sm font-semibold text-ink">
          Your review
        </label>
        <textarea
          id={bodyId}
          value={body}
          rows={5}
          maxLength={LIMITS.BODY_MAX}
          aria-invalid={bodyError ? true : undefined}
          aria-describedby={bodyError ? bodyErrorId : undefined}
          onChange={(event) => setBody(event.target.value)}
          className={cn(
            'rounded-xl border bg-surface px-3.5 py-3 text-sm leading-relaxed text-ink focus:outline-none focus:ring-4',
            bodyError ? 'border-danger focus:ring-danger/15' : 'border-border-strong focus:border-brand-600 focus:ring-brand-600/15',
          )}
        />
        <div className="flex items-start justify-between gap-3 text-xs">
          <span id={bodyErrorId} role={bodyError ? 'alert' : undefined} className="text-danger">
            {bodyError}
          </span>
          <span className="shrink-0 text-muted tabular-nums">
            {trimmed.length} / {LIMITS.BODY_MAX}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="submit" isLoading={create.isPending}>
          Submit review
        </Button>
        <Button type="button" variant="ghost" onClick={onDone} disabled={create.isPending}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function StarGlyph({ filled, className }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={className} fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9Z" />
    </svg>
  );
}

/** Five stars, filled to the value (fractions included), with the number said aloud. */
function Stars({ value, size = 'sm' }) {
  const box = size === 'md' ? 'size-5' : 'size-4';
  const percent = Math.max(0, Math.min(100, (value / 5) * 100));
  return (
    <span className="relative inline-flex shrink-0" role="img" aria-label={`Rated ${value} out of 5`}>
      <span className="flex text-border-strong">
        {[0, 1, 2, 3, 4].map((i) => (
          <StarGlyph key={i} className={box} />
        ))}
      </span>
      <span className="absolute inset-y-0 left-0 flex overflow-hidden text-accent-600" style={{ width: `${percent}%` }}>
        {[0, 1, 2, 3, 4].map((i) => (
          <StarGlyph key={i} filled className={cn(box, 'shrink-0')} />
        ))}
      </span>
    </span>
  );
}

export default ProductReviews;
