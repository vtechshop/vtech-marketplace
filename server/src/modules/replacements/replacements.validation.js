import { z } from 'zod';
import { field, optionalField, rules } from '../shared/fields.validation.js';
import { limitParam, pageParam } from '../shared/pagination.validation.js';
import {
  REPLACEMENT_REASON_VALUES,
  REPLACEMENT_STATUS,
  REPLACEMENT_STATUS_VALUES,
} from '../../constants/status.js';
import { MAX_EVIDENCE_PHOTOS } from '../../services/replacement.service.js';

/**
 * Retail replacement requests — request validation.
 *
 * Bodies are NOT strict: an unknown key (a client-sent `deliveredAt`,
 * `windowEndsAt` or `status` on create) is stripped and never read. Every
 * date, status and window is the server's own. See docs/REPLACEMENTS_API.md.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const DESCRIPTION_LIMITS = Object.freeze({ min: 10, max: 2000 });
export const NOTE_MAX = 1000;
export const REJECTION_REASON_LIMITS = Object.freeze({ min: 5, max: 1000 });

export const orderIdParamsSchema = z.object({ orderId: objectId });
export const replacementIdParamsSchema = z.object({ id: objectId });

export const createReplacementSchema = z.object({
  itemId: objectId,
  quantity: z.coerce
    .number({ error: 'Quantity must be a whole number' })
    .int('Quantity must be a whole number')
    .min(1, 'Quantity must be at least 1'),
  reason: z.enum(REPLACEMENT_REASON_VALUES, {
    error: `Reason must be one of: ${REPLACEMENT_REASON_VALUES.join(', ')}`,
  }),
  description: field(rules.checkText, {
    label: 'Description',
    min: DESCRIPTION_LIMITS.min,
    max: DESCRIPTION_LIMITS.max,
    multiline: true,
  }),
  evidence: z
    .array(z.string().trim().min(1, 'Invalid photo').max(300, 'Invalid photo'))
    .max(MAX_EVIDENCE_PHOTOS, `You can attach at most ${MAX_EVIDENCE_PHOTOS} photos`)
    .optional()
    .default([]),
});

export const listReplacementsSchema = z.object({
  page: pageParam(),
  limit: limitParam(50, 20),
  status: z.enum(REPLACEMENT_STATUS_VALUES).optional(),
});

const reasonField = optionalField(rules.checkText, {
  label: 'Reason',
  min: REJECTION_REASON_LIMITS.min,
  max: REJECTION_REASON_LIMITS.max,
  multiline: true,
});

const requireReasonForRejection = (body, ctx) => {
  if (body.status === REPLACEMENT_STATUS.REJECTED && !body.reason) {
    ctx.addIssue({
      code: 'custom',
      path: ['reason'],
      message: `Give a reason for rejecting (at least ${REJECTION_REASON_LIMITS.min} characters)`,
    });
  }
};

/** Seller: `{ status, reason?, note? }`. `reason` is required when rejecting. */
export const sellerStatusSchema = z
  .object({
    status: z.enum(REPLACEMENT_STATUS_VALUES),
    reason: reasonField,
    note: optionalField(rules.checkText, { label: 'Note', max: NOTE_MAX, multiline: true }),
  })
  .superRefine(requireReasonForRejection);

/** Administrator: `{ status, reason?, note }`. A note is required on every change. */
export const adminStatusSchema = z
  .object({
    status: z.enum(REPLACEMENT_STATUS_VALUES),
    reason: reasonField,
    note: field(rules.checkText, { label: 'Note', min: 5, max: NOTE_MAX, multiline: true }),
  })
  .superRefine(requireReasonForRejection);
