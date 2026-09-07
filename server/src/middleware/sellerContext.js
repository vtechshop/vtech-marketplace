import mongoose from 'mongoose';
import SellerProfile from '../models/SellerProfile.js';
import ApiError from '../utils/ApiError.js';
import asyncHandler from '../utils/asyncHandler.js';
import { SELLER_STATUS } from '../constants/status.js';

/**
 * Seller context and ownership (§33, §58, §62, §68.14-15, §68.44).
 *
 * This file is the single mitigation for the highest-severity bug class in the
 * whole specification: one seller reading or writing another seller's data.
 * §33 lists ten resource families that must never cross. Rather than repeat an
 * ownership check in every controller — where one omission is a data breach —
 * both checks live here and every `/seller/*` route composes them.
 *
 *   router.get('/:productId',
 *     authenticate,
 *     requireSellerContext,
 *     authorize(PERMISSIONS.CATALOG_MANAGE),
 *     requireSellerOwnership(Product, 'productId'),
 *     controller.getProduct,
 *   );
 *
 * The route-coverage test asserts that EVERY seller route carries
 * requireSellerOwnership when it takes a resource id, so a forgotten guard
 * fails the build rather than leaking in production.
 *
 * Never trust the client. §58 and §62 are explicit: `sellerId`, `buyerId`,
 * `conversationId` and friends arriving from the frontend are inputs to a
 * lookup, never assertions of access. Nothing here reads an id from the body
 * or query to decide ownership — it always compares the loaded document
 * against the authenticated session.
 */

/**
 * Resolves the authenticated user to their seller profile and attaches
 * `req.seller`. Rejects sellers who are not cleared to transact.
 *
 * Runs AFTER `authenticate`, which has already re-read the user from the
 * database, so this cannot be satisfied by a stale token.
 */
export const requireSellerContext = asyncHandler(async (req, _res, next) => {
  if (!req.auth) {
    throw ApiError.internal('requireSellerContext was used without authenticate()');
  }

  const seller = await SellerProfile.findOne({ user: req.auth.userId });

  if (!seller) {
    throw ApiError.forbidden('This account is not registered as a seller');
  }

  // Distinct statuses get distinct answers so the seller portal can route to
  // the right screen (§2) instead of showing a generic denial.
  switch (seller.status) {
    case SELLER_STATUS.APPROVED:
      break;
    case SELLER_STATUS.SUSPENDED:
      throw ApiError.forbidden('This seller account has been suspended', {
        errors: [{ field: 'sellerStatus', message: SELLER_STATUS.SUSPENDED }],
      });
    case SELLER_STATUS.REJECTED:
      throw ApiError.forbidden('This seller application was not approved', {
        errors: [{ field: 'sellerStatus', message: SELLER_STATUS.REJECTED }],
      });
    case SELLER_STATUS.CHANGES_REQUIRED:
      throw ApiError.forbidden('Your seller application needs changes before you can continue', {
        errors: [{ field: 'sellerStatus', message: SELLER_STATUS.CHANGES_REQUIRED }],
      });
    default:
      throw ApiError.forbidden('Your seller account is still under review', {
        errors: [{ field: 'sellerStatus', message: seller.status }],
      });
  }

  req.seller = seller;
  req.sellerId = seller._id.toString();

  return next();
});

/**
 * Same resolution, but does not reject a seller whose account is not cleared to
 * trade. For the few endpoints those sellers must still reach — their own
 * profile, verification resubmission (§2).
 *
 * IDENTITY IS NOT CAPABILITY.
 *
 * This attaches the profile for EVERY status, suspension included. It used to
 * skip SUSPENDED, and the result was a trap rather than a restriction: with no
 * `req.seller`, `GET /vendor/me` answered "not registered as a seller", the
 * portal sent the vendor to the registration form, and registration answered
 * 409 "already registered as a seller". A suspended seller could not learn they
 * were suspended, or why, or who to ask.
 *
 * Attaching the profile does NOT grant anything. Every route that acts as a
 * live business still uses `requireSellerContext`, which refuses SUSPENDED
 * above, and the onboarding routes that WRITE carry `refuseSuspendedSeller`.
 * What a suspended seller gains is exactly one thing: the ability to read their
 * own status.
 */
export const attachSellerContext = asyncHandler(async (req, _res, next) => {
  if (!req.auth) {
    throw ApiError.internal('attachSellerContext was used without authenticate()');
  }

  const seller = await SellerProfile.findOne({ user: req.auth.userId });
  if (seller) {
    req.seller = seller;
    req.sellerId = seller._id.toString();
  }

  return next();
});

/**
 * Requires that the caller IS a seller. Says nothing about whether they may
 * trade.
 *
 * The middle ground between the other two, and the one the notification mount
 * needs. `requireSellerContext` refuses every status but APPROVED, which locks
 * a rejected seller out of the message explaining the rejection.
 * `attachSellerContext` lets that message through, but it also lets a customer
 * or an admin — anyone with no seller profile at all — reach a vendor surface,
 * where they find an empty list rather than a refusal.
 *
 * IDENTITY IS NOT CAPABILITY, and neither is it ABSENCE. A seller in any state
 * passes here; someone who is not a seller does not.
 *
 * Reuses `req.seller` when a preceding `attachSellerContext` already loaded it,
 * so composing the two costs one lookup rather than two.
 */
export const requireSellerIdentity = asyncHandler(async (req, _res, next) => {
  if (!req.auth) {
    throw ApiError.internal('requireSellerIdentity was used without authenticate()');
  }

  const seller = req.seller ?? (await SellerProfile.findOne({ user: req.auth.userId }));

  if (!seller) {
    // The same wording `requireSellerContext` uses, so a caller cannot tell the
    // two guards apart and learn which surfaces are gated on status.
    throw ApiError.forbidden('This account is not registered as a seller');
  }

  req.seller = seller;
  req.sellerId = seller._id.toString();

  return next();
});

/**
 * Refuses a suspended seller, and nothing else.
 *
 * Composed AFTER `attachSellerContext` on the onboarding routes that change
 * something. Suspension is an administrative decision, lifted by an
 * administrator — `SELLER_STATUS.SUSPENDED -> APPROVED` is the only transition
 * out of it — so while it stands the seller may read their account and must not
 * edit it, re-channel it, add documents to it or resubmit it for review.
 *
 * Deliberately narrow: it says nothing about PENDING, CHANGES_REQUIRED or
 * REJECTED, all of which must keep their onboarding writes to escape their own
 * state. A route with no seller context at all falls through untouched, so the
 * "not a seller yet" case still reaches its own handler.
 *
 * The error carries the same `sellerStatus` field `requireSellerContext` uses,
 * so one client branch handles both.
 */
export const refuseSuspendedSeller = asyncHandler(async (req, _res, next) => {
  if (req.seller?.status === SELLER_STATUS.SUSPENDED) {
    throw ApiError.forbidden('This seller account has been suspended', {
      errors: [{ field: 'sellerStatus', message: SELLER_STATUS.SUSPENDED }],
    });
  }

  return next();
});

/**
 * Loads the resource named by a route param and asserts it belongs to the
 * seller in context. Attaches it as `req.resource` so the controller does not
 * fetch it twice.
 *
 * @param {import('mongoose').Model} Model         Model to load
 * @param {string}  paramName                      Route param holding the id
 * @param {object} [options]
 * @param {string} [options.ownerField='seller']   Field on the doc holding the owner
 * @param {string} [options.as='resource']         Property name on req
 * @param {string} [options.overridePermission]    Permission that bypasses the check (admin)
 */
export function requireSellerOwnership(Model, paramName, options = {}) {
  const { ownerField = 'seller', as = 'resource', overridePermission } = options;

  if (!Model?.modelName) throw new TypeError('requireSellerOwnership requires a Mongoose model');
  if (!paramName) throw new TypeError('requireSellerOwnership requires a param name');

  return asyncHandler(async (req, _res, next) => {
    if (!req.auth) {
      throw ApiError.internal('requireSellerOwnership was used without authenticate()');
    }

    const id = req.params[paramName];

    // Reject a malformed id before it reaches the database, so a probe cannot
    // distinguish "bad id" from "someone else's id" by response timing.
    if (!mongoose.isValidObjectId(id)) {
      throw ApiError.notFound(`${Model.modelName} not found`);
    }

    const doc = await Model.findById(id);

    // Deliberately 404, not 403. Telling an attacker that a resource exists but
    // belongs to someone else is itself a disclosure — it confirms ids and lets
    // them enumerate a competitor's catalogue size.
    if (!doc) {
      throw ApiError.notFound(`${Model.modelName} not found`);
    }

    const canOverride =
      overridePermission && req.auth.permissions?.includes(overridePermission);

    if (!canOverride) {
      if (!req.seller) {
        throw ApiError.internal(
          'requireSellerOwnership was used without requireSellerContext()',
        );
      }

      const owner = doc[ownerField];
      const ownerId = owner?._id ? owner._id.toString() : owner?.toString?.();

      if (!ownerId || ownerId !== req.sellerId) {
        throw ApiError.notFound(`${Model.modelName} not found`);
      }
    }

    req[as] = doc;
    return next();
  });
}

/**
 * Ownership for chat, where membership rather than a single owner field
 * decides access (§62). Kept separate because a conversation has two
 * legitimate parties, and collapsing it into the generic check above would
 * invite a wrong `ownerField`.
 *
 * The participant model is injected so this stays usable before the chat models
 * exist, and testable without them.
 */
export function requireConversationParticipant(ParticipantModel, paramName = 'conversationId') {
  return asyncHandler(async (req, _res, next) => {
    if (!req.auth) {
      throw ApiError.internal('requireConversationParticipant was used without authenticate()');
    }

    const conversationId = req.params[paramName];
    if (!mongoose.isValidObjectId(conversationId)) {
      throw ApiError.notFound('Conversation not found');
    }

    const membership = await ParticipantModel.findOne({
      conversation: conversationId,
      user: req.auth.userId,
    });

    if (!membership) {
      throw ApiError.notFound('Conversation not found');
    }

    req.conversationId = conversationId;
    req.participant = membership;
    return next();
  });
}

export default requireSellerContext;
