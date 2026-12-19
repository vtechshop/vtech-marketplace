import { z } from 'zod';
import { fields, optionalFields } from '../shared/fields.validation.js';
import { LIMITS } from '../shared/fieldRules.js';
import { pageParam } from '../shared/pagination.validation.js';
import {
  AFFILIATE_STATUS_VALUES,
  CHANNEL_VALUES,
  COMMISSION_STATUS_VALUES,
  REFERRAL_STATUS_VALUES,
} from '../../constants/status.js';

/**
 * Affiliate request schemas.
 *
 * WHAT IS ABSENT IS THE SECURITY PROPERTY
 * ---------------------------------------
 * There is no `affiliateId`, no `userId`, no `amount`, no `commissionAmount`
 * and no `rateBasisPoints` on any affiliate-facing schema below. The affiliate
 * is resolved from `req.auth.userId`; the rate comes from the profile or the
 * platform default; the amount is computed from the order. Unknown keys are
 * stripped, so a request that tried to name its own rate has nowhere to put it.
 *
 * `referralCode` IS accepted — from the public endpoint and the attribution
 * endpoint — and that is correct: a code is a public identifier, and the only
 * thing it can do is attribute the CALLER to somebody else. It cannot name a
 * beneficiary other than the affiliate who owns it.
 *
 * The two rate fields that do exist are on the ADMIN schema, guarded by
 * `AFFILIATE_MANAGE`, and are integer basis points — a decimal percentage is
 * rejected at the boundary rather than silently floored downstream.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

/**
 * A referral code.
 *
 * Bounded and character-restricted so the public endpoint cannot be used to
 * probe with arbitrary strings, and so a malformed code is rejected before it
 * reaches a database query.
 */
const referralCode = z
  .string()
  .trim()
  .min(4)
  .max(16)
  .regex(/^[A-Za-z0-9]+$/, 'A referral code is letters and digits only')
  .transform((value) => value.toUpperCase());

export const affiliateIdSchema = z.object({ affiliateId: objectId });
export const commissionIdSchema = z.object({ commissionId: objectId });
export const referralCodeParamSchema = z.object({ code: referralCode });

/* -------------------------------------------------------------------------- *
 * Affiliate account
 * -------------------------------------------------------------------------- */

/** The public name an affiliate promotes under, held to the business-name rule. */
const displayName = () => fields.businessName('Display name', LIMITS.displayName);

export const registerAffiliateSchema = z.object({
  displayName: displayName(),
  // http(s) only, with a real host name: the shared rule in fieldRules.js.
  website: optionalFields.website(),
  promotionMethod: z.string().trim().max(1000).optional(),
});

/**
 * What an affiliate may change about themselves.
 *
 * Three fields. Not the rate, not the status, not the eligible channels and not
 * the referral code — those decide how much money leaves the business, and the
 * service reads only these three keys regardless of what arrives.
 */
export const updateAffiliateSchema = z
  .object({
    displayName: displayName().optional(),
    website: optionalFields.website(),
    promotionMethod: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update',
  });

/* -------------------------------------------------------------------------- *
 * Attribution
 * -------------------------------------------------------------------------- */

/**
 * Attach the CALLER to an affiliate's referral.
 *
 * The customer is `req.auth.userId` and is not in this schema. `source` and
 * `landingPath` are the affiliate's own campaign labels — deliberately short,
 * and `landingPath` is a path with no query string, so no tracking parameters
 * or personal data ride along in it.
 */
export const attributeSchema = z.object({
  code: referralCode,
  source: z.string().trim().max(80).optional(),
  landingPath: z
    .string()
    .trim()
    .max(300)
    .regex(/^\/[^?#]*$/, 'A landing path is a path, without a query string')
    .optional(),
});

/* -------------------------------------------------------------------------- *
 * Lists
 * -------------------------------------------------------------------------- */

const pagination = {
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

export const listReferralsSchema = z.object({
  ...pagination,
  status: z.enum(REFERRAL_STATUS_VALUES).optional(),
});

export const listCommissionsSchema = z.object({
  ...pagination,
  status: z.enum(COMMISSION_STATUS_VALUES).optional(),
});

export const listAffiliatesSchema = z.object({
  ...pagination,
  status: z.enum(AFFILIATE_STATUS_VALUES).optional(),
});

/* -------------------------------------------------------------------------- *
 * Administrative
 * -------------------------------------------------------------------------- */

export const reviewAffiliateSchema = z
  .object({
    decision: z.enum(['ACTIVATE', 'REJECT', 'SUSPEND', 'CLOSE']),
    reason: z.string().trim().max(500).optional(),
  })
  // The applicant is told why. A rejection without a reason is not sent.
  .refine((body) => body.decision !== 'REJECT' || Boolean(body.reason), {
    message: 'Give a reason for the rejection. The applicant is told it.',
    path: ['reason'],
  });

/**
 * Commission configuration. Administrative only.
 *
 * INTEGER BASIS POINTS. 500 = 5%. A decimal percentage is rejected here rather
 * than being floored somewhere downstream, where the loss would be invisible.
 */
export const configureAffiliateSchema = z
  .object({
    commissionRateBasisPoints: z.number().int().min(0).max(10_000).optional(),
    b2bCommissionRateBasisPoints: z.number().int().min(0).max(10_000).optional(),
    eligibleChannels: z.array(z.enum(CHANNEL_VALUES)).min(1).max(2).optional(),
    attributionWindowDays: z.number().int().min(1).max(365).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one setting to change',
  });
