import mongoose from 'mongoose';
import ApiError from '../utils/ApiError.js';
import asyncHandler from '../utils/asyncHandler.js';

/**
 * Ownership for USER-owned resources (§33, §58, master spec rule 8).
 *
 * The customer-side counterpart of `middleware/sellerContext.js`. That file
 * guards resources owned by a SellerProfile and compares against `req.sellerId`;
 * this one guards resources owned directly by a User — addresses, carts,
 * wishlists, reviews, orders — and compares against `req.auth.userId`.
 *
 * They are deliberately separate rather than one clever guard with a mode flag:
 * the two answer different questions ("does this seller own it?" vs "does this
 * person own it?"), and a single function taking a flag is exactly the shape
 * that gets called with the wrong flag.
 *
 *   router.get('/:addressId',
 *     authenticate,
 *     authorize(PERMISSIONS.ADDRESS_READ),
 *     requireOwnership(Address, 'addressId'),
 *     controller.getAddress,
 *   );
 *
 * SHARED FILE. Person 2 will use this for affiliate and sponsor resources that
 * hang off a User rather than a SellerProfile. Append options; do not change the
 * existing signature without the cross-team conversation.
 */

/**
 * Loads the resource named by a route param and asserts the authenticated user
 * owns it. Attaches it as `req.resource` so the controller need not refetch.
 *
 * Answers 404, never 403. Confirming that a record exists but belongs to
 * someone else is itself a disclosure — it lets an attacker enumerate valid
 * ids and infer another customer's activity.
 *
 * @param {import('mongoose').Model} Model            Model to load
 * @param {string} paramName                          Route param holding the id
 * @param {object} [options]
 * @param {string} [options.ownerField='user']        Field holding the owner's id
 * @param {string} [options.as='resource']            Property name on req
 * @param {boolean} [options.excludeDeleted=true]     Treat soft-deleted as missing
 * @param {string} [options.overridePermission]       Permission that bypasses (admin)
 */
export function requireOwnership(Model, paramName, options = {}) {
  const {
    ownerField = 'user',
    as = 'resource',
    excludeDeleted = true,
    overridePermission,
  } = options;

  if (!Model?.modelName) throw new TypeError('requireOwnership requires a Mongoose model');
  if (!paramName) throw new TypeError('requireOwnership requires a param name');

  return asyncHandler(async (req, _res, next) => {
    if (!req.auth) {
      throw ApiError.internal('requireOwnership was used without authenticate()');
    }

    const id = req.params[paramName];

    // Reject a malformed id before it reaches the database, so a probe cannot
    // distinguish "bad id" from "someone else's id" by response timing.
    if (!mongoose.isValidObjectId(id)) {
      throw ApiError.notFound(`${Model.modelName} not found`);
    }

    const doc = await Model.findById(id);

    if (!doc) throw ApiError.notFound(`${Model.modelName} not found`);

    // A soft-deleted record is gone as far as its owner is concerned, even
    // though the row survives for order history and dispute handling.
    if (excludeDeleted && doc.deletedAt) {
      throw ApiError.notFound(`${Model.modelName} not found`);
    }

    const canOverride = overridePermission && req.auth.permissions?.includes(overridePermission);

    if (!canOverride) {
      const owner = doc[ownerField];
      const ownerId = owner?._id ? owner._id.toString() : owner?.toString?.();

      if (!ownerId || ownerId !== req.auth.userId) {
        throw ApiError.notFound(`${Model.modelName} not found`);
      }
    }

    req[as] = doc;
    return next();
  });
}

/**
 * Service-layer equivalent, for calls that do not pass through middleware.
 * Same 404-not-403 rule.
 */
export function assertOwnedBy(doc, userId, label = 'Resource') {
  if (!doc) throw ApiError.notFound(`${label} not found`);
  if (!userId) throw ApiError.internal('assertOwnedBy called without a userId');

  const owner = doc.user?._id ?? doc.user;
  if (!owner || owner.toString() !== userId.toString()) {
    throw ApiError.notFound(`${label} not found`);
  }
  return doc;
}

export default requireOwnership;
