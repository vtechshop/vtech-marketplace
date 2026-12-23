import { z } from 'zod';
import env from '../../config/env.js';
import { pageParam } from '../shared/pagination.validation.js';
import {
  AUCTION_STATUS_VALUES,
  PAYMENT_METHOD_VALUES,
  PAYMENT_TXN_STATUS_VALUES,
  BOOKING_APPROVAL_STATUS_VALUES,
  BOOKING_DISPLAY_STATUS_VALUES,
  BOOKING_PAYMENT_STATUS_VALUES,
  SPACE_PLACEMENT,
  SPACE_PLACEMENT_VALUES,
} from '../../constants/status.js';

/**
 * Fixed-placement sponsored SPACE request schemas.
 *
 * Step 1 of the monthly auction system: the inventory an administrator defines.
 * There is nothing here about bidding, winners, payment or serving, because
 * none of that exists yet.
 *
 * WHAT IS ABSENT IS THE SECURITY PROPERTY
 * ---------------------------------------
 * No `createdBy` anywhere, and no `isActive` on the update schema. The actor
 * comes from `req.auth.userId`, and activation is its own endpoint, so "edit
 * this space" can never quietly retire it. Zod strips what it does not declare,
 * so an administrator sending either has nowhere to put it.
 *
 * `slotCount` IS declared, but only as the literal 1 — the one shape the agreed
 * rule allows. Declaring it refuses a request for three slots instead of
 * dropping the field and answering 201, which would have told a client yes
 * while doing something else.
 *
 * `key` IS ABSENT FROM THE UPDATE SCHEMA, DELIBERATELY
 * ----------------------------------------------------
 * It is the address the storefront and every future auction refer to. Renaming
 * it would detach them without an error anywhere. The model refuses the change
 * on the document too; this is the outermost of three doors.
 *
 * MONEY IS INTEGER PAISE, AND THE SCHEMA SAYS SO
 * ----------------------------------------------
 * `reservePrice` is `z.number().int()`. A decimal rupee amount is rejected at
 * the boundary rather than floored somewhere downstream where the loss would be
 * invisible.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

/**
 * The stable address.
 *
 * Uppercase letters, digits and underscores only: it appears in URLs, in
 * configuration and in code, and a key with a space or a slash in it would need
 * escaping in all three.
 */
const spaceKey = z
  .string()
  .trim()
  .toUpperCase()
  .min(3)
  .max(60)
  .regex(/^[A-Z0-9_]+$/, 'Use capital letters, numbers and underscores only');

/** Integer minor units. Zero is valid and means "no floor". */
const reservePrice = z.number().int().min(0);

const contentSpec = z
  .object({
    requiresProduct: z.boolean().optional(),
    requiresImage: z.boolean().optional(),
    imageWidth: z.number().int().min(1).max(10_000).nullable().optional(),
    imageHeight: z.number().int().min(1).max(10_000).nullable().optional(),
    headlineMaxLength: z.number().int().min(0).max(200).optional(),
  })
  .optional();

export const spaceIdSchema = z.object({ spaceId: objectId });

/**
 * A CATEGORY space names its category; a HOME space must not.
 *
 * Checked here as well as in the service so the error names the field an
 * administrator can actually fix, rather than arriving as a generic refusal.
 */
const placementMatchesCategory = (data) =>
  data.placement === SPACE_PLACEMENT.CATEGORY ? Boolean(data.categoryId) : !data.categoryId;

const PLACEMENT_MESSAGE =
  'A category space must name its category, and a home space must not have one';

export const createSpaceSchema = z
  .object({
    key: spaceKey,
    name: z.string().trim().min(2).max(120),
    placement: z.enum(SPACE_PLACEMENT_VALUES),
    /**
     * Declared so that asking for anything else is REFUSED rather than dropped
     * in silence. One winning vendor per space per month is the agreed rule, and
     * a space with several slots would need that guarantee to be per-position.
     * Leaving the field undeclared would answer 201 to a request for three
     * slots and quietly create one — a client could not tell a no from a yes.
     */
    slotCount: z.literal(1).optional(),
    categoryId: objectId.optional(),
    reservePrice: reservePrice.optional(),
    description: z.string().trim().max(500).optional(),
    contentSpec,
    isActive: z.boolean().optional(),
  })
  .refine(placementMatchesCategory, { message: PLACEMENT_MESSAGE, path: ['categoryId'] });

/**
 * An edit. Every field optional, but a supplied placement still has to agree
 * with the category — and a placement change with no category supplied is
 * resolved against the stored one in the service, which is the only place that
 * knows it.
 */
export const updateSpaceSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    placement: z.enum(SPACE_PLACEMENT_VALUES).optional(),
    // Explicit null is how a space is moved back to the home page.
    categoryId: objectId.nullable().optional(),
    reservePrice: reservePrice.optional(),
    description: z.string().trim().max(500).nullable().optional(),
    contentSpec,
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to change',
  })
  .refine((data) => (data.placement ? placementMatchesCategory(data) : true), {
    message: PLACEMENT_MESSAGE,
    path: ['categoryId'],
  });

export const setSpaceActiveSchema = z.object({
  isActive: z.boolean(),
});

export const listSpacesSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  placement: z.enum(SPACE_PLACEMENT_VALUES).optional(),
  // `?isActive=false` is a string on the wire; coerced here, not in the service.
  isActive: z
    .union([z.literal('true'), z.literal('false'), z.boolean()])
    .transform((value) => value === true || value === 'true')
    .optional(),
});

/* -------------------------------------------------------------------------- *
 * Auctions and bids
 * -------------------------------------------------------------------------- */

export const auctionIdSchema = z.object({ auctionId: objectId });

/**
 * A bid carries an AMOUNT and nothing else.
 *
 * Not the auction — that is the path. Not the seller — that is the session. Not
 * a status, a winner or a deadline, because none of those are a bidder's to
 * assert. The reserve, the increment and the bidding window are all applied
 * server-side, so a client cannot bid its way around any of them.
 */
export const placeBidSchema = z.object({
  amount: z.number().int().min(1),
});

export const listVendorAuctionsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(AUCTION_STATUS_VALUES).optional(),
  spaceId: objectId.optional(),
});

export const listMyBidsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  auctionId: objectId.optional(),
});

export const listAdminAuctionsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(AUCTION_STATUS_VALUES).optional(),
  spaceId: objectId.optional(),
  period: z.string().trim().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'period must be YYYY-MM').optional(),
});

export const listAuctionBidsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const cancelAuctionSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

/* -------------------------------------------------------------------------- *
 * Bookings
 *
 * READ SCHEMAS ONLY. There is no create, no payment and no content schema here,
 * because a booking is produced by the award from the auction's own figures and
 * nothing about it is client-supplied — least of all `winningAmount`, which is
 * the price the vendor is about to be asked for.
 * -------------------------------------------------------------------------- */

export const bookingIdSchema = z.object({ bookingId: objectId });

export const listVendorBookingsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  paymentStatus: z.enum(BOOKING_PAYMENT_STATUS_VALUES).optional(),
});

export const listAdminBookingsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  paymentStatus: z.enum(BOOKING_PAYMENT_STATUS_VALUES).optional(),
  approvalStatus: z.enum(BOOKING_APPROVAL_STATUS_VALUES).optional(),
  displayStatus: z.enum(BOOKING_DISPLAY_STATUS_VALUES).optional(),
  period: z.string().trim().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'period must be YYYY-MM').optional(),
  sellerId: objectId.optional(),
  spaceId: objectId.optional(),
});

/* -------------------------------------------------------------------------- *
 * Payment
 *
 * NOTE WHAT IS ABSENT: there is no `amount` on this schema, and no `status`.
 * The price comes from `SpaceBooking.winningAmount`, which came from the
 * winning bid; a vendor chooses only HOW to pay, never how much. And nothing a
 * client sends can mark a payment settled — only a signature-verified webhook
 * does that.
 * -------------------------------------------------------------------------- */

export const payBookingSchema = z.object({
  method: z.enum(PAYMENT_METHOD_VALUES).optional(),
});

export const paymentIdSchema = z.object({ paymentId: objectId });

/**
 * Administration. Note what a refund does NOT take: an amount, a provider, or
 * the gateway's id. The server reads all three from the payment it loads; the
 * caller names the payment and may say why.
 */
export const listAdminSpacePaymentsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(PAYMENT_TXN_STATUS_VALUES).optional(),
  // "true" selects payments that were captured but applied to no placement.
  notApplied: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  bookingId: objectId.optional(),
  sellerId: objectId.optional(),
});

export const refundSpacePaymentSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

/* -------------------------------------------------------------------------- *
 * Content
 *
 * The creative a winning vendor supplies. Note what is ABSENT: no
 * `approvalStatus`, no `approvedContent`, no seller. A vendor describes what
 * they want to show; whether it may show is a moderator's decision, and the
 * approved snapshot is written only by an approval.
 *
 * `productId` is an id, never a product. The service re-checks ownership,
 * lifecycle and channel against the authenticated seller, so posting a
 * competitor's id is refused however it was obtained.
 * -------------------------------------------------------------------------- */

const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .url('Must be a full URL')
  .refine((value) => value.startsWith('https://'), { message: 'Must be an https URL' });

/**
 * WHERE A PLACEMENT MAY SEND A SHOPPER: ONLY INSIDE THE PLATFORM.
 *
 * Stores live inside khirana.in, and no placement may send a shopper to
 * another website (the owner's rule: no external domains). Accepted:
 *   - an internal path, `/products/<id>` or `/store/<slug>/...`;
 *   - a full URL on one of the platform's own web origins (`CORS_ORIGINS`),
 *     which is the same page written out in full.
 * Refused: any other host, protocol-relative `//host`, backslashes, and any
 * scheme other than the platform origin's own.
 */
function isPlatformLink(value) {
  if (value.startsWith('/')) {
    return !value.startsWith('//') && !value.includes('\\') && !/[\u0000-\u001f]/.test(value);
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return env.CORS_ORIGINS.some((origin) => {
    try {
      return new URL(origin).origin === url.origin;
    } catch {
      return false;
    }
  });
}

const internalLink = z
  .string()
  .trim()
  .max(500)
  .refine(isPlatformLink, {
    message: 'Must be a page on this website, for example /products/… or /store/…',
  });

export const updateContentSchema = z
  .object({
    // Explicit null clears the selection.
    productId: objectId.nullable().optional(),
    headline: z.string().trim().max(200).nullable().optional(),
    subtext: z.string().trim().max(300).nullable().optional(),
    imageUrl: httpsUrl.nullable().optional(),
    imagePublicId: z.string().trim().max(200).nullable().optional(),
    ctaUrl: internalLink.nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to change',
  });

export const listContentQueueSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  approvalStatus: z.enum(BOOKING_APPROVAL_STATUS_VALUES).optional(),
  period: z.string().trim().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'period must be YYYY-MM').optional(),
});

export const rejectContentSchema = z.object({
  reason: z.string().trim().min(1).max(500),
});

/** The category whose page is being served. */
export const categoryIdParamSchema = z.object({ categoryId: objectId });
