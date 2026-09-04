import { z } from 'zod';
import { pageParam } from '../../shared/pagination.validation.js';
import { PAYMENT_METHOD_VALUES } from '../../../constants/status.js';

/**
 * Payment request schemas.
 *
 * Look at what is ABSENT here, because that is the security property: there is
 * no `amount`, no `currency`, no `status`, no `customerId` and no `sellerId`
 * field anywhere in this file. A client cannot send them because the schema
 * strips unknown keys, and the service reads all four from the order it loaded
 * server-side. "Never trust the client-supplied final amount" is enforced by
 * there being nowhere to put one.
 *
 * `providerPayload` is the exception that proves the rule: it IS accepted from
 * the browser, and it is passed to the provider as evidence to check rather
 * than as an answer to believe.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const paymentIdSchema = z.object({ paymentId: objectId });

export const initiatePaymentSchema = z.object({
  orderId: objectId,
  method: z.enum(PAYMENT_METHOD_VALUES).default('UPI'),
  /**
   * Optional but strongly encouraged: the client generates one key per
   * checkout attempt and resends it on retry, so a flaky connection cannot
   * open two gateway sessions. Absent, the service derives one.
   */
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

/** Same, for the order-scoped route where the id is already in the path. */
export const initiateForOrderSchema = z.object({
  method: z.enum(PAYMENT_METHOD_VALUES).default('UPI'),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

/**
 * Whatever the gateway handed back to the browser.
 *
 * Passthrough, because every provider names its fields differently and the
 * provider module is what understands them. It is bounded rather than open:
 * a payload this large is not a gateway response, it is an attempt to stuff the
 * database.
 */
export const verifyPaymentSchema = z.object({
  providerPayload: z
    .record(z.string(), z.unknown())
    .refine((value) => JSON.stringify(value).length <= 8192, {
      message: 'Provider payload is too large',
    })
    .default({}),
});

export const cancelPaymentSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

export const listPaymentsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  orderId: objectId.optional(),
});

/**
 * Refunds. Administrative only.
 *
 * `amount` is optional and means "refund everything still refundable". When it
 * IS supplied it is an upper bound the service checks against the stored paid
 * amount — it can only ever refund less than was paid, never more.
 */
export const refundPaymentSchema = z.object({
  amount: z.number().int().positive().optional(),
  reason: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
});

export const listAdminPaymentsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.string().trim().max(20).optional(),
  orderId: objectId.optional(),
});
