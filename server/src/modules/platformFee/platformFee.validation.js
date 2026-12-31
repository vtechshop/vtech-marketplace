import { z } from 'zod';
import { PAYMENT_METHOD_VALUES, PAYMENT_TXN_STATUS_VALUES } from '../../constants/status.js';
import { FEE_STATE } from '../../services/platformFee/feeState.js';
import { pageParam, limitParam } from '../shared/pagination.validation.js';

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');
const reason = z.string().trim().min(3).max(300);
const isoDate = z
  .string()
  .datetime({ offset: true })
  .or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'));

/* --- Vendor ---------------------------------------------------------------- */

/**
 * Paying needs the vendor to accept the CURRENT Seller Terms. Note what is NOT
 * taken: an amount, a period, a split. The server decides all three.
 */
export const payFeeSchema = z
  .object({
    acceptTerms: z.literal(true),
    termsVersion: z.string().trim().min(1).max(40),
    method: z.enum(PAYMENT_METHOD_VALUES).optional(),
  })
  .strict();

export const feePaymentIdSchema = z.object({ paymentId: objectId });

/** What the browser came back with. Only the gateway's answer is trusted. */
export const verifyFeeSchema = z
  .object({
    providerPayload: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

/* --- Admin ----------------------------------------------------------------- */

/** `periodMonths` is not editable: the business locked it at 12. */
export const feeSettingsSchema = z
  .object({
    // Integer paise. ₹1 to ₹10,00,000.
    annualAmount: z.number().int().min(100).max(100_000_000).optional(),
    renewalWindowDays: z.number().int().min(1).max(120).optional(),
    graceDays: z.number().int().min(0).max(60).optional(),
    newSellerWindowDays: z.number().int().min(0).max(120).optional(),
    firstDueAt: isoDate.nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to change' });

export const feeSellerIdSchema = z.object({ sellerId: objectId });

export const listFeeSellersSchema = z.object({
  page: pageParam(),
  limit: limitParam(100, 20),
  state: z.enum(Object.values(FEE_STATE)).optional(),
  search: z.string().trim().max(100).optional(),
});

export const waiveFeeSchema = z
  .object({
    until: isoDate.nullable(),
    reason: reason.optional(),
  })
  .strict();

export const extendFeeSchema = z
  .object({
    days: z.number().int().min(1).max(400),
    reason: reason.optional(),
  })
  .strict();

export const firstDueSchema = z
  .object({
    firstDueAt: isoDate.nullable(),
    reason: reason.optional(),
  })
  .strict();

export const listFeePaymentsSchema = z.object({
  page: pageParam(),
  limit: limitParam(100, 20),
  status: z.enum(PAYMENT_TXN_STATUS_VALUES).optional(),
  sellerId: objectId.optional(),
  duplicate: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

/** A refund takes a reason only: the amount, provider and gateway id are the payment's. */
export const refundFeeSchema = z.object({ reason }).strict();

export const feeRevenueSchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
});
