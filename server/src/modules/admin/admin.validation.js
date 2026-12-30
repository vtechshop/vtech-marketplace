import { z } from 'zod';
import { optionalFields } from '../shared/fields.validation.js';
import { ROLE_VALUES } from '../../constants/roles.js';
import { BUYER_DOCUMENT_TYPE_VALUES } from '../../constants/b2bVerification.js';
import {
  CHANNEL_VALUES,
  DISPUTE_OUTCOME_VALUES,
  DISPUTE_STATUS_VALUES,
  ORDER_STATUS_VALUES,
  PAYMENT_TXN_STATUS_VALUES,
  PRODUCT_STATUS_VALUES,
} from '../../constants/status.js';
import { AUDIT_ACTION_VALUES } from '../../models/AuditLog.js';

/**
 * Super Admin request schemas.
 *
 * ADMIN PRIVILEGE IS NOT PERMISSION TO SEND ANYTHING
 * --------------------------------------------------
 * Every schema below is a closed object, and Zod strips what it does not
 * declare. There is no schema anywhere in this file that accepts `role`,
 * `permissions`, `isAdmin`, `spend`, `remainingBudget`, `status` or a raw
 * MongoDB operator — so a mass-assignment attempt through an admin endpoint has
 * nowhere to land, whoever sends it.
 *
 * The one place roles ARE accepted is `setRolesSchema`, which takes a complete
 * validated set against `ROLE_VALUES`, sits behind its own `ROLE_MANAGE`
 * permission, and is refused on the caller's own account by the service.
 *
 * SORT AND FILTER ARE CLOSED SETS, NOT FREE TEXT
 * ----------------------------------------------
 * `sort` is an enum of named orderings, never a field name from the request. A
 * caller-supplied sort key is a way to make the database scan an unindexed
 * field on demand; a caller-supplied filter object is a way to inject an
 * operator. Both are closed here.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

/**
 * Shared pagination.
 *
 * `limit` is capped at 100. An admin list without a ceiling is one
 * `?limit=100000` away from loading a collection into memory.
 */
const pagination = {
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

/**
 * A free-text search term.
 *
 * Bounded, and escaped in the service before it reaches a regex. Length matters
 * on its own: an unbounded term is a way to build an expensive pattern.
 */
const searchTerm = z.string().trim().min(1).max(120).optional();

export const userIdSchema = z.object({ userId: objectId });
export const orderIdSchema = z.object({ orderId: objectId });
export const paymentIdSchema = z.object({ paymentId: objectId });
export const disputeIdSchema = z.object({ disputeId: objectId });
export const productIdSchema = z.object({ productId: objectId });
export const inventoryProductIdSchema = z.object({ productId: objectId });
export const rfqIdSchema = z.object({ rfqId: objectId });
export const quotationIdSchema = z.object({ quotationId: objectId });

/* -------------------------------------------------------------------------- *
 * Users
 * -------------------------------------------------------------------------- */

export const listUsersSchema = z.object({
  ...pagination,
  search: searchTerm,
  role: z.enum(ROLE_VALUES).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED', 'PENDING_VERIFICATION']).optional(),
  // `true` lists only legacy accounts holding both VENDOR and AFFILIATE.
  roleConflict: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value === true || value === 'true')
    .optional(),
});

export const suspendUserSchema = z.object({
  reason: z.string().trim().min(1).max(500),
});

export const reactivateUserSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

/**
 * The complete role set for an account.
 *
 * A whole set, not a delta: "add ADMIN" is ambiguous about what else the
 * account keeps, and a caller naming the full result is a caller whose
 * intention is unambiguous in the audit row.
 */
export const setRolesSchema = z.object({
  roles: z.array(z.enum(ROLE_VALUES)).min(1).max(ROLE_VALUES.length),
  reason: z.string().trim().max(500).optional(),
});

/**
 * Resolve a legacy VENDOR + AFFILIATE account: name the ONE account type it
 * keeps. The reason is required — it is written to the audit row and to the
 * status history of the profile that is closed or suspended.
 */
export const resolveAccountTypeSchema = z.object({
  keep: z.enum(['VENDOR', 'AFFILIATE']),
  reason: z.string().trim().min(5).max(500),
});

export const revokeSessionsSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

/* -------------------------------------------------------------------------- *
 * Catalogue and inventory
 * -------------------------------------------------------------------------- */

export const listAdminProductsSchema = z.object({
  ...pagination,
  search: searchTerm,
  status: z.enum(PRODUCT_STATUS_VALUES).optional(),
  sellerId: objectId.optional(),
  channel: z.enum(CHANNEL_VALUES).optional(),
});

export const listAdminInventorySchema = z.object({
  ...pagination,
  sellerId: objectId.optional(),
  lowStockOnly: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value === true || value === 'true')
    .default(false),
});

/**
 * A manual stock correction.
 *
 * `delta` OR `setTo`, never both — "add 5" and "make it 5" are different
 * intentions, and conflating them is how counts silently drift. A reason is
 * REQUIRED here, unlike on the seller's own adjustment: a platform operator
 * reaching into somebody else's stock owes the record an explanation.
 */
export const adminStockAdjustmentSchema = z
  .object({
    channel: z.enum(['B2C', 'B2B']).optional(),
    delta: z.coerce.number().int().optional(),
    setTo: z.coerce.number().int().min(0).optional(),
    reason: z.string().trim().min(1).max(300),
  })
  .refine((data) => (data.delta === undefined) !== (data.setTo === undefined), {
    message: 'Send either a delta or an absolute setTo, not both',
    path: ['delta'],
  });

/* -------------------------------------------------------------------------- *
 * Orders and payments
 * -------------------------------------------------------------------------- */

export const listAdminOrdersSchema = z.object({
  ...pagination,
  search: searchTerm,
  status: z.enum(ORDER_STATUS_VALUES).optional(),
  channel: z.enum(CHANNEL_VALUES).optional(),
  sellerId: objectId.optional(),
  userId: objectId.optional(),
  // The orders of one multi-seller checkout (CheckoutGroup), side by side.
  checkoutId: objectId.optional(),
});

export const listAdminPaymentsSchema = z.object({
  ...pagination,
  status: z.enum(PAYMENT_TXN_STATUS_VALUES).optional(),
  orderId: objectId.optional(),
});

export const cancelOrderSchema = z.object({
  reason: z.string().trim().min(1).max(500),
});

/* -------------------------------------------------------------------------- *
 * B2B and disputes
 * -------------------------------------------------------------------------- */

export const listAdminB2BSchema = z.object({
  ...pagination,
  status: z.string().trim().max(40).optional(),
  sellerId: objectId.optional(),
  buyerId: objectId.optional(),
});

export const listAdminDisputesSchema = z.object({
  ...pagination,
  status: z.enum(DISPUTE_STATUS_VALUES).optional(),
  sellerId: objectId.optional(),
  buyerId: objectId.optional(),
});

/**
 * A dispute decision.
 *
 * `refundAmount` is accepted ONLY alongside a PARTIAL outcome, and it is a CAP
 * rather than an instruction: Phase E checks it against what actually remains
 * refundable on the payment and refuses anything above. A BUYER_FAVOURED
 * outcome takes no amount at all — it means "everything still refundable",
 * which the server computes.
 *
 * `restock` is opt-in and defaults to false. Goods refunded because they
 * arrived damaged do not go back on the shelf, and a default of true would
 * quietly resell them.
 */
export const resolveDisputeSchema = z
  .object({
    outcome: z.enum(DISPUTE_OUTCOME_VALUES),
    note: z.string().trim().max(2000).optional(),
    refundAmount: z.number().int().positive().optional(),
    restock: z.boolean().default(false),
  })
  .refine((data) => (data.outcome === 'PARTIAL' ? Number.isInteger(data.refundAmount) : true), {
    message: 'A partial resolution needs a refund amount in whole paise',
    path: ['refundAmount'],
  })
  .refine((data) => (data.outcome === 'PARTIAL' ? true : data.refundAmount === undefined), {
    message: 'Only a partial resolution takes an explicit amount',
    path: ['refundAmount'],
  });

export const reviewDisputeSchema = z.object({
  note: z.string().trim().max(500).optional(),
});

/* -------------------------------------------------------------------------- *
 * Audit
 * -------------------------------------------------------------------------- */

/**
 * The audit explorer.
 *
 * `action` and `resourceType` are constrained — the first to the declared
 * vocabulary, the second to a short identifier — so neither can carry a regex
 * or an operator into the query.
 */
export const listAuditSchema = z.object({
  ...pagination,
  actor: objectId.optional(),
  action: z.enum(AUDIT_ACTION_VALUES).optional(),
  resourceType: z.string().trim().max(40).regex(/^[A-Za-z]+$/, 'Invalid resource type').optional(),
  resourceId: objectId.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

/* -------------------------------------------------------------------------- *
 * Settings
 * -------------------------------------------------------------------------- */

/**
 * Platform settings.
 *
 * Every field is named. There is no `key`, no `value`, and no passthrough — a
 * request carrying `jwtSecret` or `mongoUri` is stripped here and would be
 * rejected by the model's `strict: 'throw'` even if it were not.
 *
 * Infrastructure credentials stay in the environment. See the header of
 * `models/PlatformSetting.js`.
 */
export const updateSettingsSchema = z
  .object({
    platformName: z.string().trim().min(1).max(120).optional(),
    supportEmail: optionalFields.email('Support email'),
    maintenance: z
      .object({
        enabled: z.boolean().optional(),
        message: z.string().trim().min(1).max(500).optional(),
      })
      .optional(),
    limits: z
      .object({
        sellerRegistrationOpen: z.boolean().optional(),
        affiliateRegistrationOpen: z.boolean().optional(),
        maxSponsoredSlots: z.number().int().min(0).max(10).optional(),
      })
      .optional(),
    /**
     * Settlement terms.
     *
     * `platformSettings.service.update()` has always known how to apply these,
     * but this schema did not accept them — so the fields were unreachable
     * through the API and the commission rate could only be changed by writing
     * to the database by hand. Declaring them here is what makes the rules
     * genuinely administrator-controlled.
     *
     * INTEGER BASIS POINTS, never a percentage. 1000 = 10%. A float rate is
     * how a settlement ends up 0.0000001 off on every order for a year.
     *
     * `b2cFeeBasisPoints` and `b2bFeeBasisPoints` are NULLABLE, and null is a
     * value rather than an omission: it clears the override and returns that
     * channel to `platformFeeBasisPoints`.
     */
    settlement: z
      .object({
        platformFeeBasisPoints: z.number().int().min(0).max(10_000).optional(),
        b2cFeeBasisPoints: z.number().int().min(0).max(10_000).nullable().optional(),
        b2bFeeBasisPoints: z.number().int().min(0).max(10_000).nullable().optional(),
        sellerHoldDays: z.number().int().min(0).max(180).optional(),
        minimumPayoutAmount: z.number().int().min(0).optional(),
        /**
         * Whole hours, 0–720: the model's own bounds. The service has always
         * applied this and the settings response has always shown it, but it
         * was not declared here, so a PATCH dropped it without a word.
         */
        destinationChangeCoolingHours: z.number().int().min(0).max(720).optional(),
        sellerPayoutRequestsOpen: z.boolean().optional(),
        suspendedSellerPayoutsAllowed: z.boolean().optional(),
      })
      .optional(),
    /**
     * Cash on delivery. `maxOrderAmount` is integer paise; `null` lifts the
     * ceiling rather than meaning zero.
     */
    cod: z
      .object({
        enabled: z.boolean().optional(),
        maxOrderAmount: z.number().int().min(1).nullable().optional(),
      })
      .optional(),
    /**
     * Phase 3.5. Only the switch itself: `enabledAt` is set by the server
     * when it turns on, never taken from a request.
     */
    aiAutoApprove: z.object({ enabled: z.boolean() }).strict().optional(),
    /**
     * Phase 3 — business buyer verification. Null numbers mean "not decided":
     * no cooldown, no cap, never auto-delete. PAN and GST certificate stay
     * required whatever the list says (the service adds them back), and Aadhaar
     * can never be made required.
     */
    b2bVerification: z
      .object({
        enforced: z.boolean().optional(),
        requiredDocumentTypes: z
          .array(z.enum(BUYER_DOCUMENT_TYPE_VALUES.filter((type) => type !== 'MASKED_AADHAAR')))
          .max(10)
          .optional(),
        optionalDocumentTypes: z
          .array(z.enum(BUYER_DOCUMENT_TYPE_VALUES.filter((type) => type !== 'MASKED_AADHAAR')))
          .max(10)
          .optional(),
        acceptMaskedAadhaar: z.boolean().optional(),
        reapplyCooldownDays: z.number().int().min(0).max(3650).nullable().optional(),
        maxApplicationsPerAccount: z.number().int().min(1).max(100).nullable().optional(),
        documentRetentionDays: z.number().int().min(30).max(36500).nullable().optional(),
      })
      .strict()
      .optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one setting to change',
  });
