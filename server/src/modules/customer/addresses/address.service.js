import Address from '../../../models/Address.js';
import ApiError from '../../../utils/ApiError.js';
import { withTransaction } from '../../../utils/withTransaction.js';
import { assertOwnedBy } from '../../../middleware/resourceOwnership.js';
import { recordAudit } from '../../../services/auditLog.service.js';
import { AUDIT_ACTIONS } from '../../../models/AuditLog.js';
import { DEFAULT_COUNTRY, checkRegion } from '../../shared/fieldRules.js';

/**
 * Address book business logic.
 *
 * Module-local service, not a core service: addresses are single-audience, so
 * nothing outside this module reads them and there is no cross-engineer
 * contract to lock (docs/API_CONVENTIONS.md, "Adding a module").
 *
 * THE INVARIANT THIS FILE EXISTS TO PROTECT
 * -----------------------------------------
 * A user has AT MOST ONE default address. Zero is legal (a new account);
 * two is not, because checkout would have to guess.
 *
 * Promoting address B to default means demoting address A in the same breath.
 * Done as two separate writes, a crash between them leaves either two defaults
 * or none, and a concurrent promote from a second tab can interleave into two
 * defaults. Both are prevented by doing it inside `withTransaction`, which the
 * partial unique index `one_default_address_per_user` then backstops at the
 * database level.
 */

/** A cap, so one account cannot grow an unbounded address book. */
const MAX_ADDRESSES_PER_USER = 30;

const liveFilter = (userId) => ({ user: userId, deletedAt: null });

/** A user's live addresses: default first, then newest. */
export async function listAddresses(userId) {
  return Address.find(liveFilter(userId)).sort({ isDefault: -1, createdAt: -1 });
}

export async function countAddresses(userId) {
  return Address.countDocuments(liveFilter(userId));
}

/** One address, asserting ownership. Throws 404 for someone else's. */
export async function getAddress(addressId, userId) {
  const address = await Address.findById(addressId);
  if (!address || address.deletedAt) throw ApiError.notFound('Address not found');
  return assertOwnedBy(address, userId, 'Address');
}

/** The address checkout should preselect, or null. */
export async function getDefaultAddress(userId) {
  return Address.findOne({ ...liveFilter(userId), isDefault: true });
}

/**
 * Create an address.
 *
 * The first address a user saves becomes their default automatically — asking
 * a customer to tick "default" on their only address is a pointless step, and
 * a checkout with addresses but no default has to fall back to guessing.
 */
export async function createAddress(userId, input, { req } = {}) {
  const existing = await countAddresses(userId);

  if (existing >= MAX_ADDRESSES_PER_USER) {
    throw ApiError.badRequest(
      `You can save up to ${MAX_ADDRESSES_PER_USER} addresses. Delete one to add another.`,
    );
  }

  const shouldBeDefault = input.isDefault === true || existing === 0;

  const address = await withTransaction(async (session) => {
    if (shouldBeDefault) {
      await Address.updateMany(
        { ...liveFilter(userId), isDefault: true },
        { $set: { isDefault: false } },
        { session },
      );
    }

    const [created] = await Address.create(
      [{ ...input, user: userId, isDefault: shouldBeDefault }],
      { session },
    );
    return created;
  }, { label: 'createAddress' });

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.ADDRESS_CREATED,
    resourceType: 'Address',
    resourceId: address._id,
    after: address.toPublicJSON(),
  });

  return address;
}

/**
 * Update an address.
 *
 * `isDefault: true` in the patch promotes it and demotes the incumbent, in the
 * same transaction. `isDefault: false` is ignored when this IS the default —
 * un-defaulting the only default would leave checkout with nothing to
 * preselect, so a customer changes their default by promoting a different
 * address, never by clearing this one.
 */
export async function updateAddress(addressId, userId, patch, { req } = {}) {
  const existing = await getAddress(addressId, userId);
  const before = existing.toPublicJSON();

  const promoting = patch.isDefault === true && !existing.isDefault;
  const { isDefault: _ignored, ...fields } = patch;

  // Only the state changed: it must be a state of the country already saved.
  // (State and country together are checked by the schema.)
  if (fields.state !== undefined && fields.country === undefined) {
    const { value, error } = checkRegion(fields.state, existing.country || DEFAULT_COUNTRY);
    if (error) {
      throw ApiError.validation('Request validation failed', [
        { field: 'body.state', message: error, code: 'custom' },
      ]);
    }
    fields.state = value;
  }

  const updated = await withTransaction(async (session) => {
    if (promoting) {
      await Address.updateMany(
        { ...liveFilter(userId), isDefault: true },
        { $set: { isDefault: false } },
        { session },
      );
    }

    const doc = await Address.findById(addressId).session(session);
    Object.assign(doc, fields);
    if (promoting) doc.isDefault = true;
    await doc.save({ session });
    return doc;
  }, { label: 'updateAddress' });

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.ADDRESS_UPDATED,
    resourceType: 'Address',
    resourceId: updated._id,
    before,
    after: updated.toPublicJSON(),
  });

  return updated;
}

/** Promote an address to default, demoting the incumbent atomically. */
export async function setDefaultAddress(addressId, userId, { req } = {}) {
  const address = await getAddress(addressId, userId);

  if (address.isDefault) return address;

  const updated = await withTransaction(async (session) => {
    await Address.updateMany(
      { ...liveFilter(userId), isDefault: true },
      { $set: { isDefault: false } },
      { session },
    );
    await Address.updateOne({ _id: addressId }, { $set: { isDefault: true } }, { session });
    return Address.findById(addressId).session(session);
  }, { label: 'setDefaultAddress' });

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.ADDRESS_DEFAULT_CHANGED,
    resourceType: 'Address',
    resourceId: updated._id,
    before: { isDefault: false },
    after: { isDefault: true },
  });

  return updated;
}

/**
 * Soft-delete an address.
 *
 * If the deleted address was the default, the most recently created survivor is
 * promoted in the same transaction — leaving a user with addresses but no
 * default is the state checkout cannot resolve.
 */
export async function deleteAddress(addressId, userId, { req } = {}) {
  const address = await getAddress(addressId, userId);
  const wasDefault = address.isDefault;

  const promoted = await withTransaction(async (session) => {
    await Address.updateOne(
      { _id: addressId },
      { $set: { deletedAt: new Date(), isDefault: false } },
      { session },
    );

    if (!wasDefault) return null;

    const successor = await Address.findOne({ ...liveFilter(userId), _id: { $ne: addressId } })
      .sort({ createdAt: -1 })
      .session(session);

    if (!successor) return null;

    successor.isDefault = true;
    await successor.save({ session });
    return successor;
  }, { label: 'deleteAddress' });

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.ADDRESS_DELETED,
    resourceType: 'Address',
    resourceId: address._id,
    before: address.toPublicJSON(),
    message: promoted ? `Default moved to ${promoted._id.toString()}` : undefined,
  });

  return { deletedId: address._id.toString(), promotedDefaultId: promoted?._id?.toString() ?? null };
}

export const MAX_ADDRESSES = MAX_ADDRESSES_PER_USER;
