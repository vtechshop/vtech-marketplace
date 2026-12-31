import { z } from 'zod';
import {
  LEDGER_ENTRY_TYPE_VALUES,
  LEDGER_STATE_VALUES,
  PAYEE_TYPE_VALUES,
  PAYOUT_STATUS_VALUES,
} from '../../constants/status.js';

/**
 * Settlement and payout request schemas.
 *
 * SHARED between the vendor, affiliate and admin routers on purpose. The three
 * surfaces ask overlapping questions about the same money, and three copies of
 * a payout schema would be three chances for one of them to accept a field the
 * others refuse.
 *
 * -------------------------------------------------------------------------
 * WHAT NO SCHEMA IN THIS FILE ACCEPTS
 * -------------------------------------------------------------------------
 * `amount`. `sellerId`. `affiliateId`. `status`. `state`. `balance`. `payable`.
 * `feeBasisPoints`. `providerReference`.
 *
 * Every one of those is a value the server computes or the authenticated
 * context supplies. A payout endpoint that accepted an amount would be a
 * payout endpoint where the amount is a negotiation; one that accepted a
 * sellerId would let any seller be paid into any account. Zod strips what it
 * does not declare, so an attempt to send them has nowhere to land — but the
 * absence is stated here because it is the point, not an omission.
 *
 * The ONE thing a payee sends about their own payout is an idempotency key, and
 * that only makes a retry safe.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

const pagination = {
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  /** Capped. An uncapped ledger listing is one request away from a full scan. */
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

export const payoutIdSchema = z.object({ payoutId: objectId });
export const profileIdSchema = z.object({ profileId: objectId });

/* -------------------------------------------------------------------------- *
 * Settlement reads
 * -------------------------------------------------------------------------- */

export const listSettlementsSchema = z.object({
  ...pagination,
  state: z.enum(LEDGER_STATE_VALUES).optional(),
  type: z.enum(LEDGER_ENTRY_TYPE_VALUES).optional(),
});

/** A vendor's Cashfree-settled sales (GatewaySettlement). Pagination only. */
export const listGatewaySettlementsSchema = z.object({ ...pagination });

/** Every vendor's Cashfree-settled sales, for the admin console. Read-only. */
export const listAdminGatewaySettlementsSchema = z.object({
  ...pagination,
  sellerId: objectId.optional(),
  status: z.enum(['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED']).optional(),
});

export const listAdminSettlementsSchema = z.object({
  ...pagination,
  state: z.enum(LEDGER_STATE_VALUES).optional(),
  type: z.enum(LEDGER_ENTRY_TYPE_VALUES).optional(),
  payeeType: z.enum(PAYEE_TYPE_VALUES).optional(),
  sellerId: objectId.optional(),
  orderId: objectId.optional(),
});

/* -------------------------------------------------------------------------- *
 * Payouts
 * -------------------------------------------------------------------------- */

export const listPayoutsSchema = z.object({
  ...pagination,
  status: z.enum(PAYOUT_STATUS_VALUES).optional(),
});

export const listAdminPayoutsSchema = z.object({
  ...pagination,
  status: z.enum(PAYOUT_STATUS_VALUES).optional(),
  payeeType: z.enum(PAYEE_TYPE_VALUES).optional(),
  sellerId: objectId.optional(),
  affiliateId: objectId.optional(),
});

/**
 * Requesting a payout of one's own money.
 *
 * `idempotencyKey` is REQUIRED, not optional, and at least 8 characters. A
 * payout is the operation where a retried request costs real money, so the
 * caller has to name the attempt; sending the same key twice returns the first
 * payout rather than creating a second.
 *
 * NOTHING ELSE IS ACCEPTED. Not an amount — the server claims whatever is
 * payable. Not a destination — it reads the verified profile it already holds.
 */
export const requestPayoutSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
});

/**
 * An administrator paying somebody on their behalf.
 *
 * Names the payee, because an admin is acting FOR someone rather than as them.
 * That is the only difference from the schema above, and it is why this one
 * sits behind `PAYOUT_MANAGE` while that one sits behind `PAYOUT_REQUEST_OWN`.
 * There is still no amount here: an administrator cannot decide what a seller
 * is owed any more than the seller can.
 */
export const adminPayoutSchema = z
  .object({
    payeeType: z.enum(PAYEE_TYPE_VALUES),
    sellerId: objectId.optional(),
    affiliateId: objectId.optional(),
    idempotencyKey: z.string().trim().min(8).max(128),
    reason: z.string().trim().max(300).optional(),
  })
  .refine(
    (data) =>
      data.payeeType === 'SELLER' ? Boolean(data.sellerId) : Boolean(data.affiliateId),
    { message: 'Name the payee that matches payeeType', path: ['sellerId'] },
  );

export const cancelPayoutSchema = z.object({
  reason: z.string().trim().min(1).max(300),
});

export const reconcileSchema = z.object({
  stuckMinutes: z.coerce.number().int().min(1).max(10_080).default(30),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

/* -------------------------------------------------------------------------- *
 * Payout destination
 * -------------------------------------------------------------------------- */

/**
 * Bank details.
 *
 * The account number is validated for SHAPE and then forwarded to the provider;
 * it is never stored. See `payoutProfile.service.js` — the entire security
 * argument lives in that header.
 *
 * `confirmAccountNumber` is required and must match. A mistyped account number
 * sends real money to a stranger and there is no recall, so the second entry is
 * the cheapest possible defence against a transposed digit.
 */
export const upsertPayoutProfileSchema = z
  .object({
    accountHolderName: z.string().trim().min(2).max(140),
    accountNumber: z.string().trim().regex(/^\d{6,20}$/, 'Enter a valid bank account number'),
    confirmAccountNumber: z.string().trim(),
    ifsc: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid IFSC code'),
    bankName: z.string().trim().max(140).optional(),
  })
  .refine((data) => data.accountNumber === data.confirmAccountNumber, {
    message: 'The account numbers do not match',
    path: ['confirmAccountNumber'],
  });

export const reviewPayoutProfileSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().max(300).optional(),
});

/* -------------------------------------------------------------------------- *
 * Sweep
 * -------------------------------------------------------------------------- */

export const sweepSchema = z.object({
  limit: z.coerce.number().int().min(1).max(2000).default(500),
});

/* -------------------------------------------------------------------------- *
 * Cashfree Easy Split vendor onboarding
 * -------------------------------------------------------------------------- */

/**
 * The seller's submission is the same bank form as a payout destination: the
 * account number typed twice, an IFSC. Everything else (name, PAN, GSTIN,
 * contact) comes from the reviewed registration, never from this request.
 */
export const easySplitSubmitSchema = upsertPayoutProfileSchema;

export const easySplitSellerIdSchema = z.object({ sellerId: objectId });

export const listEasySplitVendorsSchema = z.object({
  status: z.enum(['NOT_SUBMITTED', 'PENDING', 'ACTIVE', 'REJECTED', 'FAILED']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
