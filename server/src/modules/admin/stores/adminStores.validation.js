import { z } from 'zod';
import {
  SLUG_REQUEST_STATUS_VALUES,
  STORE_LIMITS,
  STORE_STATUS_VALUES,
} from '../../../constants/stores.js';

/** SaaS S5. Administrators' store routes. Strict: unknown fields are refused. */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const storeIdParamsSchema = z.object({ storeId: objectId }).strict();

export const listStoresQuerySchema = z
  .object({
    q: z.string().trim().max(80).optional(),
    status: z.enum(STORE_STATUS_VALUES).optional(),
    slugRequest: z.enum(SLUG_REQUEST_STATUS_VALUES).optional(),
    page: z.coerce.number().int().min(1).max(500).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

const reason = z
  .string()
  .trim()
  .min(
    STORE_LIMITS.moderationReasonMin,
    `Give a reason of at least ${STORE_LIMITS.moderationReasonMin} characters.`,
  )
  .max(STORE_LIMITS.moderationReasonMax);

/** Suspending and unsuspending both need a reason: it goes in the audit log, and the seller sees a suspension's. */
export const moderationBodySchema = z.object({ reason }).strict();

/** Approve, or reject with a reason the seller sees. */
export const slugDecisionBodySchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('APPROVED'), reason: reason.optional() }).strict(),
  z.object({ decision: z.literal('REJECTED'), reason }).strict(),
]);
