import mongoose from 'mongoose';
import SponsoredSpace from '../models/SponsoredSpace.js';
import Category from '../models/Category.js';
import ApiError from '../utils/ApiError.js';
import { assertMinor } from '../utils/money.js';
import { SPACE_PLACEMENT } from '../constants/status.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';

/**
 * ==========================================================================
 *  SPONSORED SPACE SERVICE — the platform's advertising inventory. Person 2.
 * ==========================================================================
 *
 * Step 1 of the fixed-placement monthly auction system, and ONLY step 1: this
 * file creates and curates the places that will be sold. It knows nothing about
 * bidding, winners, payment or serving, and none of those exist yet.
 *
 * WHY THE RULES LIVE HERE AS WELL AS IN THE SCHEMA
 * ------------------------------------------------
 * The request schema refuses an incoherent placement with an error naming the
 * field an administrator can fix. This service refuses it again, and the model
 * refuses it a third time on the document. That is not redundancy for its own
 * sake — each layer guards a different entrance, and the only one a script or a
 * future service passes through is the model's.
 *
 * WHAT THIS SERVICE DELIBERATELY DOES NOT DO
 * ------------------------------------------
 * It does not delete. A space that has been auctioned has history hanging off
 * it, and there is no version of removing the row that leaves that history
 * meaning anything. `deactivate` is the retirement path: the space stops being
 * sold and stops serving, and everything already sold against it stays
 * readable.
 */

/* ========================================================================== *
 * Guards
 * ========================================================================== */

/**
 * The placement and its category have to agree.
 *
 * A HOME space with a category would be ambiguous — is it the home page, or
 * that category's page? A CATEGORY space without one has no page to sit on.
 */
async function assertPlacement({ placement, categoryId }) {
  if (placement === SPACE_PLACEMENT.CATEGORY) {
    if (!categoryId) {
      throw ApiError.badRequest('Choose the category this space sits on.', {
        errors: [{ field: 'categoryId', message: 'CATEGORY_REQUIRED' }],
      });
    }

    const category = await Category.findById(categoryId).select('_id');
    if (!category) {
      throw ApiError.badRequest('That category could not be found.', {
        errors: [{ field: 'categoryId', message: 'CATEGORY_NOT_FOUND' }],
      });
    }

    return category._id;
  }

  if (categoryId) {
    throw ApiError.badRequest('A home page space is not scoped to a category.', {
      errors: [{ field: 'categoryId', message: 'CATEGORY_NOT_ALLOWED' }],
    });
  }

  return null;
}

/** Integer paise, and never negative. Zero is a real value: no floor. */
function assertReservePrice(reservePrice) {
  if (reservePrice === undefined) return undefined;

  assertMinor(reservePrice, 'reservePrice');
  if (reservePrice < 0) {
    throw ApiError.badRequest('A reserve price cannot be negative.', {
      errors: [{ field: 'reservePrice', message: 'RESERVE_PRICE_NEGATIVE' }],
    });
  }

  return reservePrice;
}

/* ========================================================================== *
 * Reads
 * ========================================================================== */

export async function loadById(spaceId) {
  if (!mongoose.isValidObjectId(spaceId)) throw ApiError.notFound('Sponsored space not found');

  const space = await SponsoredSpace.findById(spaceId);
  if (!space) throw ApiError.notFound('Sponsored space not found');

  return space;
}

export async function listSpaces({ page = 1, limit = 20, placement, isActive } = {}) {
  const filter = {};
  if (placement) filter.placement = placement;
  if (isActive !== undefined) filter.isActive = isActive;

  const [items, total] = await Promise.all([
    SponsoredSpace.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    SponsoredSpace.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/* ========================================================================== *
 * Writes
 * ========================================================================== */

/**
 * Create a space.
 *
 * The duplicate key is caught from the DATABASE rather than pre-checked with a
 * `findOne`, because a pre-check is a race: two administrators submitting the
 * same key at once would both find nothing and both proceed. The unique index
 * is the only thing that actually decides.
 */
export async function createSpace(input, { actorId, req } = {}) {
  const category = await assertPlacement({
    placement: input.placement,
    categoryId: input.categoryId,
  });

  assertReservePrice(input.reservePrice);

  let space;
  try {
    space = await SponsoredSpace.create({
      key: input.key,
      name: input.name,
      placement: input.placement,
      category,
      // Pinned in this version; the schema caps it too.
      slotCount: 1,
      contentSpec: input.contentSpec ?? {},
      reservePrice: input.reservePrice ?? 0,
      isActive: input.isActive ?? true,
      description: input.description ?? null,
      createdBy: actorId,
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw ApiError.conflict('A sponsored space with that key already exists.', {
        errors: [{ field: 'key', message: 'SPACE_KEY_TAKEN' }],
      });
    }
    throw error;
  }

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.SPONSORED_SPACE_CREATED,
    resourceType: 'SponsoredSpace',
    resourceId: space._id,
    message: `Sponsored space "${space.key}" created`,
    after: { key: space.key, placement: space.placement, reservePrice: space.reservePrice },
  }).catch(() => {});

  return space;
}

/**
 * Edit a space.
 *
 * `key` IS ABSENT FROM THIS FUNCTION, and that is the point. It is the address
 * the storefront and every future auction refer to; renaming it would detach
 * them silently. The update schema does not accept it and the model refuses it
 * on the document — this is simply the third door.
 *
 * `placement` is editable, but only together with a coherent category, so a
 * space cannot be moved to the home page while keeping a category.
 */
export async function updateSpace(spaceId, patch, { actorId, req } = {}) {
  const space = await loadById(spaceId);

  const before = {
    name: space.name,
    placement: space.placement,
    categoryId: space.category?.toString() ?? null,
    reservePrice: space.reservePrice,
  };

  const placement = patch.placement ?? space.placement;
  // A patch that changes neither field still has to be coherent as a pair.
  const categoryId =
    patch.categoryId !== undefined ? patch.categoryId : (space.category?.toString() ?? null);

  space.category = await assertPlacement({ placement, categoryId });
  space.placement = placement;

  if (patch.name !== undefined) space.name = patch.name;
  if (patch.description !== undefined) space.description = patch.description;
  if (patch.contentSpec !== undefined) space.contentSpec = patch.contentSpec;
  if (patch.reservePrice !== undefined) {
    space.reservePrice = assertReservePrice(patch.reservePrice);
  }

  await space.save();

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.SPONSORED_SPACE_UPDATED,
    resourceType: 'SponsoredSpace',
    resourceId: space._id,
    message: `Sponsored space "${space.key}" updated`,
    before,
    after: {
      name: space.name,
      placement: space.placement,
      categoryId: space.category?.toString() ?? null,
      reservePrice: space.reservePrice,
    },
  }).catch(() => {});

  return space;
}

/**
 * Activate or retire a space. Idempotent.
 *
 * Retiring does not touch anything already sold against the space — it stops it
 * being sold again, and (once serving exists) stops it rendering. A space with
 * a month already paid for is a separate question the booking will answer, not
 * this flag.
 */
export async function setActive(spaceId, isActive, { actorId, req } = {}) {
  const space = await loadById(spaceId);

  if (space.isActive === isActive) return space;

  space.isActive = isActive;
  await space.save();

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.SPONSORED_SPACE_STATUS_CHANGED,
    resourceType: 'SponsoredSpace',
    resourceId: space._id,
    message: `Sponsored space "${space.key}" ${isActive ? 'activated' : 'deactivated'}`,
    before: { isActive: !isActive },
    after: { isActive },
  }).catch(() => {});

  return space;
}

/**
 * Is this space sellable right now?
 *
 * Exported for the auction step that follows, so "may a space be auctioned"
 * has one answer rather than an `isActive` check copied into another file.
 * Nothing calls it yet.
 */
export function isSellable(space) {
  return Boolean(space?.isActive);
}

export const sponsoredSpaceService = Object.freeze({
  loadById,
  listSpaces,
  createSpace,
  updateSpace,
  setActive,
  isSellable,
});

export default sponsoredSpaceService;
