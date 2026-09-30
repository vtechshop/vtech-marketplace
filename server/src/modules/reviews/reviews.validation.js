import { z } from 'zod';
import { pageParam, limitParam } from '../shared/pagination.validation.js';
import { REVIEW_LIMITS } from '../../models/ProductReview.js';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const productParamSchema = z.object({ productId: objectId });

/** A small page: a review list is read a few at a time, with "Load more". */
export const listReviewsSchema = z.object({
  page: pageParam(),
  limit: limitParam(20, 5),
});

export const createReviewSchema = z.object({
  rating: z.coerce
    .number({ invalid_type_error: 'Choose a rating from 1 to 5 stars' })
    .int('Choose a rating from 1 to 5 stars')
    .min(1, 'Choose a rating from 1 to 5 stars')
    .max(5, 'Choose a rating from 1 to 5 stars'),
  title: z.string().trim().max(REVIEW_LIMITS.TITLE_MAX, `Keep the title under ${REVIEW_LIMITS.TITLE_MAX} characters`).optional(),
  body: z
    .string({ required_error: 'Write a few words about the product' })
    .trim()
    .min(REVIEW_LIMITS.BODY_MIN, `Write at least ${REVIEW_LIMITS.BODY_MIN} characters`)
    .max(REVIEW_LIMITS.BODY_MAX, `Keep the review under ${REVIEW_LIMITS.BODY_MAX} characters`),
});
